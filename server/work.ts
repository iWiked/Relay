import { records as activityRecords } from "./activity-records";
import { activityRoutes } from "./activity";
import {
  jobService,
  jobCommand,
  jobQuery,
  restoreHandoff,
  type Dispatch,
} from "./jobs";
import { rowCheck } from "../src/fixture";
import { loopCommands, loopService } from "./loop";
import { inspectDraft, suggestion } from "./code-review";
import {
  correctionFeedback,
  fixtureService,
  operations,
  testSource,
} from "./fixture";
import { csv, changes } from "./draft";
import { handoffService, handoff } from "./handoff";
import type { WorkerTrace } from "../src/work";
import { briefService } from "./brief";
import { selection } from "./recall";
import { modelInput, type ModelProvider } from "./ai";
import type { AISettings } from "../src/agents";
import type { Request } from "express";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { z } from "zod";
import { isOwner, inspect, type Org } from "../src/access";
import { effective, type Agent, type Library, type Run } from "../src/agents";
import type { Project, Task } from "../src/model";
import type {
  BriefInput,
  WorkerActivity,
  Checklist,
  ChecklistInput,
  ChecklistItem,
  WorkerPolicy,
  WorkerRecord,
} from "../src/work";
import { check, context, type Context } from "./directory";
import { Invalid } from "./identity";
import { unchecked } from "./planner";
import type { recallService } from "./recall";

const id = z.number().int().positive();
const correction = z.strictObject({
  sourceId: id,
  revision: id,
  testId: id,
  reviewId: id.optional(),
});
const assignment = {
  handoff: handoff.optional(),
  notes: selection.optional(),
  taskId: id,
  revision: id,
  agentId: z.string().min(1).max(64),
  version: id,
  criterion: z.string().trim().max(400),
  includeDescription: z.boolean(),
  requestId: z.uuid(),
};
const reviewFields = {
  taskId: id,
  revision: id,
  agentId: assignment.agentId,
  version: id,
  requestId: z.uuid(),
  includeDescription: z.literal(false),
  criterion: assignment.criterion,
  reviewTarget: z.strictObject({
    sourceId: id,
    revision: id,
    testId: id.nullable(),
  }),
};
const commands = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("previewReview"), ...reviewFields }),
  z.strictObject({
    op: z.literal("confirmReview"),
    ...reviewFields,
    ticket: z.uuid(),
  }),
  ...operations,
  ...loopCommands,
  z.strictObject({
    op: z.literal("policy"),
    revision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    briefs: z.boolean().optional(),
    drafts: z.boolean().optional(),
    tests: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("previewBrief"),
    ...assignment,
    retryOf: id.optional(),
  }),
  z.strictObject({
    op: z.literal("confirmBrief"),
    ...assignment,
    retryOf: id.optional(),
    ticket: z.uuid(),
  }),
  z.strictObject({
    op: z.literal("previewDraft"),
    correction: correction.optional(),
    ...assignment,
    fixtureVersion: z.literal(csv.version),
    retryOf: id.optional(),
  }),
  z.strictObject({
    op: z.literal("confirmDraft"),
    correction: correction.optional(),
    ...assignment,
    fixtureVersion: z.literal(csv.version),
    retryOf: id.optional(),
    ticket: z.uuid(),
  }),
  z.strictObject({ op: z.literal("cancel"), taskId: id, id }),
  z.strictObject({ op: z.literal("preview"), ...assignment }),
  z.strictObject({ op: z.literal("confirm"), ...assignment, ticket: z.uuid() }),
  z.strictObject({
    op: z.literal("decide"),
    taskId: id,
    id,
    revision: id,
    accepted: z.boolean(),
    reason: z.string().trim().max(400).default(""),
  }),
]);
export type WorkerServices = {
  runner?: import("./runner").Runner;
  settings: (pid: number) => AISettings;
  provider: ModelProvider;
  refresh: (req: Request, space: number) => Promise<Context>;
  reserve: (c: Context, pid: number, ai: AISettings) => void;
  capacity: import("./capacity").Capacity;
  access: (c: Context, pid: number) => boolean;
  library: (space: number, pid: number) => Library;
  route: (lib: Library, a: Agent, org: Org, t: Task) => Agent[];
  project: (pid: number) => Project;
  tasks: (pid: number) => Task[];
  audit: (
    c: Context,
    event: string,
    target: string,
    prior: string,
    next: string,
    pid: number,
  ) => void;
  tickets: ReturnType<typeof recallService>;
};
type Stored = {
  id: number;
  created: number;
  revision: number;
  requester: string;
  snapshot: string;
  result: string;
  decision: string | null;
};
function changed(): never {
  throw new Invalid("Worker activity changed. Refresh and preview again.", 409);
}
function digest(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
function checklist(
  task: Task,
  lib: Library,
  agent: Agent,
  input: ChecklistInput,
  notes: string[],
  excerpt?: string,
) {
  const items = new Map<string, ChecklistItem>();
  function add(value: string, source: string, exact = false) {
    const key = value.trim();
    const item = items.get(key) ?? { text: key, sources: [] as string[] };
    if (exact) item.text = value;
    if (!item.sources.includes(source)) item.sources.push(source);
    items.set(key, item);
  }
  const lines = input.includeDescription ? unchecked(task.description) : [];
  if (lines.length) for (const line of lines) add(line, "Task description");
  else add(task.title, "Task title");
  if (input.criterion) add(input.criterion, "Requested criterion");
  for (const key of agent.skills) {
    const skill = lib.skills.find((s) => s.id === key);
    if (!skill) changed();
    if (skill.phase === "Verify")
      add(skill.description, "Verify skill · " + skill.name);
  }
  notes.forEach((text, i) => add(text, "Note #" + input.notes![i].id));
  if (excerpt) add(excerpt, "Handoff #" + input.handoff!.sourceId, true);
  if (items.size > 20)
    throw new Invalid(
      "A checklist can have up to 20 checks. Narrow the task or exclude its description.",
    );
  return [...items.values()];
}

export function workerRoutes(
  app: Express,
  db: Database.Database,
  path: string,
  s: WorkerServices,
) {
  // Task row IDs can be reused after deletion. Bind each approved step once,
  // including pre-upgrade approvals, and let foreign keys retire the binding.
  db.transaction(() => {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='worker_steps'",
        )
        .get()
    ) {
      db.exec(`
 CREATE TABLE worker_steps(
   runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
   step INTEGER NOT NULL, taskId INTEGER UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
   PRIMARY KEY(runId,step));
 INSERT OR IGNORE INTO worker_steps(runId,step,taskId)
 SELECT r.id,idx.key,t.id FROM agent_runs r JOIN json_each(COALESCE(json_extract(r.decision,'$.targets'),json_extract(r.decision,'$.created'))) idx
 JOIN tasks t ON t.id=idx.value AND t.projectId=r.projectId
 WHERE r.state='Approved' AND idx.value IN (SELECT value FROM json_each(r.decision,'$.created'))
 ORDER BY r.id DESC;
 `);
    }
  })();
  db.exec(`
 CREATE TABLE IF NOT EXISTS worker_policy(
   projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
   revision INTEGER NOT NULL, enabled INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS worker_checklists(
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
   runId INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
   requestId TEXT NOT NULL, receipt TEXT NOT NULL, snapshot TEXT NOT NULL,
   requester TEXT NOT NULL, created INTEGER NOT NULL, result TEXT NOT NULL,
   revision INTEGER NOT NULL DEFAULT 1, decision TEXT,
   UNIQUE(projectId,requestId));
 CREATE INDEX IF NOT EXISTS worker_task ON worker_checklists(projectId,taskId,id);
 `);
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('worker_policy') WHERE name='briefs'",
      )
      .get()
  )
    db.exec(
      "ALTER TABLE worker_policy ADD COLUMN briefs INTEGER NOT NULL DEFAULT 0",
    );
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('worker_policy') WHERE name='drafts'",
      )
      .get()
  )
    db.exec(
      "ALTER TABLE worker_policy ADD COLUMN drafts INTEGER NOT NULL DEFAULT 0",
    );
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('worker_policy') WHERE name='tests'",
      )
      .get()
  )
    db.exec(
      "ALTER TABLE worker_policy ADD COLUMN tests INTEGER NOT NULL DEFAULT 0",
    );
  const guides = loopService(db);
  function policy(pid: number): WorkerPolicy {
    const row = db
      .prepare(
        "SELECT enabled,briefs,drafts,tests,revision FROM worker_policy WHERE projectId=?",
      )
      .get(pid) as
      | {
          enabled: number;
          briefs: number;
          drafts: number;
          tests: number;
          revision: number;
        }
      | undefined;
    return {
      enabled: !!row?.enabled,
      ...(row?.tests ? { tests: true } : {}),
      ...(row?.drafts
        ? { runner: { enabled: !!row.tests, ...fixtures.config() } }
        : {}),
      revision: row?.revision ?? 0,
      ...(row?.drafts ? { drafts: true } : {}),
      ...(row?.briefs ? { briefs: true } : {}),
    };
  }
  // Recover the original approval even outside the library's recent runs.
  function origin(pid: number, taskId: number) {
    const row = db
      .prepare(
        `SELECT r.id,r.taskId,r.body,r.decision,w.step
 FROM worker_steps w JOIN agent_runs r ON r.id=w.runId
 WHERE r.projectId=? AND r.state='Approved' AND w.taskId=?`,
      )
      .get(pid, taskId) as
      | {
          id: number;
          taskId: number;
          body: string;
          decision: string;
          step: number;
        }
      | undefined;
    if (!row) return;
    const step = (JSON.parse(row.body) as Run).steps[row.step];
    const targets = JSON.parse(row.decision).targets as
      (number | null)[] | undefined;
    const siblings = new Map(
      db
        .prepare("SELECT step,taskId FROM worker_steps WHERE runId=?")
        .raw()
        .all(row.id) as [number, number | null][],
    );
    return {
      runId: row.id,
      parentId: row.taskId,
      step: row.step,
      title: step.title,
      needs: step.needs.map((i) =>
        siblings.has(i) ? siblings.get(i) : targets?.[i],
      ),
    };
  }
  function taskBlocker(pid: number, taskId: number, tasks: Map<number, Task>) {
    const task = tasks.get(taskId);
    const source = origin(pid, taskId);
    const parent = source && tasks.get(source.parentId);
    if (
      !task ||
      task.state !== "Active" ||
      !source ||
      parent?.state !== "Active" ||
      parent.id !== task.parentId
    )
      return { reason: "Choose a subtask still linked to its approved plan." };
    if (task.stage === "Done" || parent.stage === "Done")
      return { reason: "The subtask and its parent must be unfinished." };
    if (source.needs.some((d) => !d || !task.dependencies.includes(d)))
      return {
        reason: "Restore the prerequisite links from the approved plan.",
      };
    const blockers = task.dependencies
      .map((id) => tasks.get(id))
      .filter((d) => d?.state !== "Active" || d.stage !== "Done");
    if (blockers.length)
      return {
        waiting: true,
        reason:
          "Complete or restore prerequisites first · " +
          blockers.map((d) => d?.key ?? "missing task").join(", "),
      };
    return { reason: "" };
  }
  function projectSnapshot(c: Context, pid: number) {
    return {
      lib: s.library(c.id, pid),
      project: s.project(pid),
      config: policy(pid),
      tasks: new Map(s.tasks(pid).map((t) => [t.id, t])),
      ai: s.settings(pid),
    };
  }
  function load(
    c: Context,
    pid: number,
    taskId: number,
    snapshot = projectSnapshot(c, pid),
  ) {
    const { lib, project, config, tasks, ai } = snapshot;
    const task = tasks.get(taskId);
    const source = origin(pid, taskId);
    const parent = source && tasks.get(source.parentId);
    if (
      !task ||
      task.state !== "Active" ||
      (source && parent?.state !== "Active")
    )
      throw new Invalid("Worker activity unavailable.", 404);
    const deps = task.dependencies.map((d) => tasks.get(d));
    const gate = taskBlocker(pid, taskId, tasks);
    const blocker =
      gate.reason ||
      (!config.enabled
        ? "A workspace owner can enable checklist workers in Agents."
        : "");
    const choices = lib.agents.map((agent) => {
      const chain = s.route(lib, agent, c.org, task);
      const routeError = !chain.length
        ? "Outside the task team"
        : effective(agent, lib) < 2
          ? "Requires level 2"
          : "";
      const reason = agent.checklist
        ? routeError
        : "Checklist permission required";
      const briefReason = !config.briefs
        ? "Ollama briefs are disabled"
        : !agent.brief
          ? "Brief permission required"
          : !ai.model
            ? "Choose a local model in AI settings"
            : routeError;
      const draftReason = !config.drafts
        ? "Code drafts are disabled"
        : !agent.codeDraft
          ? "Code draft permission required"
          : !ai.model
            ? "Choose a local model in AI settings"
            : routeError;
      const reviewReason = !config.drafts
        ? "Code drafts are disabled"
        : !agent.codeReview || !agent.skills.includes("verify")
          ? "Draft review permission and Review skill required"
          : !ai.model
            ? "Choose a local model in AI settings"
            : routeError;
      const inputs: Checklist["inputs"] = {
        planId: source?.runId ?? 0,
        step: source?.step ?? 0,
        policy: config.revision,
        project: project.revision,
        workspaceLimit: lib.workspace.revision,
        projectLimit: lib.project.revision,
        agents: chain.map((a) => ({
          id: a.id,
          name: a.name,
          version: a.version,
        })),
        task: { id: task.id, revision: task.revision },
        parent: parent ? { id: parent.id, revision: parent.revision } : null,
        dependencies: deps.flatMap((d) =>
          d ? [{ id: d.id, revision: d.revision }] : [],
        ),
      };
      return {
        agent,
        chain,
        snapshot: digest(inputs),
        inputs,
        reason,
        briefReason,
        reviewReason,
        draftReason,
      };
    });
    const rows = db
      .prepare(
        "SELECT id,created,revision,requester,snapshot,result,decision FROM worker_checklists WHERE projectId=? AND taskId=? ORDER BY id DESC",
      )
      .all(pid, taskId) as Stored[];
    const manage = inspect(c.org, c.me, "manageAgents", String(pid)).allow;
    const canAssign = (["runAgents", "editTasks"] as const).every(
      (key) => inspect(c.org, c.me, key, String(pid)).allow,
    );
    const history = rows.map((row): WorkerRecord => {
      const result: Checklist = JSON.parse(row.result);
      const match = choices.find((x) => x.agent.id === result.agentId);
      const currentNotes =
        result.notes &&
        s.tickets.resolveWithSources(pid, result.agentId, result.notes);
      return {
        ...result,
        ...(result.draft
          ? {
              changes: result.draft.correction
                ? undefined
                : changes(result.draft.fixture.starter, result.draft.body),
              tests: fixtures.history(row.id, c.actor.id, manage, canAssign),
            }
          : {}),
        id: row.id,
        created: row.created,
        revision: row.revision,
        by: row.requester,
        stale:
          blocker ||
          (result.draft &&
          (result.draft.fixture.version !== csv.version ||
            result.draft.settingsRevision !== ai.revision)
            ? "Exercise or model settings changed."
            : "") ||
          (result.draft
            ? match?.draftReason
            : result.brief
              ? match?.briefReason
              : match?.reason) ||
          (result.brief && result.brief.settingsRevision !== ai.revision
            ? "Model settings changed."
            : "") ||
          (result.notes &&
          (!currentNotes ||
            currentNotes.revisions.some(
              (rev, i) => rev !== result.noteSourceRevisions?.[i],
            ))
            ? "A selected note or its source changed."
            : "") ||
          (match?.snapshot !== row.snapshot
            ? "The task, worker route or policy changed."
            : ""),
        decision: row.decision ? JSON.parse(row.decision) : null,
      };
    });
    handoffs.attach(pid, taskId, history);
    const attempts = briefs.history(
      c,
      pid,
      taskId,
      canAssign,
      (agentId, snapshot) =>
        choices.some(
          (choice) =>
            choice.agent.id === agentId &&
            !choice.reviewReason &&
            choice.snapshot === snapshot,
        ),
      (agentId, snapshot, fixtureVersion) =>
        !blocker &&
        choices.some(
          (choice) =>
            choice.agent.id === agentId &&
            (fixtureVersion
              ? fixtureVersion === csv.version && !choice.draftReason
              : !choice.briefReason) &&
            choice.snapshot === snapshot,
        ),
    );
    const reviews = new Map(
      attempts.filter((a) => a.review).map((a) => [a.id, a.review!]),
    );
    // Check the whole lineage before marking older pending results historical.
    // A changed note or revoked research handoff also invalidates its corrections.
    const records = new Map(history.map((row) => [row.id, row]));
    for (const row of history.slice().reverse()) {
      const ref = row.draft?.correction;
      if (!ref || !row.draft) continue;
      const parent = records.get(ref.sourceId);
      if (
        !parent?.draft ||
        parent.stale ||
        parent.decision ||
        parent.revision !== ref.revision ||
        parent.tests?.[0]?.id !== ref.testId ||
        (ref.reviewId && !(reviews.get(ref.reviewId)?.stale === false))
      )
        row.stale = "The original draft or its inputs changed.";
      if (parent?.draft)
        row.changes = changes(parent.draft.body, row.draft.body);
    }
    for (const review of reviews.values()) {
      const source = records.get(review.sourceId);
      if (
        !source ||
        source.stale ||
        source.revision !== review.revision ||
        (source.tests?.[0]?.id ?? null) !== review.testId
      )
        review.stale = true;
    }
    for (const row of history.slice(1)) {
      if (!row.decision && !row.stale)
        row.stale = "A later worker result superseded this one.";
    }
    const activity: WorkerActivity = {
      enabled: config.enabled,
      canAssign,
      testing: {
        enabled: !!config.tests,
        ...fixtures.config(),
        canTest: canAssign && manage,
      },
      taskId,
      revision: task.revision,
      title: task.title,
      blocker,
      canWait: !!gate.waiting && !!config.enabled,
      source:
        source && parent
          ? {
              runId: source.runId,
              step: source.step,
              title: source.title,
              parentKey: parent.key,
            }
          : null,
      briefs: !!config.briefs,
      fixture: config.drafts ? csv : undefined,
      model: ai.model,
      attempts,
      workers: choices.map(
        ({ agent, reason, briefReason, draftReason, reviewReason }) => ({
          reviewReason,
          draftReason,
          briefReason,
          id: agent.id,
          name: agent.name,
          version: agent.version,
          reason,
        }),
      ),
      history,
    };
    for (const row of history) {
      if (row.draft)
        row.correctionAttempts = row.draft.correction?.attempt ?? 0;
    }
    for (const attempt of activity.attempts) {
      if (attempt.correction) {
        const prior = records.get(attempt.correction.sourceId);
        if (prior)
          prior.correctionAttempts = Math.max(
            prior.correctionAttempts ?? 0,
            attempt.attempt,
          );
      }
      if (attempt.handoffSource && attempt.canRetry) {
        const source = history.find((h) => h.id === attempt.handoffSource);
        attempt.canRetry =
          !!source?.outgoing && !source.stale && !source.outgoing.resultId;
      }
    }
    const guide = guides(
      pid,
      activity,
      ai.revision,
      new Map(choices.map((x) => [x.agent.id, x.snapshot])),
    );
    return { activity, choices, task, lib, project, guide };
  }
  function briefSource(
    c: Context,
    pid: number,
    input: BriefInput,
    running?: number,
    enqueue = false,
    loaded?: ReturnType<typeof load>,
  ) {
    s.access(c, pid);
    check(c, "runAgents", pid);
    check(c, "editTasks", pid);
    const { task, activity, choices, lib, project } =
      loaded ?? load(c, pid, input.taskId);
    const independent =
      !input.handoff &&
      !input.retryOf &&
      !input.reviewTarget &&
      !input.correction;
    if (activity.blocker && !(enqueue && independent && activity.canWait))
      throw new Invalid(activity.blocker, 409);
    const choice = choices.find((x) => x.agent.id === input.agentId);
    if (
      !choice ||
      (input.reviewTarget
        ? choice.reviewReason
        : input.fixtureVersion
          ? choice.draftReason
          : choice.briefReason) ||
      choice.agent.version !== input.version ||
      task.revision !== input.revision ||
      !activity.source
    )
      changed();
    const pending = activity.history.find((h) => !h.stale && !h.decision);
    const ref = input.correction;
    const priorFiles = new Set<string>();
    let feedback: ReturnType<typeof correctionFeedback> | undefined;
    let modelAttempt: number | undefined;
    const review = input.reviewTarget
      ? inspectDraft(activity, pending, input, running)
      : undefined;
    if (review) modelAttempt = review.attempt;
    else if (ref) {
      const test = pending?.tests?.[0];
      if (
        !input.fixtureVersion ||
        input.handoff ||
        input.notes ||
        input.includeDescription ||
        input.retryOf ||
        !activity.testing.canTest ||
        !activity.testing.enabled ||
        activity.testing.reason ||
        !pending?.draft ||
        pending.id !== ref.sourceId ||
        pending.revision !== ref.revision ||
        pending.agentId !== input.agentId ||
        !test ||
        test.id !== ref.testId ||
        test.revision !== ref.revision
      )
        changed();
      feedback = correctionFeedback(
        test,
        pending.draft.body,
        activity.testing.image,
      );
      // Compare only this chain. Older files never enter the outgoing prompt.
      let ancestor: WorkerRecord | undefined = pending;
      while (ancestor?.draft) {
        priorFiles.add(ancestor.draft.body.trim());
        const parentId: number | undefined =
          ancestor.draft.correction?.sourceId;
        if (parentId === undefined) break;
        if (parentId >= ancestor.id) changed();
        ancestor = activity.history.find((row) => row.id === parentId);
      }
      const active = activity.attempts.find((a) => a.id === running);
      modelAttempt = active?.attempt ?? (pending.correctionAttempts ?? 0) + 1;
      if (modelAttempt > 3)
        throw new Invalid(
          "Three correction attempts used. Decide this draft before starting new work.",
          409,
        );
    } else if (pending)
      throw new Invalid("Decide the current worker result first.", 409);
    const excerpt = handoffs.resolve(activity, input, running);
    const { agent, chain, snapshot, inputs } = choice;
    const notes = input.notes
      ? s.tickets.resolveWithSources(pid, agent.id, input.notes)
      : undefined;
    if (input.notes && !notes) changed();
    const base: Checklist = {
      agent: agent.name,
      agentId: agent.id,
      version: agent.version,
      inputs,
      route: [lib.workspace.supervisor, ...chain.map((a) => a.name)].filter(
        Boolean,
      ),
      title: task.title,
      checks: [],
      includeDescription: input.includeDescription,
      notes: input.notes,
      noteSourceRevisions: notes?.revisions,
    };
    const request = {
      request: input.criterion,
      ...(excerpt ? { excerpt } : {}),
    };
    const payload = {
      ...modelInput(
        agent,
        lib.skills,
        {
          ...task,
          description: input.includeDescription ? task.description : "",
        },
        project,
        false,
        notes?.texts,
      ),
      ...(review
        ? { inspection: review.inspection }
        : input.fixtureVersion
          ? {
              exercise: {
                ...(feedback ? { correction: feedback } : {}),
                ...(ref?.reviewId
                  ? { reviewerSuggestion: suggestion(activity, ref) }
                  : {}),
                fixture: csv,
                ...request,
                rowCheck: feedback && rowCheck(feedback, feedback.previousBody),
              },
            }
          : { brief: request }),
    };
    return {
      snapshot,
      // Queue approval is deferred. Pin dependency identities now and their
      // full revisions in the eventual preview, confirmation and result.
      queueSnapshot:
        independent && inputs.dependencies.length
          ? digest({
              ...inputs,
              dependencies: inputs.dependencies.map((d) => d.id),
            })
          : snapshot,
      base,
      payload,
      modelAttempt,
      priorFiles,
      latest: activity.history[0]?.id,
    };
  }
  function reserveHandoff(
    c: Context,
    pid: number,
    input: BriefInput,
    agent: string,
  ) {
    if (!input.handoff || input.retryOf) return;
    handoffs.reserve(pid, input, agent, c.actor.name);
    s.audit(
      c,
      "Worker handoff",
      String(input.handoff.sourceId),
      String(input.taskId),
      input.agentId,
      pid,
    );
  }
  const jobs = jobService(db, s, taskBlocker);
  const briefs = briefService(db, s, briefSource, reserveHandoff, jobs);
  const fixtures = fixtureService(
    db,
    s,
    (c, pid, taskId) => load(c, pid, taskId).activity,
    jobs,
  );
  const handoffs = handoffService(db);
  // Removing a source/test must also remove any dependent attempts and files.
  db.transaction(() => {
    for (const table of ["worker_briefs", "worker_checklists"]) {
      if (
        !db
          .prepare(
            "SELECT 1 FROM pragma_table_info(?) WHERE name='correctionTest'",
          )
          .get(table)
      )
        db.exec(
          "ALTER TABLE " +
            table +
            " ADD COLUMN correctionTest INTEGER REFERENCES fixture_tests(id) ON DELETE CASCADE",
        );
      db.exec(
        "CREATE INDEX IF NOT EXISTS " +
          table +
          "_corrections ON " +
          table +
          "(correctionTest)",
      );
    }
  }).immediate();
  const queryId = z.string().regex(/^\d+$/).transform(Number).pipe(id);
  const taskQuery = z.strictObject({
    taskId: queryId,
  });
  // Keep a detached child's history reachable without fetching any checklist text.
  app.get(path + "/source", (req, res) => {
    const pid = id.parse(Number(req.params.id));
    s.access(context(res), pid);
    const { taskId } = taskQuery.parse(req.query);
    const found = db
      .prepare(
        `SELECT 1 FROM worker_steps w JOIN agent_runs r ON r.id=w.runId
      JOIN tasks t ON t.id=w.taskId AND t.projectId=r.projectId
      WHERE w.taskId=? AND r.projectId=? AND t.state='Active'`,
      )
      .get(taskId, pid);
    res.json({ approved: !!found });
  });
  app.get(path + "/trace", (req, res) => {
    const c = context(res),
      pid = id.parse(Number(req.params.id));
    s.access(c, pid);
    const { runId, view } = z
      .strictObject({
        view: z.literal("live").optional(),
        runId: z.string().regex(/^\d+$/).transform(Number).pipe(id),
      })
      .parse(req.query);
    const steps = db
      .prepare(
        `SELECT w.taskId,w.step FROM worker_steps w
     JOIN agent_runs r ON r.id=w.runId JOIN tasks p ON p.id=r.taskId AND p.projectId=r.projectId
     JOIN tasks t ON t.id=w.taskId AND t.projectId=r.projectId
     WHERE r.id=? AND r.projectId=? AND r.state='Approved' AND p.state='Active' AND t.state='Active'
     ORDER BY w.step`,
      )
      .all(runId, pid) as { taskId: number; step: number }[];
    if (!steps.length) return void res.json(view ? { rows: [], jobs: [] } : []);
    const trace: WorkerTrace[] = [];
    const snapshot = projectSnapshot(c, pid);
    for (const { taskId, step } of steps) {
      const { activity } = load(c, pid, taskId, snapshot);
      // Keep standalone attempts visible even when no result was produced.
      // Handoff attempts already belong to the source's transfer edge.
      const drafts = new Map<number, WorkerTrace["draftAttempt"]>();
      const corrections = new Map<number, WorkerTrace[]>();
      for (const a of activity.attempts.slice().reverse()) {
        if (a.review) {
          const { sourceId, revision, testId, stale } = a.review;
          const group = corrections.get(sourceId) ?? [];
          group.push({
            taskId,
            step,
            id: a.id,
            agent: a.agent,
            by: a.by,
            kind: "Draft review",
            reviewTarget: { sourceId, revision, testId },
            stale: stale ? "The reviewer or its inputs changed." : "",
            decision: null,
            attempts: [a.status, a.model, ...(a.reason ? [a.reason] : [])],
          });
          corrections.set(sourceId, group);
          continue;
        }
        if (!a.fixtureVersion) continue;
        const { id, model, fixtureVersion, status, reason, retryOf, created } =
          a;
        const draftAttempt = {
          correction: a.correction,
          id,
          model,
          fixtureVersion,
          status,
          reason,
          retryOf,
          created,
        };
        drafts.set(id, draftAttempt);
        if (!a.resultId && !a.handoffSource) {
          // Graph parents must precede their correction attempts.
          const parent = a.correction?.sourceId;
          const group = parent ? (corrections.get(parent) ?? []) : trace;
          if (parent) corrections.set(parent, group);
          group.push({
            taskId,
            step,
            id,
            agent: a.agent,
            by: a.by,
            kind: "Draft attempt",
            draftAttempt,
            stale: "",
            decision: null,
            attempts: [],
          });
        }
      }
      for (const result of activity.history.slice().reverse()) {
        trace.push({
          taskId,
          step,
          id: result.id,
          agent: result.agent,
          by: result.by,
          decision: result.decision,
          kind: result.draft
            ? "Code draft"
            : result.brief
              ? "Brief"
              : "Checklist",
          tests: result.tests,
          draftAttempt: result.draft
            ? drafts.get(result.draft.attemptId)
            : undefined,
          transfer: result.outgoing,
          stale: result.stale,
          attempts: result.outgoing
            ? activity.attempts
                .filter((a) => a.handoffSource === result.id)
                .reverse()
                .map((a) =>
                  [
                    "Attempt #" + a.id,
                    a.fixtureVersion,
                    a.status,
                    a.by,
                    a.retryOf && "Retry of #" + a.retryOf,
                    a.reason,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                )
            : [],
        });
        trace.push(...(corrections.get(result.id) ?? []));
      }
    }
    res.json(
      view
        ? { rows: trace, jobs: jobs.overlay(pid, runId, steps, snapshot.tasks) }
        : trace,
    );
  });
  app.get(path, (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    s.access(c, pid);
    const { taskId } = taskQuery.parse(req.query);
    res.json(load(c, pid, taskId).activity);
  });
  // Evidence can outlive the original step binding. Re-resolve it at click
  // time and select only the attempt, review source or report for this job.
  app.get(path + "/evidence/:jobId", (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    const jobId = queryId.parse(req.params.jobId);
    const evidence = db.transaction(() => {
      s.access(c, pid);
      const job = activityRecords(db, pid, { jobId })[0];
      if (!job?.evidence) throw new Invalid("Evidence unavailable", 404);
      const ref = job.evidence;
      const { activity } = load(c, pid, job.taskId);
      const attempts =
        ref.type === "attempt"
          ? activity.attempts.filter(
              (a) => a.id === ref.id && a.resultId === ref.resultId,
            )
          : [];
      const source = attempts[0]?.review?.sourceId;
      const history = activity.history
        .filter(
          (h) =>
            (h.id === ref.resultId || h.id === source) &&
            h.inputs.planId === job.runId &&
            h.inputs.task.id === job.taskId,
        )
        .map((h) => ({
          ...h,
          tests: h.tests?.filter((t) => ref.type === "test" && t.id === ref.id),
        }));
      return {
        reference: ref,
        attempts: attempts.map(
          ({ requestId: _private, ...attempt }) => attempt,
        ),
        history,
        runId: job.runId,
        taskId: job.taskId,
      };
    })();
    res.json(evidence);
  });
  function submit(
    c: Context,
    pid: number,
    input: Exclude<
      z.infer<typeof commands>,
      {
        op:
          | "previewReview"
          | "confirmReview"
          | "previewBrief"
          | "confirmBrief"
          | "previewDraft"
          | "confirmDraft"
          | "previewTest"
          | "confirmTest"
          | "cancelTest";
      }
    >,
  ) {
    s.access(c, pid);
    if (input.op === "policy") {
      if (!isOwner(c.me))
        throw new Invalid("Only owners can enable workers.", 403);
      const before = policy(pid);
      if (before.revision !== input.revision) changed();
      const enabledDrafts = input.enabled && (input.drafts ?? !!before.drafts);
      if (
        input.tests &&
        (!enabledDrafts || (!before.tests && fixtures.config().reason))
      )
        throw new Invalid(
          "Enable code drafts and configure a verified runner first.",
          409,
        );
      const enabledTests = enabledDrafts && (input.tests ?? !!before.tests);
      const enabledBriefs = input.enabled && (input.briefs ?? !!before.briefs);
      db.prepare(
        "INSERT INTO worker_policy(projectId,revision,enabled,briefs,drafts,tests) VALUES(?,?,?,?,?,?) ON CONFLICT(projectId) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,briefs=excluded.briefs,drafts=excluded.drafts,tests=excluded.tests",
      ).run(
        pid,
        input.revision + 1,
        Number(input.enabled),
        Number(enabledBriefs),
        Number(enabledDrafts),
        Number(enabledTests),
      );
      s.audit(
        c,
        "Worker policy changed",
        String(pid),
        JSON.stringify([
          before.enabled,
          !!before.briefs,
          !!before.drafts,
          !!before.tests,
        ]),
        JSON.stringify([
          input.enabled,
          enabledBriefs,
          enabledDrafts,
          enabledTests,
        ]),
        pid,
      );
      return policy(pid);
    }
    if (input.op === "cancel")
      return briefs.cancel(c, pid, input.taskId, input.id);
    check(c, "runAgents", pid);
    check(c, "editTasks", pid);
    const { task, activity, choices, lib, project, guide } = load(
      c,
      pid,
      input.taskId,
    );
    if ("checkpoint" in input) {
      const { before, after } = guide(input);
      const event = {
        startLoop: "started",
        endLoop: "ended",
        pauseLoop: "paused",
        resumeLoop: "resumed",
      }[input.op];
      s.audit(
        c,
        "Worker feedback loop " + event,
        String(task.id),
        JSON.stringify(before ?? null),
        JSON.stringify(after ?? null),
        pid,
      );
      return load(c, pid, task.id).activity;
    }
    if (input.op === "decide") {
      const item = activity.history.find((h) => h.id === input.id);
      if (
        !item ||
        item.revision !== input.revision ||
        activity.attempts.some(
          (a) => (a.correction || a.review) && a.status === "Running",
        ) ||
        item.decision ||
        item.tests?.some(
          (r) => r.status === "Running" || r.status === "Stopping",
        ) ||
        item.stale
      )
        changed();
      if (input.accepted && input.reason)
        throw new Invalid("Only rejection takes a reason.");
      const decision = {
        accepted: input.accepted,
        reason: input.reason,
        by: c.actor.name,
        at: Date.now(),
      };
      const update = db
        .prepare(
          "UPDATE worker_checklists SET decision=?,revision=revision+1 WHERE projectId=? AND id=? AND revision=? AND decision IS NULL",
        )
        .run(JSON.stringify(decision), pid, item.id, item.revision);
      if (!update.changes) changed();
      s.audit(
        c,
        item.draft
          ? "Worker code draft decided"
          : item.brief
            ? "Worker brief decided"
            : "Worker checklist decided",
        String(item.id),
        "Pending",
        decision.accepted ? "Accepted" : "Rejected",
        pid,
      );
      return { id: item.id };
    }
    if (jobs.read(pid, input.requestId)) changed();
    const receipt = digest([c.actor.session, input]);
    if (input.op === "confirm") {
      const prior = db
        .prepare(
          "SELECT id,receipt FROM worker_checklists WHERE projectId=? AND requestId=?",
        )
        .get(pid, input.requestId) as
        { id: number; receipt: string } | undefined;
      if (prior) {
        if (receipt !== prior.receipt) changed();
        return { id: prior.id };
      }
    }
    if (
      activity.attempts.some((a) => a.status === "Running") ||
      briefs.used(pid, input.requestId)
    )
      changed();
    if (activity.blocker) throw new Invalid(activity.blocker, 409);
    const choice = choices.find((x) => x.agent.id === input.agentId);
    if (
      !choice ||
      choice.reason ||
      choice.agent.version !== input.version ||
      task.revision !== input.revision ||
      !activity.source
    )
      changed();
    if (activity.history.some((h) => !h.stale && !h.decision))
      throw new Invalid("Decide the current checklist first.", 409);
    const excerpt = handoffs.resolve(activity, input);
    const { agent, chain, snapshot } = choice;
    const notes = input.notes
      ? s.tickets.resolveWithSources(pid, agent.id, input.notes)
      : undefined;
    if (input.notes && !notes) changed();
    const result: Checklist = {
      notes: input.notes,
      noteSourceRevisions: notes?.revisions,
      agent: agent.name,
      inputs: choice.inputs,
      agentId: agent.id,
      version: agent.version,
      route: [lib.workspace.supervisor, ...chain.map((a) => a.name)].filter(
        Boolean,
      ),
      title: task.title,
      includeDescription: input.includeDescription,
      checks: checklist(task, lib, agent, input, notes?.texts ?? [], excerpt),
    };
    const content = JSON.stringify(result);
    if (Buffer.byteLength(content) > 8192)
      throw new Invalid(
        "The checklist exceeds 8 KiB. Narrow the task or exclude its description.",
      );
    const prompt = { model: "Checklist", digest: snapshot, content };
    const scope = JSON.stringify([
      "checklist",
      input.handoff,
      pid,
      input.taskId,
      input.requestId,
      input.criterion,
      activity.history[0]?.id,
    ]);
    if (input.op === "preview") {
      const { ticket } = s.tickets.preview(c.actor.session, scope, prompt);
      return {
        ticket,
        result,
        goal: project.goal,
        priority: task.priority,
        description: input.includeDescription ? task.description : "",
        instructions: agent.instructions,
        skills: agent.skills.map(
          (key) => lib.skills.find((sk) => sk.id === key)!.name,
        ),
      };
    }
    if (briefs.occupied() || fixtures.occupied())
      throw new Invalid("A worker is busy. Try again when it finishes.", 429);
    s.tickets.confirm(c.actor.session, scope, prompt, input.ticket);
    reserveHandoff(c, pid, input, agent.name);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO worker_checklists(projectId,taskId,runId,requestId,receipt,snapshot,requester,created,result,handoffSource)
 VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        pid,
        task.id,
        activity.source.runId,
        input.requestId,
        receipt,
        snapshot,
        c.actor.name,
        Date.now(),
        content,
        input.handoff?.sourceId ?? null,
      );
    s.audit(
      c,
      "Worker checklist assigned",
      String(lastInsertRowid),
      String(task.id),
      agent.id,
      pid,
    );
    return { id: Number(lastInsertRowid) };
  }
  activityRoutes(app, db, path + "/activity", s, jobs);
  app.get(path + "/jobs", (req, res) => {
    const pid = id.parse(Number(req.params.id));
    const c = context(res);
    // Reuse one project snapshot and at most one history per task on this page.
    // Eligibility is advisory. Enqueue still validates against fresh data.
    let snapshot: ReturnType<typeof projectSnapshot> | undefined;
    const loaded = new Map<number, ReturnType<typeof load>>();
    res.json(
      jobs.list(c, pid, jobQuery.parse(req.query), (input) => {
        try {
          let current = loaded.get(input.taskId);
          if (!current) {
            snapshot ??= projectSnapshot(c, pid);
            current = load(c, pid, input.taskId, snapshot);
            loaded.set(input.taskId, current);
          }
          const { activity } = current;
          if ("harness" in input) {
            testSource(activity, input);
          } else {
            if (activity.attempts[0]?.status === "Running") return false;
            if (
              input.retryOf &&
              !activity.attempts.some(
                (a) => a.id === input.retryOf && a.canRetry,
              )
            )
              return false;
            restoreHandoff(input, activity);
            briefSource(c, pid, input, undefined, true, current);
          }
          return true;
        } catch (error) {
          // Missing, restricted or superseded evidence makes only this retry unavailable.
          if (
            error instanceof Invalid &&
            [403, 404, 409].includes(error.status)
          )
            return false;
          throw error;
        }
      }),
    );
  });
  app.post([path, path + "/jobs"], async (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    let dispatch: Dispatch | undefined;
    let retryOf: number | undefined;
    let body: unknown = req.body;
    if (req.path.replace(/\/$/, "").endsWith("/jobs")) {
      s.access(c, pid);
      const action = jobCommand.parse(req.body);
      if (action.op === "enqueue") {
        body = action.input;
        dispatch = "enqueue";
      } else {
        body = db
          .transaction(() =>
            jobs.resolve(c, pid, action, (task) => load(c, pid, task).activity),
          )
          .immediate();
        if (action.op === "cancel") {
          if (!body) {
            res.json({ id: action.id });
            return;
          }
          const cancel = commands.parse(body);
          if (cancel.op === "cancelTest")
            res.json(await fixtures.run(req, c, pid, cancel));
          else if (cancel.op === "cancel")
            res.json(
              db
                .transaction(() =>
                  briefs.cancel(c, pid, cancel.taskId, cancel.id),
                )
                .immediate(),
            );
          else changed();
          return;
        }
        if (action.op === "retry") {
          dispatch = "enqueue";
          retryOf = action.id;
        } else if (action.op === "preview" || action.op === "confirm") {
          dispatch = { id: action.id, revision: action.revision };
        } else {
          res.json(body);
          return;
        }
      }
    }
    const input = commands.parse(body);
    if (
      dispatch &&
      ![
        "previewBrief",
        "previewDraft",
        "previewReview",
        "previewTest",
        ...(dispatch === "enqueue"
          ? []
          : ["confirmBrief", "confirmDraft", "confirmReview", "confirmTest"]),
      ].includes(input.op)
    )
      throw new Invalid("Queue a model request or a fixture test.", 400);
    if (
      "requestId" in input &&
      input.op !== "previewTest" &&
      input.op !== "confirmTest"
    ) {
      s.access(c, pid);
      if (
        db
          .prepare(
            "SELECT 1 FROM fixture_tests WHERE projectId=? AND requestId=?",
          )
          .get(pid, input.requestId)
      )
        changed();
    }
    if (
      input.op === "previewTest" ||
      input.op === "confirmTest" ||
      input.op === "cancelTest"
    ) {
      res.json(await fixtures.run(req, c, pid, input, dispatch, retryOf));
      return;
    }
    if (
      input.op === "previewReview" ||
      input.op === "confirmReview" ||
      input.op === "previewDraft" ||
      input.op === "confirmDraft" ||
      input.op === "previewBrief" ||
      input.op === "confirmBrief"
    ) {
      res.json(await briefs.run(req, c, pid, input, dispatch, retryOf));
      return;
    }
    res.json(db.transaction(() => submit(c, pid, input)).immediate());
  });
  return { policy, tick: jobs.tick };
}
