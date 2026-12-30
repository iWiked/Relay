# 03 · Hand off accepted work

[Phase 4.1 design](../phase-4.1.md)

**What to build**

Let a person send one selected excerpt of an accepted result to another eligible agent on the same task. Show who requested the transfer, what evidence changed hands and where the answer came from.

**Blocked by** 02

**Status** Proposed

## Acceptance criteria

- [ ] Select an excerpt with keyboard or touch. Preview only that excerpt and the new recipient's permitted inputs. Resolve the selection from stored text and reject invalid ranges or altered content.
- [ ] Reject self-handoffs, second hops, wrong-task sources, rejected results, expired source context and routes that no longer qualify.
- [ ] Confirm from two tabs with different recipients. Only one recipient wins. A failed transfer can be retried for that recipient with a fresh preview. Existing pre-approval exchange limits stay unchanged.
- [ ] Follow the plan, child, source decision, handoff and receiving result in both directions after restart. Verify the graph and mobile list agree and no task dependency was added.
- [ ] Delete the source and check the derived history disappears. Verify a second project cannot resolve any IDs from the first.
