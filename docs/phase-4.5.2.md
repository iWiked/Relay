# Phase 4.5.2 · Scheduling and retries

## Using the queue

1. From **Assign worker**, queue a model step or a VM test as described in [the worker queue guide](phase-4.5.1.md). On an approved subtask waiting for prerequisites, you can also queue a brief or code draft with an eligible worker. These requests start with no description, notes or handoff. Add your question at preview.
2. In **Task queue** or **Agents → Queue**, choose **Schedule**. Enter a future date, time and time zone, then choose once, daily or weekly. Save the reminder. The next occurrence appears in your current device time alongside the original wall time and zone.
3. Use **Due reminders** to find due jobs across pages. Recurring reminders apply to one waiting job and stop when it starts or is cancelled. They never create additional jobs. There are no email, desktop or external notifications.
4. Use **Pause job** to hold a waiting request. **Resume job** makes it eligible for a fresh check. The requester or an agent manager can pause or resume. A manager's hold on another person's request requires a manager to release it. Only the requester can set, edit or clear its schedule. Owners can suspend reminders for a whole project. Existing scheduled jobs wait until reminders resume or their requester clears the schedule.
5. When a reminder comes due, check prerequisites, choose **Prepare job**, supply any unsaved request and review the exact prompt or file. Only the requester can confirm. A reminder cannot spend quota, start Ollama, boot a VM, reserve a handoff or make a decision.
6. **Queue retry** creates a linked request for failed, interrupted, discarded or cancelled work, including a VM test that completed with failed assertions or invalid output. The previous record stays in history. A retry starts without a schedule and requires another preview. When you add instructions to a previously empty request, Relay saves only a flag requiring you to re-enter them on retry. A model retry still counts against the existing attempt and daily limits. Stale inputs can require a new assignment.

## Timing and recovery

Time is stored in UTC milliseconds with an IANA time zone and the original calendar fields for recurrence. During spring-forward gaps Relay chooses the next valid minute. During a repeated hour it uses the earlier instant once. Daily and weekly reminders preserve wall time. After an outage or a pause, only the latest missed occurrence is recorded. The server checks every minute and refreshes due reminders on queue reads. Each wake-up updates the next deadline and event history atomically.

Dependency checks use the current approved plan, parent and prerequisite stages whenever the queue refreshes. For standalone research and code drafting, the waiting request pins dependency identities. A fresh preview pins full current revisions. Reopening a prerequisite invalidates the old confirmation even if the prerequisite is finished again. Requests based on previous evidence keep their stricter version checks. Restore invalidated work through a new assignment. The existing [slot recovery procedure](phase-4.5.1.md) still applies.

## API

Use the existing project worker `/jobs` endpoint. Add `?due=1` to list due reminders. Job mutations use the latest `id` and `revision` from the list.

- `schedule` takes `reminder` with a minute-precision `local` value such as `2030-05-01T09:30`, a `zone` such as `America/New_York` and a `repeat` value of `once`, `daily` or `weekly`. Send `null` to clear it.
- `pause` and `resume` update a waiting job. `retry` takes a new UUID `requestId`. Replaying that request returns the same linked job.
- `reminders` uses the project settings revision and an `enabled` boolean. Only an owner can change this setting.

Run `npm run check` for calendar tests, SQLite and HTTP checks, and the mobile browser flow.
