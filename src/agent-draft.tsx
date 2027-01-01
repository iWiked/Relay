import { Reports } from "./agent-fixture";
import { testLabel } from "./fixture";
import { useState } from "react";
import type { Exercise, WorkerRecord } from "./work";

export function ExercisePreview({ fixture }: { fixture: Exercise }) {
  return (
    <section className="workerSource draftViewer" aria-label="CSV exercise">
      <strong>
        {fixture.file} · {fixture.version}
      </strong>
      <p>{fixture.instructions}</p>
      <details>
        <summary>Starter file</summary>
        <pre tabIndex={0} aria-label="CSV starter">
          <code>{fixture.starter}</code>
        </pre>
      </details>
      <small>
        One proposed file, up to 6 KiB. Drafting never runs or applies the file.
        Testing requires separate confirmation.
      </small>
    </section>
  );
}

const views = ["Changes", "Starter", "Proposed file"] as const;
export function DraftResult({
  item,
  follow,
}: {
  item: WorkerRecord;
  follow?: (id: number) => void;
}) {
  const [view, setView] = useState<(typeof views)[number]>("Changes");
  if (!item.draft || !item.changes) return null;
  const { fixture, body, usage, correction } = item.draft;
  const count = (kind: string) =>
    item.changes!.filter((line) => line.kind === kind).length;
  return (
    <section className="workerResult draftViewer" aria-label="Code draft">
      <div className="agentRow">
        <strong>
          {fixture.file} · {fixture.version}
        </strong>
        {(follow || !!item.tests?.length) && (
          <b className="untested">{testLabel(item.tests)}</b>
        )}
      </div>
      <small>
        {item.route.join(" → ")} · v{item.version}
      </small>
      <small>
        Ollama · {usage.model} · {usage.inputTokens ?? "Unknown"} input tokens ·{" "}
        {usage.outputTokens ?? "Unknown"} output tokens
      </small>
      <p>
        Accepting records your decision and leaves the file unapplied. A test
        covers only the named CSV cases.
      </p>
      {correction && (
        <div className="workerSource">
          <strong>
            Correction {correction.attempt} of 3 · Test #{correction.testId}
            {correction.reviewId && " · Review #" + correction.reviewId}
          </strong>
          <small>Changes compare this proposal with the previous draft.</small>
          {follow && (
            <button
              type="button"
              className="text"
              onClick={() => follow(correction.sourceId)}
            >
              View draft #{correction.sourceId} and report
            </button>
          )}
        </div>
      )}
      <Reports item={item} />
      <div className="draftViews" role="group" aria-label="File view">
        {views.map((label) => (
          <button
            key={label}
            type="button"
            aria-pressed={view === label}
            onClick={() => setView(label)}
          >
            {label}
          </button>
        ))}
      </div>
      <small aria-live="polite">
        {view} · {count("added")} added · {count("removed")} removed
      </small>
      {view === "Changes" ? (
        <pre tabIndex={0} aria-label="Line changes">
          <code>
            {item.changes.map(({ kind, text }, i) => (
              <span key={i} className={kind}>
                {kind === "added" ? "+ " : kind === "removed" ? "− " : "  "}
                {text.endsWith("\n") ? text : text + " ⏎ No final newline\n"}
              </span>
            ))}
          </code>
        </pre>
      ) : (
        <pre aria-label={view} tabIndex={0}>
          <code>{view === "Starter" ? fixture.starter : body}</code>
        </pre>
      )}
    </section>
  );
}
