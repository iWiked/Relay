import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Express, Request } from "express";
import { z } from "zod";
import { phases, type AISettings, type Run, type Step } from "../src/agents";
import type {
  ExchangeKind,
  ReviewAttempt,
  ReviewHistory,
  ReviewRequest,
  ReviewPreview,
} from "../src/reviews";
import { check, context, type Context } from "./directory";
import { Invalid } from "./identity";
import { selection, type recallService } from "./recall";
import type { ModelInput, ModelProvider, Draft, ContextPrompt } from "./ai";

const id = z.number().int().positive();
const fields = {
  kind: z.enum(["review", "delegation"]).optional(),
  recipientVersion: id.optional(),
  parentId: id,
  recipientId: z.string().min(1).max(64),
  mode: z.enum(["rules", "ollama"]),
  question: z.string().trim().max(400),
  notes: selection.optional(),
  requestId: z.uuid(),
};
const action = z
  .discriminatedUnion("op", [
    z.strictObject({ op: z.literal("preview"), ...fields }),
    z.strictObject({ op: z.literal("confirm"), ...fields, ticket: z.uuid() }),
  ])
  .refine(
    (input) =>
      input.kind === "delegation"
        ? !!input.recipientVersion && !!input.question
        : input.recipientVersion === undefined,
    "A delegated question requires a current direct report and a nonempty question.",
  );

type TaskContext = Omit<ModelInput, "question" | "review">;
type QuestionInput = TaskContext & { question: string };
type PlanInput = TaskContext & { review: { question: string; steps: Step[] } };

function guidance(input: QuestionInput) {
  // Up to eight skill templates fit in four pairs, plus the question.
  const summary = ["Guidance for “" + input.question + "”"];
  const checks = input.skills.map(
    (skill) =>
      skill.name + " · " + skill.title.replaceAll("{task}", "the task"),
  );
  for (let i = 0; i < checks.length; i += 2)
    summary.push(checks.slice(i, i + 2).join("\n"));
  return { steps: [], summary };
}

function structuralReview(steps: Step[]) {
  const missing = phases.filter(
    (phase) => !steps.some((step) => step.phase === phase),
  );
  const titles = steps.map((step) => step.title.trim().toLowerCase());
  const duplicates = titles.filter(
    (title, i) => titles.indexOf(title) !== i,
  ).length;
  return {
    steps: [],
    summary: [
      missing.length
        ? "Missing phases · " + missing.join(", ")
        : "All three phases are represented.",
      missing.includes("Verify")
        ? "Missing Verify step. Add a check against the acceptance criteria."
        : "Verify work is present. Check that it covers the acceptance criteria.",
      duplicates
        ? duplicates + " repeated step title(s). Check for overlapping work."
        : "No duplicate step titles.",
      "Local rules checked structure only. Review the question and any attached criteria yourself.",
    ],
  };
}

type Candidate = { id: string; route: string[]; version: number };
type Services = {
  authorize: (c: Context, pid: number) => void;
  load: (
    c: Context,
    pid: number,
    parentId: number,
  ) => {
    parent: Pick<Run, "route" | "taskId">;
    reviewers: Candidate[];
    delegates: Candidate[];
    answer: (id: number) => ReviewAttempt["answer"];
    prepare: (input: ReviewRequest) => {
      scope: string;
      payload: QuestionInput | PlanInput;
      save: (draft: Draft | ReturnType<typeof structuralReview>) => {
        id: number;
      };
    };
  };
  settings: (pid: number) => AISettings;
  refresh: (req: Request, space: number) => Promise<Context>;
  provider: ModelProvider;
  tickets: ReturnType<typeof recallService>;
  capacity: import("./capacity").Capacity;
  reserve: (c: Context, pid: number, ai: AISettings) => void;
  audit: (
    c: Context,
    event: string,
    target: string,
    previous: string,
    next: string,
    pid: number,
  ) => void;
};

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function changed(): never {
  throw new Invalid(
    "The proposal, recipient or context changed. Refresh Agents and preview again.",
    409,
  );
}

export function reviewRoutes(
  app: Express,
  db: Database.Database,
  path: string,
  s: Services,
) {
  // One logical exchange per (parent, recipient). Retries append immutable request snapshots.
  db.exec(`
 CREATE UNIQUE INDEX IF NOT EXISTS agent_run_scope ON agent_runs(projectId,id);
 CREATE TABLE IF NOT EXISTS agent_reviews(
 id INTEGER PRIMARY KEY AUTOINCREMENT,projectId INTEGER NOT NULL,parentId INTEGER NOT NULL,recipientId TEXT NOT NULL,
 actor TEXT NOT NULL,requestId TEXT NOT NULL,inputHash TEXT NOT NULL,snapshot TEXT NOT NULL,
 created INTEGER NOT NULL,completed INTEGER,status TEXT NOT NULL,reason TEXT,replyId INTEGER UNIQUE,
 UNIQUE(projectId,parentId,actor,requestId),
 FOREIGN KEY(projectId,parentId) REFERENCES agent_runs(projectId,id) ON DELETE CASCADE,
 FOREIGN KEY(projectId,replyId) REFERENCES agent_runs(projectId,id) ON DELETE CASCADE);
 CREATE UNIQUE INDEX IF NOT EXISTS review_answer ON agent_reviews(parentId,recipientId) WHERE status='Answered';
 CREATE UNIQUE INDEX IF NOT EXISTS review_running ON agent_reviews(parentId) WHERE status='Running';
 UPDATE agent_reviews SET status='Failed', reason='Server restarted. Preview again to retry.',completed=unixepoch()*1000 WHERE status='Running';
 `);
  const url = path + "/reviews";
  function authorize(c: Context, pid: number) {
    s.authorize(c, pid);
    check(c, "runAgents", pid);
  }
  function history(
    pid: number,
    parentId: number,
    targets: { reviewers: Candidate[]; delegates: Candidate[] },
  ): ReviewHistory {
    const rows = db
      .prepare(
        "SELECT id,recipientId,snapshot,created,completed,status,reason,replyId FROM agent_reviews WHERE projectId=? AND parentId=? ORDER BY id",
      )
      .all(pid, parentId) as (ReviewAttempt & { snapshot: string })[];
    const attempts: ReviewAttempt[] = rows.map(({ snapshot, ...row }) => ({
      ...row,
      kind: "review", // Existing 3.4.3 snapshots predate delegation.
      ...JSON.parse(snapshot),
    }));
    const used = new Set(attempts.map((a) => a.recipientId));
    const slots = 2 - used.size;
    const running = attempts.some((a) => a.status === "Running");
    function choices(candidates: Candidate[], kind: ExchangeKind) {
      if (running) return [];
      return candidates.flatMap((target) => {
        const prior = attempts.filter((a) => a.recipientId === target.id);
        if (!prior.length && !slots) return [];
        if (prior.some((a) => a.kind !== kind || a.status === "Answered"))
          return [];
        return [{ ...target, retry: prior.length > 0 }];
      });
    }
    return {
      parentId,
      slots,
      attempts,
      reviewers: choices(targets.reviewers, "review"),
      delegates: choices(targets.delegates, "delegation"),
    };
  }
  app.get(url + "/:parentId", (req, res) => {
    const c = context(res),
      pid = id.parse(Number(req.params.id)),
      parentId = id.parse(Number(req.params.parentId));
    authorize(c, pid);
    const source = s.load(c, pid, parentId);
    const detail = history(pid, parentId, source);
    // Resolve advisory text on demand, never copy it into another attempt or prompt.
    for (const attempt of detail.attempts) {
      if (attempt.kind === "delegation" && attempt.replyId)
        attempt.answer = source.answer(attempt.replyId);
    }
    res.json(detail);
  });

  app.post(url, async (req, res) => {
    const c = context(res),
      pid = id.parse(Number(req.params.id));
    authorize(c, pid);
    const input = action.parse(req.body);
    const { parentId, recipientId, mode, question, requestId } = input;
    const kind = input.kind ?? "review";
    const label = kind === "delegation" ? "Delegation" : "Review";
    const candidates = kind === "delegation" ? "delegates" : "reviewers";
    const inputHash = hash(input);
    const session = c.actor.session;
    const local = mode === "ollama";
    // A network retry can read its own receipt even after a human decision.
    function replay() {
      const row = db
        .prepare(
          "SELECT id,status,reason,replyId,inputHash FROM agent_reviews WHERE projectId=? AND parentId=? AND actor=? AND requestId=?",
        )
        .get(pid, parentId, c.actor.id, requestId) as
        | (Pick<ReviewAttempt, "id" | "status" | "reason" | "replyId"> & {
            inputHash: string;
          })
        | undefined;
      if (!row) return;
      if (input.op !== "confirm" || row.inputHash !== inputHash) changed();
      const { id, status, reason, replyId } = row;
      return { id, status, reason, replyId };
    }
    function build(actor: Context, running = false) {
      authorize(actor, pid);
      const source = s.load(actor, pid, parentId);
      const info = history(pid, parentId, source);
      const target = (running ? source[candidates] : info[candidates]).find(
        (r) => r.id === recipientId,
      );
      if (!target) changed();
      const ready = source.prepare(input);
      const ai = s.settings(pid);
      if (local && !ai.model) changed();
      const scope = hash([
        pid,
        actor.id,
        actor.actor.id,
        actor.actor.name,
        input.requestId,
        kind,
        recipientId,
        mode,
        ready.scope,
        ready.payload,
        input.notes,
        local && [ai.model, ai.revision],
      ]);
      return {
        ready,
        ai,
        target,
        scope,
        taskId: source.parent.taskId,
        source: source.parent.route,
        slots: info.slots,
        // A failed attempt also invalidates previews left open in other sessions.
        confirmation: hash([scope, info.attempts.map((a) => [a.id, a.status])]),
      };
    }
    async function refresh() {
      const fresh = await s.refresh(req, c.id);
      if (
        fresh.actor.id !== c.actor.id ||
        fresh.actor.session !== session ||
        fresh.id !== c.id
      )
        changed();
      authorize(fresh, pid);
      return fresh;
    }
    const previous = replay();
    if (previous) {
      res.json(previous);
      return;
    }
    const before = build(c);
    const prompt: ContextPrompt = local
      ? await s.provider.inspectContext(before.ai.model, before.ready.payload)
      : {
          model: "Local rules",
          digest: "rules",
          content: JSON.stringify(
            "review" in before.ready.payload
              ? {
                  review: before.ready.payload.review,
                  memory: before.ready.payload.memory,
                }
              : before.ready.payload,
            null,
            2,
          ),
        };
    const actor = local ? await refresh() : c;
    const result = db.transaction(() => {
      const existing = replay();
      if (existing) return { receipt: existing };
      const now = build(actor);
      if (before.confirmation !== now.confirmation) changed();
      if (input.op === "preview") {
        const preview: ReviewPreview = {
          ...s.tickets.preview(session, now.confirmation, prompt),
          source: now.source,
          version: now.target.version,
          route: now.target.route,
          remaining: now.slots,
          requester: actor.actor.name,
        };
        return { preview };
      }
      if (local) {
        s.capacity.checkIdle("model", pid, now.taskId);
        if (now.ai.used >= now.ai.dailyLimit)
          throw new Invalid("Daily model limit reached. Try local rules.", 429);
      }
      s.tickets.confirm(session, now.confirmation, prompt, input.ticket);
      const lease = local
        ? s.capacity.claim("model", pid, now.taskId)
        : undefined;
      if (local) s.reserve(actor, pid, now.ai);
      const snapshot = JSON.stringify({
        kind,
        route: now.target.route,
        version: now.target.version,
        requester: actor.actor.name,
        model: prompt.model,
        question,
        notes: input.notes ?? [],
      });
      const id = Number(
        db
          .prepare(
            "INSERT INTO agent_reviews(projectId,parentId,recipientId,actor,requestId,inputHash,snapshot,created,status) VALUES(?,?,?,?,?,?,?,?,'Running')",
          )
          .run(
            pid,
            parentId,
            recipientId,
            c.actor.id,
            requestId,
            inputHash,
            snapshot,
            Date.now(),
          ).lastInsertRowid,
      );
      s.audit(
        actor,
        label + " requested",
        String(id),
        String(parentId),
        "Running",
        pid,
      );
      return { id, lease };
    })();
    if (result.preview || result.receipt) {
      res.json(result.preview ?? result.receipt);
      return;
    }
    const lease = result.lease;
    const attemptId = result.id;
    if (!attemptId) changed();

    function finish(
      status: ReviewAttempt["status"],
      reason: string | null,
      replyId: number | null = null,
    ) {
      lease?.verify();
      const updated = db
        .prepare(
          "UPDATE agent_reviews SET status=?,reason=?,replyId=?,completed=? WHERE projectId=? AND id=? AND status='Running'",
        )
        .run(status, reason, replyId, Date.now(), pid, attemptId);
      if (!updated.changes) changed();
      s.audit(
        actor,
        label + " " + status.toLowerCase(),
        String(attemptId),
        "Running",
        status,
        pid,
      );
      lease?.release();
      return { id: attemptId, status, reason, replyId };
    }
    // All provider waits occur outside transactions. Losing access invalidates the response.
    function validate(fresh: Context) {
      lease?.verify();
      const next = build(fresh, true);
      if (next.scope !== before.scope) changed();
      return next.ready;
    }
    let validating = false;
    try {
      let draft: Draft | ReturnType<typeof structuralReview>;
      let fresh = actor;
      if (local) {
        const model = await s.provider.prepare(prompt.model);
        const verified = await s.provider.inspectContext(
          prompt.model,
          before.ready.payload,
        );
        validating = true;
        if (hash(verified) !== hash(prompt)) changed();
        const checked = validate(await refresh());
        validating = false;
        draft = await model.generate(checked.payload, prompt);
        validating = true;
        fresh = await refresh();
      } else {
        const payload = before.ready.payload;
        draft =
          "review" in payload
            ? structuralReview(payload.review.steps)
            : guidance(payload);
      }
      const receipt = db.transaction(() => {
        validating = true;
        const ready = validate(fresh);
        validating = false;
        const reply = ready.save(draft);
        return finish("Answered", null, reply.id);
      })();
      res.json(receipt);
    } catch (error) {
      const discarded = validating;
      const reason = discarded
        ? "Access or context changed. No reply was saved."
        : label + " failed. Preview again to retry.";
      const live = db
        .prepare(
          "SELECT 1 FROM agent_reviews WHERE projectId=? AND id=? AND status='Running'",
        )
        .get(pid, attemptId);
      if (live)
        db.transaction(() =>
          finish(discarded ? "Discarded" : "Failed", reason),
        )();
      if (discarded && error instanceof Invalid) throw error;
      throw new Invalid(reason, discarded ? 409 : 502);
    } finally {
      lease?.release();
    }
  });
}
