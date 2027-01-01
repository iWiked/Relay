import { useState, useRef } from "react";
import { RefreshCw, SlidersHorizontal } from "lucide-react";
import { Modal } from "./ui";
import { JobInspector } from "./activity-detail";
import { MetricsPanel, Timeline } from "./activity-timeline";
import {
  resources,
  stamp,
  useActivity,
  capacityText,
  type ActivityPage,
  type Links,
  type Target,
} from "./activity";
import { modelKinds, terminalStates, verdicts } from "./activity-options";

export type Scope = { runId?: number; taskId?: number };
type Props = Target &
  Required<Links> & { initial: Scope; project: string; close: () => void };
type Filters = {
  days: string;
  resource: string;
  worker: string;
  kind: string;
  state: string;
  verdict: string;
  runId: string;
  taskId: string;
};
const defaults: Filters = {
  days: "1",
  resource: "",
  worker: "",
  kind: "",
  state: "",
  verdict: "",
  runId: "",
  taskId: "",
};
const windows: Record<string, string> = {
  "1": "Last 24 hours",
  "7": "Last 7 days",
  "30": "Last 30 days",
};
function activityInterval(d: ActivityPage) {
  return d.active.items.length ? 5000 : 30000;
}
function scope(f: Filters) {
  return [
    windows[f.days],
    f.runId && "Plan #" + f.runId,
    f.taskId && "Task #" + f.taskId,
    f.worker && "Worker " + f.worker,
    f.resource && resources[f.resource as keyof typeof resources],
    f.kind,
    f.state && "Job " + f.state,
    f.verdict && "VM verdict " + f.verdict,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Controls({
  value,
  apply,
}: {
  value: Filters;
  apply: (next: Filters) => void;
}) {
  const [draft, edit] = useState(value);
  function field(key: keyof Filters) {
    return {
      value: draft[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        edit({ ...draft, [key]: e.target.value }),
    };
  }
  return (
    <details className="activityFilters">
      <summary>
        <SlidersHorizontal /> Filters
      </summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        <label>
          Worker label
          <input
            placeholder="Exact saved label"
            maxLength={200}
            {...field("worker")}
          />
        </label>
        <label>
          Resource
          <select {...field("resource")}>
            <option value="">All resources</option>
            {Object.entries(resources).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ["kind", "Job kind", [...modelKinds, "Fixture test"]],
            ["state", "Final state", terminalStates],
            ["verdict", "VM verdict", verdicts],
          ] as const
        ).map(([key, title, items]) => (
          <label key={key}>
            {title}
            <select {...field(key)}>
              <option value="">All</option>
              {items.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
        ))}
        <label>
          Plan ID
          <input
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            placeholder="Any plan"
            {...field("runId")}
          />
        </label>
        <label>
          Task ID
          <input
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            placeholder="Any task"
            {...field("taskId")}
          />
        </label>
        <div className="agentRow">
          <button className="primary" type="submit">
            Apply filters
          </button>
          <button
            type="button"
            className="text"
            onClick={() => {
              edit(defaults);
              apply(defaults);
            }}
          >
            Reset
          </button>
        </div>
      </form>
    </details>
  );
}

export function Activity({
  path,
  space,
  project,
  initial,
  queue,
  plan,
  close,
}: Props) {
  const [filters, update] = useState({
    ...defaults,
    runId: String(initial.runId ?? ""),
    taskId: String(initial.taskId ?? ""),
  });
  const [cursor, page] = useState("");
  const [job, inspect] = useState<number>();
  const top = useRef<HTMLHeadingElement>(null);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters))
    if (value && key !== "runId" && key !== "days") params.set(key, value);
  if (cursor) params.set("cursor", cursor);
  else params.set("days", filters.days);
  const endpoint =
    path +
    "/activity" +
    (filters.runId ? "/runs/" + filters.runId : "") +
    "?" +
    params;
  const { data, error, refresh } = useActivity<ActivityPage>(
    { path: endpoint, space },
    cursor ? undefined : activityInterval,
    !!job,
  );
  function change(next: Filters, token = "") {
    update(next);
    page(token);
    top.current?.focus();
    top.current?.scrollIntoView({ block: "nearest" });
  }
  function latest() {
    if (cursor) change(filters);
    else refresh();
  }
  const counts = data?.active.counts;
  return (
    <>
      <Modal wide title="Activity" close={close}>
        <div className="activityPanel">
          <div className="agentRow">
            <h2 tabIndex={-1} ref={top}>
              {project}
            </h2>
            <select
              aria-label="Activity window"
              value={filters.days}
              onChange={(e) => {
                update({ ...filters, days: e.target.value });
                page("");
              }}
            >
              {Object.entries(windows).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button className="outline" onClick={latest}>
              <RefreshCw />
              Refresh
            </button>
          </div>
          <Controls
            key={JSON.stringify(filters)}
            value={filters}
            apply={change}
          />
          <div>
            <strong>{scope(filters)}</strong>
            {data && (
              <p>
                {stamp(data.from)} – {stamp(data.to)}
              </p>
            )}
            {cursor && (
              <button className="text" onClick={latest}>
                Latest jobs · updates paused
              </button>
            )}
          </div>
          {error ? (
            <div>
              <p role="alert">{error}</p>
              <button className="outline" onClick={refresh}>
                Retry
              </button>
            </div>
          ) : !data || !counts ? (
            <p role="status">Loading activity…</p>
          ) : (
            <>
              <div className="activityNow">
                <strong>
                  {cursor ? "At page load" : "Now"} · {counts.Queued} queued ·{" "}
                  {counts.Running} running · {counts.Stopping} stopping
                </strong>
                <p>{capacityText(data.active)} · Server capacity</p>
                {(filters.state || filters.verdict) && (
                  <p>State and verdict filters apply only to finished jobs.</p>
                )}
              </div>
              <MetricsPanel data={data} />
              {!data.metrics.count &&
                !data.active.items.length &&
                !data.lanes?.model.length &&
                !data.lanes?.vm.length && (
                  <div>
                    <h2>No queued activity</h2>
                    <button className="text" onClick={() => queue()}>
                      Open queue
                    </button>
                  </div>
                )}
              <Timeline
                data={data}
                inspect={inspect}
                filter={(run) => change({ ...filters, runId: String(run) })}
              />
              {data.nextCursor && (
                <button
                  className="outline"
                  onClick={() => change(filters, data.nextCursor!)}
                >
                  Older jobs
                </button>
              )}
            </>
          )}
        </div>
      </Modal>
      {job && (
        <JobInspector
          id={job}
          space={space}
          path={path}
          close={() => inspect(undefined)}
          plan={plan}
          queue={queue}
        />
      )}
    </>
  );
}
