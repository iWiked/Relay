# Phase 4.3 · Independent draft review

A second worker can examine a pending CSV draft before you decide what to do. The Reviewer uses its own instructions and a fresh request to the project's local Ollama model. Both workers can use the same model, so they can make the same mistake.

## Setup

1. Under **Agents → Checklist workers**, enable workers and code drafts. Choose a supported local model in AI settings. If you plan to test and correct drafts, [enable the verified VM](fixture-runner.md) before creating a draft.
2. Grant **Code draft** to a Developer. Create a separate agent from the **Reviewer** template, keep the **Review** skill and enable **Grant Draft review**. Both workers need effective level 2 and a route that matches the task team. The new grant is off by default and cleared on duplication.
3. To request a review you need **Manage agents**, **Run agents** and **Edit tasks**. This grant is separate from plan reviews. No worker can review its own draft.

## Follow a review

1. [Create a code draft](phase-4.1-usage.md#review-a-code-draft) and leave it pending. You can inspect an untested draft without a VM. For a tested draft Relay uses the latest report only. A timeout, cancellation, unavailable runner or outdated image requires a fresh test before review.
2. Under **Independent draft review**, choose a worker, optionally ask a question and choose **Preview draft review**. Look for the exact file, exercise, reviewer instructions, selected skills, task title, priority, project goal and any graded case results. No raw guest output, expected answers, separate handoff excerpts, notes or task description are added. The file itself may contain sensitive text.
3. Confirm within two minutes to send that prompt to local Ollama. A confirmed request uses one project model attempt. Up to three review attempts are available per draft, including failed, discarded and cancelled requests. A new test does not reset this allowance.
4. Read **Diagnosis**, **Suggested change** and **How to verify**. Check the reasoning against the file. Invalid output gives the model no case verdicts. Passing examples do not establish general correctness. Advice never changes the draft, makes a decision or runs a VM.
5. For **Failed** or **Invalid output**, optionally select a **Reviewer suggestion** before [previewing a correction](phase-4.2.md). Only that recommendation is added to the Developer prompt. You can also supply your own guidance. Review, correction and retest each require separate confirmation.

## History and access

A review stays with the source draft, test and worker version. Retesting makes the old review historical. A changed or revoked reviewer prevents further use of its suggestion and makes dependent drafts historical. The plan graph connects the draft, review and any correction that used its recommendation. It omits file bodies and review text. People with agent access can read saved reviews in worker activity.

Relay rechecks permissions and input revisions after warm-up and before saving. While a review runs, decisions and retests pause. Cancellation discards late output. Restart retires unfinished attempts without replaying them.
