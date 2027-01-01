import type { JobKind, JobState } from "./jobs";
import type { Verdict } from "./fixture";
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
