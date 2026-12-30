# Phase 4.1.1 · Offline checklist workers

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

The offline operation completes synchronously. It has no external work to cancel. Model briefs, saved-note selection for workers, handoffs, code drafts and VM tests remain planned.
