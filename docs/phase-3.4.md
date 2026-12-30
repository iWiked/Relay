# Phase 3.4 · Agent memory and collaboration

[Memory, context selection, peer review and delegation](phase-3.md#phase-341--saved-memory) are implemented through Phase 3.4.4.

## Problem statement

I can ask a Planner to break down a task, but I have to repeat project decisions every time. I can trace its supervisors, yet I cannot ask a second agent to check the draft. Before approving work, I want to see which decisions mattered, what the agents actually exchanged and whether their advice still applies.

## Solution

Start with one optional review of one pending proposal. Make saved project knowledge and the exchange visible from the same task. Keep both off the critical path for a person who wants a quick plan.

### Walk through a CSV export

1. In **Agents → Memory**, a manager saves “CSV exports need UTF-8 and quoted fields” for the project. They save “Check empty results” for the Reviewer only. The project uses the proposed 30-day default.
2. In **Add CSV export → Open in Agents**, choose Planner and **Context**. Select the CSV note and run the Planner. Local rules show encoding and quoting as separate review criteria. In this example a simulated Ollama draft also includes them in a step. The Reviewer note is absent from the Planner’s choices.
3. Choose **Ask for review** on that pending proposal. Pick the Reviewer. Preview its task fields, the exact steps, the question and both selected notes. The project note needs a fresh selection for this recipient. A note sent to the Planner never travels automatically.
4. Choose **Review with local rules** for a structural check, or **Review with Ollama** for a model critique if enabled. For example, Ollama might reply “What should the export contain when there are no rows?” Its response appears beside the unchanged proposal.
5. The human rejects the draft, adds “An empty export keeps the header row” to the task and requests a new plan. A manager can separately save that decision as a project note. The second run can reuse it. Only human approval of the new plan creates Backlog subtasks.

```mermaid
flowchart LR
  P[Project note] -. selected .-> A[Planner]
  A --> B[Pending proposal]
  B -->|Review requested| C[Reviewer]
  R[Reviewer note] -. selected .-> C
  P -. selected .-> C
  C --> D[Advice]
  B --> E{Human decision}
  D -. informs .-> E
  E -->|Approve| F[Backlog subtasks]
  E -->|Reject| G[Revise task and plan again]
```

**Reading the graph.** Solid arrows show what happened. Dotted arrows mean information was available to that step. Neither kind creates a task dependency. In the existing **Trace run**, put this exchange alongside the proposal. Keep the proposed subtask dependency graph in its own section.

### Delegate a CSV question

Start a plan as Project supervisor. Choose **Delegate question** and ask a direct report which edge cases the export should handle. Select any relevant notes explicitly. Review the request, then confirm it. On the original trace, **Read answer** shows the specialist’s response. The supervisor’s proposal stays pending until a person decides.

### How the three communication models fit

| Model     | Question it answers        | In this example                                                                           |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------- |
| Events    | What started or finished?  | A person requests review. Relay records the result or failure.                            |
| Hierarchy | Who may participate?       | Relay checks each route through its supervisors and team restrictions.                    |
| Graph     | What informed this result? | The trace connects selected notes, the proposal, the request, the reply and the decision. |

A **memory note** is reusable, human-confirmed context. A **handoff** is one request from a source run to another agent and at most one advisory reply. The **exchange** records the handoff and its outcome, including any failed attempts. An exchange stays attached to the task. Saving a new note from it requires a separate human decision.

## User stories

1. As a project manager, I want to save shared decisions once so the team can reuse them.
2. As an agent manager, I want to give the Reviewer a checklist without adding it to every Planner request.
3. As a member, I want to see each selected note, author, source and expiry before I send it.
4. As a workspace owner, I want to shorten retention or disable memory so old context stops circulating.
5. As a planner, I want a second opinion on a draft before it changes the board.
6. As a manager, I want to delegate a single question to a specialist and see the reply on the original run.
7. As a reviewer, I want to distinguish a structural check from an AI critique and see stale or missing evidence.
8. As a member without a model, I want the entire workflow to be usable with local rules.
9. As an approver, I want to decide independently of agent advice and avoid duplicate subtasks.
10. As a maintainer, I want to inspect a failed exchange without sending data again or paying for another attempt.

## Implementation decisions

### Memory belongs to a project

Use SQLite and explicit selection first. The existing project service already resolves the task, actor and agent versions. A separate vector index would add another copy to authorize and delete before we know whether search is a bottleneck.

| Control       | Proposed behavior                                                                                                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope         | Project or one stable agent ID inside the project. Renaming preserves assignment. Duplicating an agent copies no notes.                                                                                  |
| Who can read  | Current project visibility plus Run agents or Manage agents, matching the library. Scope controls which agent can consume text. It offers no secrecy from project readers with agent access.             |
| Who can write | Manage agents and project visibility for create, replace and forget. Only a workspace owner can change project retention. A model can never write memory.                                                |
| Retention     | Off, 7, 30 or 90 days from save in UTC. Off blocks writes and recall and removes note text after explicit confirmation. A shorter period applies immediately. A longer period applies only to new notes. |
| Limits        | Up to 100 active notes per project, 500 characters each. A run may select up to four distinct notes. Reject an oversized selection without dropping entries.                                             |
| Provenance    | Show author, creation time, expiry, scope and optional source run. A person reviews the exact text before saving an excerpt. No automatic summaries or raw transcripts.                                  |

**Forget** removes the body immediately. Expiry is enforced on every read and before use, even with the server asleep. Purge expired bodies at startup and hourly. Replacing a note retires its ID and creates a new one atomically. Deleting the source task or run removes derived notes. Trashing or archiving the source makes them ineligible while inactive. Project deletion cascades.

The trace retains an unavailable marker for a forgotten note. Do not copy bodies into events, audit entries, request logs or run metadata. Warn before save and forget that earlier generated output, human-created tasks and backups can contain paraphrases or copies. Forgetting prevents future selection and cannot retract data already sent. An agent-specific note can influence a visible proposal. Review the proposal itself before sharing it.

### One explicit context per run

**Context** starts empty. Show eligible notes in a searchable list, newest first with ID as tie-breaker. The browser sends only selected IDs and their expected revisions. Relay resolves text under the current project and recipient, validates it, and shows the exact outgoing fields. Reject stale or unauthorized selections as a unit.

- **Rules** display selected notes as separate review criteria alongside the draft. A review checks phase coverage, missing Verify work and duplicate step titles. Report which checks ran. Never claim a natural-language requirement passed just because it was attached.
- **Ollama** receives only the recipient’s allowed task fields, goal, instructions, skills, selected note text and approved handoff fields. Keep notes and messages in structured data. Treat them as untrusted content. Validate output before storage. Never expose tools, raw credentials, comments or attachments.
- **OpenAI** remains at the existing $0 default. Reject memory and handoff fields on cloud operations. No cloud fallback, background model calls or scheduled recall. Existing standalone previews retain their current behavior.

Before confirming a local model request with notes or an exchange, check the entire formatted prompt against the 8,192-token context. Include the model template, system instructions and space for the full output allowance. Use a verified local token count or a conservative upper bound for the selected model. If fit cannot be established, explain why and offer a smaller selection or local rules. Never truncate silently, reserve an attempt or send the prompt on this path. Repeat this check if the model or input changes.

An exchange uses a server-prepared preview bound to its initiating session, project, task revision, parent, recipient route, selected note identities, exact payload and provider settings. Expire the single-use confirmation after two minutes. Build the payload again before sending. A changed selection needs a new preview. Bind the same checks to a manual Ollama draft with notes. Do not write preview bodies to disk.

### Review first, delegation second

| Action            | Source                               | Recipient                                            | Result                                                           |
| ----------------- | ------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------- |
| Ask for review    | Current Pending plan                 | Another eligible project agent with the Review skill | Findings and an optional question about the frozen proposal      |
| Delegate question | Current Pending plan by a supervisor | An eligible direct report                            | A bounded answer to one question using the selected task context |

Review includes the parent’s proposed titles, descriptions, phases and dependencies. Delegation shares the question and task context only. Neither action adds the sender’s configuration, notes selected for the sender, other replies or unrelated runs as separate fields. The recipient can receive its own selected notes. Rules-generated step descriptions already include the sender’s instructions, and generated steps may repeat memory. Warn about this inline and show the complete text before sharing. Allow cancellation without dispatch. The initiating person chooses the destination, can edit the question up to 400 characters and confirms the preview. Display the actual person who requested it. Models cannot choose recipients.

The server validates the source and target as separate routes on the same active task in the same project. Require project access and Run agents at every action. A disabled route or mismatched team blocks the exchange. The parent must still qualify for level 2. Cap the recipient at level 1 even when it could plan. In the library a manager can create a Reviewer from the template or configure an existing agent with the Review skill. The existing supervisor hierarchy still limits autonomy. The workspace supervisor label is never an addressable agent.

Accept up to six plain-text findings of 600 characters each. A rules-based specialist returns a checklist for the question from its configured skills, labeled as guidance. A model specialist may answer in natural language. Store either as a **Suggested** child run. A child cannot create steps, approve, forward or start a further exchange. Two exchanges per parent at most, one per recipient, one in flight at a time. Show remaining slots before confirmation.

### State, retries and decisions

1. **Preview** costs no attempt. Reject self-routing, cross-project IDs, duplicate recipients, stale parents and reply-to-reply requests before reserving anything.
2. **Requested** records the authorized request and reserves a slot in one short transaction. A unique request ID belongs to the project, parent and actor. Replaying the same request returns its current result after access checks. Reusing it with different input conflicts. Concurrent requests for the same slot cannot both succeed.
3. **Running** uses the existing server-wide model lock for Ollama. Reserve one daily attempt atomically with the request. A busy model or exhausted allowance leaves the preview unspent. No SQLite transaction spans a provider call. Recheck session, permissions, policy, routes, revisions, notes and parent state after warm-up before sending and again before saving.
4. **Answered** commits the Suggested run, exchange link and completion event together. An invalid reply, timeout or interrupted server becomes **Failed** with a safe reason. A lost permission or changed context becomes **Discarded**. Never save a discarded reply. On restart mark unfinished attempts failed without resending. The same recipient can retry a failed exchange in its original slot with a fresh preview and a new request ID. Each reserved model attempt counts, including warm-up failures.
5. **Decision** stays with the human. Pending exchanges do not block approval. If a decision wins the race, discard late results. A changed parent input, including a selected note becoming unavailable, blocks approval until a fresh proposal is requested. A stale advisory reply only loses its current status. Rejection still works. Keep the existing Run agents and Create tasks checks and atomic creation of subtasks.

### Storage and public interface

Extend the current project Agents service. Keep the ordinary library response small and fetch memory bodies and exchange details on demand. Use the existing authenticated project boundary and strict request validation throughout.

| Record                  | What it owns                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Project memory settings | Project ID, revision and retention choice                                                                        |
| Note                    | Project and optional agent, immutable ID, revision, text, author, timestamps and optional run source             |
| Run context             | Run ID and ordered note references. Keep the original task and policy fingerprint separate to preserve old runs. |
| Exchange                | Parent run, kind, recipient and version, question, requester, route snapshot and current attempt                 |
| Attempt                 | Exchange, unique request ID, input fingerprint, timestamps, state, safe reason and optional reply run ID         |

Use same-project lookups and foreign keys for every reference. Enforce uniqueness for recipient slots and reply ownership. Keep attempt history across retries. The audit trail records IDs, actor, action and outcome only. Exchange text follows run retention and deletion with the parent. Make that lifetime visible in the preview. Store no second copy of model output.

Add operations to list, save and forget notes, change retention, preview and confirm an exchange and read its trace. Extend manual local runs with optional note references. Preserve the existing request shape when none are selected. Keep prior runs readable with empty context and exchanges. Resolve parents and replies by ID even outside the recent 30 runs. On mobile, offer the same trace as an ordered list with keyboard-accessible actions.

## Testing decisions

Test through authenticated project requests and the browser. Use the existing disposable SQLite project, controllable provider responses and browser fixture. Assert what a second user sees, the exact provider payload, attempts counted and Backlog changes. Use a controlled clock for expiry and restart tests. Repeat the CSV walkthrough once with synthetic data on a real local model before enabling the Ollama path.

| Situation                                      | Evidence required                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Two projects both have an agent called Planner | A note or run ID from one cannot be read or used in the other. The provider receives nothing. |
| Parent note expires during review warm-up      | No prompt is sent. Record the attempt and block stale parent approval.                        |
| Only a Reviewer note expires during warm-up    | Discard the review before sending. The current parent remains approvable.                     |
| Access changes during inference                | The result is discarded. No advice or task appears.                                           |
| Reviewer requests tools or proposes steps      | Strict validation rejects the response. Only a safe error is visible.                         |
| Two tabs submit, then the server restarts      | One reservation and at most one reply. No automatic retry.                                    |
| Human approves while review runs               | Exactly one set of subtasks exists. Late advice cannot reopen the plan.                       |
| Workspace owner turns memory off               | Bodies disappear, references show unavailable and old output carries the retention warning.   |
| Old project, no notes, no model                | Existing rules, scheduled triggers, graphs and human decisions still work.                    |

## Out of scope

Cross-project knowledge, confidential personal notes, unattended conversations, model-generated memory writes, vector search, open-ended chat, paid collaboration, tools and autonomy levels 3–4.

## Delivery order

1. [Save and forget memory](phase-3.4/01-memory.md)
2. [Select context and trace its use](phase-3.4/02-recall.md)
3. [Request a review on a pending proposal](phase-3.4/03-review.md)
4. [Delegate a bounded question](phase-3.4/04-delegation.md)

The first useful demonstration is a note that survives restart and disappears on demand. The first collaboration demonstration is a Reviewer finding a missing verification step while the board remains untouched.
