import type { ModelFailure } from "../src/diagnostics";
import type { BriefInput } from "../src/work";
import { verdicts as fixtureVerdicts } from "../src/activity-options";

const messages = {
  discarded:
    "Access or context changed, or the preview expired. No result saved.",
  cancelled: "Cancelled by a person. No result saved.",
  restarted: "Relay restarted before the worker completed.",
  model_timeout:
    "Ollama timed out. No result saved. Check the worker slot before retrying.",
  model_connection_lost:
    "Lost the Ollama connection. No result saved. Check the worker slot before retrying.",
  model_unavailable:
    "The model request failed. Check Ollama and the selected model.",
  model_repeated_correction:
    "Ollama repeated an earlier file in this correction chain. The draft is unchanged. Check the failed cases and revise the guidance.",
  review:
    "Ollama did not return a valid draft review. Check the model and preview again.",
  correction:
    "Ollama did not return a valid replacement. Check the file format and size before trying again.",
  draft:
    "Ollama did not return a valid CSV file. Request one replacement under 6 KiB.",
  brief:
    "Ollama did not return a valid brief. Check the model or shorten the request.",
};

export function failureReason(
  code: ModelFailure | undefined,
  input: BriefInput,
) {
  if (!code) return messages.discarded;
  if (code !== "model_invalid_response") return messages[code];
  if (input.reviewTarget) return messages.review;
  if (input.correction) return messages.correction;
  return input.fixtureVersion ? messages.draft : messages.brief;
}

// Older installations may contain arbitrary free text. Only render exact
// Relay-authored messages. Never infer diagnostic codes from these strings.
const reasons = new Set(Object.values(messages));
const verdicts = new Set<string>(fixtureVerdicts);

export function publicOutcome(value: string, fixture = false) {
  if (!value) return "";
  return (fixture ? verdicts : reasons).has(value)
    ? value
    : "Details unavailable.";
}
