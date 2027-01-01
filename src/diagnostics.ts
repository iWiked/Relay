import type { Verdict } from "./fixture";
import type { JobState } from "./jobs";

// The database and API share this closed vocabulary. Provider text never
// determines an outcome. Missing codes from older releases stay unknown.
export const modelFailures = [
  "model_invalid_response",
  "model_repeated_correction",
  "model_timeout",
  "model_connection_lost",
  "model_unavailable",
] as const;
export type ModelFailure = (typeof modelFailures)[number];
export const diagnosticCodes = [
  ...modelFailures,
  "vm_cases_failed",
  "vm_invalid_output",
  "vm_timeout",
  "vm_resource_limit",
  "vm_isolation_unavailable",
  "vm_cleanup_unconfirmed",
  "discarded",
  "cancelled",
  "interrupted",
] as const;
export type Diagnostic = (typeof diagnosticCodes)[number];

const vmCodes = {
  Running: null,
  Stopping: null,
  Passed: null,
  Failed: "vm_cases_failed",
  "Invalid output": "vm_invalid_output",
  Timeout: "vm_timeout",
  "Resource limit": "vm_resource_limit",
  "Isolation unavailable": "vm_isolation_unavailable",
  "Cleanup unconfirmed": "vm_cleanup_unconfirmed",
  Cancelled: "cancelled",
  Interrupted: "interrupted",
  Discarded: "discarded",
} as const satisfies Record<Verdict, Diagnostic | null>;

export function vmDiagnostic(status: Verdict) {
  return vmCodes[status];
}
export function stateDiagnostic(state: JobState) {
  switch (state) {
    case "Discarded":
      return "discarded";
    case "Cancelled":
      return "cancelled";
    case "Interrupted":
      return "interrupted";
    default:
      return null;
  }
}

// A historical VM verdict is itself structured evidence. Ignore orphaned
// or contradictory codes, even on databases created before validation.
export function recordedDiagnostic(
  state: JobState,
  resource: "model" | "vm" | "unclassified",
  stored: unknown,
  verdict: Verdict | null,
): Diagnostic | null {
  const common = stateDiagnostic(state);
  if (common) return common;
  if (resource === "model" && state === "Failed")
    return modelFailures.find((v) => v === stored) ?? null;
  if (resource === "vm" && verdict) {
    const code = vmDiagnostic(verdict);
    if (!code || (stored !== null && stored !== code)) return null;
    if (
      state === "Completed" &&
      (verdict === "Failed" || verdict === "Invalid output")
    )
      return code;
    if (
      state === "Failed" &&
      (verdict === "Timeout" ||
        verdict === "Resource limit" ||
        verdict === "Isolation unavailable" ||
        verdict === "Cleanup unconfirmed")
    )
      return code;
  }
  return null;
}
