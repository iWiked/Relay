# Phase 4.5.4 · Live plan execution

## Follow a job

Open **Agents → Queue** and choose **Plan #** on a job to focus its step. You can also select an approved run in **Graph**. The step badge shows the job ID and status. Running or stopping work takes precedence over waiting work, followed by the most recently created finished job. Select a step to see all open jobs and its latest finished job, including any wait reason, attempt or test ID and outcome. **View task queue** opens the full history. **View worker activity** opens the evidence and human decision controls.

The queue filters **All**, **Running**, **Queued** and **History** apply before pagination. Running includes jobs that are stopping. Queued includes paused, scheduled and blocked requests. Due reminders have their own filter. After confirming a queued request, Relay returns to the unfiltered list with the job in view so you can cancel it.

The approved graph refreshes about every four seconds, or every 1.5 seconds during running or stopping work. It pauses while hidden or covered by the queue or worker dialog. Failed refreshes clear live results and offer a retry. The existing trace response stays unchanged unless the caller requests `view=live`, which returns `rows` and project-scoped `jobs` for that run. The jobs contain no prompts, tickets or file contents.

Completion records the outcome of an operation. A completed test can have a failing verdict. A person still reviews the evidence and marks prerequisites Done. The graph never authorizes execution.

## Verification

The standard check exercises mobile navigation, a remote pause, pagination, project boundaries, two independent tasks, cancellation, restart from a database snapshot, pending evidence, manual acceptance and a dependent step. The controlled providers exercise these paths without starting a model or guest.

For a separate local acceptance run, use a verified [offline runner](fixture-runner.md), a local `qwen3.5:4b` installation on loopback and a machine with sufficient free memory. Set `RELAY_FIXTURE_IMAGE` to the operator-verified pin for this machine. Outside CI, run from the project root in PowerShell.

```powershell
$env:RELAY_LIVE_OVERLAP = "1"
try {
  node --import tsx --test "--test-name-pattern=Live overlap" tests/api.test.ts
} finally {
  Remove-Item Env:RELAY_LIVE_OVERLAP
}
```

This uses an isolated synthetic project. It generates a CSV draft, starts a single offline test and requests research on an independent step. It checks that the operations overlap, the report has four case results, the draft stays pending, a third step remains blocked and both slots clear. Inspect the printed verdict separately. Generated code can be invalid or fail individual cases. The timing measures the intersection of the model request and runner lifetime including guest startup. It does not establish a speedup or simultaneous execution of guest JavaScript and inference.
