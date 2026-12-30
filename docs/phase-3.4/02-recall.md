# 02 · Select context and trace its use

[Phase 3.4 design](../phase-3.4.md)

**What to build**

A member can choose reusable notes for a manual local run and see the evidence behind its output.

**Blocked by** 01

**Status** Implemented locally

## Acceptance criteria

- [x] Select up to four notes in Context. Verify project-wide and assigned notes are eligible. Renaming preserves eligibility and duplicating an agent does not copy assignments.
- [x] Keep the ordinary run unchanged when nothing is selected. Show rules criteria separately from generated text and list the same sources on Trace run.
- [x] Inspect an Ollama request with a controlled provider. Only selected text is added. No memory reaches scheduled runs, OpenAI previews or cloud sends.
- [x] Use a stale note revision, an inactive source and an expiry during warm-up. Reject each without sending a prompt. Expiry after dispatch discards the result.
- [x] Forget a note after a draft is saved. Its trace shows unavailable, approval fails, rejection works and a new draft can proceed. A legacy proposal remains usable.
