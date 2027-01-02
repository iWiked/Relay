import { workerSlot } from "./capacity";
import { workerRoutes } from "./work";
import { reviewRoutes } from "./reviews";
import type { ReviewRequest } from "../src/reviews";
import { memoryRoutes } from "./memory";
import { recallService, selection } from "./recall";
import type { NoteRef } from "../src/memory";
import { cloudProvider, type OpenAIConfig } from "./openai";
import { randomUUID } from "node:crypto";
import {
  modelInput,
  taskInput,
  localName,
  type ModelProvider,
  type ModelInput,
  type Draft,
} from "./ai";
import type { AISettings } from "../src/agents";
import type { Express, Request } from "express";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  isOwner,
  inspect,
  domainAllowed,
  requiresMfa,
  type Org,
} from "../src/access";
import {
  agentInput,
  parentRunId,
  skillInput,
  baseSkills,
  defaults,
  level,
  effective,
  lineage,
  type Policy,
  type Library,
  type Run,
  type Agent,
  type Proposal,
  type Trigger,
  type Activation,
  type RunEvent,
} from "../src/agents";
import { priorities, taskFields, type Task, type Project } from "../src/model";
import { context, type Context, check } from "./directory";
import { Invalid } from "./identity";
import { recordChange } from "./task-data";
import { focusFor } from "../src/agent-focus";
import {
  eligibleSteps,
  assumptionsFor,
  correctedText,
} from "../src/plan-content";
import type { Assumption } from "../src/plan-content";
import { reviewPlan, containsVerdict } from "./plan-review";
import { reconcile, mergedDescription, retainedText } from "./reconcile";
import { stageSource } from "./stage-model";
import { propose, validateGraph } from "./planner";

const id = z.number().int().positive();
const identifier = z.string().min(1).max(64);
const hour = 3600000;
const manual = { agentId: identifier, taskId: id, revision: id, version: id };
const scopeChanges = z
  .array(
    z.strictObject({
      index: z.number().int().min(0),
      text: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .regex(/^[^\r\n]+$/),
    }),
  )
  .min(1)
  .max(20);
const edit = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("agent"),
    id: identifier.optional(),
    version: z.number().int().min(0),
    body: agentInput,
  }),
  z.strictObject({ op: z.literal("skill"), body: skillInput }),
  z.strictObject({
    op: z.literal("policy"),
    scope: z.enum(["project", "workspace"]),
    revision: z.number().int().nonnegative(),
    limit: level,
    supervisor: z.string().trim().max(64),
  }),
  z.strictObject({
    op: z.literal("run"),
    ...manual,
    revisionOf: z
      .strictObject({ retryOf: id, scopeEdits: scopeChanges })
      .optional(),
    analyze: z.literal(true).optional(),
    parentRevision: id.optional(),
    notes: selection.optional(),
  }),
  z.strictObject({
    op: z.literal("localPreview"),
    ...manual,
    settingsRevision: id,
    notes: selection,
  }),
  z.strictObject({ op: z.literal("preview"), ...manual }),
  z.strictObject({ op: z.literal("openai"), ...manual, ticket: z.uuid() }),
  z.strictObject({
    op: z.literal("ai"),
    model: z.union([z.literal(""), localName]),
    dailyLimit: z.number().int().min(1).max(50),
    revision: z.number().int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("warmup"), settingsRevision: id }),
  z
    .strictObject({
      op: z.literal("generate"),
      rewrite: taskFields.pick({ title: true, description: true }).optional(),
      retryOf: id.optional(),
      critiqueOf: id.optional(),
      scopeEdits: scopeChanges.optional(),
      children: z
        .array(z.strictObject({ id, revision: id }))
        .min(1)
        .max(50)
        .optional(),
      parentRevision: id.optional(),
      ask: z.string().trim().min(1).max(600).optional(),
      direction: z.string().trim().min(1).max(600).optional(),
      agentId: identifier,
      taskId: id,
      revision: id,
      version: id,
      settingsRevision: id,
      notes: selection.optional(),
      ticket: z.uuid().optional(),
    })
    .refine(
      (x) =>
        !!x.notes === !!x.ticket &&
        !(
          (x.ask ||
            x.direction ||
            x.parentRevision ||
            x.children ||
            x.rewrite ||
            x.retryOf) &&
          x.notes
        ),
      "Preview selected notes before sending.",
    )
    .refine(
      (x) =>
        (!x.critiqueOf ||
          !(
            x.notes ||
            x.rewrite ||
            x.retryOf ||
            x.direction ||
            x.ask ||
            x.children
          )) &&
        (!x.scopeEdits || !!x.retryOf) &&
        !(x.ask && (x.rewrite || x.retryOf)) &&
        !(x.rewrite && x.retryOf) &&
        (!x.retryOf || !!x.direction),
      "Choose one action and describe the correction for a plan retry.",
    ),
  z.strictObject({
    op: z.literal("decide"),
    runId: id,
    approve: z.boolean(),
    confirmed: z.boolean().optional(),
    include: z.array(z.number().int().min(0).max(19)).min(1).max(20).optional(),
    destination: z.enum(["Backlog", "To Do"]).optional(),
  }),
]);
type Services = {
  runner?: import("./runner").Runner;
  provider: ModelProvider;
  cloud?: OpenAIConfig;
  refresh: (req: Request, space: number) => Promise<Context>;
  project: (pid: number) => Project;
  tasks: (pid: number) => Task[];
  create: (input: unknown, c: Context) => Task;
  update: (id: number, input: unknown, c: Context) => Task;
  read: (space: number) => Org;
  audit: (
    c: Context,
    event: string,
    target: string,
    previous: string,
    next: string,
    pid?: number,
  ) => void;
};
type RunRow = {
  projectId: number;
  id: number;
  taskId: number;
  agentId: string;
  created: number;
  state: Run["state"];
  body: string;
  decision: string | null;
};
type TriggerRow = {
  projectId: number;
  space: number;
  agentId: string;
  issuer: string;
  hours: number;
};
const triggersByEvent: Record<Activation, Trigger> = {
  "question.delegated": "Delegation",
  "review.requested": "Peer review",
  "run.requested": "Manual",
  "task.created": "Task created",
  "schedule.due": "Schedule",
};
type SavedProposal = Proposal & { context: string; issuer: string };
function decode(row: RunRow): Omit<Run, "stale"> {
  const { context, issuer, ...proposal } = JSON.parse(
    row.body,
  ) as SavedProposal;
  return {
    ...proposal,
    id: row.id,
    agentId: row.agentId,
    taskId: row.taskId,
    created: row.created,
    state: row.state,
    decision: row.decision ? JSON.parse(row.decision) : null,
  };
}
function conflict(): never {
  throw new Invalid(
    "This plan or configuration changed. Refresh Agents and try again.",
    409,
  );
}
export function agentService(
  app: Express,
  db: Database.Database,
  service: Services,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS agent_ai(projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,model TEXT NOT NULL,revision INTEGER NOT NULL,dailyLimit INTEGER NOT NULL,day TEXT NOT NULL DEFAULT '',used INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS agent_workspace(space INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, revision INTEGER NOT NULL, ceiling INTEGER NOT NULL, supervisor TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_project(projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,revision INTEGER NOT NULL,ceiling INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_versions(projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE, agentId TEXT, version INTEGER, body TEXT NOT NULL, PRIMARY KEY(projectId,agentId,version));
 CREATE TABLE IF NOT EXISTS agent_skills(projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE,id TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_triggers(projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE,agentId TEXT,issuer TEXT NOT NULL,onCreate INTEGER NOT NULL,hours INTEGER NOT NULL,nextDue INTEGER,lastError TEXT,PRIMARY KEY(projectId,agentId));
 CREATE TABLE IF NOT EXISTS agent_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE,taskId INTEGER REFERENCES tasks(id) ON DELETE CASCADE,agentId TEXT,created INTEGER NOT NULL,state TEXT NOT NULL,body TEXT NOT NULL,decision TEXT);
 CREATE INDEX IF NOT EXISTS agent_runs_project ON agent_runs(projectId,agentId,created);
 CREATE INDEX IF NOT EXISTS agent_due ON agent_triggers(nextDue);
 `);
  const cloud = cloudProvider(db, service.cloud);
  function policy(scope: "workspace" | "project", key: number): Policy {
    const row = db
      .prepare(
        scope === "workspace"
          ? "SELECT revision,ceiling AS 'limit',supervisor FROM agent_workspace WHERE space=?"
          : "SELECT revision,ceiling AS 'limit','' AS supervisor FROM agent_project WHERE projectId=?",
      )
      .get(key) as Policy | undefined;
    return row ?? { revision: 0, limit: 2, supervisor: "" };
  }
  function versions(pid: number, all = false): Agent[] {
    const rows = db
      .prepare(
        "SELECT agentId,version,body FROM agent_versions WHERE projectId=?" +
          (all
            ? ""
            : " AND (agentId,version) IN (SELECT agentId,max(version) FROM agent_versions WHERE projectId=? GROUP BY agentId)") +
          " ORDER BY version DESC",
      )
      .all(...(all ? [pid] : [pid, pid])) as {
      agentId: string;
      version: number;
      body: string;
    }[];
    const saved = rows.map((r) => ({
      ...agentInput.parse(JSON.parse(r.body)),
      id: r.agentId,
      version: r.version,
    }));
    return [
      ...saved,
      ...defaults.filter((a) => all || !saved.some((b) => b.id === a.id)),
    ];
  }
  function library(space: number, pid: number): Library {
    const skills = db
      .prepare(
        "SELECT id,body FROM agent_skills WHERE projectId=? ORDER BY rowid",
      )
      .all(pid) as { id: string; body: string }[];
    return {
      workspace: policy("workspace", space),
      project: policy("project", pid),
      agents: versions(pid).sort((a, b) => a.name.localeCompare(b.name)),
      skills: [
        ...baseSkills,
        ...skills.map((r) => ({
          ...skillInput.parse(JSON.parse(r.body)),
          id: r.id,
        })),
      ],
    };
  }
  function access(c: Context, pid: number) {
    if (
      !inspect(c.org, c.me, "view", String(pid)).allow ||
      !db
        .prepare("SELECT 1 FROM projects WHERE id=? AND space=?")
        .get(pid, c.id)
    )
      throw new Invalid("Project not found", 404);
    const manage = inspect(c.org, c.me, "manageAgents", String(pid)).allow;
    if (!manage) check(c, "runAgents", pid);
    return manage;
  }
  function configure(
    c: Context,
    pid: number,
    lib: Library,
    input: Extract<z.infer<typeof edit>, { op: "agent" }>,
  ) {
    const old = lib.agents.find((a) => a.id === input.id);
    if ((input.id && !old) || input.version !== (old?.version ?? 0)) conflict();
    if (
      input.body.codeReview &&
      (!input.body.skills.includes("verify") ||
        (!old?.codeReview && !workerPolicy(pid).drafts))
    )
      throw new Invalid(
        "Enable code drafts and select the Review skill before granting draft review.",
        409,
      );
    if (input.body.codeDraft && !old?.codeDraft && !workerPolicy(pid).drafts)
      throw new Invalid(
        "An owner must enable code drafts before granting access.",
        409,
      );
    if (input.body.brief && !old?.brief && !workerPolicy(pid).briefs)
      throw new Invalid(
        "An owner must enable Ollama briefs before granting access.",
        409,
      );
    if (input.body.checklist && !old?.checklist && !workerPolicy(pid).enabled)
      throw new Invalid(
        "Enable checklist workers in this project before granting access.",
        409,
      );
    const agent: Agent = {
      ...input.body,
      id: old?.id ?? randomUUID(),
      version: input.version + 1,
    };
    const others = lib.agents.filter((a) => a.id !== agent.id);
    if (others.length >= 24)
      throw new Invalid("A project can have up to 24 agents.");
    if (others.some((a) => a.name.toLowerCase() === agent.name.toLowerCase()))
      throw new Invalid("Choose a unique agent name.");
    if (
      agent.id === "supervisor" &&
      (!agent.supervisor || agent.reportsTo || agent.team)
    )
      throw new Invalid("Keep the project supervisor at the root.");
    const agents = [...others, agent];
    for (const item of agents) {
      const chain = lineage(item, agents);
      if (!chain.length)
        throw new Invalid(
          "Choose a supervisor in this project. Cycles and more than four tiers are not allowed.",
        );
      if (new Set(chain.map((a) => a.team).filter(Boolean)).size > 1)
        throw new Invalid(
          "A delegated agent must stay within its supervisor’s team.",
        );
    }
    if (agent.team && !c.org.teams.some((t) => t.id === agent.team))
      throw new Invalid("Unknown workspace team.");
    if (agent.skills.some((id) => !lib.skills.some((s) => s.id === id)))
      throw new Invalid("Unknown project skill.");
    db.prepare("INSERT INTO agent_versions VALUES(?,?,?,?)").run(
      pid,
      agent.id,
      agent.version,
      JSON.stringify(input.body),
    );
    db.prepare(
      "DELETE FROM agent_triggers WHERE projectId=? AND agentId=?",
    ).run(pid, agent.id);
    if (agent.onCreate || agent.everyHours) {
      check(c, "runAgents", pid);
      db.prepare(
        "INSERT INTO agent_triggers(projectId,agentId,issuer,onCreate,hours,nextDue) VALUES(?,?,?,?,?,?)",
      ).run(
        pid,
        agent.id,
        c.me.id,
        Number(agent.onCreate),
        agent.everyHours,
        agent.everyHours ? Date.now() + agent.everyHours * hour : null,
      );
    }
    service.audit(
      c,
      "Agent configured",
      agent.name,
      String(input.version),
      String(agent.version),
      pid,
    );
    return { id: agent.id };
  }
  function route(lib: Library, a: Agent, org: Org, t: Task) {
    const chain = lineage(a, lib.agents);
    if (
      chain.some(
        (member) =>
          member.team &&
          !org.teams.some(
            (team) => team.id === member.team && team.name === t.team,
          ),
      )
    )
      return [];
    return chain;
  }
  function taskSnapshot(t: Task, peers: Task[]) {
    return [
      t.revision,
      peers
        .filter((p) => p.parentId === t.id || t.dependencies.includes(p.id))
        .map((p) => [p.id, p.revision]),
    ];
  }
  // A forgotten note or a policy change can prevent approval without
  // authorizing automatic replacement. Only compare the work snapshot here.
  function changedWork(row: RunRow, peers: Task[]) {
    const task = peers.find((t) => t.id === row.taskId);
    if (!task) return false;
    const { context } = JSON.parse(row.body) as SavedProposal;
    // Legacy rows may lack a structured snapshot.
    if (!context?.startsWith("[")) return false;
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(context);
    } catch {
      throw new Invalid("Cannot read this plan’s stored task revisions.", 409);
    }
    return (
      Array.isArray(snapshot) &&
      snapshot.length >= 6 &&
      JSON.stringify(snapshot.slice(4, 6)) !==
        JSON.stringify(taskSnapshot(task, peers))
    );
  }
  function fingerprint(
    lib: Library,
    chain: Agent[],
    project: Project,
    t: Task,
    peers: Task[],
    parent?: Task,
  ) {
    return JSON.stringify([
      lib.workspace.revision,
      lib.project.revision,
      chain.map((a) => [a.id, a.version]),
      project.revision,
      ...taskSnapshot(t, peers),
      ...(parent ? [[parent.id, parent.revision]] : []),
    ]);
  }
  function start(...args: Parameters<typeof prepare>) {
    return runRules(prepare(...args));
  }
  function runRules(prepared: ReturnType<typeof prepare>) {
    const { agent, lib, t, project, peers, planning } = prepared;
    const builtIn =
      planning &&
      agent.skills.every((id) => baseSkills.some((s) => s.id === id));
    const generated =
      builtIn &&
      !!db.prepare("SELECT 1 FROM worker_steps WHERE taskId=?").get(t.id);
    const corrected = prepared.corrections.length
      ? payload(prepared)
      : undefined;
    const result = propose(
      agent,
      lib.skills,
      corrected ? { ...t, description: corrected.task.description } : t,
      project,
      peers,
      planning,
      generated,
      corrected?.parent && prepared.parent
        ? { ...prepared.parent, description: corrected.parent.description }
        : prepared.parent,
    );
    if (planning && !result.steps.length)
      return persist({ ...prepared, planning: false, analyze: true }, result);
    return persist(prepared, result);
  }
  function available(pid: number, agentId: string, body: string) {
    const { notes } = JSON.parse(body) as SavedProposal;
    return !notes || !!recall.resolve(pid, agentId, notes);
  }
  function prepare(
    event: Activation,
    lib: Library,
    agent: Agent,
    org: Org,
    t: Task,
    peers: Task[],
    actor: Org["members"][number],
    notes?: NoteRef[],
    replyTo?: number,
    {
      ask,
      direction,
      analyze,
      parentRevision,
      children,
      rewrite,
      retryOf,
      critiqueOf,
      scopeEdits,
    }: {
      ask?: string;
      direction?: string;
      analyze?: boolean;
      parentRevision?: number;
      children?: { id: number; revision: number }[];
      rewrite?: Pick<Task, "title" | "description">;
      retryOf?: number;
      critiqueOf?: number;
      scopeEdits?: { index: number; text: string }[];
    } = {},
  ) {
    const events: RunEvent[] = [event];
    const pid = t.projectId;
    const chain = route(lib, agent, org, t);
    const cap = effective(agent, lib);
    if (!cap || !chain.length)
      throw new Invalid("Agent disabled or outside its team scope.", 403);
    if (t.state !== "Active" || t.stage === "Done")
      throw new Invalid("Choose an active, unfinished task.", 409);
    const project = service.project(pid);
    events.push("supervisor.routed");
    const planning =
      cap === 2 && !replyTo && !ask && !analyze && !rewrite && !critiqueOf;
    const path = [lib.workspace.supervisor, ...chain.map((a) => a.name)].filter(
      Boolean,
    );
    const parent = parentRevision
      ? peers.find(
          (p) =>
            p.id === t.parentId &&
            p.projectId === pid &&
            p.state === "Active" &&
            p.revision === parentRevision,
        )
      : undefined;
    if (parentRevision && (!parent || !route(lib, agent, org, parent).length))
      conflict();
    if (children && new Set(children.map((x) => x.id)).size !== children.length)
      conflict();
    const subtasks = children?.map((ref) => {
      const child = peers.find(
        (p) =>
          p.id === ref.id &&
          p.parentId === t.id &&
          p.state === "Active" &&
          p.projectId === pid &&
          p.revision === ref.revision,
      );
      if (!child || !route(lib, agent, org, child).length) conflict();
      return child;
    });
    let previous: Pick<Task, "title" | "description">[] | undefined;
    // A second local pass is advisory. Validate the exact pending run before
    // reservation, again before sending, and after the response arrives.
    let critique: Run["steps"] | undefined;
    let reviewScope: Assumption[] | undefined;
    if (critiqueOf) {
      const row = runRow(pid, critiqueOf);
      if (
        !row ||
        cap !== 2 ||
        row.state !== "Pending" ||
        row.taskId !== t.id ||
        row.agentId !== agent.id ||
        !current(row, lib, org, project, peers)
      )
        conflict();
      const run = decode(row);
      if (
        !run.steps.length ||
        run.notes?.length ||
        run.parentContext?.id !== parent?.id
      )
        conflict();
      critique = run.steps;
      reviewScope = run.assumptions;
    }
    let fromApproved = false;
    let fromAnswer = false;
    const corrections: Assumption[] = [];
    if (retryOf) {
      const row = runRow(pid, retryOf);
      if (
        !planning ||
        !row ||
        row.taskId !== t.id ||
        row.agentId !== agent.id ||
        (row.state !== "Pending" &&
          row.state !== "Suggested" &&
          row.state !== "Approved")
      )
        conflict();
      const source = decode(row);
      fromApproved = row.state === "Approved";
      fromAnswer =
        row.state === "Suggested" &&
        !!source.analysis?.question &&
        !parentRunId(source);
      if (
        source.notes?.length ||
        (!fromAnswer &&
          ((!fromApproved && row.state !== "Pending") ||
            !source.steps.length)) ||
        (source.parentContext && source.parentContext.id !== parent?.id)
      )
        conflict();
      const original =
        source.assumptions ??
        assumptionsFor(
          t,
          source.parentContext ? parent : undefined,
          undefined,
          source.steps,
          !!source.usage,
        );
      if (
        scopeEdits &&
        (fromAnswer ||
          scopeEdits.some((e) => !original[e.index]) ||
          new Set(scopeEdits.map((e) => e.index)).size !== scopeEdits.length)
      )
        conflict();
      original.forEach((item, index) => {
        const edit = scopeEdits?.find((e) => e.index === index);
        if (edit)
          corrections.push({
            source: "User",
            text: edit.text,
            replaces: item.replaces ?? item.text,
          });
        else if (item.source === "User") corrections.push(item);
      });
      previous = fromAnswer
        ? [
            {
              title: source.analysis!.question!,
              description: source.summary.join("\n"),
            },
          ]
        : source.steps;
    }
    const context = fingerprint(lib, chain, project, t, peers, parent);
    const texts = notes ? recall.resolve(pid, agent.id, notes) : undefined;
    if (notes && !texts)
      throw new Invalid(
        "A note changed, expired or is unavailable to this agent. Choose context again.",
        409,
      );
    if (
      planning &&
      (!retryOf || fromAnswer || fromApproved) &&
      db
        .prepare(
          "SELECT body FROM agent_runs WHERE projectId=? AND agentId=? AND taskId=? AND state='Pending' AND json_extract(body,'$.context')=?",
        )
        .pluck()
        .all(pid, agent.id, t.id, context)
        .some((body) => available(pid, agent.id, String(body)))
    )
      throw new Invalid(
        "A plan for this revision is already awaiting review.",
        409,
      );
    return {
      context,
      org,
      parent,
      subtasks,
      rewrite,
      previous,
      critique,
      reviewScope,
      corrections,
      fromAnswer,
      retryOf,
      ask,
      analyze,
      direction,
      replyTo,
      notes,
      texts,
      events,
      project,
      t,
      peers,
      agent,
      lib,
      pid,
      planning,
      path,
      event,
      actor,
    };
  }
  function previousBlocks(pid: number, taskId: number) {
    const blocks = new Map<number, string>();
    const rows = db
      .prepare(
        `
      SELECT item.value AS id, json_extract(r.body,'$.steps['||item.key||'].description') AS text
      FROM agent_runs r JOIN json_each(COALESCE(json_extract(r.decision,'$.targets'),json_extract(r.decision,'$.created'))) item
      WHERE r.projectId=? AND r.taskId=? AND r.state='Approved'
        AND json_extract(r.body,'$.selfReview') IS NOT NULL
        AND COALESCE(json_extract(r.body,'$.steps['||item.key||'].target.action'),'Create') <> 'Keep'
        AND json_extract(r.body,'$.steps['||item.key||'].target.linksOnly') IS NOT 1
      ORDER BY r.id DESC`,
      )
      .iterate(pid, taskId) as Iterable<{ id: number; text: string }>;
    for (const row of rows)
      if (!blocks.has(row.id)) blocks.set(row.id, row.text);
    return blocks;
  }
  function persist(
    prepared: ReturnType<typeof prepare>,
    output: ReturnType<typeof propose> | Draft,
  ) {
    const { context, events, t, agent, pid, planning, path, event, actor } =
      prepared;
    let { steps } = output;
    const { summary } = output;
    const source = planning ? stageSource(payload(prepared)) : undefined;
    let selfReview: Proposal["selfReview"];
    if (planning) {
      validateGraph(steps);
      const candidates = prepared.peers.filter(
        (p) => p.parentId === t.id && p.state === "Active",
      );
      // An LLM never selects update targets. Match against the server snapshot.
      if (source || prepared.subtasks?.length) {
        steps = reconcile(
          steps,
          candidates,
          (child) =>
            !!route(prepared.lib, agent, prepared.org, child).length &&
            (!!source || !!prepared.subtasks?.some((s) => s.id === child.id)),
          previousBlocks(pid, t.id),
        );
        if (steps.every((s) => s.target?.action === "Keep")) {
          const review = reviewPlan(t, steps, prepared.peers, source);
          return persist(
            { ...prepared, planning: false, analyze: true },
            {
              ...output,
              steps: [],
              summary: [
                "All proposed steps match existing subtasks. No changes proposed.",
                ...review.warnings,
              ],
            },
          );
        }
      }
      selfReview = reviewPlan(t, steps, prepared.peers, source);
    }
    if (planning && "usage" in output) {
      const titles = new Set(
        prepared.peers
          .filter((p) => p.parentId === t.id && p.state === "Active")
          .map((p) => p.title.toLowerCase()),
      );
      const wrappers = ["Define success for ", "Implement ", "Verify "].map(
        (prefix) => (prefix + t.title).toLowerCase(),
      );
      if (
        steps.some(
          (s) =>
            (!s.target && titles.has(s.title.toLowerCase())) ||
            wrappers.includes(s.title.toLowerCase()),
        )
      )
        throw new Invalid(
          "The model repeated an existing task or a generic plan step. Add a specific outcome or ask for advice instead.",
          502,
        );
    }
    if (planning) validateGraph(steps);
    else if (steps.length)
      throw new Invalid("Advice cannot contain proposed subtasks.", 502);
    events.push(planning ? "plan.proposed" : "advice.ready");
    const assumptions = planning
      ? assumptionsFor(
          t,
          prepared.parent,
          prepared.direction,
          steps,
          "usage" in output,
        ).filter(
          (a) =>
            !prepared.corrections.some(
              (c) => c.replaces === a.text || c.text === a.text,
            ),
        )
      : [];
    if (planning) assumptions.push(...prepared.corrections);
    const body: SavedProposal = {
      ...(assumptions.length ? { assumptions } : {}),
      ...(selfReview ? { selfReview } : {}),
      ...(prepared.fromAnswer
        ? { answerFrom: prepared.retryOf }
        : prepared.retryOf
          ? { revisedFrom: prepared.retryOf }
          : {}),
      ...(prepared.subtasks ? { subtaskCount: prepared.subtasks.length } : {}),
      ...(prepared.parent
        ? {
            parentContext: {
              id: prepared.parent.id,
              revision: prepared.parent.revision,
              key: prepared.parent.key,
            },
          }
        : {}),
      ...(prepared.ask || prepared.analyze
        ? {
            analysis: {
              specialty: focusFor(agent).specialty,
              question: prepared.ask,
            },
          }
        : {}),
      ...(prepared.replyTo
        ? event === "question.delegated"
          ? { delegationOf: prepared.replyTo }
          : { reviewOf: prepared.replyTo }
        : {}),
      ...(prepared.notes ? { notes: prepared.notes } : {}),
      ...("usage" in output ? { usage: output.usage } : {}),
      agent: agent.name,
      version: agent.version,
      trigger: triggersByEvent[event],
      source: t.key,
      title: t.title,
      by: actor.name,
      issuer: actor.id,
      route: path,
      context,
      steps,
      summary,
      events,
    };
    const result = db
      .prepare(
        "INSERT INTO agent_runs(projectId,taskId,agentId,created,state,body) VALUES(?,?,?,?,?,?)",
      )
      .run(
        pid,
        t.id,
        agent.id,
        Date.now(),
        planning ? "Pending" : "Suggested",
        JSON.stringify(body),
      );
    const runId = Number(result.lastInsertRowid);
    // A successful retry may find nothing left to change. Its advice still
    // replaces the pending plan. Failed attempts never reach this transaction.
    if (planning || (prepared.retryOf && !prepared.fromAnswer)) {
      const older = db
        .prepare(
          "SELECT * FROM agent_runs WHERE projectId=? AND agentId=? AND taskId=? AND state='Pending' AND id<>?",
        )
        .all(pid, agent.id, t.id, runId) as RunRow[];
      const replaced = older.filter(
        (row) =>
          row.id === prepared.retryOf || changedWork(row, prepared.peers),
      );
      if (replaced.length) {
        for (const row of replaced)
          db.prepare(
            "UPDATE agent_runs SET state='Superseded',body=json_set(body,'$.supersededBy',?) WHERE id=?",
          ).run(runId, row.id);
        db.prepare(
          "UPDATE agent_runs SET body=json_set(body,'$.supersedes',json(?)) WHERE id=?",
        ).run(JSON.stringify(replaced.map((r) => r.id)), runId);
      }
    }
    return { id: runId };
  }
  // Use the same freshness check for the review screen and the final transaction.
  function current(
    row: RunRow,
    lib: Library,
    org: Org,
    project: Project,
    peers: Task[],
  ) {
    const agent = lib.agents.find((a) => a.id === row.agentId);
    const task = peers.find(
      (t) => t.id === row.taskId && t.state === "Active" && t.stage !== "Done",
    );
    const saved = decode(row);
    const reply = !!parentRunId(saved);
    if (!task || !agent || effective(agent, lib) < (reply ? 1 : 2)) return;
    const chain = route(lib, agent, org, task);
    const parent = saved.parentContext
      ? peers.find(
          (p) =>
            p.id === task.parentId &&
            p.id === saved.parentContext?.id &&
            p.state === "Active" &&
            p.revision === saved.parentContext.revision,
        )
      : undefined;
    if (
      saved.parentContext &&
      (!parent || !route(lib, agent, org, parent).length)
    )
      return;
    if (
      chain.length &&
      available(row.projectId, row.agentId, row.body) &&
      fingerprint(lib, chain, project, task, peers, parent) ===
        JSON.parse(row.body).context
    )
      return task;
    return undefined;
  }
  function decide(
    c: Context,
    pid: number,
    lib: Library,
    runId: number,
    approve: boolean,
    destination: "Backlog" | "To Do" = "Backlog",
    confirmed = false,
    include?: number[],
  ) {
    check(c, "runAgents", pid);
    check(c, "createTasks", pid);
    const row = runRow(pid, runId);
    if (!row) throw new Invalid("Plan not found", 404);
    if (row.state !== "Pending") conflict();
    const run = decode(row);
    const created: number[] = [],
      updated: number[] = [],
      targets: (number | null)[] = [],
      skipped: number[] = [];
    if (approve) {
      if (run.assumptions?.length && !confirmed)
        throw new Invalid("Confirm the plan assumptions before approval.", 409);
      const task = current(
        row,
        lib,
        c.org,
        service.project(pid),
        service.tasks(pid),
      );
      if (!task)
        throw new Invalid(
          "This plan is out of date. Reject it and request a new plan.",
          409,
        );
      validateGraph(run.steps);
      const live = service.tasks(pid);
      const agent = lib.agents.find((a) => a.id === row.agentId)!;
      const chosen = new Set(include ?? run.steps.map((_, i) => i));
      const allowed = eligibleSteps(run.steps, chosen);
      if (
        include &&
        (chosen.size !== include.length ||
          include.some(
            (i) => !allowed.has(i) || run.steps[i]?.target?.action === "Keep",
          ))
      )
        throw new Invalid(
          "Select unique changed steps and include their prerequisites.",
          409,
        );
      if (
        run.steps.some((s, i) => chosen.has(i) && s.target?.action === "Update")
      )
        check(c, "editTasks", pid);
      for (const [index, step] of run.steps.entries()) {
        if (!chosen.has(index) && step.target?.action !== "Keep") {
          skipped.push(index);
          targets.push(null);
          continue;
        }
        const prerequisites =
          step.target?.action === "Keep"
            ? []
            : step.needs.map((i) => {
                const linked = targets[i];
                if (!linked) conflict();
                return linked;
              });
        if (step.target) {
          const target = step.target;
          const existing = live.find(
            (p) =>
              p.id === target.id &&
              p.parentId === task.id &&
              p.state === "Active" &&
              p.revision === target.revision,
          );
          if (
            !existing ||
            !route(lib, agent, c.org, existing).length ||
            targets.includes(existing.id)
          )
            conflict();
          if (target.action === "Update") {
            if (existing.stage === "Done") conflict();
            service.update(
              existing.id,
              {
                revision: existing.revision,
                description: mergedDescription(existing, step),
                dependencies: [
                  ...new Set([...existing.dependencies, ...prerequisites]),
                ],
              },
              c,
            );
            updated.push(existing.id);
          }
          targets.push(existing.id);
          continue;
        }
        const child = service.create(
          {
            projectId: pid,
            title: step.title,
            description: step.description,
            parentId: task.id,
            stage: destination,
            priority: task.priority,
            dependencies: prerequisites,
          },
          c,
        );
        db.prepare(
          "INSERT INTO worker_steps(runId,step,taskId) VALUES(?,?,?)",
        ).run(runId, targets.length, child.id);
        targets.push(child.id);
        created.push(child.id);
      }
    }
    const state = approve ? "Approved" : "Rejected";
    const mapping =
      targets.length !== created.length
        ? { updated, targets, ...(skipped.length ? { skipped } : {}) }
        : {};
    db.prepare("UPDATE agent_runs SET state=?,decision=? WHERE id=?").run(
      state,
      JSON.stringify({
        by: c.actor.name,
        at: Date.now(),
        created,
        ...mapping,
        ...(approve && run.assumptions?.length
          ? { assumptionsConfirmed: true }
          : {}),
        ...(created.length && destination === "To Do" ? { destination } : {}),
      }),
      runId,
    );
    recordChange(
      db,
      pid,
      run.taskId,
      state.toLowerCase() + " " + run.agent + " plan for " + run.source,
      c.actor.name,
    );
    service.audit(
      c,
      "Agent plan " + state.toLowerCase(),
      String(runId),
      "Pending",
      state,
      pid,
    );
    return { created, ...mapping };
  }

  const path = "/api/projects/:id/agents";
  function settings(pid: number): AISettings {
    const row = db
      .prepare(
        "SELECT model,revision,dailyLimit,CASE WHEN day=date(?,'unixepoch') THEN used ELSE 0 END AS used FROM agent_ai WHERE projectId=?",
      )
      .get(Math.floor(Date.now() / 1000), pid) as AISettings | undefined;
    return row ?? { model: "", revision: 0, dailyLimit: 10, used: 0 };
  }
  function requireOwner(c: Context, pid: number) {
    access(c, pid);
    if (!isOwner(c.me))
      throw new Invalid("Only owners can configure local models.", 403);
  }
  app.get(path + "/models", async (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    requireOwner(c, pid);
    const models = await service.provider.models();
    requireOwner(await service.refresh(req, c.id), pid);
    res.json({ models });
  });
  type Generate = Extract<z.infer<typeof edit>, { op: "generate" | "openai" }>;
  type Manual = Extract<
    z.infer<typeof edit>,
    { op: "generate" | "run" | "preview" | "openai" | "localPreview" }
  >;
  function checkRequest(c: Context, pid: number, input: Manual) {
    access(c, pid);
    check(c, "runAgents", pid);
    const ai = settings(pid);
    if (
      (input.op === "generate" || input.op === "localPreview") &&
      (!ai.model || ai.revision !== input.settingsRevision)
    )
      conflict();
    const lib = library(c.id, pid);
    const agent = lib.agents.find((a) => a.id === input.agentId);
    const peers = service.tasks(pid);
    const task = peers.find((t) => t.id === input.taskId);
    if (
      !agent ||
      !task ||
      agent.version !== input.version ||
      task.revision !== input.revision
    )
      conflict();
    if (
      input.op === "run" &&
      input.revisionOf &&
      (input.analyze || input.notes)
    )
      conflict();
    if (input.op === "generate" && input.rewrite) check(c, "editTasks", pid);
    const ready = prepare(
      "run.requested",
      lib,
      agent,
      c.org,
      task,
      peers,
      c.me,
      "notes" in input ? input.notes : undefined,
      undefined,
      input.op === "generate"
        ? {
            rewrite: input.rewrite,
            retryOf: input.retryOf,
            critiqueOf: input.critiqueOf,
            scopeEdits: input.scopeEdits,
            children: input.children,
            ask: input.ask,
            direction: input.direction,
            parentRevision: input.parentRevision,
          }
        : input.op === "run"
          ? {
              analyze: input.analyze,
              parentRevision: input.parentRevision,
              ...input.revisionOf,
            }
          : {},
    );
    const scope = JSON.stringify([
      c.id,
      c.me.id,
      pid,
      agent.id,
      task.id,
      ready.context,
      ...(ready.notes ? [ready.notes, ai.revision, ai.model] : []),
    ]);
    return { ai, ready, scope };
  }
  function payload(ready: ReturnType<typeof prepare>): ModelInput {
    const base = modelInput(
      ready.agent,
      ready.lib.skills,
      ready.t,
      ready.project,
      ready.planning,
      ready.texts,
    );
    if (ready.replyTo) return base;
    const model = taskInput(
      base,
      ready.agent,
      ready.ask,
      ready.direction,
      ready.parent,
    );
    if (ready.critique) {
      // Keep previous drafts, user metadata and unrelated children out. A
      // numbered stage's original instructions are already in task.description.
      model.critique = {
        assumptions: ready.reviewScope,
        steps: ready.critique.map(
          ({ title, description, content, needs }, i) => ({
            step: i + 1,
            title,
            after: needs.map((n) => n + 1),
            ...(content && ready.t.description.includes(content.instructions)
              ? {
                  deliverable: content.deliverable,
                  doneWhen: content.acceptance,
                  questions: content.questions,
                }
              : { description }),
          }),
        ),
      };
      model.skills = [];
      return model;
    }
    if (ready.corrections.length) {
      model.task.description = correctedText(
        model.task.description,
        ready.corrections,
      );
      if (model.parent)
        model.parent.description = correctedText(
          model.parent.description,
          ready.corrections,
        );
      model.scopeCorrections = ready.corrections.map(({ text, replaces }) => ({
        text,
        replaces,
      }));
    }
    if (ready.rewrite) {
      model.rewrite = true;
      model.task = { ...base.task, ...ready.rewrite };
    }
    if (ready.subtasks)
      model.subtasks = ready.subtasks.map(({ title, description, stage }) => ({
        title,
        description,
        stage,
      }));
    if (ready.fromAnswer) model.answer = ready.previous?.[0];
    else if (ready.previous) {
      // Numbered plans already include the full stage instructions. Repeating
      // obsolete draft bodies can exhaust the local prompt budget.
      const titlesOnly = !!stageSource(model);
      model.previous = ready.previous.map(({ title, description }) => ({
        title,
        description: titlesOnly ? "" : description,
      }));
    }
    if (
      ready.subtasks &&
      stageSource(model) &&
      Buffer.byteLength(JSON.stringify(model)) > 5500
    ) {
      const prior = previousBlocks(ready.pid, ready.t.id);
      model.subtasks = ready.subtasks.map(
        ({ id, title, description, stage }) => ({
          title,
          stage,
          description: retainedText(description, prior.get(id)),
        }),
      );
    }
    return model;
  }
  // Every model path, including warm-up, shares the same execution lease.
  const slot = workerSlot(db, service.tasks);
  const provider = slot.guardProvider(service.provider);
  async function warmup(c: Context, pid: number, revision: number) {
    requireOwner(c, pid);
    check(c, "runAgents", pid);
    slot.checkIdle("model", pid);
    const ai = settings(pid);
    if (!ai.model || ai.revision !== revision) conflict();
    const lease = slot.claim("model", pid);
    try {
      await provider.prepare(ai.model);
      lease.verify();
      if (settings(pid).revision !== revision) conflict();
      return { ok: true };
    } finally {
      lease.release();
    }
  }
  // Only tag and tokenizer metadata are requested before explicit consent.
  async function preflight(
    req: Request,
    c: Context,
    pid: number,
    input: Extract<Manual, { op: "generate" | "localPreview" }>,
  ) {
    const before = checkRequest(c, pid, input);
    const prompt = await service.provider.inspectContext(
      before.ai.model,
      payload(before.ready),
    );
    const fresh = await service.refresh(req, c.id);
    if (
      fresh.actor.id !== c.actor.id ||
      fresh.actor.session !== c.actor.session
    )
      conflict();
    const after = checkRequest(fresh, pid, input);
    if (after.scope !== before.scope) conflict();
    return { prompt, scope: after.scope, fresh };
  }
  // Both callers check the limit in this transaction before consuming a preview.
  function reserveLocal(c: Context, pid: number, ai: AISettings) {
    db.prepare(
      "UPDATE agent_ai SET used=?,day=date(?,'unixepoch') WHERE projectId=?",
    ).run(ai.used + 1, Math.floor(Date.now() / 1000), pid);
    service.audit(
      c,
      "Model attempt",
      ai.model,
      String(ai.used),
      String(ai.used + 1),
      pid,
    );
  }
  async function generate(
    req: Request,
    c: Context,
    pid: number,
    input: Generate,
  ) {
    const checked =
      input.op === "generate" && input.notes
        ? await preflight(req, c, pid, input)
        : undefined;
    // Preflight can yield to another request. Reacquire the slot before reserving.
    // Reserve once before model I/O. The automatic warm-up is part of this attempt.
    const { ai, ready, reservation, lease } = db.transaction(() => {
      const request = checkRequest(checked?.fresh ?? c, pid, input);
      if (
        input.op === "generate" &&
        (input.rewrite ||
          input.critiqueOf ||
          input.retryOf ||
          input.children ||
          input.parentRevision) &&
        Buffer.byteLength(JSON.stringify(payload(request.ready))) > 5500
      )
        throw new Invalid(
          "The selected context is too long. Shorten the draft or deselect some related tasks.",
          400,
        );
      const lease = slot.claim(
        "model",
        pid,
        input.taskId,
        undefined,
        input.op === "openai",
      );
      if (input.op === "openai") {
        const reservation = cloud.reserve(c, request.scope, input.ticket);
        service.audit(c, "Model attempt", cloud.model, "", "Confirmed", pid);
        return { ...request, reservation, lease };
      }
      const { ai } = request;
      if (ai.used >= ai.dailyLimit)
        throw new Invalid(
          "Daily model limit reached. It resets at 00:00 UTC.",
          429,
        );
      if (checked && input.ticket) {
        if (request.scope !== checked.scope) conflict();
        recall.confirm(
          c.actor.session,
          request.scope,
          checked.prompt,
          input.ticket,
        );
      }
      reserveLocal(c, pid, ai);
      return { ...request, reservation: undefined, lease };
    })();
    function checkFresh(fresh: Context) {
      lease.verify();
      if (
        fresh.actor.id !== c.actor.id ||
        fresh.actor.session !== c.actor.session
      )
        conflict();
      const updated = checkRequest(fresh, pid, input);
      if (updated.ready.context !== ready.context) conflict();
      return updated;
    }
    try {
      let draft: Draft;
      if (reservation) {
        draft = await cloud.generate(payload(ready), reservation);
      } else {
        const model = await provider.prepare(ai.model);
        if (checked) {
          const latest = await service.provider.inspectContext(
            ai.model,
            payload(ready),
          );
          if (
            latest.digest !== checked.prompt.digest ||
            latest.content !== checked.prompt.content
          )
            conflict();
        }
        // Loading can take minutes. Verify access and task freshness before disclosing any text.
        const currentRequest = checkFresh(await service.refresh(req, c.id));
        draft = await model.generate(
          payload(currentRequest.ready),
          checked?.prompt,
        );
      }
      const fresh = await service.refresh(req, c.id);
      return db.transaction(() => {
        const updated = checkFresh(fresh);
        if (updated.ready.critique) {
          if (containsVerdict(draft.summary))
            throw new Invalid(
              "Reviewer returned an unsupported verdict. Ask for evidence and review the plan manually.",
              502,
            );
          if (draft.steps.length || !draft.summary.length)
            throw new Invalid(
              "The local reviewer returned an invalid assessment.",
              502,
            );
          service.audit(
            fresh,
            "Plan critique",
            String(input.op === "generate" ? input.critiqueOf : ""),
            ready.agent.name,
            "Ollama",
            pid,
          );
          lease.release();
          return { findings: draft.summary };
        }
        if (updated.ready.rewrite) {
          const result = taskFields
            .pick({ title: true, description: true })
            .safeParse(draft.rewrite);
          if (!result.success || !result.data.description || draft.steps.length)
            throw new Invalid(
              "Ollama returned an invalid task draft. Try a more specific correction.",
              502,
            );
          service.audit(
            fresh,
            "Task preview",
            ready.t.key,
            ready.agent.name,
            "Ollama",
            pid,
          );
          lease.release();
          return { preview: result.data };
        }
        const saved = persist(updated.ready, draft);
        service.audit(
          fresh,
          "Agent run",
          String(saved.id),
          ready.agent.name,
          ready.t.key,
          pid,
        );
        lease.release();
        return saved;
      })();
    } finally {
      lease.release();
    }
  }

  function loadReview(c: Context, pid: number, parentId: number) {
    const row = runRow(pid, parentId);
    if (!row) throw new Invalid("Proposal not found.", 404);
    const parent = decode(row);
    const parentBody = row.body;
    if (!parent.steps.length || parentRunId(parent))
      throw new Invalid("Only proposals can start an exchange.", 409);
    const lib = library(c.id, pid);
    const peers = service.tasks(pid);
    const task =
      row.state === "Pending"
        ? current(row, lib, c.org, service.project(pid), peers)
        : undefined;
    const supervisor = lib.agents.find((a) => a.id === row.agentId)?.supervisor;
    const candidates = task
      ? lib.agents.flatMap((a) => {
          if (a.id === row.agentId || effective(a, lib) < 1) return [];
          const chain = route(lib, a, c.org, task);
          if (!chain.length) return [];
          const routeNames = [
            lib.workspace.supervisor,
            ...chain.map((r) => r.name),
          ].filter(Boolean);
          return [
            {
              agent: a,
              target: { id: a.id, version: a.version, route: routeNames },
            },
          ];
        })
      : [];
    const reviewers = candidates
      .filter(({ agent }) => agent.skills.includes("verify"))
      .map((c) => c.target);
    const delegates = candidates
      .filter(({ agent }) => supervisor && agent.reportsTo === row.agentId)
      .map((c) => c.target);
    function prepareReply(input: ReviewRequest) {
      const recipient = lib.agents.find((a) => a.id === input.recipientId);
      const asking = input.kind === "delegation";
      const eligible = asking ? delegates : reviewers;
      if (
        !task ||
        !recipient ||
        !eligible.some((a) => a.id === recipient.id) ||
        (asking && input.recipientVersion !== recipient.version)
      )
        conflict();
      const ready = prepare(
        asking ? "question.delegated" : "review.requested",
        lib,
        recipient,
        c.org,
        task,
        peers,
        c.me,
        input.notes,
        parentId,
      );
      // Build the two payloads independently. A direct report never gets the plan.
      const outgoing = asking
        ? { ...payload(ready), question: input.question }
        : {
            ...payload(ready),
            review: {
              question: input.question,
              steps: parent.steps.map(
                ({ title, phase, description, needs }) => ({
                  title,
                  phase,
                  description,
                  needs,
                }),
              ),
            },
          };
      return {
        scope: JSON.stringify([parentId, parentBody, ready.context]),
        payload: outgoing,
        save: (draft: Draft | ReturnType<typeof propose>) =>
          persist(ready, draft),
      };
    }
    function answer(replyId: number) {
      const reply = runRow(pid, replyId);
      if (!reply) return;
      const result = decode(reply);
      if (result.delegationOf !== parentId || reply.taskId !== parent.taskId)
        return;
      return {
        summary: result.summary,
        stale:
          !task || !current(reply, lib, c.org, service.project(pid), peers),
      };
    }
    return { parent, reviewers, delegates, prepare: prepareReply, answer };
  }

  function runRow(pid: number, runId: number) {
    return db
      .prepare("SELECT * FROM agent_runs WHERE id=? AND projectId=?")
      .get(runId, pid) as RunRow | undefined;
  }
  function stale(
    row: RunRow,
    lib: Library,
    org: Org,
    project: Project,
    peers: Task[],
  ) {
    const sourceId = parentRunId(decode(row));
    if (sourceId) {
      const parent = runRow(row.projectId, sourceId);
      return (
        !parent ||
        parent.state !== "Pending" ||
        !current(parent, lib, org, project, peers) ||
        !current(row, lib, org, project, peers)
      );
    }
    return row.state === "Pending" && !current(row, lib, org, project, peers);
  }
  app.get(path, (req, res) => {
    const queryId = z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(id)
      .optional();
    const { runId = 0, taskId = 0 } = z
      .strictObject({ runId: queryId, taskId: queryId })
      .parse(req.query);
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    const manage = access(c, pid);
    const lib = library(c.id, pid);
    const rows = db
      .prepare(
        "SELECT * FROM agent_runs WHERE projectId=? AND (id=? OR state='Pending' OR (taskId=? AND id IN (SELECT parentId FROM agent_reviews WHERE projectId=?)) OR id IN (SELECT id FROM agent_runs WHERE projectId=? ORDER BY id DESC LIMIT 30)) ORDER BY id DESC",
      )
      .all(pid, runId, taskId, pid, pid) as RunRow[];
    const peers = rows.some(
      (r) => r.state === "Pending" || parentRunId(decode(r)),
    )
      ? service.tasks(pid)
      : [];
    const project = service.project(pid);
    const runs = rows.map((row) => {
      const run = decode(row);
      const outdated = stale(row, lib, c.org, project, peers);
      // Old installations may have pending proposals against an earlier task
      // revision. Project these as history without writing on a GET.
      if (run.state === "Pending" && outdated && changedWork(row, peers))
        run.state = "Superseded";
      return { ...run, stale: outdated };
    });
    const errors = db
      .prepare(
        "SELECT agentId,lastError FROM agent_triggers WHERE projectId=? AND lastError IS NOT NULL",
      )
      .raw()
      .all(pid) as [string, string][];
    res.json({
      ...lib,
      workers: workerPolicy(pid),
      ai: settings(pid),
      cloud: cloud.budget(c),
      versions: manage ? versions(pid, true) : [],
      runs,
      triggerErrors: Object.fromEntries(errors),
    });
  });
  app.post(path, async (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    access(c, pid);
    const input = edit.parse(req.body);
    if (input.op === "warmup") {
      res.json(await warmup(c, pid, input.settingsRevision));
      return;
    }
    if (input.op === "localPreview") {
      const { scope, prompt } = await preflight(req, c, pid, input);
      res.json(recall.preview(c.actor.session, scope, prompt));
      return;
    }
    if (input.op === "preview") {
      const { scope, ready } = checkRequest(c, pid, input);
      res.json(cloud.preview(c, scope, payload(ready)));
      return;
    }
    if (input.op === "generate" || input.op === "openai") {
      res.json(await generate(req, c, pid, input));
      return;
    }
    if (input.op === "ai") {
      requireOwner(c, pid);
      if (
        input.model &&
        !(await service.provider.models()).includes(input.model)
      )
        throw new Invalid("Select an installed local Ollama model.", 409);
      const fresh = await service.refresh(req, c.id);
      db.transaction(() => {
        requireOwner(fresh, pid);
        const before = settings(pid);
        if (before.revision !== input.revision) conflict();
        db.prepare(
          "INSERT INTO agent_ai(projectId,model,dailyLimit,revision) VALUES(?,?,?,?) ON CONFLICT(projectId) DO UPDATE SET model=excluded.model,dailyLimit=excluded.dailyLimit,revision=excluded.revision",
        ).run(pid, input.model, input.dailyLimit, input.revision + 1);
        service.audit(
          fresh,
          "AI settings changed",
          "Ollama",
          before.model + " / " + before.dailyLimit,
          input.model + " / " + input.dailyLimit,
          pid,
        );
      })();
      res.json({ ok: true });
      return;
    }
    const result = db.transaction(() => {
      if (input.op === "run") {
        const { ready } = checkRequest(c, pid, input);
        const result = runRules(ready);
        service.audit(
          c,
          "Agent run",
          String(result.id),
          ready.agent.name,
          ready.t.key,
          pid,
        );
        return result;
      }
      const lib = library(c.id, pid);
      if (input.op === "decide")
        return decide(
          c,
          pid,
          lib,
          input.runId,
          input.approve,
          input.destination,
          input.confirmed,
          input.include,
        );
      check(c, "manageAgents", pid);
      if (input.op === "agent") return configure(c, pid, lib, input);
      if (input.op === "skill") {
        if (lib.skills.length >= 40)
          throw new Invalid("The project skill library is full.");
        if (
          lib.skills.some(
            (s) => s.name.toLowerCase() === input.body.name.toLowerCase(),
          )
        )
          throw new Invalid("Choose a unique skill name.");
        const key = randomUUID();
        db.prepare("INSERT INTO agent_skills VALUES(?,?,?)").run(
          pid,
          key,
          JSON.stringify(input.body),
        );
        service.audit(c, "Agent skill added", input.body.name, "", "", pid);
        return { id: key };
      }
      const workspace = input.scope === "workspace";
      if (workspace && !isOwner(c.me))
        throw new Invalid("Only owners can set workspace policy.", 403);
      const prior = lib[input.scope];
      if (prior.revision !== input.revision) conflict();
      if (workspace)
        db.prepare(
          "INSERT OR REPLACE INTO agent_workspace VALUES(?,?,?,?)",
        ).run(c.id, input.revision + 1, input.limit, input.supervisor);
      else
        db.prepare("INSERT OR REPLACE INTO agent_project VALUES(?,?,?)").run(
          pid,
          input.revision + 1,
          input.limit,
        );
      service.audit(
        c,
        "Agent policy changed",
        input.scope,
        String(prior.limit),
        String(input.limit),
        workspace ? undefined : pid,
      );
      return { ok: true };
    })();
    res.json(result);
  });

  // Triggers grant permission to draft only. No browser session or credentials are saved.
  const rules =
    "SELECT r.*,p.space FROM agent_triggers r JOIN projects p ON p.id=r.projectId";
  const fire = db.transaction(
    (rule: TriggerRow, now: number, created?: Task) => {
      const { projectId: pid, space, issuer, agentId } = rule;
      if (!created) {
        const due = db
          .prepare(
            "UPDATE agent_triggers SET nextDue=? WHERE projectId=? AND agentId=? AND nextDue<=?",
          )
          .run(now + rule.hours * hour, pid, agentId, now);
        if (!due.changes) return;
      }
      const org = service.read(space);
      const author = org.members.find(
        (m) => m.id === issuer && m.state === "Active",
      );
      if (
        !author ||
        !domainAllowed(org, author.email) ||
        !inspect(org, author, "manageAgents", String(pid)).allow ||
        !inspect(org, author, "runAgents", String(pid)).allow
      )
        return;
      if (
        requiresMfa(org, author) &&
        !db
          .prepare("SELECT twoFactorEnabled FROM user WHERE id=?")
          .pluck()
          .get(issuer)
      )
        return;
      const lib = library(space, pid);
      const agent = lib.agents.find((a) => a.id === agentId);
      if (!agent || !effective(agent, lib)) return;
      const recent = db
        .prepare(
          "SELECT taskId,created FROM agent_runs WHERE projectId=? AND agentId=? AND created>? AND json_extract(body,'$.trigger') IN ('Schedule','Task created') ORDER BY id DESC",
        )
        .all(pid, agentId, now - 24 * hour) as {
        taskId: number;
        created: number;
      }[];
      if (
        recent.length >= agent.dailyLimit ||
        (recent.length && recent[0].created + agent.cooldown * 60000 > now)
      )
        return;
      const peers = service.tasks(pid);
      const proposals = db
        .prepare(
          "SELECT * FROM agent_runs WHERE projectId=? AND agentId=? AND state='Pending'",
        )
        .all(pid, agentId) as RunRow[];
      const pending = new Set(
        proposals
          .filter((row) => !changedWork(row, peers))
          .map((row) => row.taskId),
      );
      const candidates = (created ? [created] : peers).filter(
        (t) =>
          t.state === "Active" &&
          t.stage !== "Done" &&
          !t.parentId &&
          !pending.has(t.id) &&
          (!agent.priority || agent.priority === t.priority) &&
          route(lib, agent, org, t).length,
      );
      if (!candidates.length) return;
      const last = (task: Task) =>
        recent.find((r) => r.taskId === task.id)?.created ?? 0;
      candidates.sort(
        (a, b) =>
          last(a) - last(b) ||
          priorities.indexOf(a.priority) - priorities.indexOf(b.priority),
      );
      const task = candidates[0];
      start(
        created ? "task.created" : "schedule.due",
        lib,
        agent,
        org,
        task,
        peers,
        author,
      );
      db.prepare(
        "UPDATE agent_triggers SET lastError=NULL WHERE projectId=? AND agentId=?",
      ).run(pid, agentId);
    },
  );
  function dispatch(now = Date.now(), created?: Task) {
    if (created?.parentId) return;
    const triggers = db
      .prepare(
        rules +
          (created
            ? " WHERE r.projectId=? AND r.onCreate=1"
            : " WHERE r.nextDue<=? ORDER BY r.nextDue LIMIT 50"),
      )
      .all(created?.projectId ?? now) as TriggerRow[];
    for (const rule of triggers) {
      try {
        fire(rule, now, created);
      } catch (error) {
        // A malformed task must not cancel the user's save or stall a failing timer.
        const reason =
          error instanceof Invalid
            ? error.message
            : "Automatic run failed. Review the agent settings and retry manually.";
        db.prepare(
          "UPDATE agent_triggers SET lastError=?,nextDue=COALESCE(?,nextDue) WHERE projectId=? AND agentId=?",
        ).run(
          reason,
          created ? null : now + rule.hours * hour,
          rule.projectId,
          rule.agentId,
        );
        console.error(
          "Relay automatic draft failed",
          rule.projectId,
          error instanceof Invalid ? error.status : 500,
        );
      }
    }
  }
  const stopMemory = memoryRoutes(app, db, {
    access,
    audit: service.audit,
    agents: (pid) =>
      versions(pid)
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
  });
  const recall = recallService(db);
  const { policy: workerPolicy, tick: tickJobs } = workerRoutes(
    app,
    db,
    path + "/work",
    {
      runner: service.runner,
      access,
      library,
      route,
      project: service.project,
      tasks: service.tasks,
      audit: service.audit,
      tickets: recall,
      provider,
      refresh: service.refresh,
      settings,
      reserve: reserveLocal,
      capacity: slot,
    },
  );
  reviewRoutes(app, db, path, {
    authorize: access,
    load: loadReview,
    settings,
    refresh: service.refresh,
    provider,
    tickets: recall,
    capacity: slot,
    reserve: reserveLocal,
    audit: service.audit,
  });
  const tick = () => {
    try {
      tickJobs();
    } catch {
      console.error("Relay could not evaluate worker reminders.");
    }
    try {
      dispatch();
    } catch {
      console.error("Relay could not evaluate agent schedules.");
    }
  };
  const pulse = setInterval(() => {
    try {
      slot.heartbeat();
    } catch {
      console.error("Relay could not renew worker leases.");
    }
  }, 5000);
  pulse.unref();
  const timer = setInterval(tick, 60000);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
      clearInterval(pulse);
      stopMemory();
    },
    tick,
    created: (task: Task) => {
      try {
        dispatch(Date.now(), task);
      } catch {
        console.error("Relay could not process a task creation event.");
      }
    },
  };
}
