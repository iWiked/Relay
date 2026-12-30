import { useRef, useState } from "react";
import { evidence, excerptText } from "./handoff";
import type { Excerpt, Transfer, WorkerRecord } from "./work";

export function ExcerptPicker({
  source,
  excerpt,
  choose,
  busy,
  locked,
}: {
  source: WorkerRecord;
  excerpt?: Excerpt;
  choose: (value?: Excerpt) => void;
  busy: boolean;
  locked: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const value = evidence(source);
  const [tap, setTap] = useState<"start" | number>();
  function select(start: number, end: number) {
    const text = excerptText(value, { start, end });
    choose(
      text
        ? { start, end, text, revision: source.revision, sourceId: source.id }
        : undefined,
    );
  }
  return (
    <section className="workerSource handoffBox" aria-label="Handoff evidence">
      <strong>
        From {source.agent} · #{source.id}
      </strong>
      <small>Accepted by {source.decision?.by} · One recipient only</small>
      {!locked && (
        <>
          <label>
            Source text
            <textarea
              ref={field}
              rows={6}
              readOnly
              disabled={busy}
              value={value}
              onClick={(e) => {
                if (tap === undefined) return;
                const box = e.currentTarget;
                const cursor = box.selectionStart;
                if (tap === "start") {
                  setTap(cursor);
                  return;
                }
                const start = Math.min(tap, cursor),
                  end = Math.max(tap, cursor);
                box.setSelectionRange(start, end);
                select(start, end);
                setTap(undefined);
              }}
              onKeyDown={(e) => {
                // Some browsers scroll read-only textareas instead of moving the caret.
                if (
                  e.altKey ||
                  e.metaKey ||
                  e.ctrlKey ||
                  !["ArrowLeft", "ArrowRight"].includes(e.key)
                )
                  return;
                e.preventDefault();
                setTap(undefined);
                const box = e.currentTarget;
                const {
                  selectionStart: start,
                  selectionEnd: end,
                  selectionDirection,
                } = box;
                const right = e.key === "ArrowRight";
                const backward = selectionDirection === "backward";
                const anchor = backward ? end : start;
                let cursor = backward ? start : end;
                if (!e.shiftKey && start !== end) cursor = right ? end : start;
                else if (right && cursor < value.length)
                  cursor += value.codePointAt(cursor)! > 0xffff ? 2 : 1;
                else if (!right && cursor > 0)
                  cursor -= /[\uDC00-\uDFFF]/.test(value[cursor - 1]) ? 2 : 1;
                const fixed = e.shiftKey ? anchor : cursor;
                box.setSelectionRange(
                  Math.min(cursor, fixed),
                  Math.max(cursor, fixed),
                  cursor < fixed ? "backward" : "forward",
                );
                select(box.selectionStart, box.selectionEnd);
              }}
              onSelect={(e) =>
                tap === undefined &&
                select(
                  e.currentTarget.selectionStart,
                  e.currentTarget.selectionEnd,
                )
              }
            />
          </label>
          <p>
            Highlight up to 1,000 characters with touch or Shift and the arrow
            keys. Only the selection goes to the next worker.
          </p>
          <div className="agentRow">
            <button
              type="button"
              className="text"
              disabled={busy}
              onClick={() => {
                choose(undefined);
                setTap(tap === undefined ? "start" : undefined);
              }}
            >
              {tap === undefined
                ? "Select with two taps"
                : "Cancel two-tap selection"}
            </button>
            {tap === undefined && Array.from(value).length <= 1000 && (
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={() => {
                  field.current?.select();
                  select(0, value.length);
                }}
              >
                Select all text
              </button>
            )}
          </div>
        </>
      )}
      <small role="status">
        {tap === "start"
          ? "Tap the start of the passage in Source text."
          : typeof tap === "number"
            ? "Start marked at position " +
              tap +
              ". Tap the end of the passage."
            : excerpt
              ? Array.from(excerpt.text).length + " characters selected"
              : "Select an excerpt to continue"}
      </small>
      {excerpt && <blockquote>{excerpt.text}</blockquote>}
    </section>
  );
}

export function TransferCard({
  transfer,
  follow,
}: {
  transfer: Transfer;
  follow: (id: number) => void;
}) {
  const { sourceAgent, agent, by, created, excerpt, resultId } = transfer;
  return (
    <div className="workerSource handoffBox">
      <strong>
        {sourceAgent} → {agent}
      </strong>
      <small>
        Handed off by {by} · {new Date(created).toLocaleString()}
      </small>
      <blockquote>{excerpt.text}</blockquote>
      <div className="agentRow">
        <button
          type="button"
          className="text"
          onClick={() => follow(excerpt.sourceId)}
        >
          Source #{excerpt.sourceId}
        </button>
        {resultId ? (
          <button
            type="button"
            className="text"
            onClick={() => follow(resultId)}
          >
            Result #{resultId}
          </button>
        ) : (
          <small>See brief attempts</small>
        )}
      </div>
    </div>
  );
}
