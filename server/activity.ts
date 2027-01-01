import { waitTotals } from "./waits";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { jobStatus, type JobEvent } from "../src/jobs";
import { metrics, overlapMs } from "./activity-metrics";
import { modelKinds, terminalStates, verdicts } from "../src/activity-options";
import { visibleRun, records, type ActivityRow } from "./activity-records";
import { context } from "./directory";
import { Invalid } from "./identity";
import type { WorkerServices } from "./work";
import type { Jobs } from "./jobs";

const day = 86400000;
const positive = z.number().int().positive();
const id = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(positive);
const time = z.number().int().nonnegative().max(8640000000000000);
const bound = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(Number)
  .pipe(time);
const paging = z.strictObject({
  limit: id.pipe(positive.max(100)).optional().default(30),
  cursor: z.string().max(256).optional(),
});
const filters = z.strictObject({
  days: z.enum(["1", "7", "30"]).optional(),
  from: bound.optional(),
  to: bound.optional(),
  runId: id.optional(),
  taskId: id.optional(),
  worker: z.string().min(1).max(200).optional(),
  resource: z.enum(["model", "vm", "unclassified"]).optional(),
  kind: z.enum([...modelKinds, "Fixture test"]).optional(),
  state: z.enum(terminalStates).optional(),
  verdict: z.enum(verdicts).optional(),
});
const historyQuery = filters.extend(paging.shape);
type Query = z.infer<typeof historyQuery>;

function invalid(): never {
  throw new Invalid(
    "Invalid activity cursor or filters. Refresh activity.",
    400,
  );
}
function unavailable(): never {
  throw new Invalid("Worker activity unavailable.", 404);
}

// Stateless cursors expire with this Relay process. Sign the endpoint and all
// filters as well as the position. Authorization is checked again on each read.
function cursors() {
  const secret = randomBytes(32);
  function sign(scope: unknown, data: string) {
    return createHmac("sha256", secret)
      .update(JSON.stringify(scope))
      .update(data)
      .digest();
  }
  return {
    write(scope: unknown, position: number[]) {
      const data = Buffer.from(JSON.stringify(position)).toString("base64url");
      return data + "." + sign(scope, data).toString("base64url");
    },
    read(scope: unknown, token: string) {
      const parts = token.split(".");
      if (parts.length !== 2) invalid();
      const [data, mac] = parts;
      const expected = sign(scope, data);
      const value = Buffer.from(mac, "base64url");
      if (
        value.length !== expected.length ||
        !timingSafeEqual(value, expected) ||
        value.toString("base64url") !== mac
      )
        invalid();
      return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    },
  };
}

function lanes(rows: ActivityRow[]) {
  return {
    model: rows.filter((r) => r.resource === "model"),
    vm: rows.filter((r) => r.resource === "vm"),
    unclassified: rows.filter((r) => r.resource === "unclassified"),
  };
}

export function activityRoutes(
  app: Express,
  db: Database.Database,
  base: string,
  s: WorkerServices,
  jobs: Pick<Jobs, "queueState">,
) {
  const cursor = cursors();

  function live(pid: number, rows: ActivityRow[]) {
    const { capacity, recovery, recoveryResources, details, remindersEnabled } =
      jobs.queueState(
        pid,
        rows.some((r) => r.state === "Queued"),
      );
    const items = rows.map((row) => {
      const info = details({ ...row, paused: +row.paused });
      // Never advance the schedule on an analytics read. Reflect an already due reminder even before the next scheduler tick.
      if (
        info.reminder &&
        remindersEnabled &&
        !info.paused &&
        !info.reminder.lastDue &&
        info.reminder.firstDue <= Date.now()
      )
        info.reminder.lastDue = info.reminder.firstDue;
      return {
        ...row,
        status: jobStatus({ ...info, state: row.state }),
        reason: info.blocked || info.waitReason,
      };
    });
    return {
      capacity,
      recovery: recovery ?? null,
      recoveryResources,
      items,
      counts: {
        Queued: items.filter((r) => r.state === "Queued").length,
        Running: items.filter((r) => r.state === "Running").length,
        Stopping: items.filter((r) => r.state === "Stopping").length,
      },
    };
  }

  function history(pid: number, query: Query, plan?: number) {
    const now = Date.now();
    const {
      days,
      from: lower,
      to: upper,
      limit,
      cursor: token,
      ...filter
    } = query;
    if (plan !== undefined) {
      if (filter.runId !== undefined && filter.runId !== plan) invalid();
      filter.runId = plan;
    }
    if (filter.runId !== undefined && !visibleRun(db, pid, filter.runId))
      unavailable();
    const scope = [pid, plan ? "run" : "history", filter];
    const page =
      token === undefined
        ? undefined
        : z
            .tuple([time, time, time, positive])
            .parse(cursor.read(scope, token));
    const to = upper ?? page?.[1] ?? now;
    if (days && (lower !== undefined || upper !== undefined || page)) invalid();
    const from = lower ?? page?.[0] ?? to - day * Number(days ?? 1);
    if (
      from < 0 ||
      from >= to ||
      to - from > 30 * day ||
      (page && (from !== page[0] || to !== page[1]))
    )
      throw new Invalid("Choose an activity window of up to 30 days.", 400);
    const includeOverlap =
      !!filter.runId &&
      !filter.resource &&
      !filter.kind &&
      !filter.state &&
      !filter.verdict;
    const all = records(db, pid, {
      ...filter,
      from,
      to,
      includeOverlap,
    }).filter((row) => !filter.resource || filter.resource === row.resource);
    const active = live(
      pid,
      all.filter((r) => r.active).sort((a, b) => b.id - a.id),
    );
    const settled = all.filter(
      (r) =>
        !r.active &&
        (!filter.state || r.state === filter.state) &&
        (!filter.verdict || r.verdict === filter.verdict),
    );
    const cohort = settled.filter(
      (r) => r.ended !== null && r.ended >= from && r.ended < to,
    );
    const incomplete = settled.filter((r) => r.ended === null).length;
    const summary = metrics(cohort);
    const overlap = includeOverlap ? overlapMs(settled, from, to) : null;
    // The run timeline also shows completed spans crossing the right edge.
    // Never include these extra rows in terminal counts or distributions.
    const visible =
      plan && includeOverlap
        ? settled.filter(
            (r) =>
              r.ended !== null &&
              (r.ended < to ||
                (r.state === "Completed" &&
                  r.executionMs !== null &&
                  r.started! < to)),
          )
        : cohort;
    const ordered = visible
      .filter(
        (r) =>
          !page ||
          r.ended! < page[2] ||
          (r.ended === page[2] && r.id < page[3]),
      )
      .sort((a, b) => b.ended! - a.ended! || b.id - a.id);
    const items = ordered.slice(0, limit);
    const last = items.at(-1);
    const nextCursor =
      last && ordered.length > limit
        ? cursor.write(scope, [from, to, last.ended!, last.id])
        : null;
    return {
      now,
      from,
      to,
      filters: filter,
      active,
      incomplete,
      metrics: summary,
      waits: waitTotals(db, cohort, now),
      overlapMs: overlap,
      nextCursor,
      ...(plan
        ? {
            lanes: lanes(items.map((r) => ({ ...r, inCohort: r.ended! < to }))),
          }
        : { jobs: items }),
    };
  }

  function detail(pid: number, jobId: number, query: z.infer<typeof paging>) {
    const row = records(db, pid, { jobId })[0];
    if (!row) unavailable();
    const scope = [pid, "events", jobId];
    const after =
      query.cursor === undefined
        ? 0
        : positive.parse(cursor.read(scope, query.cursor)[0]);
    const events = db
      .prepare(
        'SELECT revision,state,"by",created FROM worker_job_events WHERE jobId=? AND revision>? ORDER BY revision LIMIT ?',
      )
      .all(jobId, after, query.limit + 1) as {
      revision: number;
      state: JobEvent;
      by: string;
      created: number;
    }[];
    const more = events.length > query.limit;
    if (more) events.pop();
    const { capacity, recovery, recoveryResources, items } = live(
      pid,
      row.active ? [row] : [],
    );
    const now = Date.now();
    return {
      now,
      waits: waitTotals(db, [row], now),
      job: items[0] ?? row,
      lastKnown:
        row.valid && (row.state === "Interrupted" || row.state === "Discarded")
          ? (db
              .prepare(
                "SELECT revision,state,created FROM worker_job_events WHERE jobId=? AND revision<? ORDER BY revision DESC LIMIT 1",
              )
              .get(jobId, row.revision) ?? null)
          : null,
      draining:
        row.state === "Cancelled" &&
        row.resource === "model" &&
        s.capacity.draining(pid, row.id),
      recoveryResources,
      capacity,
      recovery,
      events,
      nextCursor: more ? cursor.write(scope, [events.at(-1)!.revision]) : null,
    };
  }

  app.get([base, base + "/runs/:runId", base + "/jobs/:jobId"], (req, res) => {
    const pid = id.parse(req.params.id);
    const result = db.transaction(() => {
      s.access(context(res), pid);
      if (req.params.jobId !== undefined)
        return detail(pid, id.parse(req.params.jobId), paging.parse(req.query));
      return history(
        pid,
        historyQuery.parse(req.query),
        id.optional().parse(req.params.runId),
      );
    })();
    res.json(result);
  });
}
