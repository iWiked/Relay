# 01 · Assign a checklist and decide the result

[Phase 4.1 design](../phase-4.1.md)

**What to build**

Open a subtask created by an approved plan, assign an eligible worker and accept or reject a local checklist without a model. Include the project opt-in, versioned grants, permissions, history and durable decision record in this first slice.

**Blocked by** None

**Status** Implemented locally · [Try the checklist](../phase-4.1-usage.md)

## Acceptance criteria

- [x] Upgrade an existing project with workers off and no grants. An owner enables Checklist and a manager grants it to one agent. Show the effective capability on the agent and subtask.
- [x] Approve a plan. Resolve its child by step index even outside recent history. Reject unrelated, moved, blocked, archived, completed and wrong-team tasks. Completing the prerequisite enables assignment.
- [x] Preview checks from unchecked items and the worker's Verify criteria. Test the title fallback, deduplication and explicit overflow. Confirm once from two tabs and observe one checklist with no model calls.
- [x] Check the same actions as a member, a manager and a user with an explicit denial. Refuse stale previews and decisions after policy, route or task changes. Keep existing level 1 advice working.
- [x] Accept or reject by keyboard on desktop and mobile. Two competing decisions produce one winner and one audit entry. Restart and recover the result with the task owner, stage, dependencies and notes unchanged.
- [x] Archive, restore and permanently delete the source. Verify result visibility and deletion, including project deletion. Run all Phase 3 approval and delegation regressions.
