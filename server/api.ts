import express, { type ErrorRequestHandler } from "express";
import Database from "better-sqlite3";
import { z } from "zod";
import {
  defaults,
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
import { actions, inspect } from "../src/access";
const number = z.coerce.number().int().positive();
const revision = z.number().int().positive();
export async function workspace(path: string, config: Config) {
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
  const taskQuery =
    "SELECT t.*, p.key FROM tasks t JOIN projects p ON p.id=t.projectId";
  const taskRow = z.object({
    fields: z.string(),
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
    "id,name,goal,CASE WHEN instr(key,':')>0 THEN substr(key,1,instr(key,':')-1) ELSE key END as key,revision";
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
      .all(c.id, visible);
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
      tasks,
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
  function record(
    projectId: number,
    taskId: number | null,
    message: string,
    actor = "You",
  ) {
    db.prepare(
      "INSERT INTO activity(projectId,taskId,message,time,actor) VALUES(?,?,?,?,?)",
    ).run(projectId, taskId, message, new Date().toISOString(), actor);
  }
  function getProject(id: number) {
    const project = db
      .prepare("SELECT " + projectCols + " FROM projects WHERE id=?")
      .get(id);
    if (!project) throw new Invalid("Project not found", 404);
    return projectSchema.parse(project);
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
      if (fields.start && fields.due && fields.start > fields.due)
        throw new Invalid("Due date must be on or after the start date.");
      const peers = new Map(
        db
          .prepare(taskQuery + " WHERE t.projectId=?")
          .all(projectId)
          .map(decodeTask)
          .map((t) => [t.id, t]),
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
      );
      return saved;
    },
  );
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
  const spaces = directory(app, db, config, actor);
  function authorize(
    c: Context,
    pid: number,
    action: (typeof actions)[number],
  ) {
    if (!inspect(c.org, c.me, "view", String(pid)).allow)
      throw new Invalid("Project not found", 404);
    check(c, action, pid);
  }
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
      .extend({ revision })
      .parse(req.body);
    checkRevision(data.revision, current.revision);
    db.transaction(() => {
      db.prepare(
        "UPDATE projects SET name=?,goal=?,revision=revision+1 WHERE id=?",
      ).run(data.name ?? current.name, data.goal ?? current.goal, current.id);
      record(current.id, null, "updated project settings", c.actor.name);
    })();
    res.json(getProject(current.id));
  });
  app.post("/api/tasks", (req, res) =>
    res.status(201).json(saveTask(req.body, undefined, context(res))),
  );
  app.patch("/api/tasks/:id", (req, res) =>
    res.json(saveTask(req.body, number.parse(req.params.id), context(res))),
  );
  app.post("/api/tasks/:id/comments", (req, res) => {
    const t = getTask(number.parse(req.params.id));
    const c = context(res);
    authorize(c, t.projectId, "comment");
    const { body } = z
      .strictObject({ body: z.string().trim().min(1).max(5000) })
      .parse(req.body);
    db.transaction(() => {
      db.prepare(
        "INSERT INTO comments(taskId,author,body,time) VALUES(?,?,?,?)",
      ).run(t.id, c.actor.name, body, new Date().toISOString());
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
    close: () => {
      spaces.stop();
      db.close();
    },
    createProject,
    saveTask,
  };
}
