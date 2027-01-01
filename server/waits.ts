import type Database from "better-sqlite3";
import type { ActivityRow } from "./activity-records";

const kinds = [
  "ready",
  "paused",
  "scheduled",
  "blocked",
  "preview",
  "confirmed",
  "busy",
  "available",
  "reserved",
  "cancelled",
  "restart",
  "gap",
] as const;
type Kind = (typeof kinds)[number];
type Observation = { jobId: number; at: number; kind: Kind; ms: number | null };
type Hold = "paused" | "scheduled" | "blocked" | "ready";
export type Confirmation = { issued: number; expires: number };

export function warnWait() {
  console.warn("Relay could not record a queue wait observation.");
}

// SQLite can roll back the entire transaction on a statement failure.
// Never allow the caller to continue its business writes in autocommit.
export function recordingFailed(
  db: Database.Database,
  transactional: boolean,
  error: unknown,
) {
  warnWait();
  if (transactional && !db.inTransaction) throw error;
}

// This sequence is independent of job revisions, receipts and approval tickets.
export function waitRecorder(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_waits(
    seq INTEGER PRIMARY KEY, jobId INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN (${kinds.map((k) => "'" + k + "'").join(",")})),
    ms INTEGER CHECK(ms IS NULL OR ms>=0), gapAfter INTEGER NOT NULL DEFAULT 0 CHECK(gapAfter IN (0,1)));
    CREATE INDEX IF NOT EXISTS waits_job ON worker_waits(jobId,seq);
    CREATE INDEX IF NOT EXISTS waits_pending ON worker_jobs(projectId,id) WHERE state='Queued';`);
  const insert = db.prepare(
    "INSERT INTO worker_waits(jobId,at,kind,ms) VALUES(?,?,?,?)",
  );
  const last = db.prepare(
    "SELECT CASE WHEN gapAfter THEN 'gap' ELSE kind END AS kind, at+ms AS deadline FROM worker_waits WHERE jobId=? AND (gapAfter OR kind NOT IN ('preview','confirmed')) ORDER BY seq DESC LIMIT 1",
  );
  function note(
    jobId: number,
    kind: Kind,
    at = Date.now(),
    ms: number | null = null,
  ) {
    const transactional = db.inTransaction;
    try {
      insert.run(jobId, at, kind, ms);
    } catch (error) {
      recordingFailed(db, transactional, error);
      // A missing boundary must not extend an earlier wait. A rejected
      // confirmation cannot change an existing hold or end contention.
      if (kind !== "busy") {
        // Mark the last observation in place so a failure affecting all
        // inserts cannot carry an open interval through this gap.
        try {
          db.prepare(
            "UPDATE worker_waits SET gapAfter=1 WHERE seq=(SELECT max(seq) FROM worker_waits WHERE jobId=?)",
          ).run(jobId);
        } catch (failure) {
          recordingFailed(db, transactional, failure);
        }
      }
    }
  }
  function observe(
    jobId: number,
    kind: Hold,
    available: boolean,
    at: number,
    until?: number,
  ) {
    const record = last.get(jobId) as
      { kind: Kind; deadline: number | null } | undefined;
    const prior = record?.kind;
    if (kind === "ready" && prior === "busy") {
      if (available) note(jobId, "available", at);
    } else if (
      (prior !== kind && !(prior === "available" && kind === "ready")) ||
      (kind === "scheduled" && record?.deadline !== until)
    ) {
      note(
        jobId,
        kind,
        at,
        until === undefined ? null : Math.max(0, until - at),
      );
    }
  }
  const position = db
    .prepare("SELECT MAX(seq) FROM worker_waits WHERE jobId=?")
    .pluck();
  const recorded = new WeakSet<Confirmation>();
  function rejected(
    job: { id: number; revision: number },
    pid: number,
    requester: string,
    key: string,
    match: Confirmation,
    at: number,
    prior: number | null,
  ) {
    const jobId = job.id;
    if (
      recorded.has(match) ||
      position.get(jobId) !== prior ||
      !db
        .prepare(
          "SELECT 1 FROM worker_jobs WHERE id=? AND projectId=? AND requester=? AND requestId=? AND revision=? AND state='Queued'",
        )
        .get(jobId, pid, requester, key, job.revision)
    )
      return;
    recorded.add(match);
    note(jobId, "busy", at, Math.max(0, at - match.issued));
  }
  return {
    note,
    observe,
    rejected,
    position: (id: number) => position.get(id) as number | null,
  };
}

function empty() {
  return { paused: 0, scheduled: 0, blocked: 0, confirmation: 0, capacity: 0 };
}
export type WaitTotals = ReturnType<typeof waitTotals>;
type Job = Pick<
  ActivityRow,
  "id" | "valid" | "created" | "started" | "ended" | "state"
>;

// Only closed intervals contribute. A restart cuts the open interval, and
// contention needs a positive availability observation, even after a retry.
function attribute(events: Observation[], start: number, end: number) {
  const values = empty();
  let since = start;
  let mode: Kind = "ready";
  let limit = end;
  let preview = false;
  let previous = start;
  for (const { kind, at, ms } of events) {
    if (
      !Number.isSafeInteger(at) ||
      at < previous ||
      at > end ||
      !kinds.includes(kind) ||
      (ms !== null && (!Number.isSafeInteger(ms) || ms < 0))
    )
      return empty();
    previous = at;
    if (kind === "preview") {
      preview = true;
      continue;
    }
    if (mode === "busy" && (kind === "busy" || kind === "confirmed")) {
      preview = false;
      continue;
    }
    if (kind !== "restart" && kind !== "gap") {
      if (mode === "paused" || mode === "blocked" || mode === "scheduled") {
        values[mode] += Math.max(0, Math.min(at, limit) - since);
      } else if (mode === "busy") {
        if (kind === "available" || kind === "reserved")
          values.capacity += at - since;
      } else if (
        preview &&
        (kind === "confirmed" || kind === "busy") &&
        ms !== null
      ) {
        values.confirmation += Math.min(ms, at - since);
      }
    }
    if (kind !== "available") preview = false;
    mode = kind;
    limit = kind === "scheduled" && ms !== null ? at + ms : end;
    since = at;
  }
  return values;
}

// Batch only the already authorized, filtered cohort. Reads never sample the scheduler.
export function waitTotals(db: Database.Database, rows: Job[], now: number) {
  const byId = new Map<number, Observation[]>();
  if (rows.length) {
    const query =
      db.prepare(`SELECT jobId,at,kind,ms,gapAfter FROM worker_waits WHERE jobId IN
      (SELECT value FROM json_each(?)) ORDER BY jobId,seq`);
    for (const event of query.iterate(
      JSON.stringify(rows.map((r) => r.id)),
    ) as IterableIterator<Observation & { gapAfter: number }>) {
      const list = byId.get(event.jobId) ?? [];
      list.push(event);
      if (event.gapAfter)
        list.push({ jobId: event.jobId, at: event.at, kind: "gap", ms: null });
      byId.set(event.jobId, list);
    }
  }
  const times = empty();
  let total = 0,
    count = 0;
  for (const row of rows) {
    const end =
      row.started ??
      (row.state === "Queued"
        ? now
        : row.state === "Cancelled"
          ? row.ended
          : null);
    if (!row.valid || end === null || end < row.created) continue;
    count++;
    total += end - row.created;
    const values = attribute(byId.get(row.id) ?? [], row.created, end);
    for (const key of Object.keys(times) as (keyof typeof times)[])
      times[key] += values[key];
  }
  const measured = Object.values(times).reduce((a, b) => a + b, 0);
  return {
    count,
    total,
    times,
    unknown: total - measured,
    coverage: total ? measured / total : null,
  };
}
