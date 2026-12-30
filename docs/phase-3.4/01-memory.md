# 01 · Save and forget memory

[Phase 3.4 design](../phase-3.4.md)

**What to build**

A manager can open Memory, save a scoped note and remove it. A workspace owner can limit its lifetime.

**Blocked by** None

**Status** Implemented locally in Phase 3.4.1

## Acceptance criteria

- [x] Create a project note and an agent-specific note. Reload a second session and restart the server. Show both with author, source, scope and expiry to eligible readers.
- [x] Enforce management rights, length, capacity, project isolation and write revisions on the server. Reject out-of-project references even if both projects use the same default agent IDs.
- [x] Test replacement and forget, the 7, 30 and 90 day boundaries, and deletion of a note’s source. An expired body is unavailable immediately, including after downtime.
- [x] Preview the impact of reducing retention or turning it off. Confirm before removing bodies. Increasing retention never revives a note.
- [x] Check narrow layouts and keyboard use. Confirm the UI explains visibility and retained output and no note text appears in the audit trail.
