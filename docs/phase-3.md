# Phase 3.1 · Agent coordination

Start with a task such as **Release the onboarding flow**. Give it this description.

```md
- [ ] Check the desktop layout
- [ ] Check the mobile layout
- [x] Agree on copy
```

Choose **Open in Agents** in the saved task, then **Propose plan**. Inspect each step's details and the event history. The default Planner builds the following graph.

```mermaid
flowchart LR
  scope[Define success] --> desktop[Check the desktop layout]
  scope --> mobile[Check the mobile layout]
  desktop --> review[Verify the release]
  mobile --> review
```

The two checks can run in parallel. Review depends on both. Relay skips the checked item. Approval adds four Backlog subtasks with native dependency links. The graph describes work for people to perform. No code runs on their behalf.

## Numbered plans

The built-in Planner recognizes two to twenty consecutive top-level stages starting at 1. Put a shared goal and exclusions above the list. Indent any nested numbered examples. Keep numbered requirements under a separate `Requirements:` heading. An explicit task outline takes precedence over numbered feedback. Edit the task to change its stages.

```md
1. List the export fields. Deliverable: fields.csv.
2. Map the importer columns. Depends on stage 1.
3. Prepare the rollback checklist. In parallel with stage 2.
4. Review the mapping and checklist. Depends on stages 2 and 3.
5. Publish the importer. Done when: the exported fields match the approved mapping.
```

By default each stage waits for all open branches. Use `Independent.` for a new branch without prerequisites. Explicit references must point backward. A stage after a review waits for that review. Local rules extract named outputs and checks or propose a record of the work. Ollama can fill in distinct artifacts and completion checks. Relay constructs the graph itself and rejects missing or repeated model results. Unstructured direct Ollama plans can specify earlier prerequisites per step. Legacy results without explicit links retain phase ordering.

The local Reviewer checks coverage, links and completion markers before a plan appears. It flags unquoted requirements and unchanged work for inspection. This costs no model attempt and cannot verify evidence, factual accuracy or safety. Manual peer review is still available.

Relay matches active children locally using normalized titles or corroborated stage numbers. Ambiguous matches, team restrictions, dependency conflicts and completed gates with unfinished prerequisites block the proposal. Including a child in a model request controls which context leaves Relay. It does not authorize changes. Approval requires Run agents and Create tasks, plus Edit tasks for updates. Review the proposed updates and open the linked tasks to inspect notes, existing dependencies and completed work. Updates retain manual notes, workflow state, existing links and ownership. Relay replaces an earlier generated block only if it still matches the approved text at the end of the description. Only new subtasks receive new worker origins.

Regeneration creates a new proposal. The old version stays readable and cannot be approved once superseded. A failed retry leaves the original intact. Editing the task or linked work invalidates pending approvals. Current proposals using different parent context can coexist until one changes the work.

### Reviewing and revising a plan

- **Stage fields** in a task let you edit instructions, deliverable, acceptance criteria and open questions. The title supplies the objective and task links carry dependencies. Relay stores a readable description so these fields round-trip through existing tasks and exports. Explicit labelled outputs and checks in a numbered stage take precedence over generated suggestions. A gate can close with a recorded no-go decision.
- **Planning assumptions** lists explicit assumptions detected in the task, included parent, user input or model output. Review each source. Confirm the scope before approval or edit the assumptions in **Regenerate plan**. Edits are proposal-specific user corrections. Source task text and previously approved work stay intact. Detection uses wording cues and can miss implicit assumptions.
- **Review with Ollama** asks the configured local model for an independent critique in a separate request. It checks the plan against the task, project goal, included parent and assumptions. For numbered plans Relay can omit repeated instructions already present in the task. The model sees no unrelated tasks or attachments. This option is unavailable for proposals with saved notes. Review findings are temporary. Select a finding and edit the correction before sending a second request for a revised proposal. The usual session, scope, model, context size and daily limits apply. Neither review nor revision changes tasks.
- **Draft new version** on approved work and **Regenerate plan** on pending work both create reviewable versions. **Compare with earlier plan** shows added, removed and changed work, including dependencies and assumptions. An omitted task is never deleted. Deselecting a prerequisite deselects the dependent changes as well. Unchanged tasks retain their IDs and completed work stays protected. Approval closes that proposal and records skipped steps. To revisit skipped work, draft a new version.
- **New task destination** affects new work only. **View new tasks** shows active tasks created by the run. Existing tasks updated in place are linked under their individual steps. **Move to Board** asks for confirmation before moving new direct children still in Backlog to To Do.
- **Manage subtasks** supports up to 200 direct children per operation. It uses the same Edit tasks permission, revision checks, transaction and per-task history as the List. No descendants cascade. Changing status or restoring a task does not remove dependencies.

## How the three models work together

1. **Events select when to run.** A manual request, a directly created top-level task or a due schedule can start a run. Automatic rules filter tasks before routing them. The dispatcher runs inside the local server. Each successful run records the initiating event, routing, output and any later decision.
2. **The hierarchy controls the route.** Each project has a root supervisor. Add a supervisor from the library and set another agent's **Reports to** field to delegate within the project. Up to four tiers including the root and selected agent are allowed. Cycles, unknown supervisors and conflicting team scopes are rejected. A team scope requires a matching team on the task. The optional organization supervisor is a named workspace policy above this route. Supervisors enforce limits and scope. They do not start independent model conversations.
3. **The graph describes which steps depend on each other.** For plans without an explicit outline the local planner groups selected skills into Prepare, Work and Verify. Each step depends on every step in the preceding nonempty phase. Steps within a phase are independent. Implementation expands unchecked Markdown lines. Edges may only point to earlier steps. Plans over 20 steps are rejected intact.

The [shared definitions](../src/agents.ts) describe levels, skills, templates and routes. [The service](../server/agents.ts) handles authority, scheduling, storage and approval. [The planner](../server/planner.ts) transforms task context into advice or steps. [The review screen](../src/agent-panel.tsx) displays the stored result.

## Phase 3.2 · Explore the communication graph

Choose **Agents → Graph** for the current project hierarchy. Select a supervisor or agent to highlight its route from the workspace policy. Compare configured and effective autonomy in the details panel. **Open in library** returns to that agent's settings and task picker.

Choose **Trace run** in history or switch the graph source to a saved run. Follow the trigger, recorded supervisor route, agent version, output and proposed steps. The route uses the names recorded during that run, even if someone has since renamed an agent. The arrows after the output represent task dependencies. Parallel steps can share a prerequisite. Approval status and the reviewer appear on the output node. Open any available approved subtask directly from its step.

Use the second selector to jump to a node. Click a predecessor or successor in the details panel to follow an edge. Drag the background or scroll to pan, use the zoom controls to fit large graphs, or navigate with Tab and Enter. Select **View run** to return to Relay's usual review and approval controls.

The [graph builder](../src/agent-graph.ts) derives the layout from the library and stored runs. [The interactive view](../src/agent-map.tsx) uses the same authorized response as the library. The graph is read-only. Refresh to see changes from other sessions. The displayed route records routing decisions and dependencies. There is no live stream of messages between AI workers.

## Phase 3.3 · Local models

Relay defaults to its built-in planner. The optional [Ollama adapter](../server/ai.ts) connects to `http://127.0.0.1:11434` from the server. It does not install models, accept custom endpoints, follow redirects, call external tools or use cloud credentials. Use a trusted local Ollama installation. For an additional safeguard, disable cloud features in Ollama itself using its [local-only setting](https://docs.ollama.com/faq).

1. Start Ollama with a local text model installed. The adapter expects a local GGUF model with a simple name and tag, completion support and local model metadata. It filters remote models and checks metadata before sending task content.
2. As workspace owner, open **Agents → AI settings → Find local models**. Pick a model and a daily project allowance of 1–50 attempts. The default allowance is 10. Save the settings. Selecting **Off** disables new model calls without requiring Ollama to be running.
3. Select an agent and task. **Run with Ollama** requests a draft. The usual **Get suggestions** and **Propose plan** buttons and all automatic triggers still use Relay's local rules.
4. Inspect the result, model name and token counts where available. Open **Trace run** to see provider information on the agent. Approve or reject a proposed plan using the same permissions and revision checks as a rules-based plan.

### What goes to the model

Relay includes the selected task's title, description and priority, project goal, selected skills, agent instructions and whether planning is allowed. It excludes other tasks, comments, attachments, membership records and account credentials. Free text can still contain sensitive information. Project users with agent access can read the saved output. Review generated text before approval.

The adapter uses [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) and validates the returned JSON again on the server. A model can supply advice and phase descriptions. Relay computes the dependency edges, chooses the parent and enforces human approval. The server rechecks the session, access, agent, project, settings and task revisions after inference. It discards a stale response without writing a proposal.

### Model warm-up

**Run with Ollama** checks whether the saved model is already loaded with room for at least 8,192 tokens. If needed, Relay sends an [empty chat request](https://docs.ollama.com/faq) to load the model before sending any task content. It rechecks access, settings and task revisions after loading. The entire run uses one attempt.

To load a model ahead of time, save it, reopen **AI settings** and choose **Warm up model**. This owner-only action sends no task text, creates no run and uses no daily attempts. It checks the current runtime on each click. Ollama can unload models while idle. Loading does not guarantee that GPU setup for the first prompt is complete.

Loading has a separate three-minute timeout. The first draft after a cold load, restart or model change has up to three minutes for inference. After a successful draft, the next one on the same warm model has 90 seconds. If inference or validation fails, the next manual attempt gets three minutes again. If the model is evicted, Relay warms it again on demand. There is no background warm-up, cloud fallback or automatic retry.

### Resource limits

Local inference has no API fee. The Ollama project quota counts attempts, including failures, and resets at midnight UTC. Changing or disabling the model preserves the counter. One model request may run at a time per Relay server. Local generation has a maximum of 640 output tokens for advice or 2,048 for planning. A failure leaves the ordinary local-rules buttons available. Automatic retries are off.

## Optional OpenAI

The cloud path is disabled at a **$0 monthly cap**. Relay ignores generic OpenAI environment variables and does not reuse ChatGPT or Codex sign-in. No API key is needed for the built-in planner or Ollama.

To opt in later, supply all three environment variables to the Relay server process and restart it. These are separate from Relay's sign-in provider settings. Keep keys out of source files, screenshots, chat, browser storage and task descriptions.

| Server setting | Purpose |
| --- | --- |
| `RELAY_OPENAI_API_KEY` | A dedicated OpenAI API project key, kept on the server. |
| `RELAY_OPENAI_OWNER_EMAIL` | The verified email whose personal workspace may use the key. Organizations cannot use it. |
| `RELAY_OPENAI_MONTHLY_CENTS` | Integer US cents per UTC calendar month across this installation. Defaults to `0`. Return it to `0` and restart to disable cloud calls. |

**Review OpenAI request** prepares a local preview. Inspect the task fields, project goal, instructions and skills. Cancel to keep the information local. **Send to OpenAI** uses a one-time, session-bound confirmation valid for two minutes. Any relevant task, policy or agent revision change requires a new preview. There is no automatic cloud fallback or background cloud execution.

Relay uses [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini) through the [Responses API](https://developers.openai.com/api/docs/guides/structured-outputs) with structured output, no tools, a 4,096-token output ceiling and `store: false`. Review the provider's [data controls](https://developers.openai.com/api/docs/guides/your-data) before sending private information. The same server-side validation, permissions and human task approval apply to local and cloud drafts.

Relay reserves $0.03 in SQLite before sending. If there is less than $0.03 available, it blocks the call. After a completed response it estimates usage at $0.25 per million input tokens and $2 per million output tokens with no caching discount. A failed or interrupted request without reliable usage retains its reservation. Relay never retries automatically. This is a local estimate using the rates in [the adapter](../server/openai.ts). Provider rates can change, and other clients using the key are outside Relay's budget. Check the API project's own usage for actual billing.

## Autonomy and access

| Level | Behavior |
| --- | --- |
| 0 Disabled | Blocks new runs and approval of affected proposals. |
| 1 Assistant | Records advice without creating tasks or an approvable plan. |
| 2 Planner | Drafts a graph for human approval. This is the default maximum. |
| 3 Supervised | Reserved for future controlled tool use. |
| 4 Autonomous | Reserved for future policy-bound execution. |

The lowest limit across workspace, project, supervisors and agent wins. The server rejects levels above 2. Only owners can set workspace limits. Project visibility and Relay's existing role rules still apply.

- **Run agents** permits viewing the library and requesting runs. Owners, administrators, managers and members have it by default.
- **Manage agents** permits configuration and version history. Owners, administrators and managers have it by default. Enabling an automatic rule also requires Run agents.
- Decisions require both Run agents and Create tasks. A requester with both may approve their own plan. Actions use the reviewing user's current permissions. No agent has its own login.
- Project members with agent access can see the project's proposals and instructions. Team scope filters tasks for routing. It does not provide confidentiality within a project. Keep secrets out of instructions.

## Configuration and recovery

Each project starts with a supervisor and Planner. Create an agent from scratch or choose one of eight templates. Pick up to eight reusable skills. Custom skills have a phase, title template and instructions. Only `{task}` is substituted in a custom title. Instructions are plain text included in steps or advice. They cannot execute scripts. The library supports 24 agents and 40 skills per project, including defaults.

Saving publishes a new agent version. Load a previous version and save again to restore its settings without rewriting history. Duplicating turns off automatic triggers. Skills are fixed after creation. A change to an agent or its supervisors invalidates affected pending approvals.

Automatic triggers are off by default. Configure them in **Edit agent → Automatic triggers**.

- Direct creation considers only the new top-level task. Subtasks from approval, batch operations and duplicates never trigger a cascade.
- Schedules check hourly, daily or weekly from the time of configuration. The server polls once a minute while running and handles up to 50 due rules per tick. An overdue rule runs at most once on recovery. Saving an agent resets its schedule.
- Only active, unfinished top-level tasks matching the priority and route are eligible. A pending plan from the same agent blocks another automatic draft for that task. Schedules prefer tasks least recently handled in the past day, breaking ties by priority.
- The default cooldown is five minutes with a limit of ten automatic runs per rolling 24 hours per agent. The two automatic sources share those limits. Manual runs are separate.
- Relay checks the rule author's current membership, domain, required MFA enrollment and project permissions at run time. Lost access pauses automatic drafts. Restoring it can resume them. A failed draft leaves the original task saved. The agent shows the last error until a successful automatic run or reconfiguration.

## Review and persistence

`GET /api/projects/:id/agents` returns the project library, all pending runs and the latest 30 runs. Use **Refresh agents** for changes made elsewhere. POST to the same endpoint with `policy`, `agent` or `skill` to configure agents, `run` for local rules or `decide` for a human decision.

Owners can list installed Ollama models with `GET /api/projects/:id/agents/models`. Use `ai` to save the model and daily limit, `warmup` to load it or `generate` to request a draft. The optional OpenAI path uses `preview` followed by `openai` with the one-time confirmation.

The server stores the proposed steps, actor, route and revisions in SQLite. Approval accepts a run ID and decision only. It rechecks the parent, dependencies, existing children, project, policies and supervisor chain. Reject an outdated proposal and request a new one. A single transaction saves the decision, subtasks, dependency links, activity and audit entry. A failed write rolls the whole approval back. A second approval cannot replay a completed run.

Run history can contain old task titles and generated instructions. It is separate from the annual audit retention policy. Runs persist across restart and are deleted with their parent task or project. The planner uses current task fields, existing dependencies, children and the project goal. The default rules do not read attachment contents, send data to a model or use cross-project memory.

## Phase 3.4.1 · Saved memory

Open **Agents → Memory**. Choose **New note** to save a project decision or assign a note to one agent. In Run history, **Save to memory** opens an editable excerpt of the summary. Check the text and scope before saving. Closing or canceling saves nothing. Use **Refresh memory** to see changes from another session.

- People with project visibility and either Run agents or Manage agents can read all notes. Agent scope follows the agent’s ID through renames. It does not make the note private.
- Manage agents permits saving, replacing and forgetting notes. Each project holds up to 100 unexpired notes of up to 500 characters. Replacing creates a new note with a new author and expiration while preserving the source reference.
- The workspace owner can set retention to 7, 30 (default) or 90 days, or turn memory off. Review the counts before confirming. Shortening applies to existing notes from their original save time. Extending applies only to future saves. Turning memory off deletes all notes in the project.
- Expiry uses 24-hour periods in UTC. The UI displays local time. Expired notes cannot be read. Relay purges expired rows at startup and hourly. Archiving or trashing a source task hides the body until restoration. Permanent deletion of its run or task removes the derived note.
- Audit events record IDs and actions without note text. Forgetting removes the saved note. Tasks, run output and backups may retain copies. Never put secrets in a note.

The project-scoped `GET /api/projects/:id/agents/memory` endpoint returns the notes and collection revision. POST operations `save`, `forget`, `preview` and `retention` require the project ID and current revision. Confirming retention also requires the preview’s one-use, session-bound ticket within two minutes. If the impact changes, preview again.

## Phase 3.4.2 · Choose context for a run

In **Agents**, select a task and open **Context**. Search by text or author and choose up to four project notes or notes assigned to the selected agent. Each run starts with an empty selection. Renaming an agent preserves its assignments. A duplicate starts with no assignments.

- **Use local rules** lists the selected notes beside the draft as review criteria. You decide whether the plan meets them.
- **Preview Ollama request** shows the entire prompt. **Send to Ollama** confirms the request and uses one local attempt. A preview is valid once for two minutes in the same session. Opening a new preview in that session replaces it.
- **Trace run** shows the same sources. A missing, expired or changed note makes a pending plan ineligible for approval. You can reject the plan or start a new one. Generated output may repeat note text even after you forget a note.

Relay checks the full prompt and output allowance against an 8,192-token context. For runs with notes, the local model must report compatible Qwen 2 or Qwen 3.5 architecture and byte-level tokenizer metadata. The conservative byte count can reject a prompt that would fit. Try fewer notes, a shorter task or local rules. Runs without notes keep their existing model support. Automatic triggers and OpenAI never receive a note selection.

The agent endpoint accepts ordered `{id, revision}` references in `notes` for `run` and `localPreview`. Send the same references and the returned ticket to `generate`. Relay checks the selection again before sending, saving and approving. Run history stores references. The [Phase 3.4 design](phase-3.4.md) covers peer review and delegation.

## Phase 3.4.3 · Peer review

Open an unfinished task in **Agents**, propose a plan and choose **Ask for review**. Choose a different agent with the built-in **Review** skill. The default Project supervisor qualifies. Managers can also add a Reviewer from the template. Relay checks both routes, including the team, project and workspace limits. Reviewers give advice at level 1.

1. Edit the question (up to 400 characters) and optionally choose up to four notes for the reviewer. Sender notes are never attached automatically. Step descriptions can already contain instructions or note text.
2. Preview the full request. **Local rules** checks phase coverage, a missing Verify step and duplicate titles. Check the attached criteria yourself. **Ollama** uses the same local model and prompt limits as context selection, even without notes. OpenAI is unavailable for review.
3. Cancel for free or confirm within two minutes in the same session. Reviews and delegated questions share two recipient slots. Each confirmed model attempt counts against the daily allowance, including warm-up failures. A failed or discarded attempt can be retried with a new preview in the same slot while the proposal is current.
4. Open **View reply** in the proposal or **Trace run**. **View proposal** returns to the decision. Replies remain suggestions and cannot request further reviews. A decision during generation discards late advice. Losing a reviewer note makes that advice historical. Losing a proposal note blocks approval of the plan.

Review attempts retain the question, requester, route, note references, times and outcome with the parent task. Relay keeps one copy of the reply in run history. A restart marks interrupted requests failed without submitting them again.

Under `/api/projects/:id/agents`, use `GET /reviews/:parentId` for attempts and eligible reviewers. POST to `/reviews` with `op: "preview"`, a fresh UUID `requestId`, `parentId`, `recipientId`, `question`, `mode` (`rules` or `ollama`) and optional `notes`. Repeat with `op: "confirm"` and the ticket. An identical confirmation returns the current receipt after access checks. Use `?runId=` on the library to include a linked run outside recent history. Opening a task in Agents uses `?taskId=` to recover its older reviewed proposals.

## Phase 3.4.4 · Delegate a question

1. In **Agents**, select **Project supervisor** and an unfinished task, then **Propose plan**. On that pending proposal choose **Delegate question**. The recipient must report directly to the supervisor and have an enabled route that matches the task’s team.
2. Enter one question of up to 400 characters. Optionally choose up to four project or recipient notes. The preview shows the exact request, including the recipient’s skills, instructions, goal and allowed task fields. It excludes proposal steps, the sender’s instructions, earlier answers and any notes you did not select.
3. **Preview guidance** gives a local checklist based on the specialist’s skills. **Preview Ollama question** lets a compatible local model answer in its own words. Confirm within two minutes. No question goes to OpenAI.
4. Open **Trace run → Read answer** or **View reply**. The answer is a level 1 suggestion. It creates no tasks or notes and cannot initiate another request. Managers may separately use **Save to memory** to edit and save an excerpt. Deleting the source task removes the exchange and notes derived from its runs.

Each proposal supports two distinct recipients across questions and reviews, with one request running at a time. A failed or discarded attempt can be retried with the same recipient and request type using a new preview and request ID, even if both slots are taken. A human can still approve or reject while an answer is pending.

The existing review endpoint returns eligible direct reports in `delegates`. Include `kind: "delegation"`, the selected `recipientVersion` and a nonempty `question` in both preview and confirmation. The trace records the request kind and resolves answers from their linked runs. Older exchanges default to peer review.

## Verification and boundaries

Run `npm run check` to build and run the API and browser suites. The agent cases cover parallel steps, stale approvals, policy limits, role changes, automatic triggers, restart, rollback, mobile configuration and desktop review.

The tests use a simulated Ollama transport and a disposable browser fixture. They validate request boundaries, approval, quota behavior, stale responses and the interface without requiring a model download. A live local model needs separate verification. OpenAI tests use simulated HTTP responses, including a zero-cap check, one-time approvals, cost accounting and restart recovery. No paid API calls are made during tests. External tools, independent AI workers and autonomous changes remain outside this release.
