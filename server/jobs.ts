import { UncertainModelCall, type ModelProvider } from "./ai";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { JobState, JobKind, JobSummary, QueuePage } from "../src/jobs";
import type { BriefInput, WorkerActivity } from "../src/work";
import { evidence, excerptText } from "../src/handoff";
import { inspect } from "../src/access";
import { Invalid } from "./identity";
import { check, type Context } from "./directory";
import type { WorkerServices } from "./work";

const id = z.number().int().positive();
const ref = { id, revision: id };
const edit = { ...ref, criterion: z.string().trim().max(400).default("") };
export const jobCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("enqueue"), input: z.unknown() }),
  z.strictObject({ op: z.literal("cancel"), ...ref }),
  z.strictObject({ op: z.literal("preview"), ...edit }),
  z.strictObject({ op: z.literal("confirm"), ...edit, ticket: z.uuid() }),
]);
const queryId = z.string().regex(/^\d+$/).transform(Number).pipe(id).optional();
export const jobQuery = z.strictObject({ taskId: queryId, before: queryId });
type JobCommand = z.infer<typeof jobCommand>;
type Row = Pick<
  JobSummary,
  | "id"
  | "revision"
  | "state"
  | "kind"
  | "taskId"
  | "created"
  | "runId"
  | "by"
  | "agent"
  | "outcome"
  | "attemptId"
  | "needsText"
> & {
  requester: string;
  requestId: string;
  receipt: string;
  spec: string;
  anchor: string;
};
export type Dispatch = "enqueue" | { id: number; revision: number };
type Input = (
  | BriefInput
  | {
      taskId: number;
      requestId: string;
      id: number;
      revision: number;
      fixture: string;
      harness: string;
    }
) & { op: string };
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function changed(): never {
  throw new Invalid(
    "This job or its inputs changed. Refresh the queue and check worker activity.",
    409,
  );
}

// One Relay process owns the database. Persist the slot independently of
// project and task rows so deletion or cancellation cannot hide a draining call.
export function workerSlot(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_slot(
    id INTEGER PRIMARY KEY CHECK(id=1),resource TEXT NOT NULL, since INTEGER NOT NULL)`);
  const recovered = Number(process.env.RELAY_MODEL_RECOVERED_AT);
  if (
    Number.isSafeInteger(recovered) &&
    recovered > 0 &&
    recovered <= Date.now()
  )
    db.prepare(
      "DELETE FROM worker_slot WHERE resource='model' AND since<?",
    ).run(recovered);
  let active = false;
  let uncertain = false;
  // Losing the HTTP response ends our wait, but Ollama may still be working.
  // Intercept it before individual worker services sanitize the error.
  function guardProvider(provider: ModelProvider): ModelProvider {
    async function monitor<T>(operation: Promise<T>) {
      try {
        return await operation;
      } catch (error) {
        if (error instanceof UncertainModelCall) uncertain = true;
        throw error;
      }
    }
    return {
      models: () => provider.models(),
      inspectContext: (name, input) => provider.inspectContext(name, input),
      async prepare(name) {
        const model = await monitor(provider.prepare(name));
        return {
          generate: (input, prompt) => monitor(model.generate(input, prompt)),
        };
      },
    };
  }
  function recovery() {
    if (active) return;
    if (db.prepare("SELECT 1 FROM worker_slot").get())
      return "A model call was interrupted. Ask the operator to verify the model has stopped and release the worker slot.";
    if (db.prepare("SELECT 1 FROM fixture_lock").get())
      return "VM cleanup is unconfirmed. Ask the operator to recheck the runner.";
    return undefined;
  }
  function checkIdle() {
    if (active)
      throw new Invalid(
        "A worker is busy. Try again after its run finishes.",
        429,
      );
    const reason = recovery();
    if (reason) throw new Invalid(reason, 409);
  }
  function busy(running: boolean, resource: "model" | "vm" = "model") {
    if (running)
      db.prepare("INSERT INTO worker_slot VALUES(1,?,?)").run(
        resource,
        Date.now(),
      );
    else if (!uncertain)
      db.prepare("DELETE FROM worker_slot WHERE resource=?").run(resource);
    active = running;
  }
  return { checkIdle, busy, occupied: () => active, recovery, guardProvider };
}

export function jobService(db: Database.Database, s: WorkerServices) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_jobs(
 id INTEGER PRIMARY KEY AUTOINCREMENT, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
 requester TEXT NOT NULL, "by" TEXT NOT NULL, requestId TEXT NOT NULL, receipt TEXT NOT NULL,
 kind TEXT NOT NULL,agent TEXT NOT NULL,spec TEXT NOT NULL,anchor TEXT NOT NULL,needsText INTEGER NOT NULL,
 created INTEGER NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
 attemptId INTEGER,outcome TEXT NOT NULL DEFAULT '',UNIQUE(projectId,requestId));
 CREATE INDEX IF NOT EXISTS jobs_project ON worker_jobs(projectId,state,id);
 CREATE TABLE IF NOT EXISTS worker_job_events(
 jobId INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
 state TEXT NOT NULL, "by" TEXT NOT NULL, created INTEGER NOT NULL,PRIMARY KEY(jobId,revision));`);
  const event = db.prepare("INSERT INTO worker_job_events VALUES(?,?,?,?,?)");
  const byId = db.prepare(
    "SELECT * FROM worker_jobs WHERE projectId=? AND id=?",
  );
  const byRequest = db.prepare(
    "SELECT * FROM worker_jobs WHERE projectId=? AND requestId=?",
  );
  const read = (pid: number, key: string) =>
    byRequest.get(pid, key) as Row | undefined;

  // Startup is single-server. Existing worker services reconcile attempts and
  // the VM latch. Queued intentions survive, but execution is never replayed.
  db.transaction(() => {
    for (const row of db
      .prepare(
        "UPDATE worker_jobs SET state='Interrupted', revision=revision+1 WHERE state IN ('Running','Stopping') RETURNING id,revision",
      )
      .all() as { id: number; revision: number }[])
      event.run(row.id, row.revision, "Interrupted", "Relay", Date.now());
  }).immediate();

  function transition(
    c: Context,
    pid: number,
    row: Row,
    state: JobState,
    attemptId = row.attemptId,
    outcome = "",
  ) {
    const write = db
      .prepare(
        "UPDATE worker_jobs SET state=?,revision=revision+1,attemptId=?,outcome=? WHERE projectId=? AND id=? AND revision=? AND state=?",
      )
      .run(state, attemptId, outcome, pid, row.id, row.revision, row.state);
    if (!write.changes) changed();
    event.run(row.id, row.revision + 1, state, c.actor.name, Date.now());
    s.audit(
      c,
      "Worker job " + state.toLowerCase(),
      String(row.id),
      row.state,
      outcome || state,
      pid,
    );
  }
  function enqueue(
    c: Context,
    pid: number,
    input: Input,
    runId: number,
    agent: string,
    anchor: string,
  ) {
    const kind: JobKind =
      "harness" in input
        ? "Fixture test"
        : input.reviewTarget
          ? "Draft review"
          : input.correction
            ? "Correction"
            : input.fixtureVersion
              ? "Code draft"
              : "Research brief";
    // Only validated references survive. Never retain a prompt, excerpt,
    // free-text request, cookie or preview ticket in the job.
    const spec =
      "harness" in input
        ? input
        : {
            ...input,
            criterion: undefined,
            handoff: input.handoff
              ? { ...input.handoff, text: undefined }
              : undefined,
          };
    const now = Date.now();
    if (
      (db
        .prepare(
          "SELECT count(*) FROM worker_jobs WHERE projectId=? AND state='Queued'",
        )
        .pluck()
        .get(pid) as number) >= 50
    )
      throw new Invalid(
        "The project queue is full. Cancel or complete a waiting job first.",
        409,
      );
    const jobId = Number(
      db
        .prepare(
          `INSERT INTO worker_jobs(projectId,taskId,runId,requester,"by",requestId,receipt,kind,agent,spec,anchor,needsText,created,state)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'Queued')`,
        )
        .run(
          pid,
          input.taskId,
          runId,
          c.actor.id,
          c.actor.name,
          input.requestId,
          hash(input),
          kind,
          agent,
          JSON.stringify(spec),
          anchor,
          Number("criterion" in input && !!input.criterion),
          now,
        ).lastInsertRowid,
    );
    event.run(jobId, 1, "Queued", c.actor.name, now);
    s.audit(
      c,
      "Worker job queued",
      String(jobId),
      String(input.taskId),
      kind,
      pid,
    );
    return { id: jobId };
  }
  function duplicate(c: Context, pid: number, input: Input) {
    const row = read(pid, input.requestId);
    if (!row) return;
    if (row.requester !== c.actor.id || row.receipt !== hash(input)) changed();
    return { id: row.id };
  }
  // Called again inside the same immediate transaction as the real attempt.
  function verify(
    c: Context,
    pid: number,
    key: string,
    job: Dispatch | undefined,
    anchor: string,
  ) {
    const row = read(pid, key);
    if (!job && !row) return;
    if (
      !job ||
      job === "enqueue" ||
      !row ||
      row.id !== job.id ||
      row.revision !== job.revision ||
      row.state !== "Queued" ||
      row.requester !== c.actor.id ||
      row.anchor !== anchor
    )
      changed();
  }
  function claim(c: Context, pid: number, key: string, attempt: number) {
    const row = read(pid, key);
    if (!row) return;
    if (row.state !== "Queued") changed();
    transition(c, pid, row, "Running", attempt);
  }
  function finish(
    c: Context,
    pid: number,
    key: string,
    attempt: number,
    state: JobState,
    outcome = "",
  ) {
    const row = read(pid, key);
    if (!row) return;
    if (
      row.attemptId !== attempt ||
      !["Running", "Stopping"].includes(row.state)
    )
      changed();
    transition(c, pid, row, state, attempt, outcome);
  }

  function list(
    c: Context,
    pid: number,
    query: z.infer<typeof jobQuery>,
  ): QueuePage {
    const manage = s.access(c, pid);
    const assign = (["runAgents", "editTasks"] as const).every(
      (k) => inspect(c.org, c.me, k, String(pid)).allow,
    );
    const tasks = new Map(s.tasks(pid).map((t) => [t.id, t]));
    const rows = db
      .prepare(
        `SELECT * FROM worker_jobs WHERE projectId=@pid AND (@task IS NULL OR taskId=@task)
    AND (@before IS NULL OR id<@before) ORDER BY id DESC LIMIT 31`,
      )
      .all({
        pid,
        task: query.taskId ?? null,
        before: query.before ?? null,
      }) as Row[];
    const events = db.prepare(
      'SELECT state,"by",created FROM worker_job_events WHERE jobId=? ORDER BY revision',
    );
    const jobs = rows.slice(0, 30).map((row): JobSummary => {
      const {
        id,
        taskId,
        runId,
        revision,
        kind,
        agent,
        by,
        state,
        outcome,
        created,
        attemptId,
      } = row;
      const task = tasks.get(taskId);
      const mine = row.requester === c.actor.id;
      return {
        id,
        taskId,
        runId,
        revision,
        kind,
        agent,
        by,
        state,
        outcome,
        created,
        attemptId,
        title: task ? task.key + " · " + task.title : "Unavailable subtask",
        needsText: !!row.needsText,
        events: events.all(id) as JobSummary["events"],
        canPreview:
          state === "Queued" &&
          task?.state === "Active" &&
          mine &&
          assign &&
          (manage || kind === "Research brief" || kind === "Code draft"),
        canCancel:
          (state === "Queued" || state === "Running") &&
          (manage || (mine && assign)),
      };
    });
    const recovery = s.recovery();
    return {
      jobs,
      busy: s.occupied() || !!recovery,
      recovery,
      before: rows.length > 30 ? jobs.at(-1)?.id : undefined,
    };
  }
  function resolve(
    c: Context,
    pid: number,
    action: Exclude<JobCommand, { op: "enqueue" }>,
    load: (taskId: number) => WorkerActivity,
  ) {
    const manage = s.access(c, pid);
    const row = byId.get(pid, action.id) as Row | undefined;
    if (!row) changed();
    if (row.requester !== c.actor.id && !(manage && action.op === "cancel"))
      throw new Invalid("Only the requester can run this job.", 403);
    if (action.op !== "cancel" || !manage) {
      check(c, "runAgents", pid);
      check(c, "editTasks", pid);
    }
    if (action.op === "cancel") {
      if (row.revision !== action.revision) changed();
      if (row.state === "Running" && row.attemptId)
        return {
          op: row.kind === "Fixture test" ? "cancelTest" : "cancel",
          taskId: row.taskId,
          id: row.attemptId,
        };
      if (row.state !== "Queued") changed();
      transition(c, pid, row, "Cancelled");
      return;
    }
    if (
      action.revision !== 1 ||
      (action.op === "preview" && row.state !== "Queued")
    )
      changed();
    const spec = JSON.parse(row.spec);
    if (row.kind === "Fixture test") {
      if (action.criterion) changed();
    } else {
      if (row.needsText && !action.criterion)
        throw new Invalid("Re-enter the request before previewing.", 400);
      spec.criterion = action.criterion;
      if (spec.handoff) {
        const source = load(row.taskId).history.find(
          (r) => r.id === spec.handoff.sourceId,
        );
        if (!source) changed();
        const text = excerptText(evidence(source), spec.handoff);
        if (!text) changed();
        spec.handoff.text = text;
      }
    }
    if (action.op === "confirm") {
      spec.op = spec.op.replace(/^preview/, "confirm");
      spec.ticket = action.ticket;
    }
    return spec as unknown;
  }
  return { read, verify, claim, finish, list, resolve, duplicate, enqueue };
}
export type Jobs = ReturnType<typeof jobService>;
