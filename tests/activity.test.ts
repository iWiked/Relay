import assert from "node:assert/strict";
import test from "node:test";
import {
  distribution,
  durations,
  metrics,
  overlapMs,
  type History,
  type Resource,
} from "../server/activity-metrics";
import type { Verdict } from "../src/fixture";

function sample(
  resource: Resource,
  created: number,
  started: number | null,
  ended: number,
  state: History["state"] = "Completed",
  verdict: Verdict | null = null,
) {
  const data = {
    resource,
    created,
    started,
    ended,
    state,
    verdict,
    retryOf: null,
    valid: true,
  };
  return { ...data, ...durations(data) };
}

test("Worker activity · worked example separates VM verdicts, failures and duration populations", () => {
  const rows = [
    sample("model", 0, 2000, 12000),
    sample("vm", 1000, 5000, 14000, "Completed", "Failed"),
    sample("model", 14000, 15000, 19000, "Failed"),
    sample("vm", 18000, 20000, 32000, "Completed", "Passed"),
  ];
  const stats = metrics(rows);
  assert.deepEqual(stats.completion, {
    numerator: 3,
    denominator: 4,
    ratio: 0.75,
  });
  assert.equal(stats.failures.ratio, 0.25);
  assert.equal(stats.vmReports.passed.ratio, 0.5);
  assert.equal(stats.resources.model.execution.Completed.p50Ms, 10000);
  assert.equal(stats.resources.vm.execution.Completed.p50Ms, 9000);
  assert.equal(stats.resources.model.execution.Failed.p50Ms, 4000);
  assert.equal(stats.resources.vm.beforeStart.p50Ms, 2000);
  assert.equal(rows[1].endToEndMs, 13000);
  assert.equal(overlapMs(rows, 0, 32001), 7000);
  assert.equal(overlapMs(rows, 0, 13000), 7000);
  assert.equal(overlapMs(rows, 6000, 7000), 1000);
  assert.equal(overlapMs(rows, 12000, 14000), 0);
});

test("Worker activity · interval unions do not double count, touch, or extend interrupted work", () => {
  const rows = [
    sample("model", 0, 0, 10),
    sample("model", 1, 1, 3),
    sample("vm", 1, 1, 6),
    sample("vm", 4, 4, 9),
    sample("vm", 10, 10, 30),
    sample("model", 12, 12, 30, "Interrupted"),
  ];
  assert.equal(overlapMs(rows, 0, 31), 8);
  assert.equal(overlapMs(rows, 5, 8), 3);
  assert.equal(overlapMs([], 0, 10), 0);
});

test("Worker activity · nearest rank, p95 cutoff, zero denominators and invalid samples", () => {
  const times = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.deepEqual(distribution([]), {
    count: 0,
    excluded: 0,
    p50Ms: null,
    p95Ms: null,
  });
  assert.deepEqual(distribution([...times, null]), {
    count: 20,
    excluded: 1,
    p50Ms: 10,
    p95Ms: 19,
  });
  assert.equal(distribution(times.slice(1)).p95Ms, null);
  assert.equal(metrics([]).completion.ratio, null);
  const rows = [
    sample("model", 10, 10, 10),
    sample("model", 40, 39, 50),
    sample("model", 0, 5, 4),
    sample("model", 10, null, 11),
    sample("model", 0, 1, 4, "Interrupted"),
    sample("model", 3, null, 7, "Cancelled"),
    sample("vm", 2, 4, 8, "Completed", "Invalid output"),
  ];
  const stats = metrics(rows);
  const model = stats.resources.model;
  assert.deepEqual(model.execution.Completed, {
    count: 1,
    excluded: 3,
    p50Ms: 0,
    p95Ms: null,
  });
  assert.equal(model.endToEnd.count, 2);
  assert.equal(model.execution.Interrupted.count, 0);
  assert.equal(model.execution.Cancelled.count, 0);
  assert.equal(rows[5].endToEndMs, 4);
  assert.equal(stats.vmReports.excluded, 1);
  assert.equal(stats.vmReports.invalidOutput, 1);
  assert.equal(stats.vmReports.passed.ratio, null);
  assert.equal(stats.states.Completed, 5);
});
