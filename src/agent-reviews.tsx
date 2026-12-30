import { useEffect, useState, useRef } from "react";
import { MessagesSquare, ArrowRight, MessageSquareText } from "lucide-react";
import type { Run, AISettings } from "./agents";
import type {
  ReviewHistory,
  ReviewPreview,
  ReviewRequest,
  ReviewAttempt,
} from "./reviews";
import { request, message } from "./session";
import { Modal } from "./ui";
import { NoteChoices, useNotes } from "./agent-context";
import type { NoteRef } from "./memory";

type Props = {
  path: string;
  space: number;
  run: Run;
  ai: AISettings;
  open: (id: number) => void;
  refresh: () => void;
  pin: () => void;
  busy: boolean;
  trace: boolean;
};
type Preview = ReviewPreview & { input: ReviewRequest };
function Ask({
  path,
  space,
  run,
  ai,
  history,
  close,
  send,
}: Pick<Props, "path" | "space" | "run" | "ai"> & {
  history: ReviewHistory;
  close: () => void;
  send: (preview: Preview) => void;
}) {
  const [id, choose] = useState(history.reviewers[0].id);
  const target = history.reviewers.find((r) => r.id === id)!;
  const [question, ask] = useState("What is missing or risky in this plan?");
  const [picked, select] = useState<NoteRef[]>([]);
  const [query, search] = useState("");
  const [revision, load] = useState(0);
  const { notes, problem } = useNotes({ path, space }, id, revision);
  const [preview, show] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const prompt = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (preview) prompt.current?.focus();
  }, [preview]);
  const expired =
    !!notes &&
    picked.some(
      (ref) =>
        !notes.some((n) => ref.id === n.id && ref.revision === n.revision),
    );
  const blocked = busy || expired || (!notes && picked.length > 0);
  function reset() {
    show(undefined);
    select([]);
    search("");
    load((n) => n + 1);
    report("");
  }
  async function inspect(mode: ReviewRequest["mode"]) {
    wait(true);
    report("");
    const input: ReviewRequest = {
      mode,
      requestId: crypto.randomUUID(),
      parentId: run.id,
      recipientId: id,
      question,
      ...(picked.length ? { notes: picked } : {}),
    };
    try {
      const data = await request<ReviewPreview>(
        path + "/reviews",
        { op: "preview", ...input },
        space,
      );
      show({ ...data, input });
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title={preview ? "Confirm peer review" : "Ask for review"}
      wide
      close={() => {
        if (!busy) close();
      }}
    >
      <div
        className="stack agentForm memoryBody contextPicker reviewPicker"
        aria-busy={busy}
      >
        <div className="reviewRoutes">
          <small>
            Proposal #{run.id} · {run.source}
          </small>
          <strong>{(preview?.source ?? run.route).join(" → ")}</strong>
          <small>
            Reviewer · Advice only · v{preview?.version ?? target.version}
          </small>
          <strong>{(preview?.route ?? target.route).join(" → ")}</strong>
        </div>
        <p>
          {preview?.remaining ?? history.slots} of 2 slots available.{" "}
          {target.retry
            ? "Retrying uses the original slot."
            : "A confirmed request uses one slot."}{" "}
          The question and advice stay with the task until deletion.
        </p>
        <p className="reviewWarning">
          Step descriptions can repeat the sender’s instructions or saved notes.
          Check the full text before sharing.
        </p>
        {error && <div role="alert">{error}</div>}
        {(problem || expired) && (
          <div role="alert">
            {problem || "Selected context is out of date."}{" "}
            <button className="text" disabled={busy} onClick={reset}>
              Refresh notes
            </button>
          </div>
        )}
        {preview ? (
          <>
            <strong>
              Requested by {preview.requester} · {preview.model} ·{" "}
              {preview.input.mode === "rules"
                ? "No model attempts"
                : "1 local attempt"}
            </strong>
            <p>
              Confirm within two minutes. The reviewer cannot change the task or
              approve the plan.
            </p>
            {!blocked ? (
              <pre ref={prompt} tabIndex={0} aria-label="Outgoing review">
                {preview.content}
              </pre>
            ) : (
              <small>Checking context…</small>
            )}
            <div className="agentRow">
              <button
                className="outline"
                disabled={busy}
                onClick={() => show(undefined)}
              >
                Back
              </button>
              <button className="outline" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={blocked}
                onClick={() => send(preview)}
              >
                Confirm review
              </button>
            </div>
          </>
        ) : (
          <>
            <label>
              Reviewer
              <select
                value={id}
                disabled={busy}
                onChange={(e) => {
                  choose(e.target.value);
                  reset();
                }}
              >
                {history.reviewers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.route.at(-1)}
                    {r.retry ? " · Retry" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Review question
              <textarea
                rows={2}
                value={question}
                maxLength={400}
                disabled={busy}
                onChange={(e) => ask(e.target.value)}
              />
            </label>
            <details>
              <summary>Optional context · {picked.length} selected</summary>
              <p>
                Choose notes for this reviewer. Local rules list them as
                criteria for you to check.
              </p>
              <NoteChoices
                {...{ notes, problem, picked, select, query, search, busy }}
              />
            </details>
            <div className="agentRow">
              <button className="outline" disabled={busy} onClick={close}>
                Cancel
              </button>
              {ai.model && (
                <button
                  className="outline"
                  disabled={blocked || ai.used >= ai.dailyLimit}
                  onClick={() => inspect("ollama")}
                >
                  Preview Ollama review
                </button>
              )}
              <button
                className="primary"
                disabled={blocked}
                onClick={() => inspect("rules")}
              >
                Preview rules review
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export function PeerReviews(props: Props) {
  const { run, path, space, trace, open, busy, refresh } = props;
  const parentId = run.reviewOf ?? run.id;
  const [history, set] = useState<ReviewHistory>();
  const [dialog, show] = useState<ReviewHistory>();
  const [error, report] = useState("");
  const [revision, reload] = useState(0);
  const [submitting, submit] = useState(false);
  const [failure, fail] = useState("");
  async function send(preview: Preview) {
    // Keep approval and rejection available during long model calls.
    props.pin();
    show(undefined);
    submit(true);
    fail("");
    try {
      const receipt = await request<Pick<ReviewAttempt, "status" | "reason">>(
        path + "/reviews",
        { ...preview.input, op: "confirm", ticket: preview.ticket },
        space,
      );
      if (receipt.reason) fail(receipt.reason);
    } catch (e) {
      fail(message(e));
    } finally {
      submit(false);
      reload((n) => n + 1);
      refresh();
    }
  }
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    request<ReviewHistory>(path + "/reviews/" + parentId, undefined, space)
      .then((data) => {
        if (!active) return;
        set(data);
        report("");
        if (data.attempts.some((a) => a.status === "Running"))
          timer = setTimeout(() => reload((n) => n + 1), 3000);
      })
      .catch((e) => {
        if (active) {
          set(undefined);
          report(message(e));
        }
      });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, space, parentId, revision, run, trace]);
  function close() {
    show(undefined);
    reload((n) => n + 1);
    refresh();
  }
  const pending = run.state === "Pending" && !run.stale;
  if (!pending && !run.reviewOf && !history?.attempts.length && !error)
    return null;
  return (
    <section className="peerReviews" aria-label="Peer review">
      <div className="agentRow">
        <MessagesSquare size={17} />
        <strong>Peer review</strong>
        {history && <small>{history.slots} of 2 slots available</small>}
        {history && pending && !submitting && history.reviewers.length > 0 && (
          <button
            className="outline"
            disabled={busy}
            onClick={() => show(history)}
          >
            Ask for review
          </button>
        )}
        {run.reviewOf && (
          <button className="text" onClick={() => open(parentId)}>
            View proposal #{parentId}
          </button>
        )}
      </div>
      {submitting && (
        <p role="status">
          Review in progress. You can still approve or reject this proposal.
        </p>
      )}
      {failure && <p role="alert">{failure}</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button className="text" onClick={() => reload((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}
      {run.reviewOf && (
        <p>
          {run.stale
            ? "Historical advice · The proposal or review context is no longer current."
            : "Advice only. Return to the proposal to make a decision."}
        </p>
      )}
      {pending &&
        history &&
        !history.reviewers.length &&
        !!history.slots &&
        !history.attempts.some((a) => a.status === "Running") && (
          <p>
            No eligible reviewer. Use the Reviewer template or enable the Review
            skill on another agent in this team.
          </p>
        )}
      {history && history.attempts.length > 0 && (
        <ol aria-label="Review exchanges">
          {history.attempts.map((a) => (
            <li key={a.id}>
              <div className="agentRow">
                <MessageSquareText size={15} />
                <strong>
                  {a.route.join(" → ")} · v{a.version}
                </strong>
                <span className="agentBadge">{a.status}</span>
              </div>
              <small>
                {a.requester} · {new Date(a.created).toLocaleString()} ·{" "}
                {a.model}
              </small>
              {a.question && <p>{a.question}</p>}
              {a.notes.length > 0 && (
                <small>
                  Context · {a.notes.map((n) => "Note #" + n.id).join(", ")}
                </small>
              )}
              {a.reason && <p>{a.reason}</p>}
              {a.replyId && a.replyId !== run.id && (
                <button className="text" onClick={() => open(a.replyId!)}>
                  View reply #{a.replyId}
                  <ArrowRight size={14} />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {dialog && <Ask {...props} history={dialog} close={close} send={send} />}
    </section>
  );
}
