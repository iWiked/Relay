import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { selectionLimit, type NoteRef } from "../src/memory";
import type { ContextPrompt } from "./ai";
import { Invalid } from "./identity";

const positive = z.number().int().positive();
export const selection = z
  .array(z.strictObject({ id: positive, revision: positive }))
  .min(1)
  .max(selectionLimit)
  .refine(
    (refs) => new Set(refs.map((r) => r.id)).size === refs.length,
    "Select each note only once.",
  );

export function recallService(db: Database.Database) {
  const lookup = db.prepare(
    `
 SELECT n.text, t.revision AS sourceRevision FROM agent_notes n
 JOIN agent_memory m ON m.projectId=n.projectId
 LEFT JOIN agent_runs r ON r.id=n.sourceId AND r.projectId=n.projectId
 LEFT JOIN tasks t ON t.id=r.taskId AND t.projectId=n.projectId
 WHERE n.projectId=? AND n.id=? AND n.expires=? AND n.expires>?
 AND m.days>0 AND (n.agentId IS NULL OR n.agentId=?)
 AND (n.sourceId IS NULL OR t.state='Active')`,
  );

  function resolveWithSources(pid: number, agentId: string, refs: NoteRef[]) {
    const now = Date.now();
    const texts: string[] = [];
    const revisions: (number | null)[] = [];
    for (const ref of refs) {
      const note = lookup.get(pid, ref.id, ref.revision, now, agentId) as
        { text: string; sourceRevision: number | null } | undefined;
      if (!note) return;
      texts.push(note.text);
      revisions.push(note.sourceRevision);
    }
    return { texts, revisions };
  }
  function resolve(pid: number, agentId: string, refs: NoteRef[]) {
    return resolveWithSources(pid, agentId, refs)?.texts;
  }

  // Keep one short-lived confirmation per session and no preview text.
  const tickets = new Map<
    string,
    { ticket: string; issued: number; expires: number; fingerprint: string }
  >();
  function fingerprint(scope: string, prompt: ContextPrompt) {
    return createHash("sha256")
      .update(JSON.stringify([scope, prompt]))
      .digest("hex");
  }
  function preview(session: string, scope: string, prompt: ContextPrompt) {
    const now = Date.now();
    for (const [key, value] of tickets)
      if (value.expires <= now) tickets.delete(key);
    const ticket = randomUUID();
    tickets.set(session, {
      ticket,
      issued: now,
      expires: now + 120000,
      fingerprint: fingerprint(scope, prompt),
    });
    return { ticket, model: prompt.model, content: prompt.content };
  }
  function confirm(
    session: string,
    scope: string,
    prompt: ContextPrompt,
    ticket: string,
  ) {
    const saved = tickets.get(session);
    if (
      !saved ||
      saved.ticket !== ticket ||
      saved.expires <= Date.now() ||
      saved.fingerprint !== fingerprint(scope, prompt)
    )
      throw new Invalid(
        "The local request changed or expired. Preview it again.",
        409,
      );
    tickets.delete(session);
    return { issued: saved.issued, expires: saved.expires };
  }
  return { resolve, resolveWithSources, preview, confirm };
}
