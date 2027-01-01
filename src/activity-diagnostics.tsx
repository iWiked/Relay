import type { Detail, Row } from "./activity";
import { stamp } from "./activity";
import type { Diagnostic } from "./diagnostics";
import { AlertTriangle, ExternalLink } from "lucide-react";

const guidance = {
  model_timeout: [
    "Model timed out",
    "Relay stopped waiting for Ollama. No result was saved.",
  ],
  model_connection_lost: [
    "Model connection lost",
    "Relay lost the connection before receiving a result. Ollama may have continued running.",
  ],
  model_unavailable: [
    "Model request failed",
    "Check the local service, selected model and available memory.",
  ],
  model_invalid_response: [
    "Invalid model response",
    "The response did not meet the worker’s format or size requirements. Review the request and model settings.",
  ],
  model_repeated_correction: [
    "Repeated correction",
    "The model returned an earlier version of this file. Review the failed cases and revise the correction guidance.",
  ],
  vm_cases_failed: [
    "CSV checks failed",
    "The VM finished and at least one case failed. Compare the report with the draft before requesting a correction.",
  ],
  vm_invalid_output: [
    "No gradeable output",
    "The VM finished without a gradeable result. Inspect the draft’s return type and output format. No case was graded.",
  ],
  vm_timeout: [
    "VM timed out",
    "The test exceeded its time limit. Review the draft for work that may not finish.",
  ],
  vm_resource_limit: [
    "VM resource limit",
    "The test reached a resource limit. Check the draft’s memory and processing requirements.",
  ],
  vm_isolation_unavailable: [
    "Isolation unavailable",
    "Relay could not verify the isolated environment. No result was graded.",
  ],
  vm_cleanup_unconfirmed: [
    "VM cleanup unconfirmed",
    "Relay could not confirm that the guest stopped. The output cannot be used.",
  ],
  cancelled: [
    "Job cancelled",
    "No new result was published. Check the task queue for any remaining work.",
  ],
  interrupted: [
    "Execution interrupted",
    "Relay restarted during execution. The actual end time is unknown. Review the last event and any available evidence.",
  ],
  discarded: [
    "Result discarded",
    "Relay could not publish the result. Check the current plan, permissions and inputs.",
  ],
} satisfies Record<Diagnostic, [string, string]>;

export function explanation(job: Row): [string, string] | undefined {
  if (job.diagnostic && Object.hasOwn(guidance, job.diagnostic))
    return guidance[job.diagnostic];
  if (job.state === "Failed")
    return [
      "Execution failed",
      "No specific cause was recorded. Check the job events and available evidence.",
    ];
  if (job.state === "Stopping")
    return [
      "Cancellation requested",
      "Wait for cleanup to finish. A request to stop does not confirm that the guest has stopped.",
    ];
  if (job.state === "Queued") {
    switch (job.status) {
      case "Paused":
        return [
          "Job paused",
          "Open the task queue to check who can resume this job.",
        ];
      case "Scheduled":
        return [
          "Scheduled job",
          "Check the reminder in the task queue. A reminder never starts work.",
        ];
      case "Blocked":
        return [
          "Job blocked",
          "Check the plan step and resolve outstanding prerequisites or restrictions.",
        ];
      case "Waiting":
        return [
          "Waiting for capacity",
          "Check the current worker status before preparing the job.",
        ];
      case "Reminder due":
        return [
          "Reminder due",
          "The requester must preview and confirm the job in the queue.",
        ];
      default:
        return [
          "Awaiting confirmation",
          "The requester can open the queue to check the inputs and prepare a fresh preview.",
        ];
    }
  }
  if (job.verdict === "Passed" && job.state === "Completed")
    return [
      "CSV checks passed",
      "The tested cases passed. Review and acceptance of the draft are separate decisions.",
    ];
  return undefined;
}

export function Diagnosis({ data }: { data: Detail }) {
  const note = explanation(data.job);
  if (!note) return null;
  return (
    <section className="activityDiagnosis" aria-label="Job diagnosis">
      <strong>{note[0]}</strong>
      <p>{note[1]}</p>
      {data.lastKnown && (
        <p>
          Last prior event · #{data.lastKnown.revision} {data.lastKnown.state} ·{" "}
          {stamp(data.lastKnown.created)}
        </p>
      )}
    </section>
  );
}
const runbooks = {
  model: [
    "Model recovery",
    "Ask the operator to verify that Ollama has stopped before releasing the worker slot.",
    "phase-4.5.1.md#controls-and-recovery",
  ],
  vm: [
    "VM recovery",
    "Ask the operator to confirm guest shutdown and reverify the offline runner.",
    "fixture-runner.md#boundaries-and-recovery",
  ],
} as const;
export function Recovery({ data }: { data: Detail }) {
  if (!data.draining && !data.recovery) return null;
  return (
    <section className="activityRecovery" aria-label="Current recovery">
      <h3>
        <AlertTriangle />{" "}
        {data.recovery
          ? "Operator verification required"
          : "Model still draining"}
      </h3>
      {data.draining && (
        <p>
          The cancelled call still holds its model slot. Wait for Relay to
          confirm release.
        </p>
      )}
      {data.recoveryResources?.map((resource) => {
        const [title, action, doc] = runbooks[resource];
        return (
          <div key={resource}>
            <p>{action}</p>
            <a
              href={"https://github.com/iWiked/Relay/blob/main/docs/" + doc}
              target="_blank"
              rel="noreferrer"
            >
              {title} procedure <ExternalLink />
            </a>
          </div>
        );
      })}
      <p>
        Wait for clearance before requesting a retry. Relay will not start it
        automatically.
      </p>
    </section>
  );
}
