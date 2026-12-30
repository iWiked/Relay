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

## How the three models work together

1. **Events select when to run.** A manual request, a directly created top-level task or a due schedule can start a run. Automatic rules filter tasks before routing them. The dispatcher runs inside the local server. Each successful run records the initiating event, routing, output and any later decision.
2. **The hierarchy controls the route.** Each project has a root supervisor. Add a supervisor from the library and set another agent's **Reports to** field to delegate within the project. Up to four tiers including the root and selected agent are allowed. Cycles, unknown supervisors and conflicting team scopes are rejected. A team scope requires a matching team on the task. The optional organization supervisor is a named workspace policy above this route. Supervisors enforce limits and scope. They do not start independent model conversations.
3. **The graph describes which steps depend on each other.** The local planner groups selected skills into Prepare, Work and Verify. Each step depends on every step in the preceding nonempty phase. Steps within a phase are independent. Implementation expands unchecked Markdown lines. Edges may only point to earlier steps. Plans over 20 steps are rejected intact.

The [shared definitions](../src/agents.ts) describe levels, skills, templates and routes. [The service](../server/agents.ts) handles authority, scheduling, storage and approval. [The planner](../server/planner.ts) transforms task context into advice or steps. [The review screen](../src/agent-panel.tsx) displays the stored result.

## Phase 3.2 · Explore the communication graph

Choose **Agents → Graph** for the current project hierarchy. Select a supervisor or agent to highlight its route from the workspace policy. Compare configured and effective autonomy in the details panel. **Open in library** returns to that agent's settings and task picker.

Choose **Trace run** in history or switch the graph source to a saved run. Follow the trigger, recorded supervisor route, agent version, output and proposed steps. The route uses the names recorded during that run, even if someone has since renamed an agent. The arrows after the output represent task dependencies. Parallel steps can share a prerequisite. Approval status and the reviewer appear on the output node. Open any available approved subtask directly from its step.

Use the second selector to jump to a node. Click a predecessor or successor in the details panel to follow an edge. Drag the background or scroll to pan, use the zoom controls to fit large graphs, or navigate with Tab and Enter. Select **View run** to return to Relay's usual review and approval controls.

The [graph builder](../src/agent-graph.ts) derives the layout from the library and stored runs. [The interactive view](../src/agent-map.tsx) uses the same authorized response as the library. The graph is read-only. Refresh to see changes from other sessions. The displayed route records routing decisions and dependencies. There is no live stream of messages between AI workers.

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

`GET /api/projects/:id/agents` returns the project library, all pending runs and the latest 30 runs. Use **Refresh agents** for changes made elsewhere. The same endpoint accepts POST operations `policy`, `agent`, `skill`, `run` and `decide`.

The server stores the proposed steps, actor, route and revisions in SQLite. Approval accepts a run ID and decision only. It rechecks the parent, dependencies, existing children, project, policies and supervisor chain. Reject an outdated proposal and request a new one. A single transaction saves the decision, subtasks, dependency links, activity and audit entry. A failed write rolls the whole approval back. A second approval cannot replay a completed run.

Run history can contain old task titles and generated instructions. It is separate from the annual audit retention policy. Runs persist across restart and are deleted with their parent task or project. The planner uses current task fields, existing dependencies, children and the project goal. It does not read attachment contents, send task data to a model or use cross-project memory.

## Verification and boundaries

Run `npm run check` to build and run the API and browser suites. The agent cases cover parallel steps, stale approvals, policy limits, role changes, automatic triggers, restart, rollback, mobile configuration and desktop review.

This milestone uses local deterministic rules. A future model provider would need explicit data-sharing controls, output validation, budgets and failure handling. External tools, independent AI workers and autonomous changes are outside this release.
