import { publicOutcome } from "./worker-messages";
import type { Request } from "express";
import { CapacityBusy, type Resource } from "./capacity";
import {
  waitRecorder,
  warnWait,
  recordingFailed,
  type Confirmation,
} from "./waits";
export { workerSlot } from "./capacity";
import {
  diagnosticCodes,
  stateDiagnostic,
  type Diagnostic,
} from "../src/diagnostics";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { z } from "zod";
import { jobStatus, type GraphJob } from "../src/jobs";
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
  z.strictObject({
    op: z.literal("parallel"),
    enabled: z.boolean(),
    revision: z.number().int().nonnegative(),
  }),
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
  group: z.enum(["queued", "running", "history"]).optional(),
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

export function restoreHandoff(input: BriefInput, activity: WorkerActivity) {
  const ref = input.handoff;
  if (!ref) return;
  const source = activity.history.find((r) => r.id === ref.sourceId);
  if (!source) changed();
  const text = excerptText(evidence(source), ref);
  if (!text) changed();
  ref.text = text;
}

export function jobService(
  db: Database.Database,
  s: WorkerServices,
  blocker: (
    pid: number,
    taskId: number,
    tasks: Map<number, Task>,
  ) => { reason: string; waiting?: boolean },
) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_jobs(
 id INTEGER PRIMARY KEY AUTOINCREMENT, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
 requester TEXT NOT NULL, "by" TEXT NOT NULL, requestId TEXT NOT NULL, receipt TEXT NOT NULL,
 kind TEXT NOT NULL,agent TEXT NOT NULL,spec TEXT NOT NULL,anchor TEXT NOT NULL,needsText INTEGER NOT NULL,
 created INTEGER NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
 attemptId INTEGER,outcome TEXT NOT NULL DEFAULT '',UNIQUE(projectId,requestId));
 CREATE INDEX IF NOT EXISTS jobs_run ON worker_jobs(projectId,runId,taskId,id);
 CREATE INDEX IF NOT EXISTS jobs_page ON worker_jobs(projectId,id);
 CREATE INDEX IF NOT EXISTS jobs_task_page ON worker_jobs(projectId,taskId,id);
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
    // Leave existing outcomes unclassified. Free-form legacy reasons may
    // contain private text and cannot identify failures reliably.
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('worker_jobs') WHERE name='diagnostic'",
        )
        .get()
    ) {
      const allowed = diagnosticCodes.map((code) => "'" + code + "'").join(",");
      db.exec(
        `ALTER TABLE worker_jobs ADD COLUMN diagnostic TEXT CHECK(diagnostic IN (${allowed}))`,
      );
    }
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

  const schedule = db.prepare(
    "SELECT local,zone,repeat,firstDue,nextDue,lastDue FROM worker_schedules WHERE jobId=?",
  );
  const reminder = (job: number) => schedule.get(job) as Reminder | undefined;

  // Scoped to one synchronous read or scheduler pass. A later dispatch must
  // always resolve the current task links and permissions again.
  function dependencies(pid: number, tasks: Map<number, Task>) {
    const cache = new Map<number, ReturnType<typeof blocker>>();
    return (taskId: number) => {
      let result = cache.get(taskId);
      if (!result) {
        result = blocker(pid, taskId, tasks);
        cache.set(taskId, result);
      }
      return result;
    };
  }
  type Snapshot = {
    tasks: Map<number, Task>;
    dependency: ReturnType<typeof dependencies>;
  };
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
  const waits = waitRecorder(db);
  const pending =
    "SELECT id,projectId,taskId,kind,paused FROM worker_jobs WHERE state='Queued'";
  const forJob = db.prepare(pending + " AND projectId=? AND id=?");
  const forProject = db.prepare(pending + " AND projectId=?");
  const forScheduler = db.prepare(pending + " ORDER BY projectId");
  // Sample only on scheduler and queue dispatch paths. Pauses and reminders
  // take precedence over dependencies. Never infer contention from a busy UI.
  function sample(
    pid: number | null,
    jobId: number | null = null,
    at = Date.now(),
    current?: Snapshot,
  ) {
    const transactional = db.inTransaction;
    try {
      const rows = (
        pid === null
          ? forScheduler.all()
          : jobId === null
            ? forProject.all(pid)
            : forJob.all(pid, jobId)
      ) as (Pick<Row, "id" | "taskId" | "kind" | "paused"> & {
        projectId: number;
      })[];
      let group: ReturnType<typeof snapshot> | undefined;
      function snapshot(project: number) {
        const tasks =
          current?.tasks ?? new Map(s.tasks(project).map((t) => [t.id, t]));
        return {
          project,
          dependency: current?.dependency ?? dependencies(project, tasks),
          enabled: policy(project).enabled,
          recovering: s.capacity.recovery(),
          ...s.capacity.availability(project, tasks),
        };
      }
      for (const row of rows) {
        if (group?.project !== row.projectId) group = snapshot(row.projectId);
        const when = reminder(row.id);
        const paused = row.paused || (when && !group.enabled);
        const future = when && when.firstDue > at;
        const reason = paused
          ? "paused"
          : future
            ? "scheduled"
            : group.dependency(row.taskId).waiting
              ? "blocked"
              : "ready";
        const resource = row.kind === "Fixture test" ? "vm" : "model";
        waits.observe(
          row.id,
          reason,
          !group.recovering && !group.wait(resource, row.taskId),
          at,
          reason === "scheduled" ? when?.firstDue : undefined,
        );
      }
    } catch (error) {
      recordingFailed(db, transactional, error);
      if (jobId !== null) waits.note(jobId, "gap", at);
    }
  }
  function preview(pid: number, job: Dispatch | undefined) {
    if (!job || job === "enqueue") return;
    const now = Date.now();
    sample(pid, job.id, now);
    waits.note(job.id, "preview", now);
  }

  // Ticket validation and reservation share one transaction. Busy errors
  // reach this catch only after the claim transaction has unwound.
  async function submit<T>(
    resource: Resource,
    pid: number,
    job: Exclude<Dispatch, "enqueue"> | undefined,
    req: Request,
    c: Context,
    key: string,
    run: (
      confirmed: (
        match: Confirmation,
        taskId: number,
      ) => { expires: number; lease: ReturnType<typeof s.capacity.claim> },
    ) => Promise<T>,
  ) {
    let match: Confirmation | undefined;
    let at = 0;
    let position: number | null | undefined;
    function confirmed(value: Confirmation, taskId: number) {
      if (job) {
        match = value;
        at = Date.now();
        try {
          position = waits.position(job.id);
        } catch (error) {
          recordingFailed(db, true, error);
        }
      }
      const lease = s.capacity.claim(resource, pid, taskId, job?.id);
      if (job)
        waits.note(job.id, "confirmed", at, Math.max(0, at - value.issued));
      return { expires: value.expires, lease };
    }
    try {
      return await s.capacity.submit(resource, pid, job?.id, () =>
        run(confirmed),
      );
    } catch (error) {
      if (
        job &&
        match &&
        position !== undefined &&
        error instanceof CapacityBusy
      ) {
        const previous = position;
        const token = match;
        try {
          const fresh = await s.refresh(req, c.id);
          db.transaction(() => {
            if (
              fresh.id !== c.id ||
              fresh.actor.id !== c.actor.id ||
              fresh.actor.session !== c.actor.session
            )
              return;
            s.access(fresh, pid);
            check(fresh, "runAgents", pid);
            check(fresh, "editTasks", pid);
            const row = read(pid, key);
            if (!row) return;
            if (row.kind !== "Research brief" && row.kind !== "Code draft")
              check(fresh, "manageAgents", pid);
            waits.rejected(job, pid, fresh.actor.id, key, token, at, previous);
          }).immediate();
        } catch {
          warnWait();
        }
      }
      throw error;
    }
  }

  function hold(
    row: Pick<Row, "paused">,
    when: Reminder | undefined,
    enabled: boolean,
  ) {
    if (row.paused) return "This job is paused.";
    if (when && !enabled) return "An owner suspended project reminders.";
    if (when && Date.now() < when.firstDue)
      return "Waiting for the scheduled time.";
    return "";
  }
  // Advance reminders and record each wake-up atomically. This path has no
  // access to a provider, credentials, preview tickets or execution methods.
  const tick = db.transaction(
    (pid: number | null = null, current?: Snapshot) => {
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
      sample(pid, null, now, current);
    },
  );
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
  function retryInput(row: Row) {
    const input = JSON.parse(row.spec) as Input;
    if (!("harness" in input)) {
      input.criterion = "";
      if (
        row.attemptId &&
        (row.kind === "Research brief" || row.kind === "Code draft")
      )
        input.retryOf = row.attemptId;
    }
    return input;
  }
  const retry = db
    .prepare("SELECT id FROM worker_jobs WHERE retryOf=?")
    .pluck();
  const child = (id: number) => retry.get(id) as number | undefined;

  // Startup is single-server. Existing worker services reconcile attempts and
  // the VM latch. Queued intentions survive, but execution is never replayed.
  db.transaction(() => {
    const restart = Date.now();
    for (const row of db
      .prepare("SELECT id FROM worker_jobs WHERE state='Queued'")
      .all() as { id: number }[])
      waits.note(row.id, "restart", restart);
    for (const row of db
      .prepare(
        "UPDATE worker_jobs SET state='Interrupted', diagnostic='interrupted', revision=revision+1 WHERE state IN ('Running','Stopping') RETURNING id,revision",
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
    diagnostic: Diagnostic | null = stateDiagnostic(state),
  ) {
    const write = db
      .prepare(
        "UPDATE worker_jobs SET state=?,revision=revision+1,attemptId=?,outcome=?,diagnostic=? WHERE projectId=? AND id=? AND revision=? AND state=?",
      )
      .run(
        state,
        attemptId,
        outcome,
        diagnostic,
        pid,
        row.id,
        row.revision,
        row.state,
      );
    if (!write.changes) changed();
    const now = Date.now();
    event.run(row.id, row.revision + 1, label, c.actor.name, now);
    if (row.state === "Queued") {
      if (state === "Queued") sample(pid, row.id, now);
      else if (state === "Running") waits.note(row.id, "reserved", now);
      else if (state === "Cancelled") waits.note(row.id, "cancelled", now);
    }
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
    if (
      parent &&
      (s.capacity.recovery() || s.capacity.draining(pid, parent.id))
    )
      throw new Invalid(
        "Wait for worker recovery or cancellation to finish before creating a retry.",
        409,
      );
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
    sample(pid, jobId, now);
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
    diagnostic: Diagnostic | null = stateDiagnostic(state),
  ) {
    const row = read(pid, key);
    if (!row) return;
    if (
      row.attemptId !== attempt ||
      !["Running", "Stopping"].includes(row.state)
    )
      changed();
    transition(c, pid, row, state, attempt, outcome, state, diagnostic);
  }

  function queueState(
    pid: number,
    enabled: boolean,
    tasks: Map<number, Task>,
    dependency = dependencies(pid, tasks),
  ) {
    const { capacity, wait } = s.capacity.availability(pid, tasks);
    const { recovery, recoveryResources } = s.capacity.recoveryState();
    function details(
      row: Pick<Row, "id" | "state" | "taskId" | "kind" | "paused">,
    ) {
      const queued = row.state === "Queued";
      const when = queued ? reminder(row.id) : undefined;
      let blocked = queued ? hold(row, when, enabled) : "";
      if (queued && !blocked) blocked = dependency(row.taskId).reason;
      return {
        paused: !!row.paused,
        blocked,
        reminder: when,
        waitReason: queued
          ? recovery ||
            wait(row.kind === "Fixture test" ? "vm" : "model", row.taskId)
          : "",
      };
    }
    return {
      capacity,
      recovery,
      recoveryResources,
      details,
      remindersEnabled: enabled,
    };
  }

  // Include every open job even when newer requests have filled the first queue page.
  // Keep one recent result per step. Full history remains in the task queue.
  function overlay(
    pid: number,
    runId: number,
    steps: { taskId: number }[],
    tasks: Map<number, Task>,
  ): GraphJob[] {
    const dependency = dependencies(pid, tasks);
    tick.immediate(pid, { tasks, dependency });
    const { details } = queueState(pid, policy(pid).enabled, tasks, dependency);
    const ids = new Set(steps.map((step) => step.taskId));
    const rows = db
      .prepare(
        `SELECT id,taskId,kind,state,attemptId,outcome,paused FROM worker_jobs
      WHERE projectId=@pid AND runId=@runId AND
      (state IN ('Queued','Running','Stopping') OR id IN (
        SELECT max(id) FROM worker_jobs WHERE projectId=@pid AND runId=@runId
        AND state NOT IN ('Queued','Running','Stopping') GROUP BY taskId))
      ORDER BY CASE WHEN state IN ('Running','Stopping') THEN 0 WHEN state='Queued' THEN 1 ELSE 2 END, id DESC`,
      )
      .all({ pid, runId }) as Pick<
      Row,
      "id" | "taskId" | "kind" | "state" | "attemptId" | "outcome" | "paused"
    >[];
    return rows
      .filter((row) => ids.has(row.taskId))
      .map((row) => {
        const { id, taskId, kind, state, attemptId, outcome } = row;
        const info = details(row);
        return {
          id,
          taskId,
          kind,
          state,
          attemptId,
          outcome: publicOutcome(outcome, kind === "Fixture test"),
          status: jobStatus({ state, ...info }),
          reason: info.blocked || info.waitReason,
        };
      });
  }

  const pageEvents = db.prepare(
    'SELECT jobId,state,"by",created FROM worker_job_events WHERE jobId IN (SELECT value FROM json_each(?)) ORDER BY jobId,revision',
  );
  function list(
    c: Context,
    pid: number,
    query: z.infer<typeof jobQuery>,
    eligible: (input: Input) => boolean,
  ): QueuePage {
    const manage = s.access(c, pid);
    const tasks = new Map(s.tasks(pid).map((t) => [t.id, t]));
    const dependency = dependencies(pid, tasks);
    tick.immediate(pid, { tasks, dependency });
    const settings = policy(pid);
    const assign = (["runAgents", "editTasks"] as const).every(
      (k) => inspect(c.org, c.me, k, String(pid)).allow,
    );
    const { capacity, recovery, details } = queueState(
      pid,
      settings.enabled,
      tasks,
      dependency,
    );
    const groupSql = query.group
      ? {
          queued: " AND state='Queued'",
          running: " AND state IN ('Running','Stopping')",
          history: " AND state NOT IN ('Queued','Running','Stopping')",
        }[query.group]
      : "";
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
        `SELECT j.*,
      EXISTS(SELECT 1 FROM worker_jobs c WHERE c.retryOf=j.id) AS hasChild,
      (SELECT r.id FROM worker_jobs r WHERE r.retryOf=j.id AND r.projectId=j.projectId AND r.runId=j.runId AND r.taskId=j.taskId) AS retryId,
      (SELECT p.id FROM worker_jobs p WHERE p.id=j.retryOf AND p.projectId=j.projectId AND p.runId=j.runId AND p.taskId=j.taskId) AS parentId
    FROM worker_jobs j WHERE projectId=@pid ${query.taskId ? "AND taskId=@task" : ""}
    ${query.before ? "AND id<@before" : ""} ${groupSql} ${query.due ? (settings.enabled ? "AND " + dueSql : "AND 0") : ""} ORDER BY id DESC LIMIT 31`,
      )
      .all({
        pid,
        task: query.taskId ?? null,
        before: query.before ?? null,
      }) as (Row & {
      retryId: number | null;
      parentId: number | null;
      hasChild: number;
    })[];
    const page = rows.slice(0, 30);
    const events = new Map<number, JobSummary["events"]>();
    for (const { jobId, ...event } of pageEvents.all(
      JSON.stringify(page.map((row) => row.id)),
    ) as (JobSummary["events"][number] & { jobId: number })[]) {
      const history = events.get(jobId);
      if (history) history.push(event);
      else events.set(jobId, [event]);
    }
    const jobs = page.map((row): JobSummary => {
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
      const info = details(row);
      const retryId = row.retryId ?? undefined;
      return {
        ...info,
        retryOf: row.parentId ?? undefined,
        retryId,
        canRetry:
          canRun &&
          // Even an out-of-scope child occupies the unique retry slot.
          !row.hasChild &&
          !recovery &&
          retryable(row) &&
          (row.state !== "Cancelled" || !s.capacity.draining(pid, row.id)) &&
          eligible(retryInput(row)),
        canPause: queued && (manage || (mine && assign && row.paused !== 2)),
        canSchedule: queued && canRun && (settings.enabled || !!info.reminder),
        id,
        taskId,
        runId,
        revision,
        kind,
        agent,
        by,
        state,
        outcome: publicOutcome(outcome, kind === "Fixture test"),
        created,
        attemptId,
        title: task ? task.key + " · " + task.title : "Unavailable subtask",
        needsText: !!row.needsText,
        events: events.get(id) ?? [],
        canPreview: queued && canRun && !info.blocked,
        canCancel:
          (state === "Queued" || state === "Running") &&
          (manage || (mine && assign)),
      };
    });
    return {
      jobs,
      due,
      settings: { ...settings, owner: isOwner(c.me) },
      capacity,
      busy: capacity.model || capacity.vm || !!recovery,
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
    if (action.op === "parallel") {
      if (!isOwner(c.me))
        throw new Invalid("Only owners can change parallel execution.", 403);
      s.capacity.setPolicy(pid, action.revision, action.enabled);
      const label = action.enabled
        ? "Parallel execution enabled"
        : "Parallel execution disabled";
      for (const job of db
        .prepare(
          "SELECT * FROM worker_jobs WHERE projectId=? AND state='Queued'",
        )
        .all(pid) as Row[]) {
        transition(c, pid, job, "Queued", null, "", label);
      }
      s.audit(
        c,
        label,
        String(pid),
        String(!action.enabled),
        String(action.enabled),
        pid,
      );
      return s.capacity.policy(pid);
    }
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
    const spec = action.op === "retry" ? retryInput(row) : JSON.parse(row.spec);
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
    } else {
      if (action.op === "preview" && row.state !== "Queued") changed();
      if (row.state === "Queued") {
        if (row.revision !== action.revision) changed();
        const reason = hold(row, reminder(row.id), policy(pid).enabled);
        if (reason) throw new Invalid(reason, 409);
        // Capture a reopened prerequisite before worker validation can
        // reject this dispatch. This transaction ends before validation.
        sample(pid, row.id);
      }
    }
    const criterion = action.op === "retry" ? "" : action.criterion;
    if (row.kind === "Fixture test") {
      if (criterion) changed();
    } else {
      if (action.op !== "retry" && row.needsText && !criterion)
        throw new Invalid("Re-enter the request before previewing.", 400);
      spec.criterion = criterion;
      if (spec.handoff) restoreHandoff(spec, load(row.taskId));
    }
    if (action.op === "confirm") {
      spec.op = spec.op.replace(/^preview/, "confirm");
      spec.ticket = action.ticket;
    }
    return spec as unknown;
  }
  return {
    preview,
    submit,
    read,
    verify,
    claim,
    finish,
    list,
    queueState: (pid: number, queued: boolean) =>
      queueState(
        pid,
        policy(pid).enabled,
        new Map(queued ? s.tasks(pid).map((t) => [t.id, t]) : []),
      ),
    overlay,
    resolve,
    duplicate,
    enqueue,
    tick: () => tick.immediate(),
  };
}
export type Jobs = ReturnType<typeof jobService>;
