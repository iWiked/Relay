# Relay

Relay organizes work by the outcome it contributes to.

## Language

**Project**\
A collection of **Tasks** with a shared **Goal** and workflow.
_Avoid_ space, team

**Goal**\
The larger outcome the **Project** and its **Tasks** support.

**Task**\
A unit of work with a creator, optional owner, and one workflow stage.
_Avoid_ item, ticket

**Subtask**\
A **Task** with a parent **Task** in the same **Project**.

**Dependency**\
A link to another **Task** whose completion matters for this one. An unfinished dependency is a blocker.

**Backlog**\
The set of **Tasks** awaiting selection for the **Board**.

**Board**\
A view of selected **Tasks** grouped by workflow stage.

## Identity and access

**Workspace**
An isolated collection of projects. Personal workspaces have one member. Standard and company organizations support shared membership.

**Section**
An optional group of projects. A section restriction must be satisfied before any project inside it can be accessed.

**Team**
A group of members who can work across projects. A company may group teams into departments.

**Primary owner**
The one owner responsible for ownership changes and organization deletion.

**Role**
A set of permission decisions applicable at a particular scope. An explicit denial wins over an allowance at the same scope.

**Audit event**
A record of an administrative or security action. Ordinary changes to project work appear in the activity feed.
