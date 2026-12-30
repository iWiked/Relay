# 03 · Request a review

[Phase 3.4 design](../phase-3.4.md)

**What to build**

A person can route a pending proposal to another eligible agent for one opinion and decide independently.

**Blocked by** 02

**Status** Implemented locally

## Acceptance criteria

- [x] Show only distinct eligible reviewers. Display both routes, exact outgoing fields and attempt cost. Reject wrong-team, nested, disabled and cross-project requests.
- [x] Review a rules draft containing sender instructions in a description. Verify the warning and the exact preview, with no extra sender configuration. Cancel and assert zero attempts.
- [x] Exercise a long 20-step review and an unknown context estimate. Reject oversized or unverifiable prompts before reservation or transmission. Retain the complete rules option.
- [x] Expire a parent note and a Reviewer-only note in separate warm-up runs. Both stop disclosure. Only the first invalidates the parent.
- [x] Demonstrate a missing Verify phase with rules and a valid advisory Ollama reply with the provider fixture. Both leave the parent pending and create zero tasks.
- [x] Reject stale previews, forged note references and unexpected reply fields. Exercise session revocation during generation. Check the trace and recent history for discarded content.
- [x] Race duplicate confirmations and a human decision. Simulate timeout, restart, retry and interrupted persistence. Prove at most one reply per exchange, one model reservation per attempt and no replayed approval.
- [x] Verify both keyboard and mobile navigation from task to proposal, reply and decision. Resolve linked records even after 30 newer runs.
- [x] Use the synthetic CSV example with a real local model in an isolated workspace before enabling model review. Confirm no outgoing cloud requests.
