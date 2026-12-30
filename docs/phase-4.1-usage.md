# Phase 4.1 · Worker assignments and handoffs

[Worker design and delivery order](phase-4.1.md) · [Acceptance criteria](phase-4.1/01-checklist.md)

## Try it

1. In **Agents → Checklist workers**, a workspace owner chooses **Enable workers** for this project. Existing projects start with workers off.
2. A manager selects **Planner → Edit agent → Grant Checklist → Save new version**. A duplicate starts with the grant unchecked. A worker needs effective level 2 and a route matching the subtask's team.
3. Create **Add CSV export**, choose **Open in Agents → Propose plan** and approve the plan. Open the first Prepare subtask. For a richer example, add these lines to its description and save before reopening it.

```md
- [ ] Check the header on empty exports
- [ ] Check commas inside quoted fields
- [x] Confirm the file name
```

4. Choose **Assign worker**. Optionally type a criterion and decide whether to include the saved description. Preview the checklist and confirm within two minutes. The assigned agent uses local rules. There is no model request, charge or automatic verification.
5. Select **Accept checklist** or **Reject checklist**. A rejection can include a reason. Either decision leaves the task, dependencies and memory untouched. Mark the prerequisite Done separately when the actual work is complete.
6. Reopen the subtask or choose **Trace run → Worker activity** on the approved plan. Expand a history entry and **Input revisions** to see the route, agent versions, original checks and decision. If you remove the parent, use **Worker activity → Trace approved plan** to open the original run. Reattach the subtask before assigning new work.

## Rules and limits

- Anyone who can view the project and run or manage agents can read its worker results. Assignments and decisions require both Run agents and Edit tasks. Project and section restrictions apply.
- Only active, unfinished plan subtasks with their original active, unfinished parent qualify. Complete every prerequisite and keep the original dependency links. Manually created or copied subtasks have no approval.
- Each unchecked line contributes a check. With no unchecked items or with the description excluded, Relay uses the title. It adds the requested criterion and descriptions from Verify skills, combining identical trimmed checks and retaining their sources. Limits are 400 characters for the criterion, 20 checks and 8 KiB for the result.
- A new preview replaces the previous confirmation ticket in the same session. Each subtask can have one current checklist awaiting a decision. Changed inputs, worker versions, routes or policy can make an older result historical. Refresh worker activity to see changes from another tab.
- Disabling workers leaves agent grants saved. Re-enabling does not revive pending decisions. Results can repeat task text. Archiving or trashing a source hides its history. Permanent deletion removes related records. The audit trail excludes checklist text and rejection reasons.

## Integration

Use the existing project session and workspace header. The agent library includes the project's `workers` policy. Publish the optional `checklist` flag through the versioned agent editor. Read `GET /api/projects/:id/agents/work?taskId=…` for the source step, worker eligibility, blockers, revision and history.

POST to the same path without a query. Use `op: policy` with the expected policy revision and enabled flag, or `op: preview` with the fields in [ChecklistInput](../src/work.ts). Repeat the preview fields with `op: confirm` and the ticket. Exact duplicate confirmations return the original ID after access checks. For `op: decide`, send taskId, result ID as id, result revision, accepted and an optional rejection reason. Result creation and decisions each commit with their audit event.

The offline operation completes synchronously. It has no external work to cancel. Code drafts and VM tests remain planned.

## Local research briefs

1. As workspace owner, set up [local Ollama](phase-3.md#phase-33--local-models) with a compatible Qwen model. In **Agents → Checklist workers**, enable workers, then reopen the settings and choose **Enable Ollama briefs**. Both options are off by default. A change to worker policy makes previously pending results historical.
2. A manager can now edit an eligible agent or create a Researcher and select **Grant Ollama brief**. Publish the version. Checklists have their own grant. Duplicates start with both grants cleared.
3. Open an unfinished subtask from an approved plan. Choose **Assign worker → Deliverable → Research brief · Ollama**. Pick the worker and ask a question such as “Which CSV fields need quotes, and what examples should we test?” The task description starts excluded because it may contain inherited text.
4. For either deliverable, **Optional context** lets you select up to four project or worker notes. Switching workers or deliverables clears that selection. If a selected note came from a run, changing its source task makes the result historical. Checklist notes become unverified checks. A brief includes their text in the prompt. Saved output may repeat it even after the note expires.
5. Inspect **Preview brief**. The exact prompt includes the task title and priority, project goal, selected worker instructions and skills, your request and any explicitly included context. No parent description, other results, credentials, web search or tools are added. Only model metadata is checked before confirmation. Select **Send brief to Ollama**. Confirmation and model warm-up must both finish within two minutes of preview. If the ticket expires during warm-up, preview again.
6. Read **Findings**, **Open questions** and **Next steps**. Token counts appear when the model reports them. Check factual claims before deciding. Accepting or rejecting changes neither the board nor saved notes.

### Limits and recovery

- Each confirmed brief uses one project attempt, including warm-up, timeout, cancellation and invalid output. A busy model or rejected preview uses none. Relay shares the [model slot, timeouts and daily quota](phase-3.md#resource-limits) with other local requests. The 8,192-token context reserves 2,048 output tokens. The saved result is capped at 8 KiB.
- Close the window to leave generation running. The requester with current assignment rights or a manager can cancel. A request already sent cannot be recalled. Cancellation prevents a late answer from being published. The model slot stays busy until the outstanding call settles or times out. During that time you can preview an offline checklist, but must wait to confirm it. Access, input and note changes can discard a response or make a result historical.
- Open **Brief attempts** to see the outcome or select **Retry brief**. Review the new request and reselect notes. Each chain allows three attempts total for the same worker and task version. Changed assignments need a separate request. A restart marks interrupted work failed. There is no automatic retry or cloud fallback.

### Brief API

The same worker endpoint accepts an optional `briefs` flag with `op: policy`. Publish the agent's `brief` flag separately. Use `previewBrief` and `confirmBrief` with the [brief input fields](../src/work.ts), adding the ticket for confirmation. The optional `notes` field for both deliverables accepts ordered note IDs and revisions. Use a new request UUID and `retryOf` for a retry. While confirmation runs, GET worker activity for the attempt ID and status. POST `op: cancel` with the taskId and attempt id to stop it. Use the result ID for decisions.

## Hand off accepted work

1. Give a second eligible worker, such as Developer, a checklist or brief grant. On the same subtask, accept a result from the first worker.
2. Under **Hand off accepted work**, select that result. In **Source text**, highlight a passage with touch or Shift and the arrow keys. If selection handles are unavailable, choose **Select with two taps** and tap the start and end positions in the text. For a short result you can use **Select all text**. Check the highlighted passage in the preview. A selection can contain up to 1,000 Unicode characters.
3. Choose the receiving worker and deliverable. The description starts excluded. Select any new notes explicitly. Checklists include the excerpt as an unverified criterion. Ollama receives it as an untrusted input alongside the recipient's own context. No source notes or parent prompt are automatically added.
4. Confirm once. The source is now reserved for this recipient. If a brief fails, use **Retry brief** from the attempt, select fresh notes and preview again. The recipient and excerpt stay fixed. The three-attempt limit applies. A delivered result cannot be forwarded, even after acceptance.
5. Use **Source** and **Result** in history or **Trace approved plan** to follow the chain. Dashed links on the graph and **Find graph node** on mobile show the same worker activity. This has no effect on task dependencies, ownership or the two exchanges allowed before plan approval.

The worker preview and confirmation operations accept the same optional `handoff` object with `sourceId`, `revision`, `start`, `end` and `text`. Use the accepted result revision. Join checklist items or the three brief fields in display order with LF and normalize CRLF and CR to LF. Offsets are zero-based UTF-16 positions with an exclusive end, as in textarea selections. The server checks the supplied text against that exact range and binds the selection to the preview. Read `GET /api/projects/:id/agents/work/trace?runId=…` for the plan's worker links.
