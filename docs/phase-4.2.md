# Phase 4.2 · Correct a tested draft

A Developer can propose a new version of the built-in CSV exercise after a VM test fails. A person reviews every model prompt and every VM run. No draft is automatically accepted, applied or committed.

## Try it

1. [Create and test a draft](phase-4.1-usage.md#test-a-pending-draft). Use a current, pending proposal. You need Manage agents, Run agents and Edit tasks, a local Ollama model, the worker’s Code draft grant and a verified VM with project testing enabled.
2. Look at the latest report. **Failed** identifies the passing and failing cases. **Invalid output** means Relay could not grade four strings. Check for runtime errors or the wrong return type. An infrastructure failure, timeout, cancelled run or passing report does not trigger a correction.
3. Add optional guidance. Point to the failing expression when you can. For example, “Spreading headers turns the first row into strings and row.map throws. Replace [...headers, ...rows] with [headers, ...rows] and leave the other lines intact.” Choose **Preview correction**. Check the exact previous file, exercise, current worker and task context, guidance and report. Relay sends no raw guest output, expected answers, other drafts, separate research excerpts, notes or task description. Text already in the proposed file remains in the prompt. If the full prompt is too large, shorten the guidance or start a smaller draft after deciding this one. Relay never silently truncates code.
4. Choose **Send correction to Ollama** within two minutes. One confirmed request uses one project model attempt. You have up to three correction requests across this draft and its descendants, including failed, discarded or cancelled generations. Retesting does not reset the limit. To try again after a failed generation, preview a new correction from the pending draft.
5. A valid replacement that differs from every earlier version in this correction chain becomes the new **Untested** proposal. **Changes** compares it with the previous file. Open the linked draft and report to inspect earlier evidence. The original stays in history without a fabricated decision. If generation fails, the current proposal stays intact.
6. Choose **Run fixture tests**, inspect the exact replacement and **Confirm fixture test**. This is a separate VM job. The result never triggers another call. Relay [compares the case results](phase-4.4.md#read-a-correction-report) with the source test when the reports are comparable. A passing report covers the four CSV examples only. Decide the draft separately.

## How the loop stays bounded

- A correction uses the same worker. The server resolves the draft ID, revision and latest test ID within the current task. It checks the file digest, fixture, harness and image. A newer report invalidates an open preview even when both reports show the same failure.
- The server rechecks permissions, worker settings, model identity and input freshness at confirmation and before disclosure. It checks the request and current access again before saving. A changed or forgotten source note also invalidates downstream corrections.
- A running correction blocks decisions and tests of its source. Cancellation discards late replies. Restart marks unfinished generations failed and never resubmits them.
- Model history and the plan graph keep the links between drafts, test reports and correction attempts. The graph uses identifiers and status for corrections and leaves file contents out. The test runner still receives only the confirmed file, a job ID and fixed inputs.

You can also [ask an independent Reviewer](phase-4.3.md) to inspect the draft and select its suggested change for a correction preview.
