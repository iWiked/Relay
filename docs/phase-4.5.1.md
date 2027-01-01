# Phase 4.5.1 · Worker queue

Save a local model request or VM test for a later decision. Relay uses its existing SQLite database and the same single execution slot as manual runs. No service, broker or new credentials are required.

## Queue a step

1. Open **Assign worker** on an eligible subtask from an approved plan. Prepare a research brief, code draft, independent draft review, correction or offline fixture test.
2. At the preview, choose **Queue this step**. This saves references without reserving a handoff, spending a model attempt or starting a guest. Checklists still run immediately after their usual confirmation.
3. Open **Task queue** on the subtask or **Agents → Queue** for the project. Each row shows the requester, worker, task, operation and history. Open **Worker activity** to see full evidence or follow the plan link.
4. As the requester, choose **Prepare job** and re-enter any free text. Review the fresh prompt or exact VM file and confirm within two minutes. A busy slot requires another preview. No job runs unattended.
5. Open worker activity for results and decisions. A completed VM job can have a failing verdict. Failures, cancellations and interruptions never cause an automatic retry.

The project list shows the latest 30 entries, with older pages available. Up to 50 waiting jobs can be queued in one project. A queued step reserves no position in the execution slot. Among current confirmations, the first eligible one claims it. A person who leaves a preview open cannot block other users.

## Controls and recovery

- Only the requester can preview and confirm a queued step with current permissions. The requester or an agent manager can cancel eligible work. Cancelling a running model request discards late output while the model drains. VM cancellation waits for cleanup.
- Queueing stores IDs, revisions, request metadata and selected excerpt offsets. It omits free text, the excerpt itself, file bodies, credentials and preview tickets. The original tasks, notes, worker results and reports remain subject to their normal access and retention rules.
- If source work, grants, linked evidence, task state or policy changes, a stale request can fail its fresh checks. Cancel it and queue a new step from current activity. Ending a feedback guide does not cancel separately queued steps.
- Restart keeps waiting jobs and invalidates previews. Running or stopping jobs become interrupted. Worker and VM recovery rules still apply, including the VM cleanup lock. Relay never resends the prior request. There is one active Relay server per database.
- Relay persists slot ownership before starting external work, even for manual calls. An unconfirmed VM blocks the slot until the existing runner verification procedure succeeds. After an interrupted model call, timeout or lost connection during warm-up or generation, stop Relay, check the model service for outstanding work and let it finish or stop it. Only after checking, launch Relay once with `RELAY_MODEL_RECOVERED_AT` set to the current Unix time in milliseconds (PowerShell `[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()`). Remove the variable afterward. A timestamp older than the reservation or in the future cannot release the slot. This operator acknowledgement never retries work or clears a VM lock.
- The queue is optional. [Phase 4.5.2](phase-4.5.2.md) adds reminders, pause and linked retries. Project fairness, parallel slots and automatic dispatch are outside this milestone.

## API

Under `/api/projects/:id/agents/work/jobs`, GET returns the project page with optional `taskId` and `before` filters. POST accepts `enqueue` with the original worker preview input, or `preview`, `confirm` and `cancel` with the job ID and revision. Supply the same criterion at preview and confirmation. Confirmation also needs the session’s current ticket. A repeated enqueue with the same request ID and input returns the same job ID. Confirmation reuses the existing attempt or report receipt.

The jobs and events tables are updated in the same transactions as worker attempt or VM report reservations and outcomes. An interrupted job gets a recovery event on startup. Run `npm run check` to verify the API, SQLite recovery and browser workflows.
