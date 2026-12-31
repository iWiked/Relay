import assert from "node:assert/strict";
import test from "node:test";
import { harness, type TestReport } from "../src/fixture";
import { nextStep, type Loop } from "../src/loop";
import type { WorkerActivity, BriefAttempt, WorkerRecord } from "../src/work";

const guide: Loop = {
  afterResult: 7,
  afterAttempt: 12,
  team: { researcher: "r", developer: "d", reviewer: "v" },
  paused: false,
  changed: false,
};
function fixture() {
  const report = {
    id: 3,
    image: "test",
    status: "Failed",
    revision: 1,
    harness,
  } as TestReport;
  const brief = {
    id: 8,
    agentId: "r",
    decision: { accepted: true },
    brief: {},
    outgoing: { agentId: "d", resultId: 9 },
  } as WorkerRecord;
  const draft = {
    id: 9,
    agentId: "d",
    revision: 1,
    draft: {},
    tests: [report],
  } as WorkerRecord;
  const data = {
    history: [draft, brief],
    attempts: [],
    source: {},
    briefs: true,
    fixture: {},
    testing: { canTest: true, enabled: true, image: "test" },
  } as unknown as WorkerActivity;
  const advice = {
    id: 14,
    agentId: "v",
    status: "Completed",
    review: { sourceId: 9, testId: 3, advice: {} },
  } as BriefAttempt;
  return {
    report,
    data,
    advice,
    brief,
    draft,
    step: () => nextStep(data, guide).kind,
  };
}
test("Feedback loop · incomplete and outdated VM reports cannot route to a model", () => {
  const { data, report, step } = fixture();
  for (const status of ["Running", "Stopping"] as const) {
    report.status = status;
    assert.equal(step(), "Waiting");
  }
  for (const status of [
    "Cancelled",
    "Timeout",
    "Interrupted",
    "Resource limit",
    "Isolation unavailable",
    "Cleanup unconfirmed",
    "Discarded",
  ] as const) {
    report.status = status;
    assert.equal(step(), "Test");
  }
  report.status = "Invalid output";
  assert.equal(step(), "Review");
  data.testing.image = "new";
  assert.equal(step(), "Test");
  data.testing.reason = "Disabled";
  assert.equal(step(), "Stopped");
});
test("Feedback loop · latest test, exact reviewer, freshness and both attempt budgets are required", () => {
  const { data, report, advice, draft, step } = fixture();
  data.attempts = [advice];
  assert.equal(step(), "Correct");
  advice.review!.stale = true;
  assert.equal(step(), "Review");
  advice.review!.stale = false;
  advice.agentId = "another";
  assert.equal(step(), "Review");
  advice.agentId = "v";
  report.id++;
  assert.equal(step(), "Review");
  data.attempts.push({ ...advice, id: 15 }, { ...advice, id: 16 });
  assert.equal(step(), "Stopped");
  data.attempts = [];
  draft.correctionAttempts = 3;
  assert.equal(step(), "Stopped");
});
test("Feedback loop · ignore earlier work, stop on rejection, stale data or a different route", () => {
  const { data, brief, draft, step } = fixture();
  data.history = [{ ...draft, id: 7 }];
  assert.equal(step(), "Research");
  data.history = [brief];
  brief.decision!.accepted = false;
  assert.equal(step(), "Stopped");
  brief.decision!.accepted = true;
  data.history.unshift(draft);
  draft.stale = "A source changed";
  assert.equal(step(), "Stopped");
  draft.stale = "";
  draft.agentId = "another";
  assert.equal(step(), "Stopped");
});

test("Feedback loop · only retry the eligible reserved handoff, and never reuse stale work", () => {
  const { brief, data, step } = fixture();
  data.history = [brief];
  brief.outgoing!.resultId = null;
  data.attempts = [
    {
      id: 16,
      agentId: "d",
      handoffSource: brief.id,
      fixtureVersion: "csv-v1",
      canRetry: true,
      status: "Failed",
    } as BriefAttempt,
  ];
  assert.deepEqual(nextStep(data, guide), {
    kind: "Handoff",
    source: brief.id,
    retry: 16,
  });
  data.attempts[0].canRetry = false;
  assert.equal(step(), "Stopped");
  data.attempts[0].canRetry = true;
  brief.stale = "The research changed.";
  assert.equal(step(), "Stopped");
});
