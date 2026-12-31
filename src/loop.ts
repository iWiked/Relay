import { harness } from "./fixture";
import type { WorkerActivity } from "./work";

export type LoopTeam = {
  researcher: string;
  developer: string;
  reviewer: string;
};
export type Loop = {
  team: LoopTeam;
  paused: boolean;
  afterResult: number;
  afterAttempt: number;
  changed: boolean;
};
export const roles = ["researcher", "developer", "reviewer"] as const;
const grant = {
  researcher: "briefReason",
  developer: "draftReason",
  reviewer: "reviewReason",
} as const;
export function eligible(data: WorkerActivity, role: keyof LoopTeam) {
  return data.workers.filter((worker) => !worker[grant[role]]);
}
export function loopBlocker(data: WorkerActivity) {
  return (
    data.blocker ||
    (!data.testing.canTest
      ? "Requires Manage agents, Run agents and Edit tasks."
      : !data.briefs || !data.fixture || !data.testing.enabled
        ? "Enable Ollama briefs, code drafts and fixture tests under Checklist workers."
        : data.testing.reason ||
          (!data.source ? "Choose an approved subtask." : ""))
  );
}
export function loopBusy(data: WorkerActivity) {
  return (
    data.attempts.some((a) => a.status === "Running") ||
    data.history.some((r) =>
      r.tests?.some((t) => t.status === "Running" || t.status === "Stopping"),
    )
  );
}

export type NextStep =
  | { kind: "Research" | "Handoff"; source?: number; retry?: number }
  | { kind: "Review"; test: number }
  | { kind: "Correct"; test: number; review: number; attempt: number }
  | { kind: "Test" | "Decide" | "Check brief"; id: number; message: string }
  | { kind: "Waiting" | "Stopped" | "Paused" | "Finished"; message: string };
const stopped = (message: string): NextStep => ({ kind: "Stopped", message });

// Replay actual links in creation order. A superseded ancestor is expected to
// be historical. The server checks the full lineage on the newest record.
export function nextStep(data: WorkerActivity, loop: Loop): NextStep {
  if (loopBusy(data))
    return {
      kind: "Waiting",
      message: "Wait for the current attempt to finish.",
    };
  if (loop.paused)
    return {
      kind: "Paused",
      message: "Resume to check the latest work against the selected team.",
    };
  const problem = loopBlocker(data);
  if (problem) return stopped(problem);
  if (loop.changed)
    return stopped(
      "The task, team, policy or model settings changed. Check current work before starting again.",
    );
  const { researcher, developer, reviewer } = loop.team;
  const records = data.history.filter((r) => r.id > loop.afterResult).reverse();
  const attempts = data.attempts.filter((a) => a.id > loop.afterAttempt);
  const first = records[0],
    current = records.at(-1);
  const different = () =>
    stopped(
      "Work took a different route. Inspect worker history and end this guide.",
    );
  if (current?.stale) return stopped(current.stale);
  if (!first || !current) {
    const last = attempts[0];
    if (!last) return { kind: "Research" };
    if (
      last.agentId !== researcher ||
      last.handoffSource ||
      last.fixtureVersion ||
      last.review
    )
      return different();
    return last.canRetry
      ? { kind: "Research", retry: last.id }
      : stopped("The research attempt cannot be retried.");
  }
  if (!first.brief || first.handoff || first.agentId !== researcher)
    return different();
  if (!first.decision)
    return {
      kind: "Check brief",
      id: first.id,
      message: "Read the findings and decide whether to share an excerpt.",
    };
  if (!first.decision.accepted)
    return stopped("Research was rejected. No handoff is available.");
  if (!first.outgoing)
    return first === current
      ? { kind: "Handoff", source: first.id }
      : different();
  if (first.outgoing.agentId !== developer) return different();
  if (first === current) {
    const last = attempts.find((a) => a.handoffSource === first.id);
    return last?.canRetry && last.fixtureVersion
      ? { kind: "Handoff", source: first.id, retry: last.id }
      : stopped("The reserved handoff cannot be retried.");
  }
  if (first.outgoing.resultId !== records[1].id) return different();
  for (let i = 1; i < records.length; i++) {
    const record = records[i];
    if (!record.draft || record.agentId !== developer) return different();
    if (i === 1) continue;
    const correction = record.draft.correction;
    if (
      correction?.sourceId !== records[i - 1].id ||
      !attempts.some(
        (a) =>
          a.id === correction.reviewId &&
          a.agentId === reviewer &&
          a.review?.testId === correction.testId,
      )
    )
      return different();
  }
  const id = current.id,
    test = current.tests?.[0];
  if (current.decision)
    return {
      kind: "Finished",
      message:
        "Draft #" +
        id +
        " " +
        (current.decision.accepted ? "accepted" : "rejected") +
        " by " +
        current.decision.by +
        ". The task is unchanged.",
    };
  if (!test)
    return {
      kind: "Test",
      id,
      message: "Check draft #" + id + " and preview a fresh offline test.",
    };
  if (
    test.harness !== harness ||
    test.image !== data.testing.image ||
    test.revision !== current.revision ||
    !["Passed", "Failed", "Invalid output"].includes(test.status)
  )
    return {
      kind: "Test",
      id,
      message:
        "Test #" +
        test.id +
        " has no current verdict (" +
        test.status +
        "). Check the runner before retesting.",
    };
  if (test.status === "Passed")
    return {
      kind: "Decide",
      id,
      message:
        "Test #" +
        test.id +
        " passed. Inspect the file and results before deciding.",
    };
  const used = current.correctionAttempts ?? 0;
  if (used >= 3)
    return stopped(
      "All three correction attempts used. Decide the draft manually.",
    );
  const reviews = attempts.filter((a) => a.review?.sourceId === id);
  const review = reviews.find(
    (a) =>
      a.agentId === reviewer &&
      a.status === "Completed" &&
      a.review?.testId === test.id &&
      !a.review.stale &&
      a.review.advice,
  );
  if (review)
    return {
      kind: "Correct",
      test: test.id,
      review: review.id,
      attempt: used + 1,
    };
  if (reviews.length >= 3)
    return stopped(
      "All three reviews used without current advice from this Reviewer. Decide the draft manually.",
    );
  return { kind: "Review", test: test.id };
}
