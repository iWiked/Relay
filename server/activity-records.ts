import type Database from "better-sqlite3";
import type { JobKind, JobState } from "../src/jobs";
import type { Verdict } from "../src/fixture";
import { durations, type Resource } from "./activity-metrics";

export const modelKinds = [
  "Research brief",
  "Code draft",
  "Draft review",
  "Correction",
] as const satisfies readonly JobKind[];
export const verdicts = [
  "Passed",
  "Failed",
  "Cancelled",
  "Interrupted",
  "Timeout",
  "Resource limit",
  "Invalid output",
  "Isolation unavailable",
  "Cleanup unconfirmed",
  "Discarded",
] as const satisfies readonly Verdict[];
export const terminalStates = [
  "Completed",
  "Failed",
  "Cancelled",
  "Discarded",
  "Interrupted",
] as const satisfies readonly JobState[];

type RecordRow = {
  id: number;
  taskId: number;
  runId: number;
  step: number;
  kind: JobKind;
  agent: string;
  by: string;
  created: number;
  revision: number;
  state: JobState;
  paused: number;
  retryOf: number | null;
  retryId: number | null;
  attempt: number | null;
  test: number | null;
  result: number | null;
  verdict: string | null;
  started: number | null;
  ended: number | null;
  eventCount: number;
  starts: number;
  ends: number;
  broken: number;
};

const binding = `FROM agent_runs r
  JOIN worker_steps w ON w.runId=r.id
  JOIN tasks p ON p.id=r.taskId AND p.projectId=r.projectId AND p.state='Active'
  JOIN tasks t ON t.id=w.taskId AND t.projectId=r.projectId AND t.state='Active'
    AND json_extract(t.fields,'$.parentId')=p.id`;
const approved = `r.projectId=@pid AND r.state='Approved'
  AND json_extract(r.decision,'$.created['||w.step||']')=w.taskId`;

export function visibleRun(db: Database.Database, pid: number, runId: number) {
  return !!db
    .prepare(`SELECT 1 ${binding} WHERE ${approved} AND r.id=@runId LIMIT 1`)
    .get({ pid, runId });
}

// Resolve the terminal time by revision, not by wall clock. Restrict the
// candidates before checking the event sequence. No prompt, receipt or raw
// model error belongs in the projection.
export function records(
  db: Database.Database,
  pid: number,
  query: {
    jobId?: number;
    runId?: number;
    taskId?: number;
    worker?: string;
    kind?: JobKind;
    from?: number;
    to?: number;
    includeOverlap?: boolean;
  },
) {
  const jobs = db
    .prepare(
      `WITH candidates AS MATERIALIZED (
    SELECT j.id, (SELECT CASE WHEN typeof(x.created)='integer' AND x.created BETWEEN 0 AND 8640000000000000
                           THEN x.created END
      FROM worker_job_events x WHERE x.jobId=j.id AND x.state=j.state
        AND j.state NOT IN ('Queued','Running','Stopping') ORDER BY x.revision DESC LIMIT 1) AS ended
    FROM worker_jobs j WHERE j.projectId=@pid
      ${query.jobId === undefined ? "" : "AND j.id=@id"}
      ${query.runId === undefined ? "" : "AND j.runId=@run"}
      ${query.taskId === undefined ? "" : "AND j.taskId=@task"}
      AND (@worker IS NULL OR j.agent=@worker) AND (@kind IS NULL OR j.kind=@kind)
  ), scoped AS (
    SELECT j.id,j.taskId,j.runId,w.step,j.kind,j.agent,j."by",j.created,j.revision,j.state,j.paused,
      parent.id AS retryOf,child.id AS retryId,
      b.id AS attempt,f.id AS test,f.status AS verdict,h.id AS result,c.ended
    ${binding}
    JOIN worker_jobs j ON j.runId=r.id AND j.taskId=t.id AND j.projectId=r.projectId
    JOIN candidates c ON c.id=j.id
    LEFT JOIN worker_jobs parent ON parent.id=j.retryOf AND parent.projectId=j.projectId AND parent.runId=j.runId AND parent.taskId=j.taskId
    LEFT JOIN worker_jobs child ON child.retryOf=j.id AND child.projectId=j.projectId AND child.runId=j.runId AND child.taskId=j.taskId
    LEFT JOIN worker_briefs b ON j.kind!='Fixture test' AND b.id=j.attemptId
      AND b.projectId=j.projectId AND b.taskId=j.taskId AND b.runId=j.runId AND b.requestId=j.requestId
    LEFT JOIN fixture_tests f ON j.kind='Fixture test' AND f.id=j.attemptId
      AND f.projectId=j.projectId AND f.taskId=j.taskId AND f.requestId=j.requestId
    LEFT JOIN worker_checklists h ON h.id=coalesce(b.resultId,f.resultId)
      AND h.projectId=j.projectId AND h.taskId=j.taskId AND h.runId=j.runId
    WHERE ${approved} AND j.projectId=@pid
  )
  SELECT s.*,count(e.revision) AS eventCount,
    min(CASE WHEN e.state='Running' THEN e.created END) AS started,
    sum(CASE WHEN e.state='Running' THEN 1 ELSE 0 END) AS starts,
    sum(CASE WHEN e.state IN ('Completed','Failed','Discarded','Cancelled','Interrupted') THEN 1 ELSE 0 END) AS ends,
    max(CASE WHEN e.revision=1 AND (e.state NOT IN ('Queued','Retry queued') OR e.created!=s.created)
      OR e.revision>1 AND (prev.revision IS NULL OR prev.created>e.created)
      OR e.revision<1 OR e.revision>s.revision OR typeof(e.created)!='integer' OR e.created NOT BETWEEN 0 AND 8640000000000000
      OR e.state IN ('Completed','Failed','Discarded','Cancelled','Interrupted') AND e.revision!=s.revision
      THEN 1 ELSE 0 END) AS broken
  FROM scoped s
    LEFT JOIN worker_job_events e ON e.jobId=s.id
    LEFT JOIN worker_job_events prev ON prev.jobId=s.id AND prev.revision=e.revision-1
  WHERE @id IS NOT NULL OR s.ended IS NULL OR
    (s.ended>=@from AND (s.ended<@to OR (@overlap AND s.state='Completed' AND s.created<@to)))
  GROUP BY s.id`,
    )
    .all({
      pid,
      id: query.jobId ?? null,
      run: query.runId ?? null,
      task: query.taskId ?? null,
      worker: query.worker ?? null,
      kind: query.kind ?? null,
      from: query.from ?? null,
      to: query.to ?? null,
      overlap: query.includeOverlap ? 1 : 0,
    }) as RecordRow[];
  return jobs.map(project);
}

function project(record: RecordRow) {
  const {
    id,
    taskId,
    runId,
    step,
    kind,
    agent,
    by,
    created,
    revision,
    state,
    paused,
    retryOf,
    retryId,
    started,
    ended,
    attempt,
    test,
    result,
  } = record;
  const resource: Resource =
    kind === "Fixture test"
      ? "vm"
      : modelKinds.some((k) => k === kind)
        ? "model"
        : "unclassified";
  const verdict = verdicts.find((v) => v === record.verdict) ?? null;
  const active =
    state === "Queued" || state === "Running" || state === "Stopping";
  const valid =
    !record.broken &&
    record.eventCount === revision &&
    record.starts <= 1 &&
    record.ends === (active ? 0 : 1) &&
    (state !== "Queued" || !record.starts);
  const evidence =
    test !== null
      ? { type: "test" as const, id: test, resultId: result }
      : attempt !== null && resource === "model"
        ? { type: "attempt" as const, id: attempt, resultId: result }
        : null;
  const history = { state, created, started, ended, valid };
  return {
    id,
    taskId,
    runId,
    step,
    kind,
    agent,
    by,
    revision,
    retryOf,
    retryId,
    resource,
    verdict,
    evidence,
    active,
    paused: !!paused,
    ...history,
    ...durations(history),
  };
}

export type ActivityRow = ReturnType<typeof project>;
