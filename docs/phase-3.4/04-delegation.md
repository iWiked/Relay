# 04 · Delegate a bounded question

[Phase 3.4 design](../phase-3.4.md)

**What to build**

A person can use a supervisor’s pending proposal to ask one direct report a focused question and see the answer on the original trace.

**Blocked by** 03

**Status** Implemented locally

## Acceptance criteria

- [x] Show eligible direct reports only. Reject peers, indirect reports, cross-team or disabled routes and stale agent versions on the server.
- [x] Preview a question of up to 400 characters. The recipient receives no parent proposal, instructions from the sender, sibling replies or notes selected only for another agent.
- [x] Verify skills-based guidance and a model answer both stay at level 1. Neither can create a proposal, route a new request or write a note.
- [x] Enforce one in-flight exchange, two recipient slots across review and delegation, and explicit retry in the same failed slot. Confirm the UI explains the limit.
- [x] Trace both exchanges after restart. Save a decision from a reply through an explicit manager action, then delete the source and confirm its derived note disappears.
