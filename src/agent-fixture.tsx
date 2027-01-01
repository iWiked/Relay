import { useState } from "react";
import {
  harness,
  testLabel,
  compareCases,
  repairFocus,
  rowCheck,
  type TestPreview,
} from "./fixture";
import type { WorkerRecord, WorkerActivity } from "./work";
import { message, request } from "./session";

export function Reports({ item }: { item: WorkerRecord }) {
  if (!item.tests?.length) return null;
  return (
    <section aria-label="Fixture reports">
      {item.tests.map((r, i) => (
        <details key={r.id} open={i === 0}>
          <summary>
            Test #{r.id} · {r.status}
          </summary>
          <small>
            {r.by} · {new Date(r.created).toLocaleString()} · Draft #{item.id} v
            {r.revision}
          </small>
          <small>
            {r.fixture} · {r.harness} ·{" "}
            {r.image === "Browser simulation" ? r.image : "Offline VM"}
          </small>
          {r.cases?.map((t) => (
            <div className="fixtureCase" key={t.name}>
              <span>{t.name}</span>
              <b>{t.passed ? "Pass" : "Fail"}</b>
            </div>
          ))}
          {r.status === "Failed" && (
            <p>
              At least one CSV output differed. Review the file before deciding.
            </p>
          )}
          {!r.cases && <p>No verified case results for this attempt.</p>}
          <details>
            <summary>File and image identifiers</summary>
            <small>File · {r.digest}</small>
            <small>Image · {r.image}</small>
          </details>
        </details>
      ))}
    </section>
  );
}
export function FixtureActions({
  item,
  data,
  path,
  space,
  refresh,
  waiting,
  setWaiting,
  correction,
  queued,
  blocked,
}: {
  queued: (id: number) => void;
  correction?: {
    initialReviewId?: number;
    guidance: string;
    edit: (value: string) => void;
    preview: (reviewId?: number) => void;
  };
  blocked?: boolean;
  item: WorkerRecord;
  data: WorkerActivity;
  path: string;
  space: number;
  refresh: () => void;
  waiting: boolean;
  setWaiting: (v: boolean) => void;
}) {
  const [preview, show] = useState<TestPreview & { requestId: string }>();

  const latest = item.tests?.[0];
  const parent = item.draft?.correction;
  const previous =
    parent &&
    data.history
      .find((h) => h.id === parent.sourceId)
      ?.tests?.find((t) => t.id === parent.testId);
  const current =
    latest &&
    latest.image === data.testing.image &&
    latest.harness === harness &&
    latest.fixture === item.draft?.fixture.version &&
    latest.revision === item.revision &&
    !data.testing.reason
      ? latest
      : undefined;
  const comparison =
    current && previous ? compareCases(previous, current) : undefined;
  const focus = repairFocus(current);
  const structure = rowCheck(current, item.draft!.body);
  const [suggestion, choose] = useState(
    String(correction?.initialReviewId ?? ""),
  );
  const reviews = data.attempts.filter(
    (a) =>
      a.review?.sourceId === item.id &&
      !!a.review.advice &&
      !a.review.stale &&
      a.review.testId === latest?.id,
  );
  const selected = reviews.find((a) => String(a.id) === suggestion);
  const used = item.correctionAttempts ?? 0;
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  const active = item.tests?.find(
    (r) => r.status === "Running" || r.status === "Stopping",
  );
  const { testing } = data;
  const unavailable =
    testing.reason ||
    (!testing.enabled
      ? "An owner can enable fixture tests under Checklist workers."
      : !testing.canTest
        ? "Testing requires Manage agents, Run agents and Edit tasks."
        : "");
  async function send(
    op: "previewTest" | "confirmTest" | "cancelTest" | "enqueue",
  ) {
    report("");
    const requestId = preview?.requestId ?? crypto.randomUUID();
    const input = {
      op,
      id: item.id,
      revision: item.revision,
      fixture: item.draft!.fixture.version,
      harness,
      taskId: data.taskId,
      requestId,
    };
    if (op === "confirmTest") {
      show(undefined);
      setWaiting(true);
    } else lock(true);
    try {
      if (op === "enqueue") {
        const job = await request<{ id: number }>(
          path + "/jobs",
          { op, input: { ...input, op: "previewTest" } },
          space,
        );
        show(undefined);
        queued(job.id);
      } else if (op === "previewTest") {
        const next = await request<TestPreview>(path, input, space);
        show({ ...next, requestId });
      } else {
        await request(
          path,
          op === "cancelTest"
            ? { op, id: active!.id, taskId: data.taskId }
            : { ...input, ticket: preview!.ticket },
          space,
        );
      }
    } catch (e) {
      report(message(e));
    } finally {
      if (op === "confirmTest") setWaiting(false);
      else lock(false);
      if (op !== "previewTest") refresh();
    }
  }
  return (
    <section
      tabIndex={-1}
      data-fixture={item.id}
      className="workerSource draftViewer"
      aria-label="Fixture testing"
    >
      <strong role="status">
        {waiting && !active ? "Starting test…" : testLabel(item.tests)}
      </strong>
      {error && <p role="alert">{error}</p>}
      {comparison && previous && (
        <div
          className="workerResult"
          role="group"
          aria-label="Correction progress"
        >
          <strong>Compared with test #{previous.id}</strong>
          {comparison.fixed.length > 0 && (
            <p>Now passing · {comparison.fixed.join(", ")}</p>
          )}
          {comparison.regressed.length > 0 && (
            <p>New failures · {comparison.regressed.join(", ")}</p>
          )}
          {comparison.remaining.length > 0 && (
            <p>Still failing · {comparison.remaining.join(", ")}</p>
          )}
        </div>
      )}
      {focus && (
        <p>
          <b>What to check</b> · {focus} {structure}
        </p>
      )}
      {active || waiting ? (
        <>
          <p>
            Decisions are paused until the runner stops. You can close this
            window.
          </p>
          {active && active.canCancel && (
            <button
              className="outline"
              disabled={busy || active.status === "Stopping"}
              onClick={() => send("cancelTest")}
            >
              Cancel fixture test
            </button>
          )}
        </>
      ) : unavailable ? (
        <p>{unavailable}</p>
      ) : preview ? (
        <>
          <p>
            Draft #{item.id} · v{item.revision} · {item.draft!.fixture.version}{" "}
            · {harness}
          </p>
          <small>File · {preview.digest}</small>
          <small>Image · {preview.image}</small>
          <pre tabIndex={0} aria-label="Exact file to test">
            <code>{preview.body}</code>
          </pre>
          <p>{preview.names.join(" · ")}</p>
          <p>
            Only this file, fixed inputs and a random job ID go to a fresh
            offline VM. Project members with agent access can see the report.
          </p>
          <small>
            1 CPU · 1 GiB RAM · 32 MiB scratch · 30 seconds for tests · 90
            seconds total. Confirm within two minutes.
          </small>
          <div className="agentRow">
            <button
              className="outline"
              disabled={busy || blocked}
              onClick={() => send("enqueue")}
            >
              Queue this step
            </button>
            <button
              className="outline"
              disabled={busy || blocked}
              onClick={() => show(undefined)}
            >
              Back to draft
            </button>
            <button
              className="primary"
              disabled={busy || blocked}
              onClick={() => send("confirmTest")}
            >
              Confirm fixture test
            </button>
          </div>
        </>
      ) : (
        <>
          <button
            className="outline"
            disabled={busy || blocked}
            onClick={() => send("previewTest")}
          >
            Run fixture tests
          </button>
          {correction &&
            latest &&
            (latest.status === "Failed" ||
              latest.status === "Invalid output") && (
              <section className="stack" aria-label="Correct draft">
                <strong>Ask {item.agent} to correct this draft</strong>
                {latest.image !== testing.image ||
                latest.harness !== harness ? (
                  <p>
                    The VM image or test suite changed. Run fixture tests again
                    first.
                  </p>
                ) : used >= 3 ? (
                  <p>
                    Correction limit reached. Decide this draft before starting
                    new work.
                  </p>
                ) : (
                  <>
                    <small>
                      Attempt {used + 1} of 3 · Test #{latest.id} ·{" "}
                      {latest.status}
                    </small>
                    <p>
                      Preview the previous file and{" "}
                      {latest.status === "Failed"
                        ? "case results"
                        : "invalid output status"}{" "}
                      before sending to local Ollama. Failed and cancelled
                      requests count toward the limit.
                    </p>
                    {reviews.length > 0 && (
                      <>
                        <label>
                          Reviewer suggestion
                          <select
                            value={selected?.id ?? ""}
                            onChange={(e) => choose(e.target.value)}
                          >
                            <option value="">No suggestion</option>
                            {reviews.map((a) => (
                              <option key={a.id} value={a.id}>
                                Review #{a.id} · {a.agent}
                              </option>
                            ))}
                          </select>
                        </label>
                        {selected && (
                          <p>{selected.review?.advice?.recommendation}</p>
                        )}
                      </>
                    )}
                    <label>
                      Correction guidance (optional)
                      <input
                        maxLength={400}
                        value={correction.guidance}
                        onChange={(e) => correction.edit(e.target.value)}
                        placeholder="Keep the header as one row"
                      />
                    </label>
                    <button
                      className="outline"
                      disabled={busy || blocked}
                      onClick={() => correction.preview(selected?.id)}
                    >
                      Preview correction
                    </button>
                  </>
                )}
              </section>
            )}
        </>
      )}
    </section>
  );
}
