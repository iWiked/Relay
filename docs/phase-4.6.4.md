# Phase 4.6.4 · Queue time

Open **Agents → Activity → Timings and outcomes** to compare queue time across the filtered set of finished jobs. Select a job for its own breakdown. Each job contributes its own time, including any overlap with another job. A linked retry starts a new clock.

**Before start** still measures creation to reservation. **Queue time** also covers jobs cancelled before reservation up to cancellation, and in the inspector a queued job up to the current sample. Poorly formed job histories are excluded. Coverage is the share of that duration attributed to a category, including estimated capacity time. A zero duration has no percentage.

| Category | Interpretation |
| --- | --- |
| Paused or suspended | A person paused this job, or reminders for its schedule were suspended. |
| Scheduled | A future first reminder holds the job. Time after the deadline is never charged to this schedule. |
| Prerequisites | The scheduler or dispatch path observed an unfinished dependency. Changes between samples may be detected later. |
| Preview to confirmation | Time from issuing the matched preview to validating a confirmation. Includes request handling and transport. This cannot measure human attention. |
| Capacity (estimate) | From a valid confirmation rejected for capacity until Relay next observes availability. A slot can free up between observations. |
| Unknown | Unobserved time, open intervals, old records, abandoned or expired previews, and gaps across a restart. |

Each interval is counted at most once. A pause takes priority over a schedule, then dependencies. Confirmed contention takes priority over overlapping preview time. Approval, execution, task completion and evidence acceptance remain separate. An Activity read never samples availability for timing, updates an observation, or advances a reminder.

## Storage and recovery

Back up SQLite before starting this release. Startup creates `worker_waits` with an independent event sequence, job reference, timestamp, fixed category and optional duration in milliseconds. Deleting the job deletes its observations. No backfill guesses why older jobs waited. Tickets, prompts, request text and correlation keys never enter the timing table.

The server validates the preview in memory. If a claim fails for capacity, its transaction rolls back before the server rechecks access and the queued job in a new transaction. Superseded claims are ignored. A recording failure emits a generic warning and preserves the original rejection. If a boundary cannot be inserted, Relay marks a gap after the last observation to keep an open interval from spanning missing data. A full SQLite rollback stops the reservation. Relay never automatically retries or accepts evidence.

## Controlled comparison

Run `npm run check`. The synthetic test uses two disposable projects with the same independent VM and research steps, plus a third blocked step. A controlled clock models 800 ms for the VM and 400 ms for research. The expected elapsed times are 1,200 ms serially and 800 ms with parallel execution enabled. The test checks the 400 ms intersection, one attempt per step, pending evidence, unchanged dependencies and released slots. These are deterministic fixture timings. For real hardware follow the [separate local exercise](phase-4.5.4.md#verification).
