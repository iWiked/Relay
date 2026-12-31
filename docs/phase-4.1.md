# Phase 4.1 · Worker execution and handoffs

**Status** [Phase 4.1.1 offline checklists](phase-4.1-usage.md), [Phase 4.1.2 local research briefs](phase-4.1-usage.md#local-research-briefs), [Phase 4.1.3 handoffs](phase-4.1-usage.md#hand-off-accepted-work), [Phase 4.1.4 code drafts](phase-4.1-usage.md#review-a-code-draft) and [Phase 4.1.5 isolated tests](phase-4.1-usage.md#test-a-pending-draft) are implemented. [VM setup](fixture-runner.md) is optional. [Phase 3.4](phase-3.4.md) proposals and exchanges remain available. No worker starts on upgrade.

## Problem statement

Relay can turn an approved plan into subtasks. A specialist can answer a question while the plan is pending. Once the plan is approved, a person still has to copy the relevant context to a specialist and track the result separately. How can we give one worker a concrete deliverable and keep the person in control of what happens next?

## Solution

Put **Assign worker** on a subtask created by an approved plan. Start with one useful result that works offline, a verification checklist. Then support a brief written by a local model, one human-directed handoff, and a small code exercise in a disposable environment. Keep task ownership, task completion and worker decisions separate.

### Walk through a CSV export

1. Approve **Add CSV export** and finish its Prepare step. Open the resulting **Implement CSV export** subtask. **Assign worker** explains any remaining blockers.
2. Choose Researcher, **Brief** and “Describe the empty export and quoting rules.” Select the project note about UTF-8. Inspect the entire request and confirm one local Ollama attempt.
3. The Researcher returns a brief. Read it and **Accept result**. The subtask stays where it was. The original plan remains approved.
4. Choose **Hand off** and select Developer. Select one sentence in the accepted brief, for example “An empty export keeps the header row.” Choose the bundled CSV exercise. Preview exactly that excerpt, the task, the starter file and the Developer's instructions. The Researcher's original notes stay behind.
5. Compare the proposed file with the starter. If an isolated runner is available, choose **Run fixture tests**, inspect the exact revision and confirm. Show what passed, what failed or why tests could not run. No repository changes occur.
6. Accept or reject the draft. Open **Trace run** from either result to find the original plan, the two workers, the evidence and both human decisions. Use the normal board controls to finish the subtask.

Without Ollama, select **Checklist** in step 2. Reuse the [planner's Markdown rules](../server/planner.ts) on the child description. Turn each unchecked item into one check, falling back to the child title. Append the requested criterion, the worker's Verify skill descriptions and any explicitly selected evidence in preview order. Merge identical trimmed checks and preserve their source labels. Every check starts **Unverified**. A second eligible worker can receive a selected excerpt as an additional criterion. This path needs neither a model nor a VM.

### How the three communication models fit

| Model     | Job in Phase 4.1                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Events    | Record who requested, started, cancelled, finished and decided each attempt. Events refresh the trace. Only an explicit confirmation starts work.                              |
| Hierarchy | Resolve each worker's current supervisor chain, team and effective level. A person's selection cannot override the route.                                                      |
| Graph     | Link the approved plan step to the actual subtask, each assignment to its result, and the selected evidence to the receiving assignment. Keep task dependency arrows separate. |

```mermaid
flowchart LR
  P[Approved plan] --> T[Created subtask]
  T --> A[Researcher assignment]
  A --> B[Brief]
  B --> H{Human decision}
  H -->|Reject| R[Retained history]
  H -->|Accept| S[Accepted brief]
  S -. selected excerpt .-> D[Developer assignment]
  T --> D
  D --> F[Proposed file]
  F -->|Human requests tests| V[Fixture evidence]
  F --> J{Human decision}
  V -. informs .-> J
```

## User stories

- As a task owner, I want a concrete deliverable I can inspect before changing the board.
- As a manager, I want to grant a narrow capability to an existing agent without giving it a login.
- As a contributor, I want to see exactly what the next worker receives and why a handoff is blocked.
- As a reviewer, I want to tell a generated claim apart from a test the runner actually performed.
- As an operator, I want a restart, cancellation or permission change to leave a clear outcome without repeating work.

## Implementation decisions

### 1. Worker capabilities

A worker is an existing versioned project agent acting on a single assignment. Its skills describe how to approach work. A separate list of capabilities determines which outputs Relay will accept.

| Capability | Input and provider                                     | Deliverable                                                 |
| ---------- | ------------------------------------------------------ | ----------------------------------------------------------- |
| Checklist  | Task, selected criteria and local rules                | Unverified checks with their sources                        |
| Brief      | Previewed context and Ollama                           | Plain text findings, open questions and proposed next steps |
| Code draft | Previewed context, one bundled starter file and Ollama | One proposed replacement file and a server-computed diff    |

Start all grants empty, including for existing agents, duplicates and restored legacy versions. An owner opts the project into workers and chooses the allowed capabilities. A user with **Manage agents** grants a subset per agent through the versioned editor. Show the intersection in the picker with reasons for unavailable choices. Templates suggest grants but never authorize them. Custom agents use the same registry.

### 2. Execution environments

Local rules and model inference produce data only. Keep proposed code as inert text. The optional test runner accepts one fixed exercise ID and one immutable file revision. Run the bundled harness in a fresh, offline VM with a pinned image, fixed entry point, read-only harness and disposable scratch space. Pass only the exercise file and an opaque job ID to the runner. Send fixed test inputs to the guest and compare the returned bytes with trusted expectations outside it. Accept only bounded data from the guest. Ignore its own verdict. Provide no host mounts, credentials, Relay session, shared clipboard, network or package installation.

The operator enables the runner separately. Require isolation checks and enforce limits outside the guest. Discard the VM on every outcome. If isolation, termination or cleanup cannot be verified, disable further tests and surface the reason. Never run generated code in the Relay process, the developer checkout or a host shell. A missing runner leaves the draft readable and labelled **Untested**.

### 3. Tools and authority

Relay owns the operations to resolve context, render a checklist, validate a draft, compute a diff and request a fixture test. A worker cannot invoke any of them through generated text. The human selects one operation at a time. Reject unknown output fields, commands, paths, nested requests and claims of tool execution in structured results. Render text escaped. Only the trusted harness supplies the test status.

The [existing autonomy ceiling](phase-3.md#autonomy-and-access) stays at 2. Require effective level 2 for an assignment. Level 1 advice and pending-plan exchanges continue unchanged. Testing is an explicit human action, independent of the worker. No model selects tools or gains level 3.

### 4. Assignment and routing

Use the approved run's `decision.created[stepIndex]` in [the approval service](../server/agents.ts) to identify the child. Resolve by project and ID, including runs outside the latest 30. Require the original parent and child to be active, unfinished and still linked. Verify the original step's prerequisites are still linked and every current dependency is active and Done. Explain missing, changed or incomplete prerequisites. Never match by title or infer approval from a manually created child.

Use the current child task as the work description. For example, if `decision.created` is `[41, 42, 43]` and step 1 needs step 0, task 42 must still depend on task 41. Its title may have changed. Show the original step beside changed task text. Reuse the route checks in [the agent service](../server/agents.ts) and the [effective level](../src/agents.ts) against the child's team. A team-scoped agent cannot work on an unassigned child. Offer a link to edit the task to an authorized person. Preserve the human owner. Choosing a worker does not move the task.

### 5. Handoffs

A handoff starts a second assignment for a different eligible worker on the same subtask. A person selects a contiguous excerpt of up to 1,000 characters from an accepted, current checklist or brief. Resolve the offsets against the stored result on the server. Show the selected text and source in the preview. The receiver can report to another supervisor if its own route qualifies.

Allow one confirmed recipient per source, one hop deep. A failed attempt can be retried for that recipient. A successful child cannot be forwarded again. Reject self-handoffs, unrelated IDs and changed sources. Reserve the link atomically across tabs. These links never consume or reset the two recipient slots on a pending proposal.

### 6. Human approval

| Action                                       | Required project access                                                       |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| Read history and results                     | Project visibility plus either Run agents or Manage agents                    |
| Preview, confirm, hand off, accept or reject | Project visibility, Run agents and Edit tasks                                 |
| Cancel running work                          | Requester with current start rights, or Manage agents with project visibility |
| Run fixture tests                            | Current start rights plus Manage agents and both project and operator opt-in  |

Recheck session, membership, MFA requirements, scope and role denials on every operation. A requester can decide their own result. Show the actor's name. Accept records a decision only. A separate human action is required to change any task, save memory or start another assignment. Rejection may include a short reason. Preserve ordinary manual task editing throughout.

### 7. Context and memory

Preview the goal, child title, description and priority, assignment instructions (up to 400 characters), worker instructions and skills, selected inputs, provider, expected output, limits and audience. Select up to four eligible [note references](phase-3.md#phase-342--choose-context-for-a-run) anew. Include the exact model prompt when applicable. Exclude parent fields, comments, attachments, sibling results, prior prompts, credentials and repository access. The planner can embed its instructions or note text in a child's description. Display that field in full and offer **Exclude description** before confirmation. Recompute checks and the prompt when it changes. Explain that saved results are visible to project members with agent access.

Bind a two-minute, single-use preview to the session, request ID, operation, worker route and versions, policies, model settings, parent and child revisions, prerequisites, notes, source result and fixture version. Resolve these again at confirmation, after warm-up, before disclosure, before saving and before acceptance. Any change invalidates use. Show why a result became historical. An old acceptance remains a fact, never permission to forward stale work.

### 8. Execution limits

Start with one active worker operation per Relay server and no queue. A busy response consumes no allowance. Reuse the server's shared model lock, project quota and [Ollama timeouts](phase-3.md#resource-limits). One confirmed generation reserves one attempt, including warm-up failure. No automatic triggers, cloud calls or fallback. Reject an oversized request before charging it.

Proposed starting limits are 8,192 context tokens including a 2,048-token output allowance, 8 KiB per result, and 20 checklist entries. Reject overflow with guidance to narrow the request. A fixture test gets one CPU, 1 GiB memory, 32 MiB scratch, 30 seconds of test time and 90 seconds total including startup and teardown. Cap the structured report at 8 KiB. Verify these defaults on the target VM before enabling it.

### 9. Failure and recovery

| From              | Event                                                     | Outcome                                           |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------- |
| Preview           | Cancel or expire                                          | No attempt, quota charge or side effect           |
| Preview           | Confirm once                                              | Running with one durable reservation              |
| Running           | Valid result with current authority                       | Awaiting decision                                 |
| Running           | Timeout, interruption, invalid output or provider failure | Failed with a safe reason                         |
| Running           | Human cancels or inputs become stale                      | Cancelled or Discarded, no published output       |
| Awaiting decision | Authorized decision                                       | Accepted or Rejected                              |
| Awaiting decision | Inputs or authority become stale                          | Historical, unavailable for acceptance or handoff |

Use a separate attempt status for each operation and keep the assignment's history append-only. A retry after changes to the worker, capability, source or task requires a new assignment. A result that becomes historical stays readable with current access, but cannot be used as input.

Save a reservation in a short transaction before external work. Never hold a database transaction during inference or VM execution. Use a conditional update so cancellation, completion and competing decisions have one winner. Discard late output. Hold the resource until confirmed stopped. On restart reconcile interrupted jobs and remove abandoned guests before reopening the runner. Never replay a request automatically.

Retry a failed, discarded or cancelled attempt through a new preview with a fresh request ID and a link to its predecessor. Recheck eligibility. Cap a chain at three attempts including the original. A new assignment requires a separate human confirmation. The project model quota still applies across assignments. Fixture failures append test evidence to the same draft and leave its decision pending. A failed assertion is distinct from an unavailable runner.

### 10. Results and history

Add **Worker activity** to the subtask and **Trace run**. Show the human requester, route and versions, inputs by reference, provider, usage, time, status, retry reason, result, handoff and decision. Link back to the task and approved plan. Use the same ordered history on mobile and support keyboard navigation, status announcements and focus return. Label an accepted but untested file clearly. Acceptance never implies verification.

Keep assignment records separate from Phase 3 proposals. Store each immutable result once. Preserve route labels, IDs and revisions without logging full prompts. Use the existing annual audit policy for actor, action, IDs and outcome only. Hide result bodies and block reuse while the source is archived or trashed. Permanent deletion of the project, parent run or child removes related attempts, results, handoffs and test reports. Explain that output can repeat text from notes even after the note expires.

## Storage and API

Use project-scoped SQLite relations for assignments, attempts, results and fixture reports. An assignment fixes the approved run, step, child, worker, capability and optional handoff source. Attempts capture revision references and retry links. Allow at most one result per attempt and one decision per result. Store the decision and its audit entry atomically. Enforce same-project references, uniqueness and cascading deletion. Existing plans need no rewrite.

Under `/api/projects/:id/agents/work`, use the existing authenticated project middleware and strict input validation.

| Request                           | Behavior                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| GET with task ID or assignment ID | Resolve eligible workers, blockers, history and permitted actions from current state.                                 |
| POST preview                      | Validate selections and return the exact request and a short-lived ticket.                                            |
| POST confirm                      | Require the matching ticket and request UUID. Return the attempt ID and current state.                                |
| POST cancel or decide             | Require attempt ID and expected revision. Decisions reference the stored result, never a client-supplied replacement. |

Use the same preview and confirmation protocol for handoffs, retries and fixture tests with distinct operation types. A test reservation references a pending result and its revision. Block decisions while the test is active, with an option to cancel it. A cancelled or stale test cannot attach late evidence. For duplicate confirmations, check current access first, then return the existing receipt for an identical request. Reject reused IDs with different inputs. Poll only an open active view. Closing the view does not cancel work.

## Testing decisions

Use disposable SQLite projects and simulated providers in CI. Exercise the full CSV path with two sessions, a controlled clock and a restart. Verify the actual request payload, quota, persisted records and unchanged board. Before enabling each optional integration, repeat its walkthrough on a local model or isolated VM using synthetic data. A simulated runner cannot certify isolation.

## Delivery order

1. [Assign a checklist and decide the result](phase-4.1/01-checklist.md)
2. [Generate a local brief](phase-4.1/02-brief.md)
3. [Hand off accepted work](phase-4.1/03-handoff.md)
4. [Review a proposed file](phase-4.1/04-draft.md)
5. [Run an isolated fixture test](phase-4.1/05-fixture.md)

## Out of scope

Phase 4.1 excludes arbitrary repository access, general shell commands, live GitHub writes, automatic work queues, independent reviewer enforcement, unattended agent conversations and autonomy levels 3–4. The next design should address a durable queue and retry scheduling before parallel execution.
