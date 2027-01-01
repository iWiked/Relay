import { WaitBreakdown } from "./activity-waits";
import { explanation } from "./activity-diagnostics";
import {
  elapsed,
  resources,
  stamp,
  type ActivityPage,
  type Row,
} from "./activity";
type Metrics = ActivityPage["metrics"];
const lanes = Object.keys(resources) as Row["resource"][];
function rate(r: Metrics["completion"]) {
  return r.denominator ? r.numerator + " of " + r.denominator : "No samples";
}
function sample(d: Metrics["resources"]["vm"]["beforeStart"]) {
  return (
    (d.count
      ? "p50 " +
        elapsed(d.p50Ms) +
        (d.p95Ms !== null ? " · p95 " + elapsed(d.p95Ms) : "") +
        " · " +
        d.count +
        " sampled"
      : "No samples") +
    " · " +
    d.excluded +
    " excluded"
  );
}
export function MetricsPanel({ data }: { data: ActivityPage }) {
  const { metrics: m, overlapMs } = data;
  return (
    <section aria-label="Activity totals">
      <div className="activityStats">
        <div>
          Completed<strong>{rate(m.completion)}</strong>
        </div>
        <div>
          Execution failures<strong>{rate(m.failures)}</strong>
        </div>
        <div>
          VM reports passed<strong>{rate(m.vmReports.passed)}</strong>
        </div>
      </div>
      <details>
        <summary>
          Timings and outcomes · {m.count} finished · {m.linkedRetries} linked
          retries
        </summary>
        <p>
          {Object.entries(m.states)
            .map(([label, n]) => label + " " + n)
            .join(" · ")}
        </p>
        <p>
          VM reports · {m.vmReports.invalidOutput} invalid output ·{" "}
          {m.vmReports.excluded} excluded from pass rate
        </p>
        <WaitBreakdown waits={data.waits} group />
        {lanes.map((lane) => {
          const group = m.resources[lane];
          return (
            group.count > 0 && (
              <div className="activityEvent" key={lane}>
                <strong>
                  {resources[lane]} · {group.count} jobs
                </strong>
                <p>Before start · {sample(group.beforeStart)}</p>
                <p>End to end · {sample(group.endToEnd)}</p>
                {Object.entries(group.execution).map(
                  ([state, d]) =>
                    (state === "Completed" || d.count + d.excluded > 0) && (
                      <p key={state}>
                        {state} execution · {sample(d)}
                      </p>
                    ),
                )}
              </div>
            )
          );
        })}
        <p>
          Before start includes pauses, approvals and scheduling. Each retry has
          its own clock. The 95th percentile needs at least 20 samples.
        </p>
      </details>
      {data.incomplete > 0 && (
        <p>
          {data.incomplete} jobs missing a final timestamp and excluded from
          totals.
        </p>
      )}
      {overlapMs !== null && (
        <p>
          Completed overlap · {elapsed(overlapMs)} across both resources,
          including setup.
        </p>
      )}
    </section>
  );
}

function label(row: Row, now: number) {
  const ms = row.active && row.valid ? now - row.created : row.endToEndMs;
  return (
    <>
      <span>
        <strong>
          #{row.id} · {row.kind}
        </strong>
        <small>
          {resources[row.resource]} · {row.agent} · Plan #{row.runId} · Step{" "}
          {row.step + 1}
        </small>
        {row.retryOf && <small>Retry of #{row.retryOf}</small>}
        {row.inCohort === false && <small>Ends outside window</small>}
      </span>
      <span>
        <b className="activityState" data-state={row.status ?? row.state}>
          {row.status ?? row.state}
        </b>
        {row.verdict && <small>VM verdict · {row.verdict}</small>}
        <small>
          {elapsed(ms)} {row.active ? "elapsed" : "total"}
        </small>
        {row.reason && <small>{row.reason}</small>}
        {row.state === "Failed" && <small>{explanation(row)?.[0]}</small>}
      </span>
    </>
  );
}
function span(row: Row, now: number) {
  if (
    !row.valid ||
    row.state === "Interrupted" ||
    (!row.active && row.endToEndMs === null)
  )
    return null;
  const end = row.ended ?? now;
  const split = row.started ?? end;
  return row.created <= split && split <= end
    ? { start: row.created, split, end }
    : null;
}
export function Timeline({
  data,
  inspect,
  filter,
}: {
  data: ActivityPage;
  inspect: (id: number) => void;
  filter: (run: number) => void;
}) {
  const history = data.lanes
    ? Object.values(data.lanes)
        .flat()
        .sort((a, b) => b.ended! - a.ended! || b.id - a.id)
    : (data.jobs ?? []);
  const rows = [...data.active.items, ...history];
  if (!rows.length) return null;
  const spans = rows.map((r) => span(r, data.now)).filter((s) => s !== null);
  const left = Math.max(
    data.from,
    Math.min(data.to, ...spans.map((s) => s.start)),
  );
  const right = Math.max(
    left + 1,
    Math.min(data.to, Math.max(...spans.map((s) => s.end))),
  );
  const pos = (ms: number) =>
    100 * Math.min(1, Math.max(0, (ms - left) / (right - left)));
  function bar(r: Row) {
    const s = span(r, data.now);
    if (!s || s.end < data.from || s.start >= data.to)
      return <span>{s ? "Outside window" : "Timing unavailable"}</span>;
    return (
      <span className="activityTrack" aria-hidden="true">
        <i
          style={{
            left: pos(s.start) + "%",
            width: pos(s.split) - pos(s.start) + "%",
          }}
        />
        {r.started !== null && (
          <i
            className="activityExecution"
            style={{
              left: pos(s.split) + "%",
              width: pos(s.end) - pos(s.split) + "%",
            }}
          />
        )}
      </span>
    );
  }
  return (
    <>
      {data.lanes && (
        <section className="activityChart" aria-label="Plan timeline">
          <h2>Plan timeline</h2>
          <div className="agentRow">
            <span className="activityKey">Before execution</span>
            <span className="activityKey solid">Execution</span>
            <small>Visible jobs · clipped to window</small>
          </div>
          <div className="activityAxis">
            <small>{stamp(left)}</small>
            <small>{stamp(right)}</small>
          </div>
          {lanes.map((lane) => {
            const group = rows
              .filter((r) => r.resource === lane)
              .sort((a, b) => a.created - b.created || a.id - b.id);
            return (
              group.length > 0 && (
                <div key={lane}>
                  <strong>{resources[lane]}</strong>
                  {group.map((r) => (
                    <button key={r.id} onClick={() => inspect(r.id)}>
                      <span>
                        #{r.id} · {r.status ?? r.state}
                        {r.verdict && " · " + r.verdict}
                      </span>
                      {bar(r)}
                    </button>
                  ))}
                </div>
              )
            );
          })}
        </section>
      )}
      <section aria-label="Job list">
        <h2>Jobs · active first, then latest finishes</h2>
        {rows.map((row) => (
          <div key={row.id} className="activityJob">
            <button onClick={() => inspect(row.id)}>
              {label(row, data.now)}
            </button>
            {!data.lanes && (
              <button className="text" onClick={() => filter(row.runId)}>
                Timeline #{row.runId}
              </button>
            )}
          </div>
        ))}
      </section>
    </>
  );
}
