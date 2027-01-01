# Phase 4.6.3 · Job diagnostics and recovery

Open **Agents → Activity** and select a job, or choose **Inspect job** from queue history. The diagnosis describes the recorded job. **Now** reports current capacity and any server-wide recovery requirement. Both can change independently. If you paged through events, return to the first events for a live update.

| Observation | Next step |
| --- | --- |
| Blocked, paused, scheduled or waiting | Check the displayed reason. Open the plan for prerequisites or the task queue for reminders and controls. Reminders require a fresh preview and confirmation. |
| Model timed out or lost its connection | Inspect the attempt. If the model slot requires operator verification, follow the [model recovery procedure](phase-4.5.1.md#controls-and-recovery). A missing response cannot establish that generation stopped. |
| Model response rejected or correction repeated | Review the requested format, output size and previous drafts. For repeated files, revisit the failed cases and correction guidance. |
| Completed VM job with failed checks | Compare the report and draft. Execution completed, but at least one case failed. Invalid output means there was no gradeable result. |
| VM timeout or resource limit | Review the draft and test report before considering another run. |
| Isolation unavailable or cleanup unconfirmed | Follow the [offline runner procedure](fixture-runner.md#boundaries-and-recovery). Never clear the lock from Activity. |
| Cancelled, stopping, discarded or interrupted | Check the current slot and last available event. Cancellation can leave a model call draining. Restart detection is an observation time. The actual end may be unknown. |

Recovery links open public Relay documentation without project identifiers. The inspector cannot release a slot, start a retry, send a model request, run a guest, accept evidence or change a task. The queue and task history withhold linked retries during recovery or while the cancelled call owns a draining model slot. Before showing a retry, the queue checks the current task, source evidence and remaining attempts. The requester still needs current access, a fresh preview and explicit confirmation.

## Storage and compatibility

On startup Relay adds one nullable, constrained `worker_jobs.diagnostic` column. Back up the database before upgrading. A new outcome is recorded in the transaction that updates the job and appends its event. The migration preserves existing jobs, events, approvals and locks. It never classifies free-form legacy text. Old model failures have a generic explanation. Structured job states and matched VM verdicts can still explain older history. No new provider configuration is needed.

Activity rows carry a nullable `diagnostic` from the [fixed vocabulary](../src/diagnostics.ts). The detail endpoint also returns `lastKnown` for reliable events preceding interruption or discard, `draining` for the selected cancelled call and `recoveryResources` for current operator checks. No lease owner, request payload or raw provider error is needed. Current recovery can apply to work elsewhere on the server. Inspecting one job never identifies another project's jobs.

Run `npm run check` for database upgrade, failure, cancellation, restart, visibility and browser coverage with controlled providers.
