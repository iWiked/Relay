import { repositoryService } from "./repositories";
import type { GitHub } from "./github";
import express, { type ErrorRequestHandler } from "express";
import Database from "better-sqlite3";
import { z } from "zod";
import {
  defaults,
  columns,
  workflowInput,
  task as taskSchema,
  projectInput,
  snapshot,
  taskFields,
  project as projectSchema,
  type Task,
  type TaskFields,
} from "../src/model";

import { identity, Invalid, type Config } from "./identity";
import {
  directory,
  context,
  check,
  registerProject,
  type Context,
} from "./directory";
import {
  migrateTasks,
  personalData,
  personalRoutes,
  recordChange,
  differences,
  notify,
} from "./task-data";
import type { OpenAIConfig } from "./openai";
import { ollama } from "./ai";
import { agentService } from "./agents";
import { actions, inspect } from "../src/access";
const number = z.coerce.number().int().positive();
const revision = z.number().int().positive();
export async function workspace(
  path: string,
  config: Config,
  modelProvider = ollama(),
  cloud?: OpenAIConfig,
  runner?: import("./runner").Runner,
  github?: GitHub,
) {
  const local = new URL(config.baseURL);
  if (
    !["127.0.0.1", "localhost"].includes(local.hostname) ||
    !["http:", "https:"].includes(local.protocol) ||
    local.origin !== config.baseURL
  )
    throw Error("Relay requires a local origin.");
  const db = new Database(path);
  db.exec(`
 CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT, goal TEXT, key TEXT UNIQUE, revision INTEGER DEFAULT 1);
 CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, projectId INTEGER REFERENCES projects(id), fields TEXT, creator TEXT, revision INTEGER DEFAULT 1);
 CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, projectId INTEGER REFERENCES projects(id), taskId INTEGER REFERENCES tasks(id),message TEXT,time TEXT);
 CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, taskId INTEGER REFERENCES tasks(id),author TEXT,body TEXT,time TEXT);
 CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, taskId INTEGER REFERENCES tasks(id),name TEXT,content BLOB);
 `);
  migrateTasks(db);
  const taskQuery =
    "SELECT t.*, p.key FROM tasks t JOIN projects p ON p.id=t.projectId";
  const taskRow = z.object({
    fields: z.string(),
    state: taskSchema.shape.state,
    key: z.string(),
    id: number,
    projectId: number,
    revision,
    creator: z.string(),
  });
  function decodeTask(row: unknown): Task {
    const { fields, key, ...rest } = taskRow.parse(row);
    return {
      ...taskFields.parse(JSON.parse(fields)),
      ...rest,
      key: key.split(":")[0] + "-" + rest.id,
    };
  }
  const projectCols =
    "id,name,goal,CASE WHEN instr(key,':')>0 THEN substr(key,1,instr(key,':')-1) ELSE key END as key,revision,workflow";
  function decodeProject(row: unknown) {
    const { workflow, ...rest } = projectSchema
      .omit({ columns: true })
      .extend({ workflow: z.string().nullable() })
      .parse(row);
    return projectSchema.parse({
      ...rest,
      columns: workflow ? JSON.parse(workflow) : [...columns],
    });
  }
  function read(c: Context) {
    const ids = Object.keys(c.org.projects)
      .filter((id) => inspect(c.org, c.me, "view", id).allow)
      .map(Number);
    const visible = JSON.stringify(ids);
    const inSet = " IN (SELECT value FROM json_each(?))";
    const projects = db
      .prepare(
        "SELECT " +
          projectCols +
          " FROM projects WHERE space=? AND id" +
          inSet +
          " ORDER BY id",
      )
      .all(c.id, visible)
      .map(decodeProject);
    for (const id of ids) {
      const p = c.org.projects[id];
      if (
        p.restricted ||
        c.org.sections.some((s) => s.id === p.section && s.restricted)
      )
        spaces.audit(c, "Restricted project viewed", String(id), "", "", id);
    }
    const tasks = db
      .prepare(taskQuery + " WHERE t.projectId" + inSet + " ORDER BY t.id")
      .all(visible)
      .map(decodeTask);
    return snapshot.parse({
      projects,
      tasks: tasks.filter((t) => t.state === "Active"),
      inactive: tasks.filter((t) => t.state !== "Active"),
      ...personalData(db, c.me.id, visible),
      activity: db
        .prepare(
          "SELECT * FROM activity WHERE projectId" +
            inSet +
            " ORDER BY id DESC",
        )
        .all(visible),
      comments: db
        .prepare(
          "SELECT * FROM comments WHERE taskId IN (SELECT id FROM tasks WHERE projectId" +
            inSet +
            ") ORDER BY id",
        )
        .all(visible),
      files: db
        .prepare(
          "SELECT id,taskId,name,length(content) AS size FROM files WHERE taskId IN (SELECT id FROM tasks WHERE projectId" +
            inSet +
            ")",
        )
        .all(visible),
      permissions: Object.fromEntries(
        ids.map((id) => [
          id,
          actions.filter((a) => inspect(c.org, c.me, a, String(id)).allow),
        ]),
      ),
    });
  }
  const record = recordChange.bind(null, db);
  function requireActive(t: Task) {
    if (t.state !== "Active")
      throw new Invalid("Restore this task before making changes.", 409);
  }
  function getProject(id: number) {
    const project = db
      .prepare("SELECT " + projectCols + " FROM projects WHERE id=?")
      .get(id);
    if (!project) throw new Invalid("Project not found", 404);
    return decodeProject(project);
  }
  function getTask(id: number) {
    const item = db.prepare(taskQuery + " WHERE t.id=?").get(id);
    if (!item) throw new Invalid("Task not found", 404);
    return decodeTask(item);
  }
  const createProject = db.transaction((input: unknown, c?: Context) => {
    if (c) check(c, "createProjects");
    const { name, goal, visibility, restricted } = projectInput
      .extend({
        visibility: z.enum(["Organization", "Team", "Private"]).optional(),
        restricted: z.boolean().default(false),
      })
      .parse(input);
    if (
      c &&
      restricted &&
      (c.me.role !== "Owner" || Date.now() - c.actor.created >= 600000)
    )
      throw new Invalid("A recently signed-in owner is required.", 403);
    const keys = db
      .prepare("SELECT key FROM projects WHERE space IS ?")
      .pluck()
      .all(c?.id ?? null)
      .map((k) => String(k).split(":")[0]);
    const prefix =
      name
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 3) || "PRJ";
    let key = prefix;
    for (let i = 2; keys.includes(key); i++) key = prefix + i;
    const id = Number(
      db
        .prepare("INSERT INTO projects(name,goal,key,space) VALUES(?,?,?,?)")
        .run(name, goal, c ? key + ":" + c.id : key, c?.id ?? null)
        .lastInsertRowid,
    );
    if (c) {
      registerProject(c, id);
      if (c.org.kind !== "Personal") {
        const p = c.org.projects[id];
        if (visibility && !c.org.settings.forcePrivate)
          p.visibility = visibility;
        p.restricted = restricted;
      }
      spaces.save(c);
      spaces.audit(
        c,
        "Project created",
        name,
        "",
        c.org.projects[id].visibility,
        id,
      );
    }
    record(id, null, "created " + name, c?.actor.name);
    return getProject(id);
  });
  function checkRevision(expected: number, current: number) {
    if (expected !== current)
      throw new Invalid(
        "Someone changed this item. Reload to see the latest version.",
        409,
      );
  }
  const createInput = taskFields.partial().extend({ projectId: revision });
  const patchInput = taskFields.partial().extend({ revision });
  const saveTask = db.transaction(
    (input: unknown, id?: number, c?: Context) => {
      let current: Task | undefined;
      let projectId: number, fields: TaskFields;
      if (id) {
        current = getTask(id);
        if (c) authorize(c, current.projectId, "editTasks");
        requireActive(current);
        const { revision, ...changes } = patchInput.parse(input);
        checkRevision(revision, current.revision);
        projectId = current.projectId;
        fields = taskFields.parse({
          ...taskFields.strip().parse(current),
          ...changes,
        });
      } else {
        const { projectId: project, ...changes } = createInput.parse(input);
        if (c) authorize(c, project, "createTasks");
        projectId = getProject(project).id;
        fields = taskFields.parse({ ...defaults, ...changes });
      }
      if (
        c &&
        (fields.owner !== (current?.owner ?? "") ||
          fields.team !== (current?.team ?? ""))
      )
        check(c, "assignTasks", projectId);
      if (c && c.org.kind !== "Personal") {
        if (fields.owner === "You") fields.owner = c.actor.email;
        if (
          fields.owner &&
          fields.owner !== current?.owner &&
          !c.org.members.some(
            (u) => u.email === fields.owner && u.state === "Active",
          )
        )
          throw new Invalid("Choose a current owner by email.");
        if (
          fields.team &&
          fields.team !== current?.team &&
          !c.org.teams.some((t) => t.name === fields.team)
        )
          throw new Invalid("Choose a team from the workspace.");
      }
      if (
        fields.stage !== "Backlog" &&
        !getProject(projectId).columns.includes(fields.stage)
      )
        throw new Invalid("Choose a status in this project’s workflow.");
      if (fields.start && fields.due && fields.start > fields.due)
        throw new Invalid("Due date must be on or after the start date.");
      const peers = new Map(
        (fields.parentId || fields.dependencies.length
          ? projectTasks(projectId)
          : []
        ).map((t) => [t.id, t]),
      );
      function validateLinks(first: number[], next: (t: Task) => number[]) {
        const pending = [...first],
          seen = new Set<number>();
        while (pending.length) {
          const target = pending.pop()!;
          if (target === id)
            throw new Invalid("That link would create a cycle.");
          if (seen.has(target)) continue;
          const peer = peers.get(target);
          if (!peer)
            throw new Invalid("Links must refer to tasks in this project.");
          seen.add(target);
          pending.push(...next(peer));
        }
      }
      const newLinks = [
        ...fields.dependencies.filter(
          (d) => !current?.dependencies.includes(d),
        ),
      ];
      if (fields.parentId && fields.parentId !== current?.parentId)
        newLinks.push(fields.parentId);
      if (
        newLinks.some(
          (id) => peers.has(id) && peers.get(id)?.state !== "Active",
        )
      )
        throw new Invalid("Restore inactive tasks before linking them.");
      fields.dependencies = [...new Set(fields.dependencies)];
      validateLinks(fields.parentId ? [fields.parentId] : [], (t) =>
        t.parentId ? [t.parentId] : [],
      );
      validateLinks(fields.dependencies, (t) => t.dependencies);
      if (current)
        db.prepare(
          "UPDATE tasks SET fields=?,revision=revision+1 WHERE id=?",
        ).run(JSON.stringify(fields), id);
      else
        id = Number(
          db
            .prepare(
              "INSERT INTO tasks(projectId,fields,creator) VALUES(?,?,?)",
            )
            .run(projectId, JSON.stringify(fields), c?.actor.name ?? "You")
            .lastInsertRowid,
        );
      const saved = getTask(number.parse(id));
      record(
        projectId,
        saved.id,
        !current
          ? "created " + saved.key
          : current.stage !== saved.stage
            ? "moved " + saved.key + " to " + saved.stage
            : "updated " + saved.key,
        c?.actor.name,
        current ? differences(current, saved) : "",
      );
      if (c && saved.owner && saved.owner !== current?.owner)
        notify(db, c, saved, "assignment");
      return saved;
    },
  );
  function projectTasks(id: number) {
    return db
      .prepare(taskQuery + " WHERE t.projectId=? ORDER BY t.id")
      .all(id)
      .map(decodeTask);
  }
  function updateWorkflow(
    project: z.infer<typeof projectSchema>,
    input: z.infer<typeof workflowInput>,
    c: Context,
  ) {
    const names = ["To Do", ...input.map((x) => x.name), "Done"];
    const unique = new Set(["backlog", ...names.map((n) => n.toLowerCase())]);
    if (unique.size !== names.length + 1)
      throw new Invalid(
        "Use unique column names. Backlog, To Do and Done are reserved.",
      );
    const renamed = new Map<string, string>();
    for (const { from, name } of input) {
      if (from === null) continue;
      if (!project.columns.slice(1, -1).includes(from) || renamed.has(from))
        throw new Invalid("Unknown or repeated workflow column.");
      renamed.set(from, name);
    }
    if (
      project.columns.every((n, i) => names[i] === n) &&
      names.length === project.columns.length &&
      renamed.size === input.length &&
      input.every((x) => x.from === x.name)
    )
      return;
    for (const t of projectTasks(project.id)) {
      if (["Backlog", "To Do", "Done"].includes(t.stage)) continue;
      const stage = renamed.get(t.stage);
      if (!stage)
        throw new Invalid(
          "Move all tasks out of " +
            t.stage +
            " before removing it, including archived tasks and trash.",
          409,
        );
      if (t.stage === stage) continue;
      db.prepare(
        "UPDATE tasks SET fields=json_set(fields,'$.stage',?),revision=revision+1 WHERE id=?",
      ).run(stage, t.id);
      record(
        project.id,
        t.id,
        "renamed the status of " + t.key,
        c.actor.name,
        "stage · " + t.stage + " → " + stage,
      );
    }
    // Apply swaps in one pass so two exchanged names never collapse into one.
    db.prepare(
      `UPDATE savedViews SET filters=json_set(filters,'$.status',
      (SELECT value FROM json_each(?) WHERE key=json_extract(savedViews.filters,'$.status')))
      WHERE projectId=? AND json_extract(filters,'$.status') IN (SELECT key FROM json_each(?))`,
    ).run(
      JSON.stringify(Object.fromEntries(renamed)),
      project.id,
      JSON.stringify(Object.fromEntries(renamed)),
    );
    db.prepare("UPDATE projects SET workflow=? WHERE id=?").run(
      JSON.stringify(names),
      project.id,
    );
  }
  const batchInput = z.strictObject({
    parentId: revision.optional(),
    projectId: revision,
    tasks: z
      .array(z.strictObject({ id: revision, revision }))
      .min(1)
      .max(200),
    action: z.enum(["edit", "archive", "trash", "restore"]),
    changes: taskFields
      .pick({
        priority: true,
        stage: true,
        owner: true,
        team: true,
        due: true,
        start: true,
        labels: true,
      })
      .partial()
      .optional(),
  });
  const batch = db.transaction((input: unknown, c: Context) => {
    const { tasks, projectId, parentId, changes, action } =
      batchInput.parse(input);

    authorize(c, projectId, "editTasks");
    if (new Set(tasks.map((t) => t.id)).size !== tasks.length)
      throw new Invalid("Select each task only once.");
    if (
      action === "edit" ? !changes || !Object.keys(changes).length : !!changes
    )
      throw new Invalid("Choose fields for an edit only.");
    if (parentId) {
      const parent = getTask(parentId);
      if (parent.projectId !== projectId || parent.state !== "Active")
        throw new Invalid(
          "Reload the parent task before managing subtasks.",
          409,
        );
    }
    const selected = tasks.map((ref) => {
      const t = getTask(ref.id);
      if (t.projectId !== projectId) throw new Invalid("Task not found", 404);
      if (parentId && t.parentId !== parentId)
        throw new Invalid("Select direct subtasks of this parent only.", 409);
      checkRevision(ref.revision, t.revision);
      return t;
    });
    for (const t of selected) {
      if (action === "edit") {
        saveTask({ ...changes, revision: t.revision }, t.id, c);
        continue;
      }
      const state =
        action === "archive"
          ? "Archived"
          : action === "trash"
            ? "Trash"
            : "Active";
      if (state === t.state || (state === "Archived" && t.state !== "Active"))
        throw new Invalid("Reload to check the current task state.", 409);
      db.prepare("UPDATE tasks SET state=?,revision=revision+1 WHERE id=?").run(
        state,
        t.id,
      );
      record(
        projectId,
        t.id,
        {
          archive: "archived ",
          trash: "moved to trash ",
          restore: "restored ",
        }[action] + t.key,
        c.actor.name,
        t.state + " → " + state,
      );
    }
    return { count: selected.length };
  });
  const duplicate = db.transaction((id: number, input: unknown, c: Context) => {
    const root = getTask(id);
    authorize(c, root.projectId, "createTasks");
    requireActive(root);
    const options = z
      .strictObject({ revision, subtasks: z.boolean() })
      .parse(input);
    checkRevision(options.revision, root.revision);
    const peers = projectTasks(root.projectId).filter(
      (t) => t.state === "Active",
    );
    const active = new Set(peers.map((t) => t.id));
    const children = new Map<number, Task[]>();
    for (const t of peers) {
      if (t.parentId === null) continue;
      const group = children.get(t.parentId) ?? [];
      group.push(t);
      children.set(t.parentId, group);
    }
    const tree = [root];
    if (options.subtasks)
      for (const t of tree) {
        for (const child of children.get(t.id) ?? []) tree.push(child);
        if (tree.length > 200)
          throw new Invalid("Copy up to 200 tasks at a time.");
      }
    // Create every target before remapping links, including dependencies on later siblings.
    const ids = new Map<number, number>();
    const assign = inspect(
      c.org,
      c.me,
      "assignTasks",
      String(root.projectId),
    ).allow;
    for (const t of tree) {
      const fields = taskFields.strip().parse(t);
      if (!assign) {
        fields.owner = "";
        fields.team = "";
      }
      if (
        c.org.kind !== "Personal" &&
        !c.org.members.some(
          (m) => m.state === "Active" && m.email === fields.owner,
        )
      )
        fields.owner = "";
      const created = saveTask(
        {
          ...fields,
          title: t.id === id ? ("Copy of " + t.title).slice(0, 180) : t.title,
          projectId: t.projectId,
          parentId: null,
          dependencies: [],
        },
        undefined,
        c,
      );
      ids.set(t.id, created.id);
    }
    const remap = (link: number) => ids.get(link) ?? link;
    for (const t of tree) {
      const copy = ids.get(t.id)!;
      const fields = taskFields.strip().parse(getTask(copy));
      fields.parentId =
        t.parentId && active.has(t.parentId) ? remap(t.parentId) : null;
      fields.dependencies = t.dependencies
        .filter((d) => active.has(d))
        .map(remap);
      db.prepare("UPDATE tasks SET fields=? WHERE id=?").run(
        JSON.stringify(fields),
        copy,
      );
      record(t.projectId, copy, "copied from " + t.key, c.actor.name);
    }
    return getTask(ids.get(id)!);
  });
  const app = express();
  app.use((req, res, next) => {
    // Apply to the HTML shell, account callbacks and errors as well as JSON.
    res.removeHeader("X-Powered-By");
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "strict-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    });
    if (
      req.headers.host !== local.host ||
      req.protocol + ":" !== local.protocol ||
      (req.headers.origin && req.headers.origin !== local.origin)
    ) {
      throw new Invalid("Local access only", 403);
    }
    next();
  });
  const { auth, actor } = await identity(app, db, config);
  app.use("/api", express.json({ limit: "128kb" }));
  const spaces = directory(app, db, config, actor, (c, id, field, before) => {
    const saved = getTask(id);
    record(
      saved.projectId,
      id,
      "updated " + saved.key,
      c.actor.name,
      differences({ ...saved, [field]: before }, saved),
    );
    if (field === "owner" && saved.owner && saved.state === "Active")
      notify(db, c, saved, "assignment");
  });
  function authorize(
    c: Context,
    pid: number,
    action: (typeof actions)[number],
  ) {
    if (!inspect(c.org, c.me, "view", String(pid)).allow)
      throw new Invalid("Project not found", 404);
    check(c, action, pid);
  }
  const repositories = repositoryService(
    app,
    db,
    config.baseURL,
    actor,
    spaces,
    github,
  );
  const agents = agentService(app, db, {
    provider: modelProvider,
    runner,
    cloud,
    refresh: async (req, space) => spaces.current(await actor(req), space),
    project: getProject,
    tasks: projectTasks,
    create: (input, c) => saveTask(input, undefined, c),
    update: (id, input, c) => saveTask(input, id, c),
    read: spaces.read,
    audit: spaces.audit,
  });
  personalRoutes(app, db, (c, pid) => authorize(c, pid, "view"));
  app.get("/api/workspace", (_, res) => res.json(read(context(res))));
  app.post("/api/projects", (req, res) =>
    res.status(201).json(createProject(req.body, context(res))),
  );
  app.patch("/api/projects/:id", (req, res) => {
    const c = context(res);
    authorize(c, number.parse(req.params.id), "editProjects");
    const current = getProject(number.parse(req.params.id));
    const data = projectInput
      .extend({ goal: projectInput.shape.goal.removeDefault() })
      .partial()
      .extend({ revision, columns: workflowInput.optional() })
      .parse(req.body);
    checkRevision(data.revision, current.revision);
    db.transaction(() => {
      if (data.columns) updateWorkflow(current, data.columns, c);
      db.prepare(
        "UPDATE projects SET name=?,goal=?,revision=revision+1 WHERE id=?",
      ).run(data.name ?? current.name, data.goal ?? current.goal, current.id);
      record(current.id, null, "updated project settings", c.actor.name);
    })();
    res.json(getProject(current.id));
  });
  app.post("/api/tasks", (req, res) => {
    const task = saveTask(req.body, undefined, context(res));
    agents.created(task);
    res.status(201).json(task);
  });
  app.post("/api/tasks/batch", (req, res) =>
    res.json(batch(req.body, context(res))),
  );
  app.post("/api/tasks/:id/duplicate", (req, res) =>
    res
      .status(201)
      .json(duplicate(number.parse(req.params.id), req.body, context(res))),
  );
  app.patch("/api/tasks/:id", (req, res) =>
    res.json(saveTask(req.body, number.parse(req.params.id), context(res))),
  );
  app.post("/api/tasks/:id/comments", (req, res) => {
    const t = getTask(number.parse(req.params.id));
    const c = context(res);
    authorize(c, t.projectId, "comment");
    requireActive(t);
    const { body } = z
      .strictObject({ body: z.string().trim().min(1).max(5000) })
      .parse(req.body);
    db.transaction(() => {
      db.prepare(
        "INSERT INTO comments(taskId,author,body,time) VALUES(?,?,?,?)",
      ).run(t.id, c.actor.name, body, new Date().toISOString());
      notify(db, c, t, "mention", body);
      record(t.projectId, t.id, "commented on " + t.key, c.actor.name);
    })();
    res.status(201).json({ ok: true });
  });
  app.post(
    "/api/tasks/:id/files",
    express.raw({ limit: "10mb" }),
    async (req, res) => {
      // Recheck both identity and current permissions after streaming the file.
      const c = spaces.current(await actor(req), context(res).id);
      const t = getTask(number.parse(req.params.id));
      authorize(c, t.projectId, "attach");
      requireActive(t);
      const name = z
        .string()
        .trim()
        .min(1)
        .max(240)
        .regex(/^[^\\/\x00-\x1f]+$/)
        .parse(req.query.name);
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        throw new Invalid("Select a nonempty file up to 10 MB.");
      db.transaction(() => {
        db.prepare("INSERT INTO files(taskId,name,content) VALUES(?,?,?)").run(
          t.id,
          name,
          req.body,
        );
        record(t.projectId, t.id, "attached a file to " + t.key, c.actor.name);
      })();
      res.status(201).json({ ok: true });
    },
  );
  app.get("/api/files/:id", (req, res) => {
    const pid = db
      .prepare(
        "SELECT t.projectId FROM files f JOIN tasks t ON t.id=f.taskId WHERE f.id=?",
      )
      .pluck()
      .get(number.parse(req.params.id));
    if (!pid) throw new Invalid("Attachment not found", 404);
    const c = context(res);
    authorize(c, Number(pid), "view");
    spaces.audit(
      c,
      "Attachment downloaded",
      req.params.id,
      "",
      "",
      Number(pid),
    );
    const file = db
      .prepare("SELECT name,content FROM files WHERE id=?")
      .get(number.parse(req.params.id));
    if (!file) throw new Invalid("Attachment not found", 404);
    const { name, content } = z
      .object({ name: z.string(), content: z.instanceof(Buffer) })
      .parse(file);
    res.attachment(name).type("application/octet-stream").send(content);
  });
  app.use("/api", () => {
    throw new Invalid("Unknown endpoint", 404);
  });
  const errors: ErrorRequestHandler = (err, req, res, _next) => {
    if (res.headersSent) {
      console.error("Relay response interrupted after headers were sent.");
      res.destroy();
      return;
    }
    if (err instanceof z.ZodError) {
      const issue = err.issues[0];
      res.status(400).json({
        error: [issue.path.join("."), issue.message]
          .filter(Boolean)
          .join(" — "),
      });
      return;
    }
    if (err instanceof Invalid) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err.status === 413 || err.status === 400) {
      res.status(err.status).json({
        error:
          err.status === 413
            ? "File or request is too large"
            : "Invalid request",
      });
      return;
    }
    // Route templates are static. Never log the URL, request body or raw error.
    console.error(
      "Relay request failed",
      req.method,
      req.route?.path ?? "middleware",
    );
    res.status(500).json({ error: "Could not complete request" });
  };
  app.use(errors);
  return {
    app,
    auth,
    spaces,
    tickRepositories: repositories.tick,
    tickAgents: agents.tick,
    close: () => {
      repositories.stop();
      agents.stop();
      spaces.stop();
      db.close();
    },
    createProject,
    saveTask,
  };
}
