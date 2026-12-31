# Phase 4.4 · Guided feedback loops

Use one approved subtask to take the bundled CSV exercise from research through a tested draft and a human decision. This is an optional shared guide. Opening or refreshing it makes no model calls and launches no VM.

## Start a guide

1. Enable workers, Ollama briefs, code drafts and [verified offline tests](fixture-runner.md) for the project. Choose a local model. You need Manage agents, Run agents and Edit tasks.
2. Grant three different level 2 workers access to this task. The Researcher needs **Ollama brief**, the Developer needs **Code draft** and the [Reviewer](phase-4.3.md) needs **Draft review** and the Review skill. The roles can use the same local model and can make the same mistakes.
3. Open **Assign worker** on an unfinished approved subtask with completed prerequisites. Decide pending work first. Expand **Guided feedback loop**, check the three workers and select **Start feedback loop**.

## Follow the evidence

| Current step | Your action |
| --- | --- |
| Research | Prepare the editable brief request. Task description and optional notes start unselected. Preview the exact prompt before sending it. |
| Check brief | Inspect the findings. Rejecting ends this route. Accepting makes the brief available for a handoff. |
| Handoff | Prepare the Developer request and select the passage to send. Confirming reserves that handoff. An eligible retry keeps the same passage and recipient. |
| Test | Inspect the file and confirm an offline run. An unavailable runner or an interrupted, outdated or ungraded report requires attention before another run. |
| Review | A failed test or invalid output routes to the selected Reviewer. Inspect the exact file and report before sending. Invalid output supplies no case verdicts. |
| Correct | Read the advice. Preview the selected recommendation with the original Developer’s file and current test. Confirm a [correction](phase-4.2.md), compare the new file and confirm a separate retest. |
| Decide | Passing cases leave the draft pending. Inspect the results and accept or reject manually. Neither decision changes the task or applies code. |

Each model send consumes an attempt under the project’s daily limit. Reviews allow three attempts per draft. Corrections allow three attempts across the draft chain. Failed or cancelled calls count. A retest makes previous recommendations historical. The latest current advice from the chosen Reviewer is offered. When limits are reached, inspect the record and decide manually.

## Read a correction report

The CSV guide shows **What to check** for the latest graded failures. The same checks appear in the Reviewer and Developer prompt previews. They come from fixed rules for the exercise. The VM supplies verdicts only. Relay keeps expected answers and raw output out of model requests.

For example, if only **Doubled quotes** fails, check whether header fields pass through the same encoder as data fields. Relay also flags patterns worth inspecting, such as a raw header join, flattened headers or a row formatter mapped over individual strings. These are suggestions based on the source text. Only the VM can supply case verdicts. If a file produced **Invalid output**, first trace how rows are constructed and what the function returns. There are no individual case verdicts for that result.

When two graded runs use the same exercise, test suite and VM image, Relay compares a correction with the exact test that prompted it. Look for cases now passing, still failing or newly failing. Inspect the file yourself before accepting any result.

A correction that returns a previous file from the same chain, ignoring surrounding whitespace, consumes an attempt and leaves the pending file intact. Relay compares earlier versions locally. Only the current file goes into the next review or correction prompt. You can edit the guidance or end the guide and decide manually.

### Recheck a local model

Use synthetic tasks in a disposable project. Keep the same model and VM image across runs. For a fresh assignment, leave optional notes and descriptions empty and use the suggested prompts. For a correction test, start with a pending file that joins headers directly, or one that maps a row formatter over individual header strings. Compare the Reviewer’s explanation with the exercise and the latest report before including the suggestion. Count each correction attempt and record the retest verdict. A suggestion can be wrong even if the Developer later produces a passing file.

On one local Qwen 3.5 4B run, the fresh file passed all four cases. Two recorded synthetic failures took one correction for a raw header join and two for an invalid row mapping combined with altered line breaks. These are examples from one setup. The four cases cannot establish general correctness.

## Pause, resume and end

The guide is shared across the subtask. **Pause guide** hides suggested actions and keeps your unsent edits in the open dialog. **Resume guide** rechecks work done since the guide started. **End guide** clears the team selection and keeps all evidence. These controls wait for active work to finish. Use the worker or fixture cancellation controls to stop an active attempt.

Manual actions remain available, including decisions on untested drafts. An unrelated result, a correction outside the selected review path, or a changed task, worker route, policy or model setting can stop guidance. Review the history, end the guide and resolve pending work before starting again. Refresh worker activity to see changes made in another tab.

Relay stores one guide per subtask in SQLite. It saves team IDs, a snapshot of their routes, activity boundaries and pause state. Control changes are audited. The next action is derived from worker history, including the accepted excerpt, review and test references on each correction. **Trace approved plan** shows those connections. Restarting Relay never replays an attempt.
