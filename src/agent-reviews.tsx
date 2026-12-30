import { useEffect, useState, useRef } from "react";
import { MessagesSquare, ArrowRight, MessageSquareText } from "lucide-react";
import { parentRunId, type Run, type AISettings } from "./agents";
import type {
  ExchangeKind,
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
  kind,
  close,
  send,
}: Pick<Props, "path" | "space" | "run" | "ai"> & {
  history: ReviewHistory;
  kind: ExchangeKind;
  close: () => void;
  send: (preview: Preview) => void;
}) {
  const delegation = kind === "delegation";
  const recipients = delegation ? history.delegates : history.reviewers;
  const [id, choose] = useState(recipients[0].id);
  const target = recipients.find((r) => r.id === id)!;
  const [question, ask] = useState(
    delegation ? "" : "What is missing or risky in this plan?",
  );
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
  const blocked =
    busy ||
    expired ||
    (!notes && picked.length > 0) ||
    (delegation && !question.trim());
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
      ...(delegation ? { kind, recipientVersion: target.version } : {}),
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
      title={
        delegation
          ? preview
            ? "Confirm delegation"
            : "Delegate question"
          : preview
            ? "Confirm peer review"
            : "Ask for review"
      }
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
            {delegation ? "Direct report" : "Reviewer"} · Advice only · v
            {preview?.version ?? target.version}
          </small>
          <strong>{(preview?.route ?? target.route).join(" → ")}</strong>
        </div>
        <p>
          {preview?.remaining ?? history.slots} of 2 slots available.{" "}
          {target.retry
            ? "Retrying uses the original slot."
            : "A confirmed request uses one slot."}{" "}
          Reviews and delegated questions share two recipients per proposal. The
          question and advice stay with the task until deletion.
        </p>
        {delegation ? (
          <p>
            The specialist receives the task, your question, their own
            instructions and skills, and any notes you select here. Plan steps
            and earlier replies stay out of the request.
          </p>
        ) : (
          <p className="reviewWarning">
            Step descriptions can repeat the sender’s instructions or saved
            notes. Check the full text before sharing.
          </p>
        )}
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
              Confirm within two minutes. The recipient cannot change the task
              or approve the plan.
            </p>
            {!blocked ? (
              <pre
                ref={prompt}
                tabIndex={0}
                aria-label={
                  delegation ? "Outgoing question" : "Outgoing review"
                }
              >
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
                {delegation ? "Confirm delegation" : "Confirm review"}
              </button>
            </div>
          </>
        ) : (
          <>
            <label>
              {delegation ? "Direct report" : "Reviewer"}
              <select
                value={id}
                disabled={busy}
                onChange={(e) => {
                  choose(e.target.value);
                  reset();
                }}
              >
                {recipients.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.route.at(-1)}
                    {r.retry ? " · Retry" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {delegation ? "Question" : "Review question"}
              <textarea
                required={delegation}
                placeholder={
                  delegation ? "Which edge cases should we test?" : undefined
                }
                rows={2}
                value={question}
                maxLength={400}
                disabled={busy}
                onChange={(e) => ask(e.target.value)}
              />
            </label>
            {delegation && (
              <small>
                {question.length}/400 characters · Local rules provide a
                checklist based on this specialist’s skills.
              </small>
            )}
            <details>
              <summary>Optional context · {picked.length} selected</summary>
              <p>
                Choose notes for this recipient. Local rules list them as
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
                  {delegation
                    ? "Preview Ollama question"
                    : "Preview Ollama review"}
                </button>
              )}
              <button
                className="primary"
                disabled={blocked}
                onClick={() => inspect("rules")}
              >
                {delegation ? "Preview guidance" : "Preview rules review"}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export function AgentExchanges(props: Props) {
  const { run, path, space, trace, open, busy, refresh } = props;
  const sourceId = parentRunId(run);
  const parentId = sourceId ?? run.id;
  const [history, set] = useState<ReviewHistory>();
  const [dialog, show] = useState<{
    history: ReviewHistory;
    kind: ExchangeKind;
  }>();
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
  const shared =
    !!history?.delegates.length ||
    !!history?.attempts.some((a) => a.kind === "delegation");
  if (!pending && !sourceId && !history?.attempts.length && !error) return null;
  return (
    <section
      className="peerReviews"
      aria-label={shared ? "Agent exchanges" : "Peer review"}
    >
      <div className="agentRow">
        <MessagesSquare size={17} />
        <strong>{shared ? "Agent exchanges" : "Peer review"}</strong>
        {history && <small>{history.slots} of 2 slots available</small>}
        {history && pending && !submitting && history.reviewers.length > 0 && (
          <button
            className="outline"
            disabled={busy}
            onClick={() => show({ history, kind: "review" })}
          >
            Ask for review
          </button>
        )}
        {history && pending && !submitting && history.delegates.length > 0 && (
          <button
            className="outline"
            disabled={busy}
            onClick={() => show({ history, kind: "delegation" })}
          >
            Delegate question
          </button>
        )}
        {sourceId && (
          <button className="text" onClick={() => open(parentId)}>
            View proposal #{parentId}
          </button>
        )}
      </div>
      {shared && pending && (
        <small>
          Reviews and questions share two recipient slots. Only one request can
          run at a time. A retry uses its original slot.
        </small>
      )}
      {submitting && (
        <p role="status">
          Request in progress. You can still approve or reject this proposal.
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
      {sourceId && (
        <p>
          {run.stale
            ? "Historical advice · The proposal or its context is no longer current."
            : "Advice only. Return to the proposal to make a decision."}
        </p>
      )}
      {pending &&
        history &&
        !shared &&
        !history.reviewers.length &&
        !!history.slots &&
        !history.attempts.some((a) => a.status === "Running") && (
          <p>
            No eligible reviewer. Use the Reviewer template or enable the Review
            skill on another agent in this team.
          </p>
        )}
      {history && history.attempts.length > 0 && (
        <ol aria-label={shared ? "Exchange history" : "Review exchanges"}>
          {history.attempts.map((a) => (
            <li key={a.id}>
              <div className="agentRow">
                <MessageSquareText size={15} />
                <strong>
                  {a.kind === "delegation" ? "Question" : "Review"} ·{" "}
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
              {a.answer && !sourceId && (
                <details className="exchangeAnswer">
                  <summary>
                    {a.answer.stale ? "Read historical answer" : "Read answer"}
                  </summary>
                  {a.answer.summary.map((line, i) => (
                    <p key={i}>{line}</p>
                  ))}
                </details>
              )}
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
      {dialog && <Ask {...props} {...dialog} close={close} send={send} />}
    </section>
  );
}
