import { useState } from "react";
import {
  roles,
  eligible,
  loopBlocker,
  loopBusy,
  nextStep,
  type LoopTeam,
  type NextStep,
} from "./loop";
import type { WorkerActivity } from "./work";

const labels = {
  researcher: "Researcher",
  developer: "Developer",
  reviewer: "Reviewer",
};
export type Control =
  | { op: "startLoop"; team: LoopTeam }
  | { op: "pauseLoop" | "resumeLoop" | "endLoop" };
function initialTeam(data: WorkerActivity) {
  const team = { researcher: "", developer: "", reviewer: "" };
  for (const role of roles) {
    team[role] =
      eligible(data, role).find((w) => !Object.values(team).includes(w.id))
        ?.id ?? "";
  }
  return team;
}

function instruction(step: NextStep) {
  switch (step.kind) {
    case "Research":
      return "Start with a CSV brief. Check the request before sharing any task details.";
    case "Handoff":
      return (
        "Select the passage from accepted brief #" +
        step.source +
        " to share with the Developer."
      );
    case "Review":
      return (
        "Ask the Reviewer to diagnose test #" +
        step.test +
        " against this file."
      );
    case "Correct":
      return (
        "Check review #" +
        step.review +
        " below. Preview its recommendation with test #" +
        step.test +
        " for correction " +
        step.attempt +
        " of 3."
      );
    default:
      return step.message;
  }
}
function action(step: NextStep) {
  switch (step.kind) {
    case "Research":
      return step.retry ? "Prepare research retry" : "Prepare research";
    case "Handoff":
      return step.retry ? "Prepare handoff retry" : "Prepare handoff";
    case "Check brief":
      return "Inspect brief";
    case "Decide":
      return "Inspect result";
    case "Review":
      return "Preview reviewer request";
    case "Test":
      return "Go to fixture testing";
    case "Correct":
      return "Preview with suggestion";
    default:
      return undefined;
  }
}

export function FeedbackLoop({
  data,
  busy,
  control,
  advance,
}: {
  data: WorkerActivity;
  busy: boolean;
  control: (input: Control) => void;
  advance: (step: NextStep, team: LoopTeam) => void;
}) {
  const [team, setTeam] = useState(() => initialTeam(data));
  const { loop } = data;
  const disabled = busy || loopBusy(data);
  if (!data.loopCheckpoint || !data.source) return null;
  if (!loop) {
    if (data.history.some((h) => !h.stale && !h.decision)) return null;
    const problem = loopBlocker(data);
    const valid =
      new Set(Object.values(team)).size === 3 &&
      roles.every((role) =>
        eligible(data, role).some((w) => w.id === team[role]),
      );
    return (
      <details className="workerSource">
        <summary>Guided feedback loop</summary>
        <div className="stack loopSetup">
          <p>
            Choose three different workers for this subtask. The team shares
            this guide. You confirm each prompt, handoff and offline test.
          </p>
          {problem ? (
            <p>{problem}</p>
          ) : (
            <>
              {roles.map((role) => (
                <label key={role}>
                  {labels[role]}
                  <select
                    value={team[role]}
                    disabled={disabled}
                    onChange={(e) =>
                      setTeam({ ...team, [role]: e.target.value })
                    }
                  >
                    <option value="">Choose a worker</option>
                    {eligible(data, role).map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {!valid && (
                <small>
                  Choose distinct level 2 workers with the Ollama brief, Code
                  draft and Draft review grants respectively. The Reviewer also
                  needs the Review skill.
                </small>
              )}
              <button
                className="outline"
                disabled={disabled || !valid}
                onClick={() => control({ op: "startLoop", team })}
              >
                Start feedback loop
              </button>
            </>
          )}
        </div>
      </details>
    );
  }
  const step = nextStep(data, loop);
  const button = action(step);
  const current = data.history[0];
  const counting =
    current?.draft &&
    current.id > loop.afterResult &&
    !current.stale &&
    current.agentId === loop.team.developer &&
    step.kind !== "Stopped" &&
    step.kind !== "Finished";
  const name = (role: keyof LoopTeam) =>
    data.workers.find((w) => w.id === loop.team[role])?.name ?? "Unavailable";
  return (
    <section className="workerSource loopGuide" aria-label="Feedback loop">
      <strong>Feedback loop · {step.kind}</strong>
      <small>
        {name("researcher")} → {name("developer")} → VM → {name("reviewer")} →{" "}
        {name("developer")}
      </small>
      {counting && (
        <small>
          Draft #{current.id} ·{" "}
          {
            data.attempts.filter((a) => a.review?.sourceId === current.id)
              .length
          }
          /3 reviews on file · {current.correctionAttempts ?? 0}/3 corrections
          used
        </small>
      )}
      <p>{instruction(step)}</p>
      <div className="agentRow">
        {button && (
          <button
            className="outline"
            disabled={disabled}
            onClick={() => advance(step, loop.team)}
          >
            {button}
          </button>
        )}
        {step.kind !== "Finished" && step.kind !== "Stopped" && (
          <button
            className="text"
            disabled={disabled}
            onClick={() =>
              control({ op: loop.paused ? "resumeLoop" : "pauseLoop" })
            }
          >
            {loop.paused ? "Resume guide" : "Pause guide"}
          </button>
        )}
        <button
          className="text"
          disabled={disabled}
          onClick={() => control({ op: "endLoop" })}
        >
          End guide
        </button>
      </div>
      <small>
        Manual actions stay available. Ending guidance keeps all worker history.
      </small>
    </section>
  );
}
