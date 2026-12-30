import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isOwner } from "../src/access";
import {
  noteLimit,
  noteLength,
  retentionDays,
  type MemoryNote,
  type MemorySnapshot,
  type RetentionDays,
  type RetentionPreview,
} from "../src/memory";
import { context, check, type Context } from "./directory";
import { Invalid } from "./identity";
import type { Express } from "express";

const day = 86400000;
const id = z.number().int().positive();
const base = { projectId: id, revision: z.number().int().nonnegative() };
const days = z.literal(retentionDays);
const edit = z.discriminatedUnion("op", [
  z.strictObject({
    ...base,
    op: z.literal("save"),
    text: z.string().trim().min(1).max(noteLength),
    agentId: z.string().min(1).max(64).nullable(),
    sourceId: id.nullable(),
    replaceId: id.optional(),
  }),
  z.strictObject({ ...base, op: z.literal("forget"), id }),
  z.strictObject({ ...base, op: z.literal("preview"), days }),
  z.strictObject({
    ...base,
    op: z.literal("retention"),
    days,
    ticket: z.uuid(),
  }),
]);
type Services = {
  access: (c: Context, pid: number) => boolean;
  agents: (pid: number) => MemorySnapshot["agents"];
  audit: (
    c: Context,
    event: string,
    target: string,
    previous: string,
    next: string,
    pid: number,
  ) => void;
};
function conflict(): never {
  throw new Invalid("Memory has changed. Refresh memory and try again.", 409);
}

export function memoryRoutes(
  app: Express,
  db: Database.Database,
  service: Services,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS agent_memory(
 projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,days INTEGER NOT NULL CHECK(days IN (0,7,30,90)));
 CREATE TABLE IF NOT EXISTS agent_notes(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 agentId TEXT,sourceId INTEGER REFERENCES agent_runs(id) ON DELETE CASCADE,
 authorId TEXT NOT NULL,author TEXT NOT NULL,text TEXT NOT NULL,
 created INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS agent_notes_project ON agent_notes(projectId,created,id);
 CREATE INDEX IF NOT EXISTS agent_notes_expiry ON agent_notes(expires);
 CREATE INDEX IF NOT EXISTS agent_notes_source ON agent_notes(sourceId);
 `);
  const purge = db.prepare("DELETE FROM agent_notes WHERE expires<=?");
  purge.run(Date.now());
  const tickets = new Map<
    string,
    RetentionPreview & { projectId: number; revision: number; expires: number }
  >();
  function cleanup() {
    const now = Date.now();
    for (const [session, entry] of tickets)
      if (entry.expires <= now) tickets.delete(session);
    try {
      purge.run(now);
    } catch {
      console.error("Relay could not purge expired memory notes.");
    }
  }

  function read(pid: number, now: number): MemorySnapshot {
    const settings = db
      .prepare("SELECT revision,days FROM agent_memory WHERE projectId=?")
      .get(pid) as Pick<MemorySnapshot, "revision" | "days"> | undefined;
    const notes = db
      .prepare(
        `
 SELECT n.id,n.agentId,n.sourceId,n.author,n.created,n.expires,n.expires AS revision,
 json_extract(r.body,'$.source') AS sourceKey,
 CASE WHEN n.sourceId IS NULL OR t.state='Active' THEN n.text END AS text
 FROM agent_notes n LEFT JOIN agent_runs r ON r.id=n.sourceId AND r.projectId=n.projectId
 LEFT JOIN tasks t ON t.id=r.taskId AND t.projectId=n.projectId
 WHERE n.projectId=? AND n.expires>? ORDER BY n.created DESC,n.id DESC`,
      )
      .all(pid, now) as MemoryNote[];
    return {
      projectId: pid,
      now,
      agents: service.agents(pid),
      notes,
      revision: settings?.revision ?? 0,
      days: settings?.days ?? 30,
    };
  }
  const path = "/api/projects/:id/agents/memory";
  app.get(path, (req, res) => {
    const pid = id.parse(Number(req.params.id));
    service.access(context(res), pid);
    res.json(read(pid, Date.now()));
  });

  // Compare the affected counts again at confirmation. A note can cross the
  // shorter retention boundary even if nobody has edited the project.
  function impact(before: MemorySnapshot, next: RetentionDays) {
    let remove = 0,
      shorten = 0;
    for (const note of before.notes) {
      const deadline = note.created + next * day;
      if (!next || deadline <= before.now) remove++;
      else if (deadline < note.expires) shorten++;
    }
    return { remove, shorten };
  }
  const write = db.transaction(
    (c: Context, pid: number, input: z.infer<typeof edit>) => {
      const now = Date.now();
      const before = read(pid, now);
      if (input.projectId !== pid || input.revision !== before.revision)
        conflict();
      let next = before.days;
      if (input.op === "preview" || input.op === "retention") {
        const affected = impact(before, input.days);
        if (input.op === "preview") {
          const preview = {
            ...affected,
            ticket: randomUUID(),
            days: input.days,
          };
          tickets.set(c.actor.session, {
            ...preview,
            expires: now + 120000,
            projectId: pid,
            revision: before.revision,
          });
          return preview;
        }
        const saved = tickets.get(c.actor.session);
        if (
          !saved ||
          saved.ticket !== input.ticket ||
          saved.expires <= now ||
          saved.projectId !== pid ||
          saved.revision !== before.revision ||
          saved.days !== input.days ||
          saved.remove !== affected.remove ||
          saved.shorten !== affected.shorten
        )
          throw new Invalid(
            "Preview the retention change again before confirming.",
            409,
          );
        tickets.delete(c.actor.session);
        next = input.days;
        if (!next)
          db.prepare("DELETE FROM agent_notes WHERE projectId=?").run(pid);
        else if (next < before.days) {
          db.prepare(
            "UPDATE agent_notes SET expires=min(expires,created+?) WHERE projectId=?",
          ).run(next * day, pid);
          db.prepare(
            "DELETE FROM agent_notes WHERE projectId=? AND expires<=?",
          ).run(pid, now);
        }
        service.audit(
          c,
          "Memory retention changed",
          String(pid),
          String(before.days),
          String(next),
          pid,
        );
      } else {
        const oldId = input.op === "forget" ? input.id : input.replaceId;
        const old = before.notes.find((n) => n.id === oldId);
        if (oldId && !old) conflict();
        if (input.op === "forget") {
          db.prepare("DELETE FROM agent_notes WHERE id=? AND projectId=?").run(
            input.id,
            pid,
          );
          service.audit(
            c,
            "Memory note forgotten",
            String(input.id),
            "",
            "",
            pid,
          );
        } else {
          if (!next) throw new Invalid("Memory is off for this project.", 409);
          if (!old && before.notes.length >= noteLimit)
            throw new Invalid(
              "Forget a note before adding another. This project has reached its limit.",
              409,
            );
          if (
            input.agentId &&
            !before.agents.some((a) => a.id === input.agentId)
          )
            conflict();
          if (old && old.sourceId !== input.sourceId) conflict();
          if (
            input.sourceId &&
            !db
              .prepare(
                `
 SELECT 1 FROM agent_runs r JOIN tasks t ON t.id=r.taskId AND t.projectId=r.projectId
 WHERE r.projectId=? AND r.id=? AND t.state='Active'`,
              )
              .get(pid, input.sourceId)
          )
            conflict();
          if (old)
            db.prepare(
              "DELETE FROM agent_notes WHERE id=? AND projectId=?",
            ).run(old.id, pid);
          const result = db
            .prepare(
              `INSERT INTO agent_notes(projectId,agentId,sourceId,authorId,author,text,created,expires)
 VALUES(?,?,?,?,?,?,?,?)`,
            )
            .run(
              pid,
              input.agentId,
              input.sourceId,
              c.actor.id,
              c.actor.name,
              input.text,
              now,
              now + next * day,
            );
          service.audit(
            c,
            old ? "Memory note replaced" : "Memory note saved",
            String(result.lastInsertRowid),
            old ? String(old.id) : "",
            "",
            pid,
          );
        }
      }
      // A single collection revision protects edits, replacement and policy changes.
      db.prepare(
        `INSERT INTO agent_memory(projectId,revision,days) VALUES(?,?,?)
 ON CONFLICT(projectId) DO UPDATE SET revision=excluded.revision, days=excluded.days`,
      ).run(pid, before.revision + 1, next);
      return read(pid, now);
    },
  );
  app.post(path, (req, res) => {
    const pid = id.parse(Number(req.params.id)),
      c = context(res);
    service.access(c, pid);
    const input = edit.parse(req.body);
    if (input.op === "preview" || input.op === "retention") {
      if (!isOwner(c.me))
        throw new Invalid(
          "Only workspace owners can change memory retention.",
          403,
        );
    } else check(c, "manageAgents", pid);
    res.json(write.immediate(c, pid, input));
  });
  const timer = setInterval(cleanup, 3600000);
  timer.unref();
  return () => clearInterval(timer);
}
