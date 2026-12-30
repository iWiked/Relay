import type Database from "better-sqlite3";
import type { Express } from "express";
import { z } from "zod";
import { inspect } from "../src/access";
import { savedView, taskFields, type Task } from "../src/model";
import { context, type Context } from "./directory";
import { Invalid } from "./identity";

export function migrateTasks(db: Database.Database) {
  db.transaction(() => {
    for (const [table, field, definition] of [
      ["tasks", "state", "TEXT NOT NULL DEFAULT 'Active'"],
      ["projects", "workflow", "TEXT"],
      ["activity", "details", "TEXT NOT NULL DEFAULT ''"],
    ]) {
      if (
        !db
          .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?")
          .get(table, field)
      )
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} ${definition}`);
    }
    db.exec(`
 CREATE TABLE IF NOT EXISTS savedViews (
 userId TEXT NOT NULL, projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE,
 mode TEXT NOT NULL, name TEXT NOT NULL, filters TEXT NOT NULL, PRIMARY KEY(userId,projectId,mode,name));
 CREATE TABLE IF NOT EXISTS notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT NOT NULL, taskId INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
 message TEXT NOT NULL, time TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(userId,taskId);
 CREATE INDEX IF NOT EXISTS tasks_project ON tasks(projectId);`);
  })();
}

export function recordChange(
  db: Database.Database,
  projectId: number,
  taskId: number | null,
  message: string,
  actor = "You",
  details = "",
) {
  db.prepare(
    "INSERT INTO activity(projectId,taskId,message,time,actor,details) VALUES(?,?,?,?,?,?)",
  ).run(projectId, taskId, message, new Date().toISOString(), actor, details);
}
export function differences(before: Task, after: Task) {
  const display = (value: Task[keyof Task]) =>
    Array.isArray(value) ? value.join(", ") || "None" : value || "None";
  return taskFields
    .keyof()
    .options.filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    )
    .map((k) => k + " · " + display(before[k]) + " → " + display(after[k]))
    .join("\n");
}
export function notify(
  db: Database.Database,
  c: Context,
  t: Task,
  kind: "assignment" | "mention",
  body = "",
) {
  const handles = new Set(
    [...body.matchAll(/(?:^|[^\w@])@([a-z][a-z0-9_]{2,23})\b/gi)].map((m) =>
      m[1].toLowerCase(),
    ),
  );
  if (kind === "mention" && !handles.size) return;
  const username = db.prepare("SELECT username FROM user WHERE id=?").pluck();
  for (const m of c.org.members) {
    if (m.id === c.me.id || m.state !== "Active") continue;
    if (
      kind === "assignment"
        ? m.email !== t.owner
        : !handles.has(String(username.get(m.id)))
    )
      continue;
    if (!inspect(c.org, m, "view", String(t.projectId)).allow) continue;
    const message =
      c.actor.name +
      (kind === "assignment" ? " assigned you " : " mentioned you on ") +
      t.key;
    db.prepare(
      "INSERT INTO notifications(userId,taskId,message,time) VALUES(?,?,?,?)",
    ).run(m.id, t.id, message, new Date().toISOString());
  }
}

export function personalData(
  db: Database.Database,
  user: string,
  visible: string,
) {
  const views = db
    .prepare(
      "SELECT projectId,mode,name,filters FROM savedViews WHERE userId=? AND projectId IN (SELECT value FROM json_each(?)) ORDER BY name",
    )
    .all(user, visible)
    .map((row) => {
      const { filters, ...rest } = savedView
        .extend({ filters: z.string() })
        .parse(row);
      return { ...rest, filters: JSON.parse(filters) };
    });
  const notifications = db
    .prepare(
      `SELECT n.id,taskId,message,time,seen FROM notifications n JOIN tasks t ON n.taskId=t.id
 WHERE n.userId=? AND t.state='Active' AND t.projectId IN (SELECT value FROM json_each(?)) ORDER BY n.id DESC`,
    )
    .all(user, visible);
  return { views, notifications };
}
export function personalRoutes(
  app: Express,
  db: Database.Database,
  view: (c: Context, pid: number) => void,
) {
  app.post("/api/views", (req, res) => {
    const c = context(res);
    const data = savedView
      .extend({ remove: z.boolean().optional() })
      .parse(req.body);
    view(c, data.projectId);
    const key = [c.me.id, data.projectId, data.mode, data.name];
    if (data.remove)
      db.prepare(
        "DELETE FROM savedViews WHERE userId=? AND projectId=? AND mode=? AND name=?",
      ).run(...key);
    else
      db.prepare(
        "INSERT INTO savedViews(userId,projectId,mode,name,filters) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET filters=excluded.filters",
      ).run(...key, JSON.stringify(data.filters));
    res.json({ ok: true });
  });
  app.post("/api/notifications/read", (req, res) => {
    const c = context(res);
    const { id } = z
      .strictObject({ id: z.number().int().positive() })
      .parse(req.body);
    const pid = db
      .prepare(
        "SELECT t.projectId FROM notifications n JOIN tasks t ON n.taskId=t.id WHERE n.userId=? AND n.id=?",
      )
      .pluck()
      .get(c.me.id, id);
    if (!pid) throw new Invalid("Notification not found", 404);
    view(c, Number(pid));
    db.prepare("UPDATE notifications SET seen=1 WHERE userId=? AND id=?").run(
      c.me.id,
      id,
    );
    res.json({ ok: true });
  });
}
