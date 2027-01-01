# Phase 4.6.1 · Worker activity API

Use this read service for the [Activity design](phase-4.6.md). It covers queued jobs only. The [dashboard](phase-4.6.2.md) uses this API. [Phase 4.6.3](phase-4.6.3.md) adds typed failure diagnostics. Relay adds a nullable diagnostic column automatically on startup. The read service requires no new provider, worker or background process.

## Requests

Use a signed-in session and the existing workspace header. Under `/api/projects/:id/agents/work/activity`, all endpoints require project view permission and either `runAgents` or `manageAgents`. Every request checks membership and the current approved plan and task bindings. Archived or detached steps disappear from results. All responses use `Cache-Control: no-store`.

| GET path | Response |
| --- | --- |
| Project root | Server time, absolute window, applied filters, current jobs and capacity, metrics over the complete terminal cohort, one page of historical jobs and a next cursor |
| `/jobs/:jobId` | One job with attempt or test reference, linked retries, recovery status and events in ascending revision order. An unavailable job returns 404. |
| `/runs/:runId` | One approved plan. Historical pages are grouped into model, VM and unclassified lanes. Each row says whether it counts toward the selected cohort. Current jobs appear separately. |

For example, `GET /api/projects/1/agents/work/activity?resource=vm&limit=10` returns up to ten historical VM jobs and a summary over every matching job. Use `GET /api/projects/1/agents/work/activity/runs/8` for both lanes of plan 8. These examples require the corresponding project and plan to be visible.

### Parameters

- `from` and `to` are UTC epoch milliseconds. The window includes its start and excludes its end. The default is the last 24 hours. The maximum width is 30 days. Since Phase 4.6.2 you can also request a rolling window with `days=1`, `7` or `30` based on server time. Omit `days` when using explicit bounds or following a cursor.
- `runId`, `taskId`, exact saved `worker` label, `kind` and `resource` apply to active and historical jobs. Resource accepts `model`, `vm` or `unclassified`. Use the stored job kind, for example `Research brief`. The saved label can refer to more than one worker.
- `state` takes a terminal state and `verdict` takes a terminal VM verdict. Both affect history only. A completed VM job with a Failed report contributes to completion and reduces the VM pass rate.
- `limit` defaults to 30 and accepts 1 through 100. Send `nextCursor` as `cursor` with the same filters to continue. The cursor fixes the absolute window and last timestamp and job ID. Event cursors belong to one job and use the last revision. A restart invalidates cursors. Start over after a 400 response. Job details accept only pagination parameters.

## Reading the results

- `active` is a current snapshot independent of the time window. Its counts use stored states. Each item adds a display status and current reason. Reads never advance a reminder or reserve capacity. Global occupancy and recovery warnings carry no project identity.
- A historical row belongs to the window by the last event matching its terminal state in revision order. Sort by that timestamp then job ID, newest first. `incomplete` counts scoped terminal jobs missing that event, outside the dated totals. Interrupted timestamps record discovery on restart. Execution and end-to-end durations for those jobs are unknown.
- Metrics use milliseconds, nearest-rank percentiles, sample and exclusion counts and separate execution distributions by terminal state. Null means unavailable. p95 needs 20 valid samples. Ratios range from zero through one and are null for an empty denominator. Time before start includes all delays. Approval and resource wait times cannot be reconstructed separately.
- `overlapMs` requires one plan, both resource types and no kind, state or verdict restriction. Merge each lane's completed execution intervals, clip to the window and intersect the two unions. The run timeline can show an interval ending beyond the window with `inCohort` false. Such jobs never inflate the completion totals.
- Job events contain display labels and actor names. Evidence references require a matching attempt of the correct type, project, task and original request. Load actual evidence through its existing authorized route. No prompts, receipts, model content, files, raw error strings or session details are returned.

Run `npm run check` for the full suite. The focused tests use synthetic SQLite projects and controlled providers.
