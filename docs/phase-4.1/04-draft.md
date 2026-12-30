# 04 · Review a proposed file

[Phase 4.1 design](../phase-4.1.md)

**What to build**

Offer a Developer one versioned CSV exercise bundled with Relay. The starter exports a function that serializes headers and rows. Ask for a complete replacement file and compute the diff in Relay. Keep all generated text inert.

**Blocked by** 03

**Status** Implemented locally. [Try a draft](../phase-4.1-usage.md#review-a-code-draft).

## Acceptance criteria

- [x] Require the Code draft grant, an eligible local model and the expected fixture version. Preview the exact starter, task, worker instructions and selected evidence. Support the Researcher handoff.
- [x] Accept one bounded text body for the fixed file. Reject model-supplied file paths, extra files, commands, test outcomes and oversized responses. Render markup as text.
- [x] Show starter, proposed file and changes accessibly on desktop and mobile. Identify the fixture version and display Untested until matching evidence exists.
- [x] Accept, reject and reopen a draft after restart. Verify no generated code ran and no checkout, board, repository or memory changed. Keep the draft usable when the VM is unavailable.
