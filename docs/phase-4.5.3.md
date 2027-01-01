# Phase 4.5.3 · Parallel execution

Relay defaults to one operation at a time. A workspace owner can open **Agents → Queue → Parallel execution** and enable overlap for the project. Disable it to return to serial execution. Active work drains normally. A change invalidates unconfirmed queued previews and is recorded in the project audit history.

## What can run together

- One local model operation and one verified offline VM test may overlap. Both projects must opt in before the operations start. The model and VM limits apply across this Relay server, including work started outside the queue.
- Tasks in the same project must be independent. The same task, parents, children and transitive dependencies cannot occupy both slots. Each operation retains the usual access, approval, prerequisite and evidence checks.
- Warm-ups, local proposals, reviews, questions and worker requests share the model slot. A cloud request remains exclusive. This setting never enables a provider, starts a guest, changes a quota or authorizes spending.
- The queue shows slot availability and a wait reason without disclosing another project's name or tasks. A queued request still requires its own fresh preview and explicit confirmation. Busy confirmations return the job to waiting without consuming a model attempt. Reopen the preview to try again.

## Project fairness

Project rotation applies to queued confirmations ready for reservation within the same 20-millisecond window. Model requests first check Ollama metadata, so two confirmations sent at the same time can enter different windows. The least recently served project gets the first chance at a resource. Serial projects share their recent activity across both resources. Relay considers older job IDs first within a project. A stale or unauthorized confirmation cannot claim a turn. Only successful reservations update the rotation in SQLite. Direct requests check capacity immediately. There is no background dispatch, saved approval, or guarantee of a future slot.

## Recovery and verification

A lease records the project, resource, task when applicable, queued job ID, an opaque token and a heartbeat. Task deletion cannot free a running slot. Reservations and worker evidence use short transactions. Relay checks the lease before disclosing input and publishing results. Completion and release are conditional on the original token. Cancelled calls hold capacity while draining. Unconfirmed guest cleanup and interrupted model calls block new claims until recovery.

Use one Relay process per database. Heartbeats run every five seconds. A heartbeat older than five minutes requires investigation and restart. Relay never takes over an expired lease. On startup, waiting jobs survive, interrupted executions are recorded and never replayed. Follow the [operator recovery procedure](phase-4.5.1.md) before starting new work.

The project jobs API returns `capacity` with policy revision, opt-in state and model and VM occupancy. Each job includes `waitReason`. Owners can POST `op` set to `parallel`, the current capacity `revision` and an `enabled` boolean.

Run `npm run check` to exercise admission, cancellation, recovery and browser controls. The tests use controlled providers. Testing host memory pressure, timing and overlap with a real local model and disposable VM belongs to [Phase 4.5.4](phase-4.5.md).
