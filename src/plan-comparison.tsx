import { useState } from "react";
import type { Run, AgentPanel, Step } from "./agents";
import { message, request } from "./session";

function detail(run: Run, i: number) {
  const step = run.steps[i];
  const prerequisites = step.needs.map((n) => run.steps[n].title);
  return [
    step.title,
    step.description,
    prerequisites.length
      ? "After " + prerequisites.join(", ")
      : "Ready to start",
    run.decision?.skipped?.includes(i) ? "Skipped at approval" : "",
  ]
    .filter(Boolean)
    .join("\n");
}
function identity(run: Run, step: Step, i: number) {
  return (
    step.target?.id ?? (run.decision?.targets ?? run.decision?.created)?.[i]
  );
}
function changes(old: Run, run: Run) {
  const unmatched = new Set(old.steps.map((_, i) => i));
  const result = run.steps.map((step, i) => {
    const id = identity(run, step, i);
    const prior =
      (id &&
        [...unmatched].find((n) => identity(old, old.steps[n], n) === id)) ??
      [...unmatched].find((n) => old.steps[n].title === step.title);
    if (prior !== undefined) unmatched.delete(prior);
    const before = prior !== undefined ? detail(old, prior) : "";
    const after = detail(run, i);
    return { title: step.title, before, after };
  });
  for (const n of unmatched)
    result.push({
      title: old.steps[n].title,
      before: detail(old, n),
      after: "",
    });
  const scope = (r: Run) =>
    r.assumptions?.map((a) => a.source + " · " + a.text).join("\n") ?? "";
  result.unshift({
    title: "Planning assumptions",
    before: scope(old),
    after: scope(run),
  });
  return result.filter((row) => row.before !== row.after);
}
export function PlanComparison({
  run,
  runs,
  path,
  space,
}: {
  run: Run;
  runs: Run[];
  path: string;
  space: number;
}) {
  const [other, show] = useState<Run>();
  const [error, report] = useState("");
  const [busy, wait] = useState(false);
  const matches = (r: Run) =>
    r.id < run.id &&
    r.taskId === run.taskId &&
    r.agentId === run.agentId &&
    r.steps.length > 0;
  const candidates = runs.filter(matches);
  const ids = [
    ...new Set([
      ...(run.revisedFrom ? [run.revisedFrom] : []),
      ...(run.supersedes ?? []),
      ...candidates.map((r) => r.id),
    ]),
  ];
  if (!run.steps.length || !ids.length) return null;
  async function compare(id: number) {
    show(undefined);
    report("");
    if (!id) return;
    wait(true);
    try {
      const previous =
        candidates.find((r) => r.id === id) ??
        (
          await request<AgentPanel>(path + "?runId=" + id, undefined, space)
        ).runs.find((r) => r.id === id && matches(r));
      if (!previous) throw Error("Earlier plan unavailable.");
      show(previous);
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  const diff = other ? changes(other, run) : [];
  return (
    <div className="agentFocus">
      <label>
        Compare with earlier plan
        <select
          disabled={busy}
          value={other?.id ?? ""}
          onChange={(e) => void compare(Number(e.target.value))}
        >
          <option value="">Choose version</option>
          {ids.map((id) => (
            <option key={id} value={id}>
              Plan #{id} ·{" "}
              {candidates.find((r) => r.id === id)?.state ?? "History"}
            </option>
          ))}
        </select>
      </label>
      {error && <small role="alert">{error}</small>}
      {other && (
        <>
          <strong>
            {diff.length
              ? diff.length + " differences"
              : "No content differences"}
          </strong>
          <small>
            Comparing proposals. Removing a step from a plan never deletes the
            task.
          </small>
          {diff.map(({ title, before, after }, i) => (
            <details key={i}>
              <summary>
                {!before ? "Added" : !after ? "Removed" : "Changed"} · {title}
              </summary>
              {before && (
                <>
                  <b>Plan #{other.id}</b>
                  <p className="stepOutcome">{before}</p>
                </>
              )}
              {after && (
                <>
                  <b>Plan #{run.id}</b>
                  <p className="stepOutcome">{after}</p>
                </>
              )}
            </details>
          ))}
        </>
      )}
    </div>
  );
}
