# 02 · Generate a local brief

[Phase 4.1 design](../phase-4.1.md)

**What to build**

Add an Ollama brief to the same assignment flow. Start with a Researcher explaining which CSV fields need quotes. Support explicit context selection for both briefs and checklists.

**Blocked by** 01

**Status** Implemented locally · [Try a local brief](../phase-4.1-usage.md#local-research-briefs)

## Acceptance criteria

- [x] Select up to four eligible notes. Inspect the exact request and verify no implicit notes, parent description, attachments, sibling results or credentials enter the provider payload. Exclude a child description containing inherited instructions and verify its text disappears from the preview and provider request.
- [x] Use a controlled clock to expire tickets and selected notes before confirmation and during warm-up. Verify no task content leaves Relay after invalidation.
- [x] Race two confirmations, another model request, cancellation and lost access. Verify reservations, single delivery, late response disposal, attempt counting and no automatic fallback.
- [x] Reject malformed, oversized or action-bearing model output. Show a safe error. Exercise manual retries, the three-attempt ceiling and restart recovery without resubmission.
- [x] Read the brief and token usage on mobile. Repeat the synthetic CSV brief with a real local model before enabling that path. Confirm the board and memory stay unchanged.
