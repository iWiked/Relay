# Phase 4 review

Reviewed the worker paths through Phase 4.6.4 and the changes in this release. The deployment model is one trusted Relay server and one local operator. The review covered source, migrations, UI, the locked npm dependency tree, the automated suite and local synthetic VM execution. No real task data or cloud model was needed.

## Findings and repairs

- **Medium, legacy data exposure.** Older free-form worker failures could appear in queue responses, plan overlays and attempt history despite Activity omitting them. The server now displays only exact Relay messages or fixed fixture verdicts. Unknown text stays in storage and displays as “Details unavailable.” The migration test plants synthetic private text and checks all four responses. This protects these reads, without scrubbing operator backups or historical logs.
- **Low, retry link integrity.** Queue reads followed a global job ID. Damaged history could point at a different task, plan or project. Both directions now require all three identifiers, matching Activity. Tests cover a mismatched link, event ordering and a filtered page. An existing child still occupies the unique retry slot even if its link is hidden. The queue disables retry in that case.
- **Performance.** Repeated dependency lookups, per-row SQL preparation and immediate loading of infrequently used UI increased polling cost and startup bytes. Measurements follow.

## Security and architecture checks

| Boundary | Evidence and limits |
| --- | --- |
| Plan and permissions | Followed project visibility, worker grants, approved step and dependency checks in `agents.ts`, `work.ts` and `jobs.ts`. The dependency cache lives for one synchronous read or scheduler pass. Execution rechecks authority and inputs. |
| Prompt and output | Reviewed preview scope, one-use confirmation, explicit handoff, draft correction, review and acceptance in `recall.ts`, `handoff.ts`, `brief.ts` and `fixture.ts`. Model text and test results remain evidence. A human still decides whether to accept. Queued references exclude free-form prompt text. |
| Execution and recovery | Traced capacity claims, stop, rollback, cleanup and interrupted jobs through `capacity.ts`, `runner.ts`, `fixture.ts` and the guest controller. The optional profile shares the existing exclusion lock and unclean marker. Its pin covers the profile code and controller configuration. A trusted checkout, WSL account, QEMU installation and host are required. |
| Scheduling and reporting | Checked reminder advancement, wait gaps, retry links, project filtering, read-only Activity and graph projections. The scheduler can record a wake-up but cannot approve a run. Queue reads still sample waits and advance due reminders. |
| Dependencies | `npm audit --ignore-scripts --json` reported zero known advisories across 248 dependencies at review time. This does not cover host packages, QEMU, the Linux kernel or future advisories. |

## Remaining engineering risks

- A single SQLite writer and local process own leases and reconciliation. Preserve that constraint until multi-process fencing and recovery are tested.
- Worker orchestration mixes policy, HTTP, persistence and projections. Separate read models from dispatch before adding repository credentials. Keep preview and execution policy in one shared service.
- Activity queries aggregate history and queue event lists can grow. Profile long-lived projects before introducing retention, event pagination or precomputed metrics. The queue benchmark below exercises a full waiting queue with one shared task.
- External identity, live cloud APIs and hostile-code penetration testing were outside this pass. Browser and API automation use isolated databases and synthetic identities. The VM measurements cover one Windows/WSL host.

## Measurements

| Metric | Phase 4.6.4 | This revision |
| --- | ---: | ---: |
| Queue SQL preparations per request | 234 | 22 |
| Queue median / p95 | 29.06 / 38.52 ms | 19.08 / 25.36 ms |
| VM median time to guest readiness | 8.42 s | 7.76 s |
| VM median end-to-end | 8.56 s | 7.90 s |

The queue measurement used the same local synthetic HTTP fixture and a full 50-job queue on one task, fetching 30 rows per page. Each run discarded ten warmups and measured 100 requests, counting SQLite statement preparations. The comparison reran the original code after the new version. Results vary with machine load.

The VM comparison used four fresh guests per profile, alternating PC/serial then serial/PC twice through the Windows controller. All eight returned the expected synthetic CSV and exited cleanly. The separate [serial acceptance check](fixture-runner.md#optional-serial-profile) passed success, strict mode, encoding and interrupt. The measured improvement is modest and the ranges overlap. PC stays the default. An experimental microVM machine timed out during acceptance and was dropped.

Vite's production entry fell from 595.92 to 416.83 kB (183.96 to 131.29 kB gzip). The HTML loads just that JavaScript entry. Administration, editors and Agents now load when opened. This saves initial bytes, with an extra first-open request. A browser test blocks the editor chunk and checks that the user can dismiss the error and keep navigating.
