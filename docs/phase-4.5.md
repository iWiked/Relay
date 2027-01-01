# Phase 4.5 · Job queue, scheduling and parallel work

**Status** · [Phase 4.5.1](phase-4.5.1.md) implements the single-slot queue. [Phase 4.5.2](phase-4.5.2.md) adds in-queue reminders, dependency checks, pause and linked retries. [Phase 4.5.3](phase-4.5.3.md) adds optional model and VM overlap. [Phase 4.5.4](phase-4.5.4.md) adds live plan status, mobile queue filters and an opt-in local overlap test. Build on the [guided feedback loop](phase-4.4.md). Keep the local SQLite deployment, existing permissions and levels 0–2. A job represents one operation on one approved subtask. A guide still describes the next step and never grants authority.

## What changes for a user

Open **Agents → Queue** to see work across the current project. Show **Ready for review**, **Waiting**, **Running** and **History**. Each row links to its task and plan graph, names the worker and requester, explains any delay, and shows the next permitted action. Use the same order on mobile. A screen reader announces changes to the active job. The task dialog shows its own jobs.

- **Run now** keeps the existing preview and confirm flow when capacity is available.
- **Queue this step** saves a request to prepare a preview. A busy model is a visible wait. A free slot can prompt the user to review the request. A preview still expires after two minutes.
- **Schedule** sets a time to bring a step back for confirmation. Store UTC, show local time and the next occurrence. Start with one-time reminders, then optional daily and weekly schedules. Preserve the chosen time zone for recurrence. Move a skipped local time to the next valid minute and fire once at the earlier occurrence of a repeated time.
- **Pause** holds pending work. **Cancel** closes a queued job or asks a running worker to stop. **Retry** opens a new linked preview with a fresh request ID. Completed work stays in history.

Suppose the plan contains two independent subtasks. One tests a CSV export in a VM while the other researches import requirements on Ollama. A third subtask to verify the round trip stays blocked until both prerequisite tasks are marked Done. Accepting a brief or passing a VM test never marks a task Done.

```mermaid
flowchart LR
  now[Queue step] --> ready{Prerequisites met?}
  time[Reminder due] --> ready
  ready -->|No| wait[Blocked]
  wait -->|Dependency changed| ready
  ready -->|Yes| queue[Queued]
  queue -->|Capacity available| view[Fresh preview]
  view -->|Person confirms| claim{Claim slot}
  claim -->|Busy| queue
  claim -->|Model job| model[Local model]
  claim -->|Test job| vm[Offline VM]
  model --> record[Save evidence]
  vm --> record
  record --> decision[Human decision or next preview]
```

## Communication model

| Mechanism | Responsibility |
| --- | --- |
| Dependency graph | Determines which tasks may advance. Recheck approved plan links, prerequisites and task state on dispatch. Show job and attempt IDs in the graph. |
| Directed handoff | Carries a person’s selected excerpt or review reference to a specific worker. Pin the source ID and revision. Keep the single-recipient rule. |
| Events | Record transitions and wake the scheduler or UI. A listener reads the authorized job state from SQLite. Receiving an event cannot authorize execution. |

## Durable state

Use the existing server process and SQLite. Start with one coordinator. No external broker is needed.

- `worker_jobs` stores project, subtask, plan step, operation, worker version, requester, referenced input revisions, earliest start, state, revision, request ID and linked attempt or report. Enforce unique request IDs within the project. A repeated request with a different payload is a conflict.
- `worker_job_events` records job ID, monotonic sequence, transition, actor, time and a short reason. Insert each event alongside its state update. Use the existing project audit system and retention policy. Exclude prompts, files and guest output.
- `worker_schedules` records the owner, scope, recurrence, next due time and paused state. Deduplicate occurrences by schedule ID and due time.
- A slot reservation names its job and includes a unique lease token and heartbeat. Conditional updates check the job revision and token. Only one live operation per subtask can own a slot. Expiry indicates a recovery problem and cannot prove an external process has stopped.

Persist references to already saved inputs. Never persist a session, preview ticket, API key or copied prompt in the queue. Ask the requester to supply any unsaved text again when preparing a later preview. Deleting a task retires its scheduled work. Bind jobs to the approved step so a reused task ID cannot revive them.

## Lifecycle and approval

| State | What happens next |
| --- | --- |
| Scheduled | Once due, check the actor, scope and prerequisites. Coalesce missed occurrences to one reminder. |
| Blocked | Show the dependency or configuration that needs attention. Recheck when relevant state changes. |
| Queued | Order eligible jobs fairly. Hold no execution slot and consume no model budget. |
| Ready for review | Rebuild the exact preview for the current user. Permit confirmation while its ticket is valid. |
| Running | Confirm once, reserve capacity and any attempt allowance, then execute one operation. |
| Stopping | Discard late results. Hold the slot until the model drains or the guest is confirmed gone. |
| Completed | Link the resulting brief, draft, advice or test report. Preserve the existing human decision process. |
| Failed, cancelled, discarded or interrupted | Keep evidence and a safe reason. Require a new linked request and preview to try again. |

Pause is a flag on waiting jobs and schedules. Pausing a guide affects suggestions only. Pausing a schedule suppresses future reminders. Neither cancels running work. Changing the scope or permissions invalidates any outstanding preview.

**The approval boundary** stays at dispatch. Only the requesting person can confirm their preview. A scheduled worker step creates a reminder. It cannot send data to a model, boot a VM, transfer an excerpt, charge quota, change a task or approve a result. Keep the existing automatic planning rules separate. No paid calls or automatic retries in this phase.

A busy slot at confirmation leaves the job queued without charging an attempt. Ask for confirmation again when capacity returns. Never save a ticket to execute later. Validate actor, session, project membership, worker grants, current model, task, route, policy, linked evidence, capacity and quota again at dispatch. Recheck after warm-up, before disclosure and before publishing results.

## Parallel execution

Start with one total worker slot and a disabled-by-default switch for overlap. Once recovery tests pass, allow **one local model operation and one verified VM operation** at the same time on different subtasks. Keep the existing VM isolation checks and cleanup latch. Share the model slot with warm-ups, research, drafting, review and other local generation paths. A second model call or VM waits.

1. Select eligible jobs by resource. Rotate projects with pending work and use oldest eligible request first within a project. A blocked task or absent requester must not reserve capacity. Show a wait reason without revealing another project's identity.
2. At confirmation, claim the job revision, subtask, resource and request ID in one short SQLite transaction. Reserve the model attempt exactly once. Reuse the worker service's existing attempt and receipt logic.
3. Run the external operation outside SQLite. A heartbeat renews the lease. Finish with one conditional transaction that checks the claim, updates evidence, records the event and releases the slot when cleanup is confirmed.
4. On restart, rebuild waiting jobs and invalidate old previews. Mark stranded execution interrupted. Treat an unknown model or guest state as unavailable until reconciled. Never replay a previously started operation. A stale lease token cannot publish output or release a newer claim.

The graph permits parallel work only on eligible, independent tasks. A previously completed prerequisite that reopens must invalidate dependent previews and late results. A failed VM assertion is a **completed test with a failing verdict**. A lost runner is an **execution failure**. Only current, verified evidence can guide the next correction.

## API and UI boundaries

Extend the existing project agents API with a jobs list, a single-job history and commands to queue, pause, resume, cancel and retry. Use the project's existing access checks and strict request schemas. Return a revision for each mutation and a cursor for activity updates. Keep the current worker preview and confirmation paths as the only routes that authorize model and VM operations. Link them to the job ID and revision in the preview scope. Manual operations must use the same capacity limits.

Start with short polling while the queue is visible. Reuse the scheduler clock for due reminders and trigger a refresh after transitions. Users see only work within current project permissions. Managers can pause project intake or cancel eligible work under existing rules. A manager cannot reuse another person's preview. Owners control scheduling and parallel execution policies.

## What to measure

Track wait time separately from time spent awaiting human approval. Measure median and 95th-percentile wait by resource, completion time for two independent subtasks, duplicate attempts, interrupted jobs, rejected stale approvals and recovery time. Keep these counts project-scoped. Use the same mock model delays and VM durations for sequential and overlapping runs, then check resource usage on the target machine. Keep overlap opt-in until the time saving is repeatable without extra failures.

## Delivery and acceptance

| Milestone | Deliver | Prove before moving on |
| --- | --- | --- |
| 4.5.1 | Durable SQLite queue, job state, project view, audit and restart recovery with one slot | Duplicate submissions share one receipt. A crash at reservation, launch or completion cannot replay work. Stale permissions block dispatch. |
| 4.5.2 | Scheduled reminders, dependency wake-up, pause and manual linked retries | Use a fake clock for missed occurrences, timezone changes, expiry and quota rollover. No unattended model or VM requests. |
| 4.5.3 | Separate model and VM slots, project fairness and per-task exclusion | Prove independent work overlaps. Verify same-task races, two model calls, two guests and stale lease completions are blocked. Confirm cleanup after cancellation. |
| 4.5.4 | Graph overlays, mobile queue and end-to-end validation | Run two independent tasks plus a dependent third through cancellation, restart, evidence inspection and manual decisions. Verify one real local model and one disposable VM can overlap within host limits. |

Roll back overlap by disabling the switch and draining running jobs. Keep history available and require fresh previews for any work left waiting.
