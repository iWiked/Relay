import { JobInspector } from "./activity-detail";
import { usePageVisible } from "./ui";
import { useEffect, useRef, useState } from "react";
import {
  jobStatus,
  type QueueGroup,
  type JobSummary,
  type QueuePage,
  type ReminderInput,
} from "./jobs";
import type { TestPreview } from "./fixture";
import type { BriefPreview } from "./work";
import { request, message } from "./session";
import { RefreshCw } from "lucide-react";

type Preview = TestPreview | BriefPreview;
type Props = {
  path: string;
  space: number;
  taskId?: number;
  activity?: (task: number) => void;
  trace?: (run: number, task: number) => void;
  onInspect?: (open: boolean) => void;
  taskQueue?: (task: number) => void;
  allTasks?: () => void;
  changed?: () => void;
};

type Change =
  | { op: "pause" }
  | { op: "resume" }
  | { op: "retry"; requestId: string }
  | { op: "schedule"; reminder: ReminderInput | null };
function ReminderEditor({
  job,
  disabled,
  save,
}: {
  job: JobSummary;
  disabled: boolean;
  save: (action: Change) => void;
}) {
  const current = job.reminder;
  const [open, toggle] = useState(false);
  const [local, setLocal] = useState(current?.local ?? "");
  const [zone, setZone] = useState(
    current?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [repeat, setRepeat] = useState<ReminderInput["repeat"]>(
    current?.repeat ?? "once",
  );
  return open ? (
    <fieldset className="stack reminderEditor" disabled={disabled}>
      <legend>Schedule a reminder</legend>
      <label>
        Local date and time
        <input
          type="datetime-local"
          value={local}
          onChange={(e) => setLocal(e.target.value)}
        />
      </label>
      <label>
        Time zone
        <input
          list={"zones-" + job.id}
          maxLength={80}
          value={zone}
          onChange={(e) => setZone(e.target.value)}
        />
      </label>
      <datalist id={"zones-" + job.id}>
        {["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])].map(
          (name) => (
            <option key={name} value={name} />
          ),
        )}
      </datalist>
      <label>
        Repeat
        <select
          value={repeat}
          onChange={(e) => setRepeat(e.target.value as ReminderInput["repeat"])}
        >
          <option value="once">Once</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
      </label>
      <small>
        Remind me in the queue until this job starts or is cancelled. Running it
        still requires a fresh preview and confirmation.
      </small>
      <div className="agentRow">
        <button
          className="primary"
          disabled={!local || !zone.trim()}
          onClick={() =>
            save({
              op: "schedule",
              reminder: { local, zone: zone.trim(), repeat },
            })
          }
        >
          Save reminder
        </button>
        <button className="text" onClick={() => toggle(false)}>
          Close editor
        </button>
      </div>
    </fieldset>
  ) : (
    <button className="text" disabled={disabled} onClick={() => toggle(true)}>
      {current ? "Edit reminder" : "Schedule"}
    </button>
  );
}

export function JobQueue({
  path,
  space,
  taskId,
  activity,
  trace,
  allTasks,
  taskQueue,
  onInspect,
  changed,
}: Props) {
  const visible = usePageVisible();
  const [inspector, setInspector] = useState<number>();
  function inspect(id?: number) {
    setInspector(id);
    onInspect?.(id !== undefined);
  }
  const [page, setPage] = useState<QueuePage>();
  const [dueOnly, setDueOnly] = useState(false);
  const [group, filter] = useState<QueueGroup>();
  const [before, older] = useState<number>();
  const [refresh, reload] = useState(0);
  const [problem, report] = useState("");
  const [status, announce] = useState("");
  const [selected, select] = useState<JobSummary>();
  const [text, edit] = useState("");
  const [preview, show] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [inFlight, track] = useState<number[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const endpoint = path + "/jobs";
  useEffect(() => {
    if (inspector || !visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const params = new URLSearchParams();
    if (taskId) params.set("taskId", String(taskId));
    if (dueOnly) params.set("due", "1");
    if (group) params.set("group", group);
    if (before) params.set("before", String(before));
    async function load() {
      try {
        const result = await request<QueuePage>(
          endpoint + "?" + params,
          undefined,
          space,
        );
        if (!live) return;
        setPage(result);
        if (!selected) timer = setTimeout(load, inFlight.length ? 1000 : 4000);
      } catch (e) {
        if (live) {
          setPage(undefined);
          report(message(e));
        }
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    inspector,
    visible,
    endpoint,
    space,
    taskId,
    before,
    refresh,
    selected,
    inFlight,
    dueOnly,
    group,
  ]);
  useEffect(() => {
    if (selected || preview) heading.current?.focus();
  }, [selected, preview]);
  function reset() {
    edit("");
    select(undefined);
    show(undefined);
    report("");
    announce("");
  }
  function update(cursor?: number) {
    reset();
    older(cursor);
    setPage(undefined);
    reload((r) => r + 1);
  }
  async function send(job: JobSummary, op: "cancel" | "preview" | "confirm") {
    if (busy) return;
    report("");
    announce("");
    // A confirmed job leaves its queue filter. Keep it visible for cancellation.
    const cursor = op === "confirm" && (dueOnly || group) ? job.id + 1 : before;
    if (op === "confirm") {
      setDueOnly(false);
      filter(undefined);
      track((ids) => [...ids, job.id]);
      update(cursor);
      announce("Starting job #" + job.id + "…");
    } else wait(true);
    try {
      const ref = { id: job.id, revision: job.revision };
      if (op === "preview") {
        show(
          await request<Preview>(
            endpoint,
            { ...ref, op, criterion: text },
            space,
          ),
        );
        return;
      }
      const result = await request<{ status?: string }>(
        endpoint,
        op === "cancel"
          ? { ...ref, op }
          : { ...ref, op, criterion: text, ticket: preview!.ticket },
        space,
      );
      if (op === "confirm") reload((n) => n + 1);
      else update(cursor);
      const label =
        job.kind === "Fixture test" && op === "confirm"
          ? " · VM test result · "
          : " · ";
      announce("Job #" + job.id + label + (result.status ?? "Cancelled"));
      changed?.();
    } catch (e) {
      if (op === "confirm") {
        reload((n) => n + 1);
        changed?.();
      }
      report(message(e));
    } finally {
      if (op === "confirm") track((ids) => ids.filter((id) => id !== job.id));
      else wait(false);
    }
  }
  async function change(
    job: JobSummary | undefined,
    command: Change | { op: "reminders" | "parallel"; enabled: boolean },
  ) {
    if (busy || !page) return;
    wait(true);
    report("");
    try {
      const result = await request<{ id?: number }>(
        endpoint,
        {
          ...command,
          id: job?.id,
          revision:
            command.op === "parallel"
              ? page.capacity.revision
              : (job?.revision ?? page.settings.revision),
        },
        space,
      );
      update(command.op === "retry" ? undefined : before);
      if (command.op === "retry") {
        setDueOnly(false);
        filter(undefined);
      }
      announce(
        command.op === "retry"
          ? "Queued retry #" + result.id + ". Prepare a new preview."
          : command.op === "schedule"
            ? command.reminder
              ? "Reminder saved."
              : "Reminder cleared."
            : command.op === "pause"
              ? "Job paused."
              : command.op === "resume"
                ? "Job resumed."
                : command.op === "parallel"
                  ? command.enabled
                    ? "Parallel execution enabled."
                    : "Parallel execution disabled. Active jobs will finish."
                  : command.enabled
                    ? "Project reminders enabled."
                    : "Project reminders suspended.",
      );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  const jobs = page?.jobs ?? [];
  const open = jobs.filter(
    (j) =>
      j.state === "Queued" || j.state === "Running" || j.state === "Stopping",
  );
  const history = jobs.filter((j) => !open.includes(j));
  function card(job: JobSummary) {
    const queued = job.state === "Queued";
    const schedule = job.reminder;
    const status = jobStatus(job);
    const save = (command: Change) => change(job, command);
    return (
      <article key={job.id} className="workerResult queueJob">
        <div className="agentRow">
          <strong>
            #{job.id} · {job.kind}
          </strong>
          <b role="status">{status}</b>
        </div>
        <p>{job.title}</p>
        <small>
          {job.agent} · Requested by {job.by} ·{" "}
          {new Date(job.created).toLocaleString()}
        </small>
        {job.retryOf && <small>Retry of job #{job.retryOf}</small>}
        {job.retryId && <small>Linked retry #{job.retryId}</small>}
        {schedule && (
          <div className="reminderInfo">
            <small>
              {schedule.repeat === "once"
                ? "Once"
                : schedule.repeat === "daily"
                  ? "Daily"
                  : "Weekly"}{" "}
              · {schedule.local.replace("T", " ")} · {schedule.zone}
            </small>
            {!!schedule.lastDue && (
              <small>
                Last reminder · {new Date(schedule.lastDue).toLocaleString()}
              </small>
            )}
            {!!schedule.nextDue && !job.paused && page?.settings.enabled && (
              <small>
                Next reminder · {new Date(schedule.nextDue).toLocaleString()}{" "}
                local time
              </small>
            )}
          </div>
        )}
        {queued && (
          <p>
            {job.blocked ||
              (!job.canPreview
                ? "Only the requester with current access can prepare this step."
                : page?.recovery
                  ? "Waiting for operator verification."
                  : job.waitReason
                    ? job.waitReason
                    : "Prepare a preview to check current permissions and inputs.")}
          </p>
        )}
        {job.attemptId && (
          <p>
            {job.kind === "Fixture test" ? "Test" : "Attempt"} #{job.attemptId}
            {job.outcome && " · " + job.outcome}
          </p>
        )}
        <div className="agentRow">
          {job.canPreview && (
            <button
              className="outline"
              disabled={
                busy ||
                !!page?.recovery ||
                !!job.waitReason ||
                inFlight.includes(job.id)
              }
              onClick={() => {
                reset();
                select(job);
              }}
            >
              Prepare job #{job.id}
            </button>
          )}
          {job.canPause && (
            <button
              className="text"
              disabled={busy}
              onClick={() => save({ op: job.paused ? "resume" : "pause" })}
            >
              {job.paused ? "Resume job" : "Pause job"}
            </button>
          )}
          {job.canRetry && (
            <button
              className="outline"
              disabled={busy}
              onClick={() =>
                save({ op: "retry", requestId: crypto.randomUUID() })
              }
            >
              Queue retry
            </button>
          )}
          {job.canSchedule && schedule && (
            <button
              className="text"
              disabled={busy}
              onClick={() => save({ op: "schedule", reminder: null })}
            >
              Clear reminder
            </button>
          )}
          {activity && (
            <button
              className="text"
              disabled={busy}
              onClick={() => activity(job.taskId)}
            >
              Worker activity
            </button>
          )}
          {trace && (
            <button
              className="text"
              disabled={busy}
              onClick={() => trace(job.runId, job.taskId)}
            >
              Plan #{job.runId}
            </button>
          )}
          {job.canCancel && (
            <button
              className="text"
              disabled={busy || (queued && inFlight.includes(job.id))}
              onClick={() => send(job, "cancel")}
            >
              Cancel job #{job.id}
            </button>
          )}
        </div>
        {job.canSchedule && page?.settings.enabled && (
          <ReminderEditor
            key={job.revision}
            job={job}
            disabled={busy}
            save={save}
          />
        )}
        <details>
          <summary>Job history</summary>
          <button
            className="text"
            disabled={busy}
            onClick={() => inspect(job.id)}
          >
            Inspect job #{job.id}
          </button>
          {job.events.map((e, i) => (
            <small key={i}>
              {e.state} · {e.by} · {new Date(e.created).toLocaleString()}
            </small>
          ))}
        </details>
      </article>
    );
  }
  return (
    <section
      className="stack agentForm jobQueue"
      aria-label="Worker jobs"
      aria-busy={busy}
    >
      {inspector && (
        <JobInspector
          id={inspector}
          path={path}
          space={space}
          close={() => inspect(undefined)}
          plan={trace}
          queue={
            taskQueue
              ? (task) => {
                  inspect(undefined);
                  taskQueue(task);
                }
              : undefined
          }
        />
      )}
      <div className="agentRow">
        <h3 tabIndex={-1} ref={heading}>
          {selected
            ? "Job #" + selected.id + " · " + selected.kind
            : "Worker queue"}
        </h3>
        {!selected && (
          <button
            className="icon"
            aria-label="Refresh queue"
            disabled={busy}
            onClick={() => update()}
          >
            <RefreshCw />
          </button>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {status && <p role="status">{status}</p>}
      {selected ? (
        <>
          <strong>
            {selected.title} · {selected.agent}
          </strong>
          {preview ? (
            <>
              <strong>Ready for review</strong>
              {"body" in preview ? (
                <>
                  <small>
                    File · {preview.digest} · Image · {preview.image}
                  </small>
                  <pre
                    className="briefPrompt"
                    aria-label="Queued file"
                    tabIndex={0}
                  >
                    {preview.body}
                  </pre>
                  <p>{preview.names.join(" · ")}</p>
                  <p>
                    Only this file, fixed inputs and a job ID go to a fresh
                    offline VM. The report will be visible to project members
                    with agent access.
                  </p>
                </>
              ) : (
                <>
                  <small>
                    {preview.model} · {preview.route.join(" → ")} · Attempt{" "}
                    {preview.attempt} of 3 · {preview.remaining} available today
                  </small>
                  <pre
                    className="briefPrompt"
                    aria-label="Queued prompt"
                    tabIndex={0}
                  >
                    {preview.content}
                  </pre>
                  <p>
                    Send this exact prompt to local Ollama. Confirmation
                    consumes one project attempt. People with agent access can
                    see the result.
                  </p>
                </>
              )}
              <p>
                Confirm within two minutes. Nothing is applied or accepted
                automatically.
              </p>
              <button
                className="primary"
                disabled={busy}
                onClick={() => send(selected, "confirm")}
              >
                {busy
                  ? "Running…"
                  : "Confirm queued " +
                    ("body" in preview ? "test" : "request")}
              </button>
            </>
          ) : (
            <>
              {selected.kind !== "Fixture test" && (
                <label>
                  Request for this run{!selected.needsText && " (optional)"}
                  <input
                    disabled={busy}
                    maxLength={400}
                    value={text}
                    onChange={(e) => edit(e.target.value)}
                  />
                </label>
              )}
              {selected.needsText && (
                <small>
                  Re-enter your request. Free text is never saved in the queue.
                </small>
              )}
              <button
                className="primary"
                disabled={busy || (selected.needsText && !text.trim())}
                onClick={() => send(selected, "preview")}
              >
                Preview queued step
              </button>
            </>
          )}
          <button
            className="outline"
            disabled={busy}
            onClick={() => (preview ? show(undefined) : reset())}
          >
            {preview ? "Edit request" : "Back to queue"}
          </button>
        </>
      ) : page ? (
        <>
          {allTasks && (
            <button className="text" disabled={busy} onClick={allTasks}>
              Show project queue
            </button>
          )}
          <p role="status">
            {page.recovery ??
              (page.capacity.enabled && !page.capacity.exclusive
                ? "Parallel execution · Model " +
                  (page.capacity.model ? "busy" : "available") +
                  " · VM " +
                  (page.capacity.vm ? "busy" : "available")
                : page.busy
                  ? page.capacity.enabled
                    ? "Waiting for the shared worker slot"
                    : "Worker slot busy"
                  : "Worker slot available")}{" "}
            · {open.length} active on this page
          </p>
          <div className="queueFilters" role="group" aria-label="Filter jobs">
            {(
              [
                ["All", undefined],
                ["Running", "running"],
                ["Queued", "queued"],
                ["History", "history"],
              ] as const
            ).map(([label, value]) => (
              <button
                key={label}
                disabled={busy}
                aria-pressed={!dueOnly && group === value}
                onClick={() => {
                  filter(value);
                  setDueOnly(false);
                  update();
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="agentRow">
            <button
              className="outline"
              aria-pressed={dueOnly}
              disabled={busy}
              onClick={() => {
                filter(undefined);
                setDueOnly(!dueOnly);
                update();
              }}
            >
              {dueOnly ? "Show all jobs" : "Due reminders (" + page.due + ")"}
            </button>
            {!taskId && page.settings.owner && (
              <button
                className="text"
                disabled={busy}
                onClick={() =>
                  change(undefined, {
                    op: "reminders",
                    enabled: !page.settings.enabled,
                  })
                }
              >
                {page.settings.enabled
                  ? "Suspend project reminders"
                  : "Enable project reminders"}
              </button>
            )}
          </div>
          {!taskId && page.settings.owner && (
            <details className="workerResult">
              <summary>
                Parallel execution · {page.capacity.enabled ? "On" : "Off"}
              </summary>
              <p>
                Allow one local model and one verified VM to run together on
                independent tasks. Both projects must opt in. Overlap can
                increase memory and CPU use. Existing queued previews require
                renewal.
              </p>
              <button
                className="outline"
                disabled={busy}
                onClick={() =>
                  change(undefined, {
                    op: "parallel",
                    enabled: !page.capacity.enabled,
                  })
                }
              >
                {page.capacity.enabled
                  ? "Disable parallel execution"
                  : "Enable parallel execution"}
              </button>
            </details>
          )}
          {!page.settings.enabled && (
            <p>
              Project reminders are suspended. Scheduled jobs wait until
              reminders resume or their requester clears the schedule.
            </p>
          )}
          {!jobs.length && dueOnly && <p>No reminders due.</p>}
          {!jobs.length && group && (
            <p>No matching jobs{before ? " on this page" : ""}.</p>
          )}
          {!jobs.length && !group && !dueOnly && (
            <p>
              No jobs here yet. Choose Queue this step from a local prompt or VM
              preview.
            </p>
          )}
          {open.map(card)}
          {!!history.length && <h3>History</h3>}
          {history.map(card)}
          <div className="agentRow">
            {before && (
              <button
                className="outline"
                disabled={busy}
                onClick={() => update()}
              >
                Latest jobs
              </button>
            )}
            {page.before && (
              <button
                className="outline"
                disabled={busy}
                onClick={() => update(page.before)}
              >
                Older jobs
              </button>
            )}
          </div>
        </>
      ) : (
        !problem && <p role="status">Loading jobs…</p>
      )}
    </section>
  );
}
