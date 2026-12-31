# 05 · Run an isolated fixture test

[Phase 4.1 design](../phase-4.1.md)

**What to build**

Let a manager explicitly request a test of one exact draft in a disposable offline VM. Start with the bundled CSV exercise only. Ship the runner disabled until the isolation checks pass on the intended host.

**Blocked by** 04

**Status** Implemented locally. [Try a fixture test](../phase-4.1-usage.md#test-a-pending-draft) · [Operator verification](../fixture-runner.md#verification-record).

## Acceptance criteria

- [x] Require operator and project opt-in, current manager and start permissions, a pending draft and a separate preview tied to the file revision, fixture and harness version. Refuse changed inputs.
- [x] Verify the harness independently compares returned CSV to expected values for an empty export, commas, line breaks and doubled quotes. Display named pass and fail results. Ignore claims in generated text or console output.
- [x] With a simulated adapter, cover unavailable isolation, cancellation, timeout, resource exhaustion, late results, duplicate confirmations, failed cleanup and server restart. Never fall back to host execution.
- [x] On a disposable real VM with synthetic inputs, verify the approved image, absence of host mounts, network and credentials, resource ceilings and teardown after success and interruption. Record evidence before enabling the adapter.
- [x] Link the report only to its immutable draft. A failed assertion, interrupted runner and untested draft have distinct labels. No test outcome accepts the result or completes the task.
