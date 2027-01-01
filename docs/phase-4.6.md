# Phase 4.6 · Agent observability

**Status.** [Phase 4.6.1](phase-4.6.1.md) implements the read-only API. [Phase 4.6.2](phase-4.6.2.md) adds the dashboard. [Phase 4.6.3](phase-4.6.3.md) adds job diagnostics and recovery guidance. [Phase 4.6.4](phase-4.6.4.md) adds observed queue waits, estimates and coverage.

**Design proposal.** Add a read-only **Activity** view to a project's Agents screen. Start with jobs submitted through the [worker queue](phase-4.5.1.md). Keep the [plan graph](phase-4.5.4.md) for dependencies and decisions. Use Activity to answer three questions.

1. **Where did the time go?** Compare time before execution with time spent running a model or VM job.
2. **What happened?** Follow a plan step through approvals, queued attempts, retries and evidence.
3. **What can I do next?** See why a job stopped and open the existing control that can resolve it.

A job finishing, a test passing, a person accepting evidence and a task moving to Done are four separate facts. The view never changes a task, consumes quota or starts work. Direct calls outside the queue, paid API costs, host resource monitoring, automatic repairs and cross-project rankings stay outside this release.

## A user's path

A developer opens **Agents → Activity** after seeing a red test result. The VM did finish. One assertion failed. Selecting the job opens the exact report, with the affected case and a link to the pending draft. The developer can inspect the draft before deciding whether to ask for a correction. A timeout on another task shows a different action because the model slot may still be occupied.

```text
Activity      CSV delivery                     Last 24 hours ▾
Queued jobs   All workers ▾   All resources ▾   All outcomes ▾

Completed        Execution failures     VM reports passed
3 of 4           1 of 4                 1 of 2

Timeline      Plan #8                          elapsed seconds
                         0         10        20        30
Model    #41 Researcher |··██████████                     Completed
VM       #42 CSV check  | ····█████████                   Completed · Failed
Model    #43 Developer  |              ·████              Failed
VM       #44 CSV check  |                  ··████████████ Completed · Passed
               · Before start    █ Executing

Selected job #42     Fixture test     Report #9
Before start 4 s     Execution 9 s     Verdict Failed
One or more CSV cases failed. Inspect the report before retrying.
[View report]   [Open plan step]   [View task queue]
```

- Default to the project's last 24 hours. Offer 7 and 30 days, saved worker label, resource, job kind, terminal state, VM verdict and plan or task filters. Keep filters and scroll position when returning from evidence. Show the active scope beside the totals.
- **Timeline** groups jobs into Model and VM lanes on a shared time axis. Keep the full job interval in the inspector when a bar is clipped. Show retries as separate rows with a link to their parent. Use the existing plan graph for dependency arrows. Overlap alone does not establish a dependency or a speedup.
- **Attribution** shows the saved worker label from `worker_jobs.agent` separately from the requester and the event actor in `worker_job_events.by`. The worker filter matches the recorded label exactly. Renames may split history and identical labels may group different workers. Treat a label as display text, never as a stable identity or permission.
- **Job details** lists changes by revision with timestamp, actor, event, attempt or report reference and safe next action. The current wait reason is a separate live observation. A reminder, policy update or pause does not create a new attempt.
- **On mobile**, use a single chronological list with resource, ID, duration and text status. Tapping a row opens the same details. Keep filters within the viewport at 360 px and actions at least 44 px high. Provide a keyboard-accessible list on desktop, restore focus on close and announce a selected job's state changes once. Never depend on color or hover.
- **Navigation** works in both directions. A graph step opens Activity filtered to that run and task. Queue history opens the exact job. From the inspector, link back to the specific plan step, task queue and authorized evidence. If a target disappears, show “Evidence unavailable” and never substitute another attempt.

## How to measure work

The default historical cohort is jobs with a terminal event in the selected half-open UTC interval `[from, to)`. A job that started before the window and finished inside counts once with its full valid duration. Show active work separately as **Now**. Never mix live counts into historical denominators. Compute statistics over all matching jobs before pagination.

| Display | Calculation | Important limits |
| --- | --- | --- |
| Before start | First Running time minus job creation | Includes pauses, schedules, approvals, dependencies and contention. No start means no sample. |
| Execution | Terminal time minus Running time | Include Stopping. Use Completed jobs for the main per-resource distribution. Show failed and cancelled durations separately. Exclude interrupted jobs. |
| End to end | Terminal time minus job creation | Label as one job. A retry has its own clock. Exclude interrupted jobs. |
| Completion | Completed divided by all terminal jobs | Include Failed, Cancelled, Discarded and Interrupted in the denominator. Show each count alongside the rate. |
| Execution failures | Failed jobs divided by all terminal jobs | Excludes unsuccessful VM verdicts on Completed jobs. |
| VM reports passed | Passed reports divided by Passed plus Failed reports | Count one report per job. Show Invalid output separately and show the number excluded. |
| Linked retries | Jobs with a non-null `retryOf` among matching terminal jobs | Count a replay of the same receipt once. A retry outside the window stays linked without changing the totals. |
| Observed overlap | Intersection of the unions of valid model and VM intervals for this plan | Use a separate interval query described below. This measures job overlap including setup. It cannot prove simultaneous inference and guest code execution. |

For overlap only, use every valid Completed interval intersecting the selected window, including jobs that finished after it. Clip both ends to the window before merging intervals. Exclude jobs still running. This value can change when a job finishes later. Label it **Completed overlap** and show it only for a single plan with both resources and all outcomes selected. Keep the terminal cohort for counts and duration distributions.

Use integer milliseconds on the server. Show local timestamps with the time zone and format durations only after aggregation. For p50 and p95 use nearest rank, sorted ascending with one-based rank `ceil(p × n)`. Return the sample count. Display **No samples** for an empty distribution or zero denominator and hide p95 below 20 samples. Omit missing, reversed or inconsistent timestamps from duration calculations, count exclusions and retain valid state counts. A restart timestamp is when Relay noticed an interruption. The actual end time is unknown.

### Worked example

These synthetic offsets are in seconds from one common origin. All four jobs belong to the same plan. They are examples, independent of local machine timings.

| Job | Resource | Queued | Running | End | Duration | State | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| #41 | Model | 0 | 2 | 12 | 10 | Completed | — |
| #42 | VM | 1 | 5 | 14 | 9 | Completed | Failed |
| #43 | Model | 14 | 15 | 19 | 4 | Failed | — |
| #44 | VM | 18 | 20 | 32 | 12 | Completed | Passed |

Jobs #41 and #42 overlap for 7 s. Completion is 3/4. The execution failure rate is 1/4. VM pass rate is 1/2. Model p50 is 10 s from one completed job. VM p50 is 9 s from two completed jobs. Neither resource has enough samples for p95. Job #42 spent 4 s before start and 9 s executing. It took 13 s end to end. In a narrower window of `[0, 13)`, only #41 contributes to the terminal job count. Both completed intervals still contribute 7 s of overlap once #42 has finished.

## Data and access

Use a small read service over the existing SQLite database. Keep this work in Relay's single server process. The [queue service](../server/jobs.ts) already stores most of the required facts.

| Source | Use | Constraint |
| --- | --- | --- |
| `worker_jobs` | Project, run, task, kind, current state, creation time, attempt and retry links | Scope by project first. Treat Fixture test as VM and the four current brief, draft, correction and review kinds as Model. Unknown kinds stay unclassified. |
| `worker_job_events` | Ordered event stream per job | Order by `(jobId, revision)`, even on equal timestamps. Its state column can contain an event label such as Reminder due. Use the latest matching terminal transition for the current terminal state. A missing terminal event excludes the job from the window and increments a separate incomplete-history count. |
| `worker_briefs` and `fixture_tests` | Evidence references, status and safe verdicts | Resolve `attemptId` in the correct table. Match project, task and request ID as well. For model attempts also match run ID. Never equate a test ID with a model attempt ID. |
| `worker_steps` and `agent_runs` | Step number, active task binding and approved run | Validate the original binding. If it disappears, never attach an old record to reused task data. |
| [Capacity](../server/capacity.ts) and current blockers | Which resource is busy or needs recovery right now | Reuse read-only availability checks. A cancelled model job can still hold its slot. A running slot may belong to another project. |

Read the source tables directly for the first release. Avoid invoking the queue list or `view=live` trace as an analytics query because they can advance reminders. Reuse their authorization and pure formatting helpers. Do not write an event on a page view. Build each response in a short read transaction. Select only the required columns. Bound the time window and inspect query plans on representative data before adding an index. Never compute totals from just the 30 visible queue rows.

### Activity API

All routes are relative to `/api/projects/:id/agents/work/activity`. See the [API guide](phase-4.6.1.md) for available fields. See the [diagnostics guide](phase-4.6.3.md) for typed outcomes and current recovery.

| Request | Result |
| --- | --- |
| `GET /` | Filter echo, server time, window, live counts, metric values with sample and exclusion counts, first page of job rows and next cursor |
| `GET /jobs/:jobId` | Authorized identifiers, current status, revision-ordered events, typed evidence links, retry links, diagnostics and current recovery state |
| `GET /runs/:runId` | Timeline grouped by resource for one approved plan, active rows, clipped overlap and step links |

- Validate IDs, UTC millisecond bounds, group filters and cursor using strict schemas. Reject unknown fields, malformed ranges and windows over 30 days. Default to 30 rows, maximum 100. Use a separate page cursor for events on long histories.
- Return active work separately from terminal pages. Apply the project, plan, task, worker label, kind and resource scope to both. Apply outcome and verdict only to terminal rows. Sort terminal rows by end time then job ID descending. Bind the cursor to the absolute window, scope and last tuple. Refresh starts a new window. A cursor confers no access.
- Poll the first page every 5 seconds while visible with active work and every 30 seconds when idle. Suspend polling on older pages, while hidden or when the dialog closes. Cancel obsolete reads and ignore late responses after navigation. On failure clear sensitive results, stop polling and offer Retry. Show “No queued activity” and a link to Queue on an empty project.
- Recheck [agent access](../server/agents.ts) on every request, including polling and links. Require current workspace membership, project visibility and `manageAgents` or `runAgents` under the existing rules. Apply the same active project, parent, task and plan scope before aggregating or returning details. Use the existing unavailable response for inaccessible IDs. Never expose another project's counts, identities or lease details. Return `Cache-Control: no-store`.
- Never include prompts, task descriptions, handoff excerpts, code, raw errors, model responses, guest output, request IDs, tickets, hashes, credentials or lease tokens. Return safe display labels and structured IDs. Open existing evidence views through their current permission checks. Retry, cancellation, review and acceptance remain separate actions in those views.
- Follow source deletion and retention automatically. No copied history or external telemetry. A source deletion can reduce historical counts. Keep the separately retained audit log outside the metrics query.

## Failure diagnostics

Show the observable fact first, followed by an action. Separate a historical diagnosis from the current server-wide recovery state. Use the [VM verdict](../src/fixture.ts) and job state for classification. Introduce a nullable, allowlisted diagnostic code at the [model](../server/brief.ts) and [VM](../server/fixture.ts) outcome write sites in the same transaction as the terminal event. Preserve existing records. For legacy model failures without a code, show a generic explanation. Never infer a root cause by parsing free-form error strings.

| Observation | Explain and offer |
| --- | --- |
| Queued with unmet prerequisites | Show the authorized prerequisite keys and open the plan. A passing test cannot complete a task. |
| Paused, scheduled or waiting for capacity | Show the current reason. Link to the queue. A reminder still requires a fresh preview and confirmation. |
| Completed VM job with Failed verdict | The check ran and at least one case failed. Open the report and, when allowed, the existing correction flow. |
| Completed VM job with Invalid output | The guest produced no gradeable result. Inspect the draft. Do not invent a failed case. |
| Failed model job | Distinguish invalid response, repeated correction, timeout and lost connection when recorded. Offer evidence or [operator recovery](phase-4.5.1.md) as appropriate. |
| Failed VM job | Distinguish Timeout, Resource limit, Isolation unavailable and Cleanup unconfirmed. Link to the [runner procedure](fixture-runner.md) for uncertain cleanup. |
| Stopping or Cancelled | Show the recorded state and any remaining resource drain separately. Disable any suggestion to retry while recovery is required. |
| Discarded or Interrupted | The result could not be published or execution was interrupted. Show the last reliable event. Recheck current access, evidence and recovery before proposing a linked retry. |

Activity never clears a lock, replays a ticket or calls a provider. A retry link opens the existing job controls. The requester still needs current permissions, a new request ID, a fresh preview and explicit confirmation.

## Delivery and acceptance

| Slice | Deliver | Required checks |
| --- | --- | --- |
| **4.6.1** | Project read service, event reconstruction and metrics over existing queue data | Reproduce the worked example. Test empty windows, equal timestamps, malformed history, percentile boundaries at 19 and 20, cancelled-before-start jobs, duplicate receipts, retries spanning windows and a window ending mid-job. Prove reads do not tick a schedule or change quota. |
| **4.6.2** | Activity list, run timeline, inspector and links to queue, graph and evidence | Exercise 31+ jobs, a running model and VM, a blocked third step, a filter change during polling and focus restoration at desktop and 360 px widths. Verify status without color. |
| **4.6.3** | Typed diagnostics and safe recovery guidance | Upgrade a populated database. Exercise each verdict, legacy unknowns, cancellation during drain and restart with an uncertain guest. Verify cross-project IDs, restricted projects, revoked access, archived or deleted tasks and redaction with synthetic sensitive values. |
| **4.6.4** | Separate observed waits from total elapsed time and validate on a disposable project | Record the observations described below. Repeat the [overlap exercise](phase-4.5.4.md), compare serial and parallel timing under identical controlled delays and check no duplicate attempt, implicit retry or automatic acceptance occurs. |

### Measuring waits in 4.6.4

Existing history cannot reconstruct why a queued job waited. Until direct measurements exist, show only **Before start** plus the current reason. For newly instrumented jobs, record a timestamped category change when the server observes a pause, future schedule, dependency block, preview issued, confirmed capacity rejection, reservation or cancellation. Record no ticket or submitted text. Use a separate sequence keyed to the job with cascading deletion so observations cannot invalidate job revisions or approvals.

When a reservation is rejected for capacity, let the claim transaction roll back first. The confirmation handler then records a typed busy observation in a separate short transaction. Recheck authorization, project, job identity, requester, queued state and revision. Ignore a superseded claim and deduplicate observations for the same preview using an opaque in-memory correlation key. A recording failure should emit a sanitized operational warning while preserving the original busy response and quota. Verify these cases with a forced rollback and a racing cancellation. Record subsequent availability observations on the scheduler or dispatch path only. Activity reads stay side-effect free.

Measure preview-to-confirm time only for matched, valid previews. Match them in memory and persist only the elapsed time and job reference once confirmed. Measure capacity contention from a confirmed busy rejection to the next observed availability check and label that interval as an estimate. An abandoned preview, a gap across restart or an ambiguous transition is **Unknown**. Do not attribute the same interval to two categories. Report observed coverage beside any breakdown. Preserve the original before-start total. Test overlapping reasons, preview expiry, a second preview replacing the first and recovery from a restart.

Roll out in order. Start with 4.6.1 against historical data. Keep the existing queue and graph functional if Activity is disabled. A rollback must leave jobs, evidence, permissions, quotas and recovery locks intact.
