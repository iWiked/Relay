# Phase 1 · Local project workspace

## Problem Statement
A flat checklist loses the reasons tasks exist, their dependencies and the people doing the work.

## Solution
Use one local workspace. Navigate from a project goal to tasks and back through the same records in every view.

## User Stories
1. As a planner, I can create a project and edit its name and goal so work has context.
2. As an owner, I can distinguish tasks assigned to me from those I created.
3. As a planner, I can move work from the backlog through To Do, In Progress, Review and Done to show progress.
4. As a contributor, I can filter work by text, owner and priority to find a task.
5. As a contributor, I can edit details, labels, dates, team and priority to explain the work.
6. As a contributor, I can add nested subtasks and navigate to parents to track smaller deliverables.
7. As a planner, I can link prerequisites and see blockers to understand ordering.
8. As a contributor, I can attach files and leave comments so context survives a restart.
9. As a developer, I can copy a suggested branch name to use in Git.
10. As a lead, I can check status, priorities, counts and recent activity so I know what changed.

## Implementation Decisions
Use a local browser UI and a loopback HTTP API backed by SQLite. One local creator, named owners and teams as metadata. One goal per project. Backlog is a separate stage outside the four board columns. Every task counts once in totals, including subtasks. Progress uses status and direct child completion. Parent and prerequisite links form separate acyclic graphs. Blockers are advisory. No destructive operations this phase.

## Testing Decisions
Start from an empty repository. Test public HTTP operations against disposable SQLite files for persistence, validation and stale writes. Exercise production assets in a browser for real drag, filters, task details, keyboard and mobile use. Neither test environment uses the user's database.

## Out of Scope
Accounts, invitations, custom permissions, templates, timelines, GitHub writes and autonomous changes.

## Further Notes
Phase 2 will introduce authenticated people and agent identities, project roles and an activity trail with explicit actors. Phase 3 will add a planner that proposes a graph of subtasks for human approval. Phase 4 will introduce worker handoffs, bounded retries, independent review and opt-in GitHub integration. Each phase should work without granting agents access to credentials or unrelated projects.
