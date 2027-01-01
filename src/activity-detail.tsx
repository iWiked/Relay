import { WaitBreakdown } from "./activity-waits";
import { Diagnosis, Recovery } from "./activity-diagnostics";
import { useState } from "react";
import { AttemptHistory, BriefResult } from "./agent-brief";
import { ReviewResults } from "./agent-code-review";
import { DraftResult } from "./agent-draft";
import { Modal } from "./ui";
import type { WorkerActivity } from "./work";
import {
  useActivity,
  capacityText,
  elapsed,
  stamp,
  resources,
  type Row,
  type Target,
  type Detail,
  type Links,
} from "./activity";
import "./activity.css";

function Evidence({ path, space, job }: { job: Row } & Target) {
  const { data, error, refresh } = useActivity<
    Pick<WorkerActivity, "history" | "attempts"> &
      Pick<Row, "taskId" | "runId"> & {
        reference: NonNullable<Row["evidence"]>;
      }
  >({
    space,
    path: path + "/evidence/" + job.id,
  });
  if (!data)
    return error ? (
      <>
        <p role="alert">Evidence unavailable</p>
        <button className="outline" onClick={refresh}>
          Retry
        </button>
      </>
    ) : (
      <p role="status">Loading evidence…</p>
    );
  const ref = data.reference;
  if (
    ref.id !== job.evidence?.id ||
    ref.type !== job.evidence.type ||
    data.runId !== job.runId ||
    data.taskId !== job.taskId ||
    (job.evidence.resultId !== null && job.evidence.resultId !== ref.resultId)
  )
    return <p role="alert">Evidence unavailable</p>;
  const result = (id: number | null) =>
    data.history.find(
      (h) =>
        h.id === id &&
        h.inputs.planId === job.runId &&
        h.inputs.task.id === job.taskId,
    );
  const attempt =
    ref.type === "attempt"
      ? data.attempts.find(
          (a) => a.id === ref.id && a.resultId === ref.resultId,
        )
      : undefined;
  const item = result(ref.resultId);
  const test =
    ref.type === "test" ? item?.tests?.find((t) => t.id === ref.id) : undefined;
  const source = attempt?.review && result(attempt.review.sourceId);
  if (
    ref.type === "test"
      ? !test || !item?.draft
      : !attempt ||
        (ref.resultId !== null &&
          (item?.draft ?? item?.brief)?.attemptId !== ref.id) ||
        (attempt.review?.advice && !source)
  )
    return <p role="alert">Evidence unavailable</p>;
  return (
    <>
      {attempt && <AttemptHistory attempts={[attempt]} />}
      {source && attempt && (
        <ReviewResults item={source} attempts={[attempt]} />
      )}
      {item?.brief && <BriefResult item={item} />}
      {item?.draft && (
        <DraftResult item={test ? { ...item, tests: [test] } : item} />
      )}
    </>
  );
}
function detailInterval(d: Detail) {
  return d.job.active ? 5000 : 30000;
}

type Props = Target &
  Pick<Links, "plan"> & {
    id: number;
    close: () => void;
    queue?: (task: number) => void;
  };
export function JobInspector({ id, space, path, queue, plan, close }: Props) {
  const [selected, select] = useState(id);
  const [cursor, page] = useState("");
  const [evidence, show] = useState(false);
  const { data, error, refresh } = useActivity<Detail>(
    {
      space,
      path:
        path +
        "/activity/jobs/" +
        selected +
        (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
    },
    cursor ? undefined : detailInterval,
    evidence,
  );
  const job = data?.job;
  function jump(id: number) {
    select(id);
    page("");
  }
  const ref = job?.evidence;
  return (
    <>
      <Modal title={"Job #" + selected} close={close}>
        <div className="activityPanel" key={selected + cursor}>
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button className="outline" onClick={refresh}>
                Retry
              </button>
            </>
          ) : !job || !data ? (
            <p role="status">Loading job…</p>
          ) : (
            <>
              <div>
                <div className="agentRow">
                  <h2>{job.kind}</h2>
                  <span className="activityState" role="status">
                    {job.status ?? job.state}
                    {job.verdict && " · VM verdict " + job.verdict}
                  </span>
                </div>
                <p>
                  {resources[job.resource]} · Plan #{job.runId} · Step{" "}
                  {job.step + 1} · Task #{job.taskId}
                </p>
                <p>
                  Worker {job.agent} · Requested by {job.by}
                </p>
              </div>
              <Diagnosis data={data} />
              <div className="activityStats">
                {(
                  [
                    ["Before start", job.beforeStartMs],
                    ["Execution", job.executionMs],
                    ["End to end", job.endToEndMs],
                  ] as const
                ).map(([label, ms]) => (
                  <div key={label}>
                    {label}
                    <strong>{elapsed(ms)}</strong>
                  </div>
                ))}
              </div>
              <WaitBreakdown waits={data.waits} />
              <div>
                <p>Queued {stamp(job.created)}</p>
                {job.started !== null && <p>Started {stamp(job.started)}</p>}
                {job.ended !== null && (
                  <p>
                    {job.state === "Interrupted"
                      ? "Interruption detected"
                      : "Ended"}{" "}
                    {stamp(job.ended)}
                  </p>
                )}
                {!job.valid && (
                  <p>Incomplete event history. Timings unavailable.</p>
                )}
              </div>
              {cursor ? (
                <p>
                  Updates paused on older snapshots. Return to the first events
                  to check current recovery.
                </p>
              ) : (
                <div className="activityNow">
                  <strong>Now</strong>
                  {job.reason && <p>{job.reason}</p>}
                  {!data.recovery && <p>{capacityText(data)}</p>}
                  <Recovery data={data} />
                </div>
              )}
              <div className="agentRow">
                {ref ? (
                  <button className="primary" onClick={() => show(true)}>
                    View {ref.type === "test" ? "report" : "attempt"} #{ref.id}
                  </button>
                ) : (
                  !job.active && <p>Evidence unavailable</p>
                )}
                {plan && (
                  <button
                    className="outline"
                    onClick={() => plan(job.runId, job.taskId)}
                  >
                    Open plan step
                  </button>
                )}
                {queue && (
                  <button className="outline" onClick={() => queue(job.taskId)}>
                    View task queue
                  </button>
                )}
                {job.retryOf && (
                  <button className="text" onClick={() => jump(job.retryOf!)}>
                    Retry of #{job.retryOf}
                  </button>
                )}
                {job.retryId && (
                  <button className="text" onClick={() => jump(job.retryId!)}>
                    Open retry #{job.retryId}
                  </button>
                )}
              </div>
              <section aria-label="Job events">
                <h2>Job events</h2>
                {data.events.map((e) => (
                  <div className="activityEvent" key={e.revision}>
                    <strong>
                      #{e.revision} · {e.state}
                    </strong>{" "}
                    · {e.by}
                    <p>{stamp(e.created)}</p>
                  </div>
                ))}
                {!data.events.length && <p>No events available.</p>}
                <div className="agentRow">
                  {cursor && (
                    <button className="outline" onClick={() => page("")}>
                      First events
                    </button>
                  )}
                  {data.nextCursor && (
                    <button
                      className="outline"
                      onClick={() => page(data.nextCursor!)}
                    >
                      Next events
                    </button>
                  )}
                </div>
              </section>
            </>
          )}
          {error && cursor && (
            <button className="outline" onClick={() => page("")}>
              First events
            </button>
          )}
        </div>
      </Modal>
      {evidence && job && ref && (
        <Modal
          title={(ref.type === "test" ? "Report #" : "Attempt #") + ref.id}
          close={() => show(false)}
        >
          <div className="activityPanel workerBody">
            <Evidence job={job} space={space} path={path} />
          </div>
        </Modal>
      )}
    </>
  );
}
