import { useState } from "react";
import type {
  BriefInput,
  BriefAttempt,
  WorkerRecord,
  WorkerActivity,
} from "./work";
import { harness } from "./fixture";

export function ReviewResults({
  item,
  attempts,
}: {
  item: WorkerRecord;
  attempts: BriefAttempt[];
}) {
  const reviews = attempts.filter(
    (a) => a.review?.sourceId === item.id && a.review.advice,
  );
  if (!reviews.length) return null;
  return (
    <section
      aria-label="Draft reviews"
      className="workerResult workerBrief draftReviews"
    >
      <strong>Draft reviews</strong>
      <small>
        Advisory only. Check each claim against the file and test report.
      </small>
      {reviews.map((a, i) => {
        const r = a.review!,
          advice = r.advice!;
        return (
          <details key={a.id} open={i === 0}>
            <summary>
              Review #{a.id} · {a.agent} ·{" "}
              {r.testId ? "Test #" + r.testId : "Untested"}
              {r.stale ? " · Historical" : ""}
            </summary>
            <small>
              {r.route.join(" → ")} · v{r.version} · {a.model} · Requested by{" "}
              {a.by}
            </small>
            <h3>Diagnosis</h3>
            <p>{advice.diagnosis}</p>
            <h3>Suggested change</h3>
            <p>{advice.recommendation}</p>
            <h3>How to verify</h3>
            <p>{advice.verification}</p>
          </details>
        );
      })}
    </section>
  );
}

export function ReviewRequest({
  item,
  data,
  busy,
  preview,
  initial,
}: {
  initial?: BriefInput;
  item: WorkerRecord;
  data: WorkerActivity;
  busy: boolean;
  preview: (id: string, question: string) => void;
}) {
  const [selected, select] = useState(initial?.agentId ?? "");
  const [question, edit] = useState(initial?.criterion ?? "");
  const choices = data.workers.filter(
    (a) => a.id !== item.agentId && !a.reviewReason,
  );
  const reviewer = choices.find((a) => a.id === selected) ?? choices[0];
  const test = item.tests?.[0];
  const used = data.attempts.filter(
    (a) => a.review?.sourceId === item.id,
  ).length;
  if (!data.testing.canTest) return null;
  return (
    <section
      className="workerSource stack"
      aria-label="Independent draft review"
    >
      <strong>Independent draft review</strong>
      {used >= 3 ? (
        <small>All three review attempts used for this draft.</small>
      ) : !reviewer ? (
        <small>
          Grant Draft review to another level 2 agent with the Review skill and
          access to this task.
        </small>
      ) : test &&
        (data.testing.reason ||
          test.image !== data.testing.image ||
          test.harness !== harness ||
          !["Passed", "Failed", "Invalid output"].includes(test.status)) ? (
        <small>
          Run a fresh fixture test to get a current report before review.
        </small>
      ) : (
        <>
          <small>
            Attempt {used + 1} of 3 ·{" "}
            {test ? "Test #" + test.id + " · " + test.status : "Untested file"}.
            Only a person can request a correction or test.
          </small>
          <label>
            Draft reviewer
            <select
              value={reviewer.id}
              onChange={(e) => select(e.target.value)}
            >
              {choices.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · v{a.version}
                </option>
              ))}
            </select>
          </label>
          <label>
            Review question (optional)
            <input
              maxLength={400}
              placeholder="Which expression could cause this failure?"
              value={question}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <button
            className="outline"
            disabled={busy}
            onClick={() => preview(reviewer.id, question)}
          >
            Preview draft review
          </button>
        </>
      )}
    </section>
  );
}
