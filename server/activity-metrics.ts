import type { JobState } from "../src/jobs";
import type { Verdict } from "../src/fixture";

export type Resource = "model" | "vm" | "unclassified";
export type Terminal = Exclude<JobState, "Running" | "Stopping" | "Queued">;
export type History = {
  state: JobState;
  created: number;
  started: number | null;
  ended: number | null;
  valid: boolean;
};

export function durations(row: History) {
  const { created, started, ended, state } = row;
  const startKnown =
    started !== null && Number.isSafeInteger(started) && started >= created;
  const valid =
    row.valid &&
    Number.isSafeInteger(created) &&
    created >= 0 &&
    (started === null || startKnown) &&
    (ended === null ||
      (Number.isSafeInteger(ended) && ended >= (started ?? created))) &&
    (started !== null || state === "Cancelled" || state === "Queued");
  const finished = valid && ended !== null && state !== "Interrupted";
  return {
    beforeStartMs: valid && startKnown ? started - created : null,
    executionMs: finished && started !== null ? ended - started : null,
    endToEndMs: finished ? ended - created : null,
  };
}

type Sample = History &
  ReturnType<typeof durations> & {
    resource: Resource;
    verdict: Verdict | null;
    retryOf: number | null;
  };

export function distribution(values: (number | null)[]) {
  const sorted = values
    .filter((n): n is number => n !== null)
    .sort((a, b) => a - b);
  const count = sorted.length;
  return {
    count,
    excluded: values.length - count,
    p50Ms: count ? sorted[Math.ceil(count / 2) - 1] : null,
    p95Ms: count >= 20 ? sorted[Math.ceil(count * 0.95) - 1] : null,
  };
}

function rate(numerator: number, denominator: number) {
  return {
    numerator,
    denominator,
    ratio: denominator ? numerator / denominator : null,
  };
}

// Caller supplies the entire terminal cohort, before applying a page cursor.
export function metrics(rows: Sample[]) {
  const states = {
    Completed: 0,
    Failed: 0,
    Cancelled: 0,
    Discarded: 0,
    Interrupted: 0,
  };
  for (const row of rows) states[row.state as Terminal]++;
  function timing(resource: Resource) {
    const group = rows.filter((row) => row.resource === resource);
    const execution = (state: Terminal) =>
      distribution(
        group.filter((r) => r.state === state).map((r) => r.executionMs),
      );
    return {
      count: group.length,
      beforeStart: distribution(group.map((r) => r.beforeStartMs)),
      endToEnd: distribution(group.map((r) => r.endToEndMs)),
      execution: {
        Completed: execution("Completed"),
        Failed: execution("Failed"),
        Cancelled: execution("Cancelled"),
        Discarded: execution("Discarded"),
        Interrupted: execution("Interrupted"),
      },
    };
  }
  const vm = rows.filter((row) => row.resource === "vm");
  const graded = vm.filter(
    (r) =>
      r.state === "Completed" &&
      (r.verdict === "Passed" || r.verdict === "Failed"),
  );
  return {
    count: rows.length,
    states,
    completion: rate(states.Completed, rows.length),
    failures: rate(states.Failed, rows.length),
    linkedRetries: rows.filter((r) => r.retryOf !== null).length,
    vmReports: {
      passed: rate(
        graded.filter((r) => r.verdict === "Passed").length,
        graded.length,
      ),
      invalidOutput: vm.filter((r) => r.verdict === "Invalid output").length,
      excluded: vm.length - graded.length,
    },
    resources: {
      model: timing("model"),
      vm: timing("vm"),
      unclassified: timing("unclassified"),
    },
  };
}

// Intersect the two unions, so even overlapping records on one lane count only once.
export function overlapMs(rows: Sample[], from: number, to: number) {
  function intervals(resource: Resource) {
    const spans = rows
      .filter(
        (r) =>
          r.resource === resource &&
          r.state === "Completed" &&
          r.executionMs !== null,
      )
      .map((r) => ({
        start: Math.max(from, r.started!),
        end: Math.min(to, r.ended!),
      }))
      .filter((s) => s.start < s.end)
      .sort((a, b) => a.start - b.start);
    const union: typeof spans = [];
    for (const span of spans) {
      const last = union.at(-1);
      if (last && span.start <= last.end)
        last.end = Math.max(last.end, span.end);
      else union.push(span);
    }
    return union;
  }
  const model = intervals("model"),
    vm = intervals("vm");
  let total = 0,
    i = 0,
    j = 0;
  while (i < model.length && j < vm.length) {
    const a = model[i],
      b = vm[j];
    total += Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
    if (a.end < b.end) i++;
    else j++;
  }
  return total;
}
