import { elapsed } from "./activity";
import type { WaitTotals } from "../server/waits";

const labels = {
  paused: "Paused or suspended",
  scheduled: "Scheduled",
  blocked: "Prerequisites",
  confirmation: "Preview to confirmation",
  capacity: "Capacity (estimate)",
  unknown: "Unknown",
};
export function WaitBreakdown({
  waits,
  group = false,
}: {
  waits: WaitTotals;
  group?: boolean;
}) {
  if (!waits?.count) return null;
  const values = { ...waits.times, unknown: waits.unknown };
  const coverage =
    waits.coverage === null
      ? "No elapsed wait"
      : Math.floor(waits.coverage * 100) + "% observed";
  return (
    <section className="activityWaits" aria-label="Queue time breakdown">
      <strong>Queue time · {elapsed(waits.total)}</strong>
      <p>
        {coverage}
        {group &&
          " · " +
            waits.count +
            " finished " +
            (waits.count === 1 ? "job" : "jobs")}
      </p>
      <dl>
        {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
          <div key={key}>
            <dt>{labels[key]}</dt>
            <dd>{elapsed(values[key])}</dd>
            <div aria-hidden="true" className="waitTrack">
              <span
                className={key}
                style={{
                  width:
                    (waits.total ? (values[key] / waits.total) * 100 : 0) + "%",
                }}
              />
            </div>
          </div>
        ))}
      </dl>
      <p>
        Capacity runs from a rejected confirmation to observed availability.
        Unknown includes gaps and unmatched previews.
      </p>
      {group && (
        <p>
          Jobs cancelled before starting count up to cancellation. Concurrent
          jobs each contribute their own time.
        </p>
      )}
    </section>
  );
}
