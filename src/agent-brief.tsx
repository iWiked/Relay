import { useState } from "react";
import { NoteChoices, useNotes } from "./agent-context";
import type { NoteRef } from "./memory";
import type { BriefAttempt, Checklist } from "./work";

export function WorkerNotes({
  path,
  space,
  agentId,
  revision,
  picked,
  select,
  busy,
}: {
  path: string;
  space: number;
  agentId: string;
  revision: number;
  picked: NoteRef[];
  select: (notes: NoteRef[]) => void;
  busy: boolean;
}) {
  const [query, search] = useState("");
  const [open, toggle] = useState(false);
  const { notes, problem } = useNotes(
    { path, space },
    open ? agentId : "",
    revision,
  );
  return (
    <details onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Optional context · {picked.length} selected</summary>
      {open && (
        <>
          <p>
            Choose up to four notes. Results can repeat their text even after a
            note is forgotten.
          </p>
          {problem && <div role="alert">{problem}</div>}
          {notes &&
            picked.some(
              (p) =>
                !notes.some((n) => n.id === p.id && n.expires === p.revision),
            ) && (
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => select([])}
              >
                Clear unavailable selection
              </button>
            )}
          <NoteChoices
            {...{ notes, problem, query, search, picked, select, busy }}
          />
        </>
      )}
    </details>
  );
}

export function BriefResult({ item }: { item: Checklist }) {
  if (!item.brief) return null;
  const { text, usage } = item.brief;
  return (
    <div className="workerResult workerBrief">
      <strong>
        {item.route.join(" → ")} · v{item.version}
      </strong>
      <small>
        Ollama · {usage.model} · {usage.inputTokens ?? "Unknown"} input tokens ·{" "}
        {usage.outputTokens ?? "Unknown"} output tokens
      </small>
      <h3>Findings</h3>
      <p>{text.findings}</p>
      <h3>Open questions</h3>
      <p>{text.openQuestions}</p>
      <h3>Next steps</h3>
      <p>{text.nextSteps}</p>
      <small>
        Verify claims before acting. The model has no web or tool access.
      </small>
    </div>
  );
}

export function AttemptHistory({
  attempts,
  retry,
}: {
  attempts: BriefAttempt[];
  retry?: (attempt: BriefAttempt) => void;
}) {
  if (!attempts.length) return null;
  const title = attempts.some((a) => a.fixtureVersion)
    ? "Model attempts"
    : "Brief attempts";
  return (
    <section className="workerHistory" aria-label={title}>
      <h3>{title}</h3>
      {attempts.map((a) => (
        <details key={a.id}>
          <summary>
            #{a.id} · {a.agent} ·{" "}
            {a.review
              ? "Draft review · "
              : a.correction
                ? "Correction · "
                : a.fixtureVersion
                  ? "Code draft · "
                  : ""}
            {a.status} · {a.attempt} of 3
          </summary>
          <small>
            {a.by} · {a.model} · {new Date(a.created).toLocaleString()}
          </small>
          {a.review && (
            <small>
              Draft #{a.review.sourceId} ·{" "}
              {a.review.testId ? "Test #" + a.review.testId : "Untested"}
            </small>
          )}
          {a.correction && (
            <small>
              Draft #{a.correction.sourceId} · Test #{a.correction.testId}
              {a.correction.reviewId && " · Review #" + a.correction.reviewId}
            </small>
          )}
          {a.handoffSource && (
            <small>Handoff from result #{a.handoffSource}</small>
          )}
          {a.retryOf && <small>Retry of attempt #{a.retryOf}</small>}
          {a.finished && (
            <small>Finished {new Date(a.finished).toLocaleString()}</small>
          )}
          {a.notes.length > 0 && (
            <small>Notes {a.notes.map((n) => "#" + n.id).join(", ")}</small>
          )}
          {a.resultId && <p>Result #{a.resultId}</p>}
          {a.reason && <p>{a.reason}</p>}
          {a.canRetry && retry && (
            <button className="outline" onClick={() => retry(a)}>
              {a.fixtureVersion ? "Retry code draft" : "Retry brief"}
            </button>
          )}
          {!a.canRetry &&
            a.attempt === 3 &&
            a.status !== "Completed" &&
            a.status !== "Running" && <p>Retry limit reached.</p>}
        </details>
      ))}
    </section>
  );
}
