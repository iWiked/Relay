import { workerSlot } from "./capacity";
import { workerRoutes } from "./work";
import { reviewRoutes } from "./reviews";
import type { ReviewRequest } from "../src/reviews";
import { memoryRoutes } from "./memory";
import { recallService, selection } from "./recall";
import type { NoteRef } from "../src/memory";
import { cloudProvider, type OpenAIConfig } from "./openai";
import { randomUUID } from "node:crypto";
import { modelInput, localName, type ModelProvider, type Draft } from "./ai";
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
import { priorities, type Task, type Project } from "../src/model";
import { context, type Context, check } from "./directory";
import { Invalid } from "./identity";
import { recordChange } from "./task-data";
import { propose, validateGraph } from "./planner";

const id = z.number().int().positive();
const identifier = z.string().min(1).max(64);
const hour = 3600000;
const manual = { agentId: identifier, taskId: id, revision: id, version: id };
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
      agentId: identifier,
      taskId: id,
      revision: id,
      version: id,
      settingsRevision: id,
      notes: selection.optional(),
      ticket: z.uuid().optional(),
    })
    .refine(
      (x) => !!x.notes === !!x.ticket,
      "Preview selected notes before sending.",
    ),
  z.strictObject({ op: z.literal("decide"), runId: id, approve: z.boolean() }),
]);
type Services = {
  runner?: import("./runner").Runner;
  provider: ModelProvider;
  cloud?: OpenAIConfig;
  refresh: (req: Request, space: number) => Promise<Context>;
  project: (pid: number) => Project;
  tasks: (pid: number) => Task[];
  create: (input: unknown, c: Context) => Task;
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
  function fingerprint(
    lib: Library,
    chain: Agent[],
    project: Project,
    t: Task,
    peers: Task[],
  ) {
    return JSON.stringify([
      lib.workspace.revision,
      lib.project.revision,
      chain.map((a) => [a.id, a.version]),
      project.revision,
      t.revision,
      peers
        .filter((p) => p.parentId === t.id || t.dependencies.includes(p.id))
        .map((p) => [p.id, p.revision]),
    ]);
  }
  function start(...args: Parameters<typeof prepare>) {
    return runRules(prepare(...args));
  }
  function runRules(prepared: ReturnType<typeof prepare>) {
    return persist(
      prepared,
      propose(
        prepared.agent,
        prepared.lib.skills,
        prepared.t,
        prepared.project,
        prepared.peers,
        prepared.planning,
      ),
    );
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
    const planning = cap === 2 && !replyTo;
    const path = [lib.workspace.supervisor, ...chain.map((a) => a.name)].filter(
      Boolean,
    );
    const context = fingerprint(lib, chain, project, t, peers);
    const texts = notes ? recall.resolve(pid, agent.id, notes) : undefined;
    if (notes && !texts)
      throw new Invalid(
        "A note changed, expired or is unavailable to this agent. Choose context again.",
        409,
      );
    if (
      planning &&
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
  function persist(
    prepared: ReturnType<typeof prepare>,
    output: ReturnType<typeof propose> | Draft,
  ) {
    const { context, events, t, agent, pid, planning, path, event, actor } =
      prepared;
    const { steps, summary } = output;
    if (planning) validateGraph(steps);
    events.push(planning ? "plan.proposed" : "advice.ready");
    const body: SavedProposal = {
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
    return { id: Number(result.lastInsertRowid) };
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
    const reply = !!parentRunId(decode(row));
    if (!task || !agent || effective(agent, lib) < (reply ? 1 : 2)) return;
    const chain = route(lib, agent, org, task);
    if (
      chain.length &&
      available(row.projectId, row.agentId, row.body) &&
      fingerprint(lib, chain, project, task, peers) ===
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
  ) {
    check(c, "runAgents", pid);
    check(c, "createTasks", pid);
    const row = runRow(pid, runId);
    if (!row) throw new Invalid("Plan not found", 404);
    if (row.state !== "Pending") conflict();
    const run = decode(row);
    const created: number[] = [];
    if (approve) {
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
      for (const step of run.steps) {
        const child = service.create(
          {
            projectId: pid,
            title: step.title,
            description: step.description,
            parentId: task.id,
            stage: "Backlog",
            priority: task.priority,
            dependencies: step.needs.map((i) => created[i]),
          },
          c,
        );
        db.prepare(
          "INSERT INTO worker_steps(runId,step,taskId) VALUES(?,?,?)",
        ).run(runId, created.length, child.id);
        created.push(child.id);
      }
    }
    const state = approve ? "Approved" : "Rejected";
    db.prepare("UPDATE agent_runs SET state=?,decision=? WHERE id=?").run(
      state,
      JSON.stringify({ by: c.actor.name, at: Date.now(), created }),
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
    return { created };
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
    const ready = prepare(
      "run.requested",
      lib,
      agent,
      c.org,
      task,
      peers,
      c.me,
      "notes" in input ? input.notes : undefined,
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
  function payload(ready: ReturnType<typeof prepare>) {
    return modelInput(
      ready.agent,
      ready.lib.skills,
      ready.t,
      ready.project,
      ready.planning,
      ready.texts,
    );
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
            review: { question: input.question, steps: parent.steps },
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
    const runs = rows.map((row) => ({
      ...decode(row),
      stale: stale(row, lib, c.org, project, peers),
    }));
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
        return decide(c, pid, lib, input.runId, input.approve);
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
      const pending = new Set(
        db
          .prepare(
            "SELECT taskId FROM agent_runs WHERE projectId=? AND agentId=? AND state='Pending'",
          )
          .pluck()
          .all(pid, agentId),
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
