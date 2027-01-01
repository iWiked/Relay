import { UncertainModelCall, type ModelProvider } from "./ai";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { JobState, JobKind, JobSummary, QueuePage } from "../src/jobs";
import type { BriefInput, WorkerActivity } from "../src/work";
import { evidence, excerptText } from "../src/handoff";
import { advanceReminder, firstReminder, reminderInput } from "./schedule";
import type { JobEvent, Reminder, ReminderInput } from "../src/jobs";
import type { Task } from "../src/model";
import { inspect, isOwner } from "../src/access";
import { Invalid } from "./identity";
import { check, type Context } from "./directory";
import type { WorkerServices } from "./work";

const id = z.number().int().positive();
const ref = { id, revision: id };
const edit = { ...ref, criterion: z.string().trim().max(400).default("") };
export const jobCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("enqueue"), input: z.unknown() }),
  z.strictObject({
    op: z.literal("reminders"),
    enabled: z.boolean(),
    revision: z.number().int().nonnegative(),
  }),
  z.strictObject({
    op: z.literal("schedule"),
    ...ref,
    reminder: reminderInput.nullable(),
  }),
  z.strictObject({ op: z.literal("pause"), ...ref }),
  z.strictObject({ op: z.literal("resume"), ...ref }),
  z.strictObject({ op: z.literal("retry"), ...ref, requestId: z.uuid() }),
  z.strictObject({ op: z.literal("cancel"), ...ref }),
  z.strictObject({ op: z.literal("preview"), ...edit }),
  z.strictObject({ op: z.literal("confirm"), ...edit, ticket: z.uuid() }),
]);
const queryId = z.string().regex(/^\d+$/).transform(Number).pipe(id).optional();
export const jobQuery = z.strictObject({
  taskId: queryId,
  before: queryId,
  due: z.literal("1").optional(),
});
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
  paused: number;
  retryOf: number | null;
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

export function jobService(
  db: Database.Database,
  s: WorkerServices,
  blocker: (
    pid: number,
    taskId: number,
    tasks: Map<number, Task>,
  ) => { reason: string },
) {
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
  db.transaction(() => {
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('worker_jobs') WHERE name='paused'",
        )
        .get()
    )
      db.exec(`ALTER TABLE worker_jobs ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE worker_jobs ADD COLUMN retryOf INTEGER REFERENCES worker_jobs(id) ON DELETE SET NULL;
      CREATE UNIQUE INDEX jobs_retry ON worker_jobs(retryOf) WHERE retryOf IS NOT NULL;`);
    db.exec(`CREATE TABLE IF NOT EXISTS worker_schedules(
      jobId INTEGER PRIMARY KEY REFERENCES worker_jobs(id) ON DELETE CASCADE,
      local TEXT NOT NULL,zone TEXT NOT NULL,repeat TEXT NOT NULL,
      firstDue INTEGER NOT NULL,nextDue INTEGER,lastDue INTEGER);
      CREATE INDEX IF NOT EXISTS reminder_deadline ON worker_schedules(nextDue);
      CREATE TABLE IF NOT EXISTS worker_schedule_policy(
      projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL,revision INTEGER NOT NULL);`);
  }).immediate();
  const event = db.prepare("INSERT INTO worker_job_events VALUES(?,?,?,?,?)");
  const byId = db.prepare(
    "SELECT * FROM worker_jobs WHERE projectId=? AND id=?",
  );
  const byRequest = db.prepare(
    "SELECT * FROM worker_jobs WHERE projectId=? AND requestId=?",
  );
  const read = (pid: number, key: string) =>
    byRequest.get(pid, key) as Row | undefined;

  const reminder = (job: number) =>
    db
      .prepare(
        "SELECT local,zone,repeat,firstDue,nextDue,lastDue FROM worker_schedules WHERE jobId=?",
      )
      .get(job) as Reminder | undefined;
  function policy(pid: number) {
    const saved = db
      .prepare(
        "SELECT enabled,revision FROM worker_schedule_policy WHERE projectId=?",
      )
      .get(pid) as { enabled: number; revision: number } | undefined;
    return {
      enabled: saved ? !!saved.enabled : true,
      revision: saved?.revision ?? 0,
    };
  }
  function hold(row: Row, when: Reminder | undefined, enabled: boolean) {
    if (row.paused) return "This job is paused.";
    if (when && !enabled) return "An owner suspended project reminders.";
    if (when && Date.now() < when.firstDue)
      return "Waiting for the scheduled time.";
    return "";
  }
  // Advance reminders and record each wake-up atomically. This path has no
  // access to a provider, credentials, preview tickets or execution methods.
  const tick = db.transaction((pid: number | null = null) => {
    const now = Date.now();
    const due = db
      .prepare(
        `SELECT j.id,j.revision,s.local,s.zone,s.repeat FROM worker_schedules s
    JOIN worker_jobs j ON j.id=s.jobId
    LEFT JOIN worker_schedule_policy p ON p.projectId=j.projectId
    WHERE s.nextDue<=? AND j.state='Queued' AND j.paused=0 AND COALESCE(p.enabled,1)=1
    AND (? IS NULL OR j.projectId=?)`,
      )
      .all(now, pid, pid) as (ReminderInput & {
      id: number;
      revision: number;
    })[];
    for (const row of due) {
      const { lastDue, nextDue } = advanceReminder(row, now);
      db.prepare(
        "UPDATE worker_schedules SET lastDue=?,nextDue=? WHERE jobId=?",
      ).run(lastDue, nextDue, row.id);
      db.prepare("UPDATE worker_jobs SET revision=revision+1 WHERE id=?").run(
        row.id,
      );
      event.run(row.id, row.revision + 1, "Reminder due", "Relay", now);
    }
  });
  function changePolicy(
    c: Context,
    pid: number,
    action: Extract<JobCommand, { op: "reminders" }>,
  ) {
    if (!isOwner(c.me))
      throw new Invalid("Only owners can change project reminders.", 403);
    const current = policy(pid);
    if (
      current.revision !== action.revision ||
      current.enabled === action.enabled
    )
      changed();
    db.prepare(
      `INSERT INTO worker_schedule_policy VALUES(?,?,?)
        ON CONFLICT(projectId) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision`,
    ).run(pid, +action.enabled, current.revision + 1);
    const label = action.enabled ? "Reminders enabled" : "Reminders suspended";
    for (const job of db
      .prepare(
        "SELECT * FROM worker_jobs WHERE projectId=? AND state='Queued' AND id IN (SELECT jobId FROM worker_schedules)",
      )
      .all(pid) as Row[]) {
      transition(c, pid, job, "Queued", null, "", label);
    }
    s.audit(
      c,
      label,
      String(pid),
      String(current.enabled),
      String(action.enabled),
      pid,
    );
    return policy(pid);
  }
  function retryable(row: Row) {
    return (
      ["Failed", "Cancelled", "Discarded", "Interrupted"].includes(row.state) ||
      (row.kind === "Fixture test" &&
        row.state === "Completed" &&
        ["Failed", "Invalid output"].includes(row.outcome))
    );
  }
  function canRetry(row: Row) {
    if (!retryable(row)) return false;
    if (row.kind === "Fixture test") return true;
    const input = JSON.parse(row.spec) as BriefInput;
    // Reviews and corrections share a draft's allowance with manual attempts.
    // Correction reports may change between attempts on the same draft.
    if (input.reviewTarget)
      return !db
        .prepare(
          "SELECT 1 FROM worker_briefs WHERE reviewSource=? GROUP BY reviewSource HAVING COUNT(*)>=3",
        )
        .get(input.reviewTarget.sourceId);
    if (input.correction)
      return !db
        .prepare(
          `SELECT 1 FROM fixture_tests t JOIN worker_briefs a ON a.correctionTest=t.id
        WHERE t.resultId=? AND a.attempt>=3 LIMIT 1`,
        )
        .get(input.correction.sourceId);
    const prior = row.attemptId ?? input.retryOf;
    if (!prior) return true;
    const attempt = db
      .prepare(
        `SELECT attempt,status FROM worker_briefs WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM worker_briefs WHERE retryOf=?)`,
      )
      .get(prior, prior) as { attempt: number; status: string } | undefined;
    return (
      !!attempt &&
      attempt.attempt < 3 &&
      ["Failed", "Cancelled", "Discarded"].includes(attempt.status)
    );
  }
  const child = (id: number) =>
    db.prepare("SELECT id FROM worker_jobs WHERE retryOf=?").pluck().get(id) as
      number | undefined;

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
    label: JobEvent = state,
  ) {
    const write = db
      .prepare(
        "UPDATE worker_jobs SET state=?,revision=revision+1,attemptId=?,outcome=? WHERE projectId=? AND id=? AND revision=? AND state=?",
      )
      .run(state, attemptId, outcome, pid, row.id, row.revision, row.state);
    if (!write.changes) changed();
    event.run(row.id, row.revision + 1, label, c.actor.name, Date.now());
    s.audit(
      c,
      "Worker job " + label.toLowerCase(),
      String(row.id),
      row.state,
      outcome || label,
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
    retryOf?: number,
  ) {
    const parent = retryOf
      ? (byId.get(pid, retryOf) as Row | undefined)
      : undefined;
    if (
      retryOf &&
      (!parent ||
        parent.requester !== c.actor.id ||
        !retryable(parent) ||
        child(retryOf))
    )
      changed();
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
          Number(
            !!parent?.needsText || ("criterion" in input && !!input.criterion),
          ),
          now,
        ).lastInsertRowid,
    );
    if (retryOf)
      db.prepare("UPDATE worker_jobs SET retryOf=? WHERE id=?").run(
        retryOf,
        jobId,
      );
    event.run(jobId, 1, retryOf ? "Retry queued" : "Queued", c.actor.name, now);
    s.audit(
      c,
      retryOf ? "Worker job retry queued" : "Worker job queued",
      String(jobId),
      retryOf ? "Job #" + retryOf : String(input.taskId),
      kind,
      pid,
    );
    return { id: jobId };
  }
  function duplicate(c: Context, pid: number, input: Input, retryOf?: number) {
    const row = read(pid, input.requestId);
    if (!row) return;
    if (
      row.requester !== c.actor.id ||
      row.receipt !== hash(input) ||
      (row.retryOf ?? undefined) !== retryOf
    )
      changed();
    return { id: row.id };
  }
  // Called again inside the same immediate transaction as the real attempt.
  function verify(
    c: Context,
    pid: number,
    key: string,
    job: Dispatch | undefined,
    anchor: string,
    previousAnchor?: string,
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
      !!hold(row, reminder(row.id), policy(pid).enabled) ||
      (row.anchor !== anchor && row.anchor !== previousAnchor)
    )
      changed();
  }
  function claim(
    c: Context,
    pid: number,
    key: string,
    attempt: number,
    suppliedText = false,
  ) {
    const row = read(pid, key);
    if (!row) return;
    if (row.state !== "Queued") changed();
    // A waiting job can gain instructions at preview. Retain only the
    // re-entry requirement for a linked retry, never the text itself.
    if (suppliedText && !row.needsText)
      db.prepare("UPDATE worker_jobs SET needsText=1 WHERE id=?").run(row.id);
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
    tick.immediate(pid);
    const settings = policy(pid);
    const assign = (["runAgents", "editTasks"] as const).every(
      (k) => inspect(c.org, c.me, k, String(pid)).allow,
    );
    const tasks = new Map(s.tasks(pid).map((t) => [t.id, t]));
    const dueSql = `state='Queued' AND paused=0 AND id IN (SELECT jobId FROM worker_schedules WHERE lastDue IS NOT NULL)`;
    const due = settings.enabled
      ? (db
          .prepare(
            `SELECT count(*) FROM worker_jobs WHERE projectId=? AND (? IS NULL OR taskId=?) AND ${dueSql}`,
          )
          .pluck()
          .get(pid, query.taskId ?? null, query.taskId ?? null) as number)
      : 0;
    const rows = db
      .prepare(
        `SELECT * FROM worker_jobs WHERE projectId=@pid AND (@task IS NULL OR taskId=@task)
    AND (@before IS NULL OR id<@before) ${query.due ? (settings.enabled ? "AND " + dueSql : "AND 0") : ""} ORDER BY id DESC LIMIT 31`,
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
      const queued = state === "Queued";
      const canRun =
        task?.state === "Active" &&
        mine &&
        assign &&
        (manage || kind === "Research brief" || kind === "Code draft");
      const when = queued ? reminder(id) : undefined;
      const blocked = queued
        ? hold(row, when, settings.enabled) ||
          blocker(pid, taskId, tasks).reason
        : "";
      const retryId = child(row.id);
      return {
        paused: !!row.paused,
        blocked,
        reminder: when,
        retryOf: row.retryOf ?? undefined,
        retryId,
        canRetry: canRun && !retryId && canRetry(row),
        canPause: queued && (manage || (mine && assign && row.paused !== 2)),
        canSchedule: queued && canRun && (settings.enabled || !!when),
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
        canPreview: queued && canRun && !blocked,
        canCancel:
          (state === "Queued" || state === "Running") &&
          (manage || (mine && assign)),
      };
    });
    const recovery = s.recovery();
    return {
      jobs,
      due,
      settings: { ...settings, owner: isOwner(c.me) },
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
    if (action.op === "reminders") return changePolicy(c, pid, action);
    const row = byId.get(pid, action.id) as Row | undefined;
    if (!row) changed();
    const control =
      manage &&
      (action.op === "cancel" ||
        action.op === "pause" ||
        action.op === "resume");
    if (row.requester !== c.actor.id && !control)
      throw new Invalid("Only the requester can run this job.", 403);
    if (!control) {
      check(c, "runAgents", pid);
      check(c, "editTasks", pid);
      if (
        action.op !== "cancel" &&
        row.kind !== "Research brief" &&
        row.kind !== "Code draft"
      )
        check(c, "manageAgents", pid);
    }
    if (action.op !== "confirm" && row.revision !== action.revision) changed();
    if (action.op === "pause" || action.op === "resume") {
      const pause = action.op === "pause";
      if (row.state !== "Queued" || !!row.paused === pause) changed();
      if (!pause && row.paused === 2 && !manage)
        throw new Invalid("An agent manager must resume this job.", 403);
      db.prepare("UPDATE worker_jobs SET paused=? WHERE id=?").run(
        pause ? (row.requester === c.actor.id ? 1 : 2) : 0,
        row.id,
      );
      transition(c, pid, row, "Queued", null, "", pause ? "Paused" : "Resumed");
      return { revision: row.revision + 1 };
    }
    if (action.op === "schedule") {
      if (row.state !== "Queued") changed();
      const input = action.reminder;
      if (input) {
        if (!policy(pid).enabled)
          throw new Invalid("Project reminders are suspended.", 409);
        const at = firstReminder(input, Date.now());
        db.prepare(
          "INSERT OR REPLACE INTO worker_schedules(jobId,local,zone,repeat,firstDue,nextDue,lastDue) VALUES(?,?,?,?,?,?,NULL)",
        ).run(row.id, input.local, input.zone, input.repeat, at, at);
      } else if (
        !db.prepare("DELETE FROM worker_schedules WHERE jobId=?").run(row.id)
          .changes
      )
        changed();
      transition(
        c,
        pid,
        row,
        "Queued",
        null,
        "",
        input ? "Scheduled" : "Reminder cleared",
      );
      return { revision: row.revision + 1, reminder: reminder(row.id) };
    }
    if (action.op === "cancel") {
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
    const spec = JSON.parse(row.spec);
    if (action.op === "retry") {
      if (!retryable(row)) changed();
      const existing = read(pid, action.requestId);
      if (
        existing &&
        (existing.retryOf !== row.id || existing.requester !== c.actor.id)
      )
        changed();
      if (!existing && child(row.id))
        throw new Invalid(
          "A linked retry already exists. Refresh the queue.",
          409,
        );
      spec.requestId = action.requestId;
      if (
        row.attemptId &&
        (row.kind === "Research brief" || row.kind === "Code draft")
      )
        spec.retryOf = row.attemptId;
    } else {
      if (action.op === "preview" && row.state !== "Queued") changed();
      if (row.state === "Queued") {
        if (row.revision !== action.revision) changed();
        const reason = hold(row, reminder(row.id), policy(pid).enabled);
        if (reason) throw new Invalid(reason, 409);
      }
    }
    const criterion = action.op === "retry" ? "" : action.criterion;
    if (row.kind === "Fixture test") {
      if (criterion) changed();
    } else {
      if (action.op !== "retry" && row.needsText && !criterion)
        throw new Invalid("Re-enter the request before previewing.", 400);
      spec.criterion = criterion;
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
  return {
    read,
    verify,
    claim,
    finish,
    list,
    resolve,
    duplicate,
    enqueue,
    tick: () => tick.immediate(),
  };
}
export type Jobs = ReturnType<typeof jobService>;
