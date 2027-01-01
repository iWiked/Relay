import { vmDiagnostic } from "../src/diagnostics";
import type { Jobs, Dispatch } from "./jobs";
import type { Request } from "express";
import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { harness, type TestReport, type Verdict } from "../src/fixture";
import type { WorkerActivity } from "../src/work";
import { csv } from "./draft";
import { check, type Context } from "./directory";
import { Invalid } from "./identity";
import type { WorkerServices } from "./work";
import type { Job, Outcome } from "./runner";

// Answers remain outside the guest. Never trust guest verdicts or console text.
const cases: {
  name: string;
  input: Job["inputs"][number];
  expected: string;
}[] = [
  {
    name: "Empty export",
    input: [["Name", "City"], []],
    expected: "Name,City",
  },
  {
    name: "Commas",
    input: [
      ["Name", "City"],
      [
        ["Lee, Jo", "Rome"],
        ["Jo", ""],
      ],
    ],
    expected: 'Name,City\r\n"Lee, Jo",Rome\r\nJo,',
  },
  {
    name: "Line breaks",
    input: [["Address"], [["a\nb"], ["b\rc"], ["c\r\nd"]]],
    expected: 'Address\r\n"a\nb"\r\n"b\rc"\r\n"c\r\nd"',
  },
  {
    name: "Doubled quotes",
    input: [['A"B'], [['"ok"']]],
    expected: '"A""B"\r\n"""ok"""',
  },
];
export function grade(raw: unknown) {
  const outputs = z
    .array(
      z
        .string()
        .max(768)
        .refine(
          (v) => Buffer.byteLength(v) <= 768 && !/[\ud800-\udfff]/u.test(v),
        ),
    )
    .length(cases.length)
    .parse(raw);
  if (Buffer.byteLength(JSON.stringify(outputs)) > 8192)
    throw Error("Oversized response");
  return cases.map(({ name, expected }, i) => ({
    name,
    passed: outputs[i] === expected,
  }));
}
const id = z.number().int().positive();
const fields = {
  taskId: id,
  id,
  revision: id,
  fixture: z.literal(csv.version),
  harness: z.literal(harness),
  requestId: z.uuid(),
};
export const operations = [
  z.strictObject({ op: z.literal("previewTest"), ...fields }),
  z.strictObject({ op: z.literal("confirmTest"), ...fields, ticket: z.uuid() }),
  z.strictObject({ op: z.literal("cancelTest"), taskId: id, id }),
] as const;
type Command = z.infer<(typeof operations)[number]>;
const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const stale = (): never => {
  throw new Invalid(
    "Draft or test settings changed. Refresh and preview again.",
    409,
  );
};
// Used for both retry visibility and the transactional reservation recheck.
export function testSource(
  data: WorkerActivity,
  input: { id: number; revision: number; fixture: string; harness: string },
  ignore?: number,
) {
  const item = data.history.find((h) => h.id === input.id);
  if (
    data.attempts.some(
      (a) => (a.correction || a.review) && a.status === "Running",
    ) ||
    !data.testing.canTest ||
    !data.testing.enabled ||
    data.testing.reason ||
    !data.testing.image ||
    input.harness !== harness ||
    !item?.draft ||
    item.decision ||
    item.stale ||
    item.revision !== input.revision ||
    item.draft.fixture.version !== input.fixture
  )
    return stale();
  const reports = item.tests?.filter((r) => r.id !== ignore) ?? [];
  if (reports.some((r) => ["Running", "Stopping"].includes(r.status)))
    return stale();
  return { item, reports, draft: item.draft };
}

type RecordRow = Omit<TestReport, "canCancel" | "cases"> & {
  requester: string;
  receipt: string;
  resultId: number;
  taskId: number;
  checks: string | null;
};
// Feedback comes only from Relay's graded report on this exact file and image.
export function verifiedReport(
  report: TestReport,
  body: string,
  image?: string,
) {
  if (
    !report.finished ||
    report.image !== image ||
    report.harness !== harness ||
    report.fixture !== csv.version ||
    report.digest !== hash(body)
  )
    return stale();
  if (report.status === "Invalid output")
    return { status: "Invalid output" as const };
  if (
    (report.status !== "Failed" && report.status !== "Passed") ||
    report.cases?.length !== cases.length ||
    (report.status === "Passed") !== report.cases.every((t) => t.passed)
  )
    return stale();
  const checks = cases.map(({ name }, i) => {
    const check = report.cases![i];
    if (check.name !== name || typeof check.passed !== "boolean")
      return stale();
    return { name, passed: check.passed };
  });
  return { status: report.status, cases: checks };
}
export function correctionFeedback(
  report: TestReport,
  body: string,
  image?: string,
) {
  const summary = verifiedReport(report, body, image);
  if (summary.status === "Passed") return stale();
  return { previousBody: body, status: summary.status, cases: summary.cases };
}

export function fixtureService(
  db: Database.Database,
  s: WorkerServices,
  activity: (c: Context, pid: number, taskId: number) => WorkerActivity,
  jobs: Jobs,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS fixture_tests(
 id INTEGER PRIMARY KEY AUTOINCREMENT,projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 resultId INTEGER NOT NULL REFERENCES worker_checklists(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, fixture TEXT NOT NULL,harness TEXT NOT NULL,digest TEXT NOT NULL,image TEXT NOT NULL,
 requester TEXT NOT NULL, requestId TEXT NOT NULL, receipt TEXT NOT NULL, "by" TEXT NOT NULL,created INTEGER NOT NULL,finished INTEGER,status TEXT NOT NULL,checks TEXT,
 UNIQUE(projectId,requestId));
 CREATE INDEX IF NOT EXISTS fixture_drafts ON fixture_tests(resultId);
 CREATE TABLE IF NOT EXISTS fixture_lock(id INTEGER PRIMARY KEY CHECK(id=1), reason TEXT NOT NULL, since INTEGER NOT NULL);
 `);
  const blocked =
    "Isolation or cleanup could not be verified. Tests are disabled until an operator rechecks the runner.";
  let disabled = false;
  const lock = () => {
    disabled = true;
    db.prepare("INSERT OR REPLACE INTO fixture_lock VALUES(1,?,?)").run(
      blocked,
      Date.now(),
    );
  };
  db.transaction(() => {
    // A deleted task may have cascaded its report while the guest was live.
    const stranded = db
      .prepare("DELETE FROM worker_slot WHERE resource='vm'")
      .run().changes;
    if (s.runner?.verifiedAt)
      db.prepare("DELETE FROM fixture_lock WHERE since<?").run(
        s.runner.verifiedAt,
      );
    if (
      db
        .prepare(
          "UPDATE fixture_tests SET status='Interrupted',finished=? WHERE status IN ('Running','Stopping')",
        )
        .run(Date.now()).changes ||
      stranded
    )
      lock();
  }).immediate();
  let active: { id: number; abort: AbortController } | undefined;
  function config() {
    const unsafe =
      disabled || db.prepare("SELECT reason FROM fixture_lock").get();
    return {
      image: s.runner?.image,
      reason: unsafe
        ? blocked
        : !s.runner
          ? "The operator has not enabled a verified offline VM."
          : undefined,
    };
  }
  function history(
    id: number,
    actor: string,
    manage: boolean,
    canAssign: boolean,
  ): TestReport[] {
    const rows = db
      .prepare(
        'SELECT id,revision,fixture,harness,digest,image,"by",requester,created,finished,status,checks FROM fixture_tests WHERE resultId=? ORDER BY id DESC',
      )
      .all(id) as RecordRow[];
    return rows.map(({ checks, requester, ...row }) => ({
      canCancel:
        row.status === "Running" &&
        (manage || (canAssign && actor === requester)),
      ...row,
      cases: checks ? JSON.parse(checks) : undefined,
    }));
  }
  const find = (pid: number, id: number) =>
    db
      .prepare("SELECT * FROM fixture_tests WHERE projectId=? AND id=?")
      .get(pid, id) as (RecordRow & { requestId: string }) | undefined;
  function rights(c: Context, pid: number) {
    s.access(c, pid);
    check(c, "manageAgents", pid);
    check(c, "runAgents", pid);
    check(c, "editTasks", pid);
  }
  function cancel(
    c: Context,
    pid: number,
    input: Extract<Command, { op: "cancelTest" }>,
  ) {
    const manage = s.access(c, pid);
    const row = find(pid, input.id);
    if (!manage) {
      if (row?.requester !== c.actor.id)
        throw new Invalid(
          "Only the requester or an agent manager can cancel a test.",
          403,
        );
      check(c, "runAgents", pid);
      check(c, "editTasks", pid);
    }
    if (
      !row ||
      row.taskId !== input.taskId ||
      row.status !== "Running" ||
      active?.id !== input.id
    )
      return stale();
    db.transaction(() => {
      if (
        !db
          .prepare(
            "UPDATE fixture_tests SET status='Stopping' WHERE id=? AND status='Running'",
          )
          .run(input.id).changes
      )
        return stale();
      jobs.finish(c, pid, row.requestId, row.id, "Stopping");
      s.audit(
        c,
        "Fixture test cancelled",
        String(input.id),
        "Running",
        "Stopping",
        pid,
      );
    }).immediate();
    active.abort.abort();
    return { id: input.id, status: "Stopping" };
  }
  async function run(
    req: Request,
    c: Context,
    pid: number,
    input: Command,
    dispatch?: Dispatch,
    retryOf?: number,
  ) {
    if (input.op === "cancelTest") return cancel(c, pid, input);
    rights(c, pid);
    const spec = input;
    const { taskId, requestId } = spec;
    const session = c.actor.session,
      receipt = hash(dispatch ? [session, input, dispatch] : [session, input]);
    if (dispatch === "enqueue") {
      const queued = jobs.duplicate(c, pid, input, retryOf);
      if (queued) return queued;
    }
    const runner = s.runner;
    function replay() {
      const prior = db
        .prepare(
          "SELECT * FROM fixture_tests WHERE projectId=? AND requestId=?",
        )
        .get(pid, requestId) as RecordRow | undefined;
      if (prior) {
        if (prior.receipt !== receipt || input.op !== "confirmTest")
          return stale();
        return { id: prior.id, status: prior.status };
      }
      if (
        db
          .prepare(
            "SELECT 1 FROM worker_checklists WHERE projectId=? AND requestId=? UNION ALL SELECT 1 FROM worker_briefs WHERE projectId=? AND requestId=?",
          )
          .get(pid, requestId, pid, requestId)
      )
        return stale();
      return undefined;
    }
    const previous = replay();
    if (previous) return previous;
    if (!runner || config().reason)
      throw new Invalid(config().reason ?? blocked, 409);
    const image = runner.image;
    function resolve(actor: Context, ignore?: number) {
      if (
        actor.id !== c.id ||
        actor.actor.id !== c.actor.id ||
        actor.actor.session !== session
      )
        return stale();
      rights(actor, pid);
      const data = activity(actor, pid, taskId);
      if (data.testing.image !== image) return stale();
      const { item, reports, draft } = testSource(data, spec, ignore);
      const body = draft.body,
        digest = hash(body);
      const anchor = hash([
        "test",
        pid,
        taskId,
        requestId,
        item.id,
        item.revision,
        item.inputs,
        draft.fixture,
        image,
        harness,
        reports[0]?.id,
        cases,
      ]);
      if (!ignore && dispatch !== "enqueue")
        jobs.verify(actor, pid, requestId, dispatch, anchor);
      const scope = dispatch ? hash([anchor, dispatch]) : anchor;
      return {
        anchor,
        runId: item.inputs.planId,
        agent: item.agent,
        scope,
        digest,
        body,
        prompt: { content: body, digest, model: harness },
      };
    }
    if (dispatch === "enqueue")
      return db
        .transaction(() => {
          const next = resolve(c);
          return jobs.enqueue(
            c,
            pid,
            input,
            next.runId,
            next.agent,
            next.anchor,
            retryOf,
          );
        })
        .immediate();
    const before = resolve(c);
    const { scope, body, digest, prompt } = before;
    if (input.op === "previewTest") {
      const { ticket } = s.tickets.preview(session, scope, prompt);
      return { ticket, body, digest, image, names: cases.map((t) => t.name) };
    }
    const reserved = await s.capacity.submit(
      "vm",
      pid,
      dispatch?.id,
      async () => {
        const fresh = dispatch ? await s.refresh(req, c.id) : c;
        rights(fresh, pid);
        if (
          fresh.actor.id !== c.actor.id ||
          fresh.actor.session !== session ||
          fresh.id !== c.id
        )
          return stale();
        return db
          .transaction(() => {
            const existing = replay();
            if (existing) return { existing };
            if (!dispatch) s.capacity.checkIdle("vm", pid, taskId);
            if (resolve(fresh).scope !== scope) return stale();
            const expires = s.tickets.confirm(
              session,
              scope,
              prompt,
              input.ticket,
            );
            const lease = s.capacity.claim("vm", pid, taskId, dispatch?.id);
            const id = Number(
              db
                .prepare(
                  `INSERT INTO fixture_tests(projectId,taskId,resultId,revision,fixture,harness,digest,image,requester,requestId,receipt,"by",created,status)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'Running')`,
                )
                .run(
                  pid,
                  taskId,
                  input.id,
                  input.revision,
                  input.fixture,
                  harness,
                  digest,
                  image,
                  c.actor.id,
                  requestId,
                  receipt,
                  c.actor.name,
                  Date.now(),
                ).lastInsertRowid,
            );
            jobs.claim(fresh, pid, requestId, id);
            s.audit(
              c,
              "Fixture test requested",
              String(id),
              String(input.id),
              "Running",
              pid,
            );
            return { id, expires, lease };
          })
          .immediate();
      },
    );
    if (reserved.existing) return reserved.existing;
    const { id, expires, lease } = reserved;
    const abort = new AbortController();
    active = { id, abort };

    let released = false,
      invalid = false,
      expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let kill: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(() => {
      expired = true;
      abort.abort();
    }, 84000);
    const current = (actor: Context) => {
      lease.verify();
      const now = resolve(actor, id);
      if (
        now.scope !== scope ||
        now.digest !== digest ||
        find(pid, id)?.status !== "Running" ||
        abort.signal.aborted
      )
        return stale();
    };
    const release = async () => {
      try {
        const actor = await s.refresh(req, c.id);
        current(actor);
        if (released || Date.now() >= expires) return stale();
        released = true;
        timer = setTimeout(() => {
          expired = true;
          abort.abort();
        }, 30000);
        return {
          job: randomUUID(),
          body,
          inputs: cases.map((t) => structuredClone(t.input)),
        };
      } catch (e) {
        invalid = true;
        throw e;
      }
    };
    try {
      let outcome: Outcome;
      try {
        // A missing teardown receipt disables the runner even if its promise never settles.
        const watchdog = new Promise<Outcome>((resolve) => {
          kill = setTimeout(() => {
            abort.abort();
            resolve({ error: "Cleanup unconfirmed" });
          }, 89500);
        });
        outcome = await Promise.race([
          runner.run(abort.signal, release),
          watchdog,
        ]);
      } catch {
        outcome = { error: "Cleanup unconfirmed" };
      }
      clearTimeout(timer);
      // Keep isolation shutdown independent of any report, audit or session failure.
      if (!released && "outputs" in outcome)
        outcome = { error: "Isolation unavailable" };
      const unsafe =
        "error" in outcome &&
        ["Cleanup unconfirmed", "Isolation unavailable"].includes(
          outcome.error,
        );
      if (unsafe) lock();
      const actor = await s.refresh(req, c.id).catch(() => undefined);
      return db
        .transaction(() => {
          lease.verify();
          const row = find(pid, id);
          if (!row || !["Running", "Stopping"].includes(row.status))
            return { id, status: "Discarded" };
          let status: Verdict = "Discarded";
          let checks;
          if (unsafe && "error" in outcome) status = outcome.error;
          else if (row.status === "Stopping") status = "Cancelled";
          else if (expired) status = "Timeout";
          else if (actor && !invalid) {
            try {
              current(actor);
            } catch {
              invalid = true;
            }
            if (!invalid) {
              if ("error" in outcome) status = outcome.error;
              else {
                try {
                  const results = grade(outcome.outputs);
                  checks = JSON.stringify(results);
                  status = results.every((r) => r.passed) ? "Passed" : "Failed";
                } catch {
                  status = "Invalid output";
                }
              }
            }
          }
          db.prepare(
            "UPDATE fixture_tests SET status=?,finished=?,checks=? WHERE id=? AND status IN ('Running','Stopping')",
          ).run(status, Date.now(), checks ?? null, id);
          const state =
            status === "Cancelled" || status === "Discarded"
              ? status
              : status === "Passed" ||
                  status === "Failed" ||
                  status === "Invalid output"
                ? "Completed"
                : "Failed";
          jobs.finish(
            c,
            pid,
            requestId,
            id,
            state,
            status,
            vmDiagnostic(status),
          );
          s.audit(
            c,
            "Fixture test finished",
            String(id),
            row.status,
            status,
            pid,
          );
          lease.release();
          return { id, status };
        })
        .immediate();
    } catch (error) {
      // An unsettled reservation also requires reconciliation at startup.
      if (!disabled) lock();
      throw error;
    } finally {
      clearTimeout(kill);
      clearTimeout(deadline);
      clearTimeout(timer);
      active = undefined;
      lease.release();
    }
  }
  return { run, history, config, occupied: () => !!active };
}
