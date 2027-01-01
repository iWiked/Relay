import type { ModelFailure } from "../src/diagnostics";
import type { Jobs, Dispatch } from "./jobs";
import { replacement } from "./draft";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Request } from "express";
import type { BriefAttempt, BriefInput, Checklist } from "../src/work";
import type { WorkerServices } from "./work";
import {
  UncertainModelCall,
  InvalidModelResponse,
  draftAdvice,
  briefText,
  type ModelInput,
} from "./ai";
import { check, type Context } from "./directory";
import { Invalid } from "./identity";

type Source = {
  snapshot: string;
  queueSnapshot: string;
  base: Checklist;
  payload: ModelInput;
  priorFiles: ReadonlySet<string>;
  latest?: number;
  modelAttempt?: number;
};
type Command = BriefInput &
  (
    | { op: "previewBrief" }
    | { op: "previewDraft" }
    | { op: "previewReview" }
    | { op: "confirmReview" | "confirmBrief" | "confirmDraft"; ticket: string }
  );
type State = BriefAttempt["status"];
type Row = Omit<BriefAttempt, "canCancel" | "canRetry" | "notes"> & {
  notes: string;
  reviewSource: number | null;
  reviewData: string | null;
  adviceFrom: number | null;
  correctionTest: number | null;
  correctionSource?: number;
  correctionRevision?: number;
  actor: string;
  receipt: string;
  snapshot: string;
  taskId: number;
};
function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function stale(): never {
  throw new Invalid(
    "Worker inputs changed or expired. Refresh worker activity and preview again.",
    409,
  );
}

function failureReason(code: ModelFailure | undefined, input: BriefInput) {
  switch (code) {
    case undefined:
      return "Access or context changed, or the preview expired. No result saved.";
    case "model_timeout":
      return "Ollama timed out. No result saved. Check the worker slot before retrying.";
    case "model_connection_lost":
      return "Lost the Ollama connection. No result saved. Check the worker slot before retrying.";
    case "model_unavailable":
      return "The model request failed. Check Ollama and the selected model.";
    case "model_repeated_correction":
      return "Ollama repeated an earlier file in this correction chain. The draft is unchanged. Check the failed cases and revise the guidance.";
    case "model_invalid_response":
      if (input.reviewTarget)
        return "Ollama did not return a valid draft review. Check the model and preview again.";
      if (input.correction)
        return "Ollama did not return a valid replacement. Check the file format and size before trying again.";
      if (input.fixtureVersion)
        return "Ollama did not return a valid CSV file. Request one replacement under 6 KiB.";
      return "Ollama did not return a valid brief. Check the model or shorten the request.";
  }
}

export function briefService(
  db: Database.Database,
  s: WorkerServices,
  source: (
    c: Context,
    pid: number,
    input: BriefInput,
    running?: number,
    enqueue?: boolean,
  ) => Source,
  reserveHandoff: (
    c: Context,
    pid: number,
    input: BriefInput,
    agent: string,
  ) => void,
  jobs: Jobs,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS worker_briefs(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
 requestId TEXT NOT NULL, receipt TEXT NOT NULL, actor TEXT NOT NULL, "by" TEXT NOT NULL,
 agentId TEXT NOT NULL, agent TEXT NOT NULL, model TEXT NOT NULL, snapshot TEXT NOT NULL,
 notes TEXT NOT NULL, created INTEGER NOT NULL, finished INTEGER, status TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',
 retryOf INTEGER UNIQUE REFERENCES worker_briefs(id) ON DELETE CASCADE,
 attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 3),
 resultId INTEGER UNIQUE REFERENCES worker_checklists(id) ON DELETE CASCADE,
 UNIQUE(projectId,requestId));
 CREATE INDEX IF NOT EXISTS worker_brief_task ON worker_briefs(projectId,taskId,id);
 UPDATE worker_briefs SET status='Failed',reason='Relay restarted before the worker completed.',finished=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE status='Running';
 `);
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('worker_briefs') WHERE name='fixtureVersion'",
      )
      .get()
  )
    db.exec("ALTER TABLE worker_briefs ADD COLUMN fixtureVersion TEXT");
  db.transaction(() => {
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('worker_briefs') WHERE name='reviewSource'",
        )
        .get()
    )
      db.exec(`
        ALTER TABLE worker_briefs ADD COLUMN reviewSource INTEGER REFERENCES worker_checklists(id) ON DELETE CASCADE;
        ALTER TABLE worker_briefs ADD COLUMN reviewData TEXT;
        ALTER TABLE worker_briefs ADD COLUMN adviceFrom INTEGER REFERENCES worker_briefs(id) ON DELETE SET NULL;
        CREATE INDEX worker_reviews ON worker_briefs(reviewSource);
        CREATE INDEX worker_suggestions ON worker_briefs(adviceFrom);
      `);
  }).immediate();
  let activeAttempt: number | undefined;
  const used = (pid: number, key: string) =>
    db
      .prepare("SELECT * FROM worker_briefs WHERE projectId=? AND requestId=?")
      .get(pid, key) as Row | undefined;
  const lookup = (pid: number, id: number) =>
    db
      .prepare("SELECT * FROM worker_briefs WHERE projectId=? AND id=?")
      .get(pid, id) as Row | undefined;
  function history(
    c: Context,
    pid: number,
    taskId: number,
    canAssign: boolean,
    reviewCurrent: (agentId: string, snapshot: string) => boolean,
    eligible: (
      agentId: string,
      snapshot: string,
      fixtureVersion?: string,
    ) => boolean,
  ): BriefAttempt[] {
    const rows = db
      .prepare(
        `SELECT a.*,t.resultId AS correctionSource,t.revision AS correctionRevision FROM worker_briefs a LEFT JOIN fixture_tests t ON t.id=a.correctionTest WHERE a.projectId=? AND a.taskId=? ORDER BY a.id DESC`,
      )
      .all(pid, taskId) as Row[];
    const retried = new Set(rows.map((r) => r.retryOf));
    const canStart = rows[0]?.status !== "Running" && !s.capacity.recovery();
    const manage = s.access(c, pid);
    return rows.map((r) => ({
      id: r.id,
      fixtureVersion: r.fixtureVersion ?? undefined,
      handoffSource: r.handoffSource ?? undefined,
      review: r.reviewData
        ? {
            ...JSON.parse(r.reviewData),
            stale: !reviewCurrent(r.agentId, r.snapshot),
          }
        : undefined,
      correction: r.correctionTest
        ? {
            sourceId: r.correctionSource!,
            revision: r.correctionRevision!,
            testId: r.correctionTest,
            reviewId: r.adviceFrom ?? undefined,
          }
        : undefined,
      requestId: r.actor === c.actor.id ? r.requestId : undefined,
      by: r.by,
      agentId: r.agentId,
      agent: r.agent,
      model: r.model,
      created: r.created,
      finished: r.finished,
      attempt: r.attempt,
      status: r.status,
      reason: r.reason,
      retryOf: r.retryOf,
      resultId: r.resultId,
      notes: JSON.parse(r.notes),
      canCancel:
        r.status === "Running" &&
        (manage || (canAssign && r.actor === c.actor.id)),
      canRetry:
        canStart &&
        r.id !== activeAttempt &&
        !r.reviewSource &&
        !r.correctionTest &&
        canAssign &&
        eligible(r.agentId, r.snapshot, r.fixtureVersion) &&
        r.attempt < 3 &&
        !retried.has(r.id) &&
        ["Failed", "Discarded", "Cancelled"].includes(r.status),
    }));
  }
  function finish(
    c: Context,
    pid: number,
    id: number,
    status: State,
    reason: string,
    resultId: number | null = null,
    diagnostic?: ModelFailure,
  ) {
    const write = db
      .prepare(
        "UPDATE worker_briefs SET status=?,reason=?,finished=?,resultId=? WHERE projectId=? AND id=? AND status='Running'",
      )
      .run(status, reason, Date.now(), resultId, pid, id);
    if (!write.changes) stale();
    const row = lookup(pid, id);
    if (row)
      jobs.finish(c, pid, row.requestId!, id, status, reason, diagnostic);
    s.audit(
      c,
      (row?.reviewSource
        ? "Worker draft review "
        : row?.correctionTest
          ? "Worker correction "
          : row?.fixtureVersion
            ? "Worker code draft "
            : "Worker brief ") + status.toLowerCase(),
      String(id),
      "Running",
      status,
      pid,
    );
  }
  function cancel(c: Context, pid: number, taskId: number, id: number) {
    const row = lookup(pid, id);
    if (!row || row.taskId !== taskId || row.status !== "Running") stale();
    if (!s.access(c, pid)) {
      if (row.actor !== c.actor.id)
        throw new Invalid(
          "Only the requester or an agent manager can cancel this request.",
          403,
        );
      check(c, "runAgents", pid);
      check(c, "editTasks", pid);
    }
    finish(c, pid, id, "Cancelled", "Cancelled by a person. No result saved.");
    // Drain any in-flight Ollama call under the shared lock. Disconnecting
    // the HTTP client would not confirm that generation had stopped.
    return { id, status: "Cancelled" };
  }
  async function run(
    req: Request,
    c: Context,
    pid: number,
    input: Command,
    dispatch?: Dispatch,
    retryOf?: number,
  ) {
    const session = c.actor.session;
    const receipt = hash(
      dispatch ? [session, input, dispatch] : [session, input],
    );
    function authorize(fresh: Context) {
      if (
        fresh.id !== c.id ||
        fresh.actor.id !== c.actor.id ||
        fresh.actor.session !== session
      )
        stale();
      s.access(fresh, pid);
      if (input.correction || input.reviewTarget)
        check(fresh, "manageAgents", pid);
      check(fresh, "runAgents", pid);
      check(fresh, "editTasks", pid);
    }
    function replay() {
      const prior = used(pid, input.requestId);
      if (!prior) return;
      if (
        (input.op !== "confirmBrief" &&
          input.op !== "confirmDraft" &&
          input.op !== "confirmReview") ||
        prior.receipt !== receipt
      )
        stale();
      return { id: prior.id, status: prior.status, resultId: prior.resultId };
    }
    function build(actor: Context, running?: number) {
      authorize(actor);
      const data = source(actor, pid, input, running, dispatch === "enqueue");
      const ai = s.settings(pid);
      const attempt = input.retryOf ? lookup(pid, input.retryOf) : undefined;
      if (
        input.retryOf &&
        (!attempt ||
          attempt.correctionTest ||
          attempt.reviewSource ||
          (attempt.fixtureVersion ?? undefined) !== input.fixtureVersion ||
          (attempt.handoffSource ?? undefined) !== input.handoff?.sourceId ||
          attempt.taskId !== input.taskId ||
          attempt.agentId !== input.agentId ||
          attempt.snapshot !== data.snapshot ||
          attempt.attempt >= 3 ||
          !["Failed", "Cancelled", "Discarded"].includes(attempt.status) ||
          db
            .prepare("SELECT 1 FROM worker_briefs WHERE retryOf=? AND id<>?")
            .get(input.retryOf, running ?? 0))
      )
        stale();
      if (
        !running &&
        attempt &&
        (attempt.id === activeAttempt || s.capacity.recovery())
      )
        throw new Invalid(
          "Wait for worker recovery or cancellation to finish before retrying this attempt.",
          409,
        );
      const last = db
        .prepare(
          "SELECT id,status FROM worker_briefs WHERE projectId=? AND taskId=? AND id<>? ORDER BY id DESC LIMIT 1",
        )
        .get(pid, input.taskId, running ?? 0) as
        { id: number; status: State } | undefined;
      if (
        last?.status === "Running" ||
        db
          .prepare(
            "SELECT 1 FROM worker_checklists WHERE projectId=? AND requestId=? UNION ALL SELECT 1 FROM fixture_tests WHERE projectId=? AND requestId=?",
          )
          .get(pid, input.requestId, pid, input.requestId)
      )
        stale();
      const pin = (snapshot: string) =>
        hash([
          snapshot,
          data.modelAttempt,
          data.latest,
          data.base.noteSourceRevisions,
          last,
          ai.revision,
          ai.model,
        ]);
      const anchor = pin(data.queueSnapshot);
      if (!running && dispatch !== "enqueue")
        jobs.verify(
          actor,
          pid,
          input.requestId,
          dispatch,
          anchor,
          pin(data.snapshot),
        );
      const scope = hash([
        dispatch,
        input.reviewTarget
          ? "review"
          : input.fixtureVersion
            ? "draft"
            : "brief",
        pid,
        actor.id,
        actor.actor.id,
        input.requestId,
        data.snapshot,
        input.handoff,
        input.correction,
        input.reviewTarget,
        data.modelAttempt,
        data.latest,
        data.base.noteSourceRevisions,
        last,
        input.notes,
        input.includeDescription,
        input.retryOf,
        ai.revision,
        ai.model,
        data.payload,
      ]);
      return {
        ...data,
        anchor,
        scope,
        ai,
        attempt: data.modelAttempt ?? (attempt?.attempt ?? 0) + 1,
      };
    }
    authorize(c);
    if (dispatch === "enqueue")
      return db
        .transaction(() => {
          const queued = jobs.duplicate(c, pid, input, retryOf);
          if (queued) return queued;
          if (used(pid, input.requestId)) stale();
          const next = build(c);
          return jobs.enqueue(
            c,
            pid,
            input,
            next.base.inputs.planId,
            next.base.agent,
            next.anchor,
            retryOf,
          );
        })
        .immediate();
    const duplicate = replay();
    if (duplicate) return duplicate;
    const before = build(c);
    const prompt = await s.provider.inspectContext(
      before.ai.model,
      before.payload,
    );
    const queued = input.op.startsWith("confirm") ? dispatch?.id : undefined;
    const reserved = await jobs.submit(
      "model",
      pid,
      queued ? dispatch : undefined,
      req,
      c,
      input.requestId,
      async (confirmed) => {
        const fresh = await s.refresh(req, c.id);
        authorize(fresh);
        return db
          .transaction(() => {
            const existing = replay();
            if (existing) return { existing };
            const next = build(fresh);
            if (next.scope !== before.scope) stale();
            const remaining = next.ai.dailyLimit - next.ai.used;
            if (remaining <= 0)
              throw new Invalid(
                "The project's daily Ollama allowance is used up.",
                429,
              );
            if (
              input.op === "previewReview" ||
              input.op === "previewBrief" ||
              input.op === "previewDraft"
            ) {
              const { ticket } = s.tickets.preview(session, next.scope, prompt);
              jobs.preview(pid, dispatch);
              return {
                preview: {
                  ticket,
                  fixture: next.payload.exercise?.fixture,
                  remaining,
                  content: prompt.content,
                  model: prompt.model,
                  attempt: next.attempt,
                  route: next.base.route,
                },
              };
            }
            if (!dispatch) s.capacity.checkIdle("model", pid, input.taskId);
            const { expires, lease } = confirmed(
              s.tickets.confirm(session, next.scope, prompt, input.ticket),
              input.taskId,
            );
            reserveHandoff(fresh, pid, input, next.base.agent);
            s.reserve(fresh, pid, next.ai);
            const id = Number(
              db
                .prepare(
                  `INSERT INTO worker_briefs(projectId,taskId,runId,requestId,receipt,actor,"by",agentId,agent,model,snapshot,notes,created,status,retryOf,attempt,handoffSource,fixtureVersion,correctionTest,reviewSource,reviewData,adviceFrom)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'Running',?,?,?,?,?,?,?,?)`,
                )
                .run(
                  pid,
                  input.taskId,
                  next.base.inputs.planId,
                  input.requestId,
                  receipt,
                  c.actor.id,
                  c.actor.name,
                  input.agentId,
                  next.base.agent,
                  next.ai.model,
                  next.snapshot,
                  JSON.stringify(input.notes ?? []),
                  Date.now(),
                  input.retryOf ?? null,
                  next.attempt,
                  input.handoff?.sourceId ?? null,
                  input.fixtureVersion ?? null,
                  input.correction?.testId ?? null,
                  input.reviewTarget?.sourceId ?? null,
                  input.reviewTarget
                    ? JSON.stringify({
                        ...input.reviewTarget,
                        version: input.version,
                        route: next.base.route,
                      })
                    : null,
                  input.correction?.reviewId ?? null,
                ).lastInsertRowid,
            );
            jobs.claim(fresh, pid, input.requestId, id, !!input.criterion);
            s.audit(
              fresh,
              input.reviewTarget
                ? "Worker draft review requested"
                : input.correction
                  ? "Worker correction requested"
                  : input.fixtureVersion
                    ? "Worker code draft requested"
                    : "Worker brief requested",
              String(id),
              input.reviewTarget
                ? "Draft #" +
                    input.reviewTarget.sourceId +
                    " · " +
                    (input.reviewTarget.testId
                      ? "Test #" + input.reviewTarget.testId
                      : "Untested")
                : input.correction
                  ? "Draft #" +
                    input.correction.sourceId +
                    " · Test #" +
                    input.correction.testId +
                    (input.correction.reviewId
                      ? " · Review #" + input.correction.reviewId
                      : "")
                  : String(input.taskId),
              input.agentId,
              pid,
            );
            return { id, expires, lease };
          })
          .immediate();
      },
    );
    if (reserved.existing) return reserved.existing;
    if (reserved.preview) return reserved.preview;
    const id = reserved.id!;
    activeAttempt = id;
    const lease = reserved.lease!;
    function validate(actor: Context) {
      lease.verify();
      if (lookup(pid, id)?.status !== "Running") stale();
      const now = build(actor, id);
      if (now.scope !== before.scope) stale();
      return now;
    }
    let validating = false;
    let failure: ModelFailure = "model_unavailable";
    try {
      const model = await s.provider.prepare(prompt.model);
      validating = true;
      if (lookup(pid, id)?.status !== "Running") stale();
      const verified = await s.provider.inspectContext(
        prompt.model,
        before.payload,
      );
      if (hash(verified) !== hash(prompt)) stale();
      const ready = validate(await s.refresh(req, c.id));
      if (reserved.expires === undefined || reserved.expires <= Date.now())
        stale();
      validating = false;
      const draft = await model.generate(ready.payload, prompt);
      failure = "model_invalid_response";
      const fixture = ready.payload.exercise?.fixture;
      if (
        !!input.reviewTarget !== (draft.inspection !== undefined) ||
        (input.reviewTarget && draft.brief !== undefined) ||
        (fixture ? draft.brief !== undefined : draft.file !== undefined) ||
        draft.steps.length ||
        draft.summary.length ||
        draft.usage.provider !== "Ollama" ||
        draft.usage.model !== prompt.model
      )
        throw new Error("Invalid worker response");
      if (input.reviewTarget) {
        const advice = draftAdvice.parse(draft.inspection);
        const data = JSON.stringify({
          ...input.reviewTarget,
          version: input.version,
          route: ready.base.route,
          advice,
          usage: draft.usage,
        });
        if (Buffer.byteLength(data) > 8192)
          throw Error("Draft review too large");
        validating = true;
        const final = await s.refresh(req, c.id);
        return db
          .transaction(() => {
            validate(final);
            db.prepare("UPDATE worker_briefs SET reviewData=? WHERE id=?").run(
              data,
              id,
            );
            finish(final, pid, id, "Completed", "");
            lease.release();
            return { id, status: "Completed", resultId: null };
          })
          .immediate();
      }
      const meta = {
        usage: draft.usage,
        settingsRevision: ready.ai.revision,
        attemptId: id,
      };
      const body = fixture ? replacement(draft.file) : undefined;
      if (input.correction && body && ready.priorFiles.has(body.trim())) {
        failure = "model_repeated_correction";
        throw Error("Repeated correction");
      }
      const result = JSON.stringify({
        ...ready.base,
        ...(fixture
          ? {
              draft: {
                ...meta,
                fixture,
                body,
                correction: input.correction
                  ? { ...input.correction, attempt: ready.attempt }
                  : undefined,
              },
            }
          : { brief: { ...meta, text: briefText.parse(draft.brief) } }),
      });
      if (Buffer.byteLength(result) > 8192)
        throw new Error("Worker result too large");
      validating = true;
      const final = await s.refresh(req, c.id);
      return db
        .transaction(() => {
          const current = validate(final);
          const resultId = Number(
            db
              .prepare(
                `INSERT INTO worker_checklists(projectId,taskId,runId,requestId,receipt,snapshot,requester,created,result,handoffSource,correctionTest)
 VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
              )
              .run(
                pid,
                input.taskId,
                current.base.inputs.planId,
                input.requestId,
                receipt,
                current.snapshot,
                c.actor.name,
                Date.now(),
                result,
                input.handoff?.sourceId ?? null,
                input.correction?.testId ?? null,
              ).lastInsertRowid,
          );
          finish(final, pid, id, "Completed", "", resultId);
          lease.release();
          return { id, status: "Completed", resultId };
        })
        .immediate();
    } catch (error) {
      const live = lookup(pid, id);
      if (live?.status === "Cancelled") return { id, status: "Cancelled" };
      if (error instanceof UncertainModelCall)
        failure =
          error.status === 504 ? "model_timeout" : "model_connection_lost";
      else if (error instanceof InvalidModelResponse)
        failure = "model_invalid_response";
      const code = validating ? undefined : failure;
      const reason = failureReason(code, input);
      if (live?.status === "Running")
        db.transaction(() => {
          lease.verify();
          finish(
            c,
            pid,
            id,
            validating ? "Discarded" : "Failed",
            reason,
            null,
            code,
          );
          lease.release();
        }).immediate();
      throw new Invalid(reason, validating ? 409 : 502);
    } finally {
      activeAttempt = undefined;
      lease.release();
    }
  }
  return {
    history,
    cancel,
    used,
    run,
    occupied: () => activeAttempt !== undefined,
  };
}
