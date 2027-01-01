import { useEffect, useRef, useState } from "react";
import type { JobSummary, QueuePage } from "./jobs";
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
  trace?: (run: number) => void;
  changed?: () => void;
};

export function JobQueue({
  path,
  space,
  taskId,
  activity,
  trace,
  changed,
}: Props) {
  const [page, setPage] = useState<QueuePage>();
  const [before, older] = useState<number>();
  const [refresh, reload] = useState(0);
  const [problem, report] = useState("");
  const [status, announce] = useState("");
  const [selected, select] = useState<JobSummary>();
  const [text, edit] = useState("");
  const [preview, show] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [inFlight, track] = useState<number>();
  const heading = useRef<HTMLHeadingElement>(null);
  const endpoint = path + "/jobs";
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const params = new URLSearchParams();
    if (taskId) params.set("taskId", String(taskId));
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
        if (!selected) timer = setTimeout(load, inFlight ? 1000 : 4000);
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
  }, [endpoint, space, taskId, before, refresh, selected, inFlight]);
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
    if (op === "confirm") {
      track(job.id);
      update(before);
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
      update(before);
      const label =
        job.kind === "Fixture test" && op === "confirm"
          ? " · VM test result · "
          : " · ";
      announce("Job #" + job.id + label + (result.status ?? "Cancelled"));
      changed?.();
    } catch (e) {
      if (op === "confirm") {
        update(before);
        changed?.();
      }
      report(message(e));
    } finally {
      if (op === "confirm") track(undefined);
      else wait(false);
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
    return (
      <article key={job.id} className="workerResult queueJob">
        <div className="agentRow">
          <strong>
            #{job.id} · {job.kind}
          </strong>
          <b role="status">{job.state}</b>
        </div>
        <p>{job.title}</p>
        <small>
          {job.agent} · Requested by {job.by} ·{" "}
          {new Date(job.created).toLocaleString()}
        </small>
        {queued && (
          <p>
            {!job.canPreview
              ? "Only the requester with current access can prepare this step."
              : page?.recovery
                ? "Waiting for operator verification."
                : page?.busy
                  ? "Waiting for the worker slot."
                  : "Prepare a preview to check current permissions and inputs."}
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
              disabled={busy || page?.busy || !!inFlight}
              onClick={() => {
                reset();
                select(job);
              }}
            >
              Prepare job #{job.id}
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
              onClick={() => trace(job.runId)}
            >
              Plan #{job.runId}
            </button>
          )}
          {job.canCancel && (
            <button
              className="text"
              disabled={busy || (queued && inFlight === job.id)}
              onClick={() => send(job, "cancel")}
            >
              Cancel job #{job.id}
            </button>
          )}
        </div>
        <details>
          <summary>Job history</summary>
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
          <p role="status">
            {page.recovery ??
              (page.busy ? "Worker slot busy" : "Worker slot available")}{" "}
            · {open.length} active on this page
          </p>
          {!jobs.length && (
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
