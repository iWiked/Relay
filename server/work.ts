import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { z } from "zod";
import { isOwner, inspect, type Org } from "../src/access";
import { effective, type Agent, type Library, type Run } from "../src/agents";
import type { Project, Task } from "../src/model";
import type {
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
const assignment = {
  taskId: id,
  revision: id,
  agentId: z.string().min(1).max(64),
  version: id,
  criterion: z.string().trim().max(400),
  includeDescription: z.boolean(),
  requestId: z.uuid(),
};
const commands = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("policy"),
    revision: z.number().int().nonnegative(),
    enabled: z.boolean(),
  }),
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
type Services = {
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
) {
  const items = new Map<string, ChecklistItem>();
  function add(value: string, source: string) {
    const text = value.trim();
    const item = items.get(text) ?? { text, sources: [] as string[] };
    if (!item.sources.includes(source)) item.sources.push(source);
    items.set(text, item);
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
  s: Services,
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
 SELECT r.id,idx.key,t.id FROM agent_runs r JOIN json_each(r.decision,'$.created') idx
 JOIN tasks t ON t.id=idx.value AND t.projectId=r.projectId
 WHERE r.state='Approved'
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
  function policy(pid: number): WorkerPolicy {
    const row = db
      .prepare("SELECT enabled,revision FROM worker_policy WHERE projectId=?")
      .get(pid) as { enabled: number; revision: number } | undefined;
    return { enabled: !!row?.enabled, revision: row?.revision ?? 0 };
  }
  // Recover the original approval even outside the library's recent runs.
  function origin(pid: number, taskId: number) {
    const row = db
      .prepare(
        `SELECT r.id,r.taskId,r.body,w.step
 FROM worker_steps w JOIN agent_runs r ON r.id=w.runId
 WHERE r.projectId=? AND r.state='Approved' AND w.taskId=?`,
      )
      .get(pid, taskId) as
      { id: number; taskId: number; body: string; step: number } | undefined;
    if (!row) return;
    const step = (JSON.parse(row.body) as Run).steps[row.step];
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
      needs: step.needs.map((i) => siblings.get(i)),
    };
  }
  function load(c: Context, pid: number, taskId: number) {
    const lib = s.library(c.id, pid),
      project = s.project(pid),
      config = policy(pid);
    const tasks = new Map(s.tasks(pid).map((t) => [t.id, t]));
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
    function blocked(t: Task) {
      if (!source || !parent || parent.id !== t.parentId)
        return "Choose a subtask still linked to its approved plan.";
      if (t.stage === "Done" || parent.stage === "Done")
        return "The subtask and its parent must be unfinished.";
      if (source.needs.some((d) => !d || !t.dependencies.includes(d)))
        return "Restore the prerequisite links from the approved plan.";
      const blockers = deps.filter(
        (d) => d?.state !== "Active" || d.stage !== "Done",
      );
      if (blockers.length)
        return (
          "Complete or restore prerequisites first · " +
          blockers.map((d) => d?.key ?? "missing task").join(", ")
        );
      if (!config.enabled)
        return "A workspace owner can enable checklist workers in Agents.";
      return "";
    }
    const blocker = blocked(task);
    const choices = lib.agents.map((agent) => {
      const chain = s.route(lib, agent, c.org, task);
      const reason = !agent.checklist
        ? "Checklist permission required"
        : !chain.length
          ? "Outside the task team"
          : effective(agent, lib) < 2
            ? "Requires level 2"
            : "";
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
      return { agent, chain, snapshot: digest(inputs), inputs, reason };
    });
    const rows = db
      .prepare(
        "SELECT id,created,revision,requester,snapshot,result,decision FROM worker_checklists WHERE projectId=? AND taskId=? ORDER BY id DESC",
      )
      .all(pid, taskId) as Stored[];
    const history = rows.map((row): WorkerRecord => {
      const result: Checklist = JSON.parse(row.result);
      const match = choices.find((x) => x.agent.id === result.agentId);
      return {
        ...result,
        id: row.id,
        created: row.created,
        revision: row.revision,
        by: row.requester,
        stale:
          blocker ||
          match?.reason ||
          (match?.snapshot !== row.snapshot
            ? "The task, worker route or policy changed."
            : ""),
        decision: row.decision ? JSON.parse(row.decision) : null,
      };
    });
    const canAssign = (["runAgents", "editTasks"] as const).every(
      (action) => inspect(c.org, c.me, action, String(pid)).allow,
    );
    const activity: WorkerActivity = {
      enabled: config.enabled,
      canAssign,
      taskId,
      revision: task.revision,
      title: task.title,
      blocker,
      source:
        source && parent
          ? {
              runId: source.runId,
              step: source.step,
              title: source.title,
              parentKey: parent.key,
            }
          : null,
      workers: choices.map(({ agent, reason }) => ({
        id: agent.id,
        name: agent.name,
        version: agent.version,
        reason,
      })),
      history,
    };
    return { activity, choices, task, lib, project };
  }
  const taskQuery = z.strictObject({
    taskId: z.string().regex(/^\d+$/).transform(Number).pipe(id),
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
  app.get(path, (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    s.access(c, pid);
    const { taskId } = taskQuery.parse(req.query);
    res.json(load(c, pid, taskId).activity);
  });
  function submit(c: Context, pid: number, input: z.infer<typeof commands>) {
    s.access(c, pid);
    if (input.op === "policy") {
      if (!isOwner(c.me))
        throw new Invalid("Only owners can enable workers.", 403);
      const before = policy(pid);
      if (before.revision !== input.revision) changed();
      db.prepare(
        "INSERT INTO worker_policy(projectId,revision,enabled) VALUES(?,?,?) ON CONFLICT(projectId) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled",
      ).run(pid, input.revision + 1, Number(input.enabled));
      s.audit(
        c,
        "Worker policy changed",
        String(pid),
        String(before.enabled),
        String(input.enabled),
        pid,
      );
      return policy(pid);
    }
    check(c, "runAgents", pid);
    check(c, "editTasks", pid);
    const { task, activity, choices, lib, project } = load(
      c,
      pid,
      input.taskId,
    );
    if (input.op === "decide") {
      const item = activity.history.find((h) => h.id === input.id);
      if (
        !item ||
        item.revision !== input.revision ||
        item.decision ||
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
        "Worker checklist decided",
        String(item.id),
        "Pending",
        decision.accepted ? "Accepted" : "Rejected",
        pid,
      );
      return { id: item.id };
    }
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
    const { agent, chain, snapshot } = choice;
    const result: Checklist = {
      agent: agent.name,
      inputs: choice.inputs,
      agentId: agent.id,
      version: agent.version,
      route: [lib.workspace.supervisor, ...chain.map((a) => a.name)].filter(
        Boolean,
      ),
      title: task.title,
      includeDescription: input.includeDescription,
      checks: checklist(task, lib, agent, input),
    };
    const content = JSON.stringify(result);
    if (Buffer.byteLength(content) > 8192)
      throw new Invalid(
        "The checklist exceeds 8 KiB. Narrow the task or exclude its description.",
      );
    const prompt = { model: "Checklist", digest: snapshot, content };
    const scope = JSON.stringify([
      "checklist",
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
    s.tickets.confirm(c.actor.session, scope, prompt, input.ticket);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO worker_checklists(projectId,taskId,runId,requestId,receipt,snapshot,requester,created,result)
 VALUES(?,?,?,?,?,?,?,?,?)`,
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
  app.post(path, (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    const input = commands.parse(req.body);
    res.json(db.transaction(() => submit(c, pid, input)).immediate());
  });
  return policy;
}
