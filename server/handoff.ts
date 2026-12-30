import type Database from "better-sqlite3";
import { z } from "zod";
import type {
  BriefInput,
  WorkerActivity,
  Transfer,
  WorkerRecord,
} from "../src/work";
import { evidence, excerptText } from "../src/handoff";
import { Invalid } from "./identity";

const id = z.number().int().positive();
export const handoff = z.strictObject({
  sourceId: id,
  revision: id,
  start: z.number().int().nonnegative(),
  end: id,
  text: z.string().min(1).max(2000),
});
function invalid(): never {
  throw new Invalid(
    "Choose an unused, current accepted result from another worker and select up to 1,000 characters.",
    409,
  );
}
type Link = {
  sourceId: number;
  revision: number;
  start: number;
  end: number;
  agentId: string;
  agent: string;
  by: string;
  created: number;
  resultId: number | null;
};

export function handoffService(db: Database.Database) {
  // Both the reservation and its descendants disappear with their source.
  db.transaction(() => {
    db.exec(`
 CREATE UNIQUE INDEX IF NOT EXISTS worker_result_scope ON worker_checklists(projectId,taskId,id);
 CREATE TABLE IF NOT EXISTS worker_handoffs(
 sourceId INTEGER PRIMARY KEY, projectId INTEGER NOT NULL, taskId INTEGER NOT NULL,
 revision INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL CHECK(start>=0 AND end>start),
 agentId TEXT NOT NULL, agent TEXT NOT NULL, "by" TEXT NOT NULL, created INTEGER NOT NULL,
 FOREIGN KEY(projectId,taskId,sourceId) REFERENCES worker_checklists(projectId,taskId,id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS worker_handoff_task ON worker_handoffs(projectId,taskId);
 `);
    for (const table of ["worker_checklists", "worker_briefs"]) {
      if (
        !db
          .prepare(
            "SELECT 1 FROM pragma_table_info(?) WHERE name='handoffSource'",
          )
          .get(table)
      )
        db.exec(
          "ALTER TABLE " +
            table +
            " ADD COLUMN handoffSource INTEGER REFERENCES worker_handoffs(sourceId) ON DELETE CASCADE",
        );
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS worker_one_delivery ON worker_checklists(handoffSource);
 CREATE INDEX IF NOT EXISTS worker_transfers ON worker_briefs(handoffSource);`);
  }).immediate();

  function attach(pid: number, taskId: number, history: WorkerRecord[]) {
    const links = db
      .prepare(
        `SELECT h.*,r.id AS resultId FROM worker_handoffs h
 LEFT JOIN worker_checklists r ON r.handoffSource=h.sourceId AND r.projectId=h.projectId AND r.taskId=h.taskId
 WHERE h.projectId=? AND h.taskId=?`,
      )
      .all(pid, taskId) as Link[];
    const records = new Map(history.map((item) => [item.id, item]));
    for (const { sourceId, revision, start, end, ...link } of links) {
      const source = records.get(sourceId);
      if (!source) invalid();
      const text = excerptText(evidence(source), { start, end });
      if (!text) invalid();
      const transfer: Transfer = {
        ...link,
        sourceAgent: source.agent,
        excerpt: { sourceId, revision, start, end, text },
      };
      source.outgoing = transfer;
      if (link.resultId) {
        const child = records.get(link.resultId);
        if (!child) invalid();
        child.handoff = transfer;
        if (
          source.stale ||
          source.revision !== revision ||
          !source.decision?.accepted
        )
          child.stale = "The handoff source is no longer current.";
      }
    }
  }
  function resolve(
    activity: WorkerActivity,
    input: BriefInput,
    running?: number,
  ) {
    const ref = input.handoff;
    if (!ref) return;
    const source = activity.history.find((r) => r.id === ref.sourceId);
    if (
      !source ||
      source.handoff ||
      source.draft ||
      !source.decision?.accepted ||
      source.stale ||
      source.revision !== ref.revision ||
      source.agentId === input.agentId
    )
      invalid();
    const text = excerptText(evidence(source), ref);
    if (!text || text !== ref.text) invalid();
    const existing = source.outgoing;
    if (existing) {
      const attempt = activity.attempts.find(
        (a) => a.id === (running ?? input.retryOf),
      );
      if (
        !attempt ||
        attempt.handoffSource !== source.id ||
        existing.resultId ||
        existing.agentId !== input.agentId ||
        existing.excerpt.start !== ref.start ||
        existing.excerpt.end !== ref.end
      )
        invalid();
    } else if (running || input.retryOf) invalid();
    return text;
  }
  function reserve(pid: number, input: BriefInput, agent: string, by: string) {
    const ref = input.handoff;
    if (!ref || input.retryOf) return;
    const inserted = db
      .prepare(
        `INSERT INTO worker_handoffs(sourceId,projectId,taskId,revision,start,end,agentId,agent,"by",created)
 VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sourceId) DO NOTHING`,
      )
      .run(
        ref.sourceId,
        pid,
        input.taskId,
        ref.revision,
        ref.start,
        ref.end,
        input.agentId,
        agent,
        by,
        Date.now(),
      );
    if (!inserted.changes) invalid();
  }
  return { attach, resolve, reserve };
}
