import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Copy,
  GitBranch,
  Layers,
  Network,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Workflow,
} from "lucide-react";
import {
  autonomy,
  effective,
  lineage,
  phases,
  type AgentPanel,
  type Agent,
  type Run,
} from "./agents";
import { AgentMap } from "./agent-map";
import { AgentEditor, type AgentDialog } from "./agent-editor";
import { message, request, type Management } from "./session";
import type { Project, Task, Workspace } from "./model";
import type { Change } from "./editor";
import "./agents.css";

type Props = {
  refreshWorkspace: () => Promise<void>;
  space: number;
  org: Management;
  data: Workspace;
  project: Project;
  taskId?: number;
  change: Change;
  busy: boolean;
  error: string;
  clear: () => void;
  open: (t: Task) => void;
};
function Review({
  run,
  open,
  tasks,
  decide,
  busy,
  canApprove,
  trace,
}: {
  run: Run;
  open: Props["open"];
  tasks: Task[];
  decide: (approve: boolean) => void;
  busy: boolean;
  canApprove: boolean;
  trace: () => void;
}) {
  const task = tasks.find((t) => t.id === run.taskId);
  const key = (id: number) => tasks.find((t) => t.id === id);
  return (
    <section className="agentBox proposal">
      <div className="agentRow">
        <span className={"runState " + run.state}>{run.state}</span>
        <small>
          Run #{run.id} · {run.trigger} ·{" "}
          {new Date(run.created).toLocaleString()}
        </small>
        <button className="outline" onClick={trace}>
          <Network />
          Trace run
        </button>
      </div>
      <h2>
        <button disabled={!task} onClick={() => task && open(task)}>
          {run.source} · {run.title}
        </button>
      </h2>
      <div className="agentPath">
        <GitBranch />
        {run.route.join(" → ")} · v{run.version} · {run.by}
      </div>
      {run.summary.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {run.steps.length > 0 && (
        <>
          <div className="planGrid">
            {phases.map((phase) => {
              const items = run.steps
                .map((s, i) => ({ ...s, i }))
                .filter((s) => s.phase === phase);
              return (
                !!items.length && (
                  <div key={phase} className="planPhase">
                    <h3>
                      {phase}{" "}
                      <small>{items.length > 1 ? "· parallel" : ""}</small>
                    </h3>
                    {items.map((s) => {
                      const child = key(run.decision?.created[s.i] ?? 0);
                      return (
                        <div className="planStep" key={s.i}>
                          <span>{s.i + 1}</span>
                          <div>
                            <strong>{s.title}</strong>
                            <small>
                              {s.needs.length
                                ? "After " +
                                  s.needs.map((n) => n + 1).join(", ")
                                : "Ready to start"}
                            </small>
                            <details>
                              <summary>Details</summary>
                              <p>{s.description}</p>
                            </details>
                            {child && (
                              <button
                                className="text"
                                onClick={() => open(child)}
                              >
                                Open {child.key}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              );
            })}
          </div>
        </>
      )}
      <details className="runLog">
        <summary>Event history</summary>
        <ol>
          {run.events.map((e) => (
            <li key={e}>
              <code>{e}</code>
            </li>
          ))}
          {run.decision && (
            <li>
              <code>plan.{run.state.toLowerCase()}</code> · {run.decision.by} ·{" "}
              {new Date(run.decision.at).toLocaleString()}
            </li>
          )}
        </ol>
      </details>
      {run.state === "Pending" &&
        (canApprove ? (
          <div className="agentRow">
            <button
              className="primary"
              disabled={busy || !task || run.stale}
              onClick={() => decide(true)}
            >
              <ShieldCheck /> Approve {run.steps.length}{" "}
              {run.steps.length === 1 ? "subtask" : "subtasks"}
            </button>
            <button
              className="outline"
              disabled={busy}
              onClick={() => decide(false)}
            >
              Reject
            </button>
            <small>
              {run.stale
                ? "Out of date. Reject this plan and request a new one for the current task."
                : task
                  ? "Approval adds the steps to Backlog."
                  : "Parent unavailable. Reject this proposal or restore the task."}
            </small>
          </div>
        ) : (
          <small>Approval requires both Run agents and Create tasks.</small>
        ))}
      {run.state === "Approved" && (
        <p role="status">
          {run.decision?.created.length} subtasks added to Backlog.
        </p>
      )}
    </section>
  );
}

export function Agents({
  refreshWorkspace,
  space,
  org,
  data,
  project,
  taskId,
  change,
  busy,
  error,
  clear,
  open,
}: Props) {
  const path = "projects/" + project.id + "/agents";
  const access = data.permissions[project.id] ?? [];
  const manage = access.includes("manageAgents"),
    canRun = access.includes("runAgents");
  const [loaded, setLoaded] = useState<{
    panel: AgentPanel;
    workspace: Workspace;
  }>();
  const panel = loaded?.panel;
  const [problem, setProblem] = useState("");
  const [reload, refresh] = useState(0);
  const [agentId, pick] = useState("planner");
  const [selected, choose] = useState(taskId ?? 0);
  const [runId, select] = useState<number>();
  // Undefined opens the library. Zero displays the current hierarchy.
  const [graphId, graph] = useState<number>();
  const header = useRef<HTMLDivElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const reviewOnReturn = useRef(false);
  useEffect(() => {
    if (graphId === undefined && reviewOnReturn.current) {
      reviewOnReturn.current = false;
      history.current?.scrollIntoView({ block: "start" });
    } else header.current?.scrollIntoView({ block: "nearest" });
  }, [graphId]);
  const [dialog, show] = useState<AgentDialog>();
  useEffect(() => {
    if (!manage && !canRun) return;
    let active = true;
    setProblem("");
    request<AgentPanel>(path, undefined, space)
      .then((d) => {
        if (active) setLoaded({ panel: d, workspace: data });
      })
      .catch((e) => {
        if (active) {
          setLoaded(undefined);
          setProblem(message(e));
        }
      });
    return () => {
      active = false;
    };
  }, [path, space, reload, data, manage, canRun]);
  if (!manage && !canRun)
    return (
      <div className="empty">
        Your role has no agent permissions for this project.
      </div>
    );
  if (!panel)
    return (
      <div className="empty">
        {problem ? (
          <>
            <p role="alert">{problem}</p>
            <button className="outline" onClick={() => refresh((n) => n + 1)}>
              Retry
            </button>
          </>
        ) : (
          "Loading agents…"
        )}
      </div>
    );
  const agents = panel.agents;
  const agent = agents.find((a) => a.id === agentId) ?? agents[0];
  const chain = lineage(agent, agents);
  const cap = effective(agent, panel);
  const tasks = data.tasks.filter((t) => t.projectId === project.id);
  const options = tasks.filter(
    (t) =>
      t.stage !== "Done" &&
      chain.every(
        (a) =>
          !a.team ||
          org.teams.some((team) => team.id === a.team && team.name === t.team),
      ),
  );
  const task = options.find((t) => t.id === selected);
  const runs = panel.runs;
  const run = runs.find((r) => r.id === runId) ?? runs[0];
  const displayedRun = runs.find((r) => r.id === graphId);
  const pending = runs.filter((r) => r.state === "Pending").length;
  // A workspace refresh can render before the effect starts the library request.
  // Keep writes locked until this exact snapshot has matching agent data.
  const locked = busy || loaded.workspace !== data;
  function edit(d?: AgentDialog) {
    clear();
    show(d);
  }
  async function save(input: object) {
    const result = await change(path, input);
    if (!result) return;
    if (typeof result === "object" && "id" in result) {
      if (typeof result.id === "number") select(result.id);
      if (typeof result.id === "string" && dialog?.kind === "agent")
        pick(result.id);
    }
    show(undefined);
  }
  function selectAgent(a: Agent) {
    pick(a.id);
    clear();
  }
  return (
    <div className="agentPage">
      <div ref={header} className="agentRow agentHeader">
        <h2>
          {graphId === undefined ? "Agent library" : "Communication graph"}
        </h2>
        <span className="agentLocal">Local rules · No API costs</span>
        <button
          className="icon"
          aria-label="Refresh agents"
          title="Refresh agents"
          disabled={locked}
          onClick={() => {
            clear();
            void refreshWorkspace();
          }}
        >
          <RefreshCw />
        </button>
        <button
          className="outline"
          onClick={() => {
            clear();
            graph(graphId === undefined ? 0 : undefined);
          }}
        >
          {graphId === undefined ? (
            <>
              <Network />
              Graph
            </>
          ) : (
            <>
              <Layers />
              Agent library
            </>
          )}
        </button>
        {manage && graphId === undefined && (
          <>
            <button
              className="outline"
              disabled={locked}
              onClick={() => edit({ kind: "skill" })}
            >
              <Layers />
              New skill
            </button>
            <button
              className="primary"
              disabled={locked}
              onClick={() => edit({ kind: "agent" })}
            >
              <Plus />
              New agent
            </button>
          </>
        )}
      </div>
      {graphId !== undefined ? (
        <AgentMap
          key={displayedRun?.id ?? 0}
          panel={panel}
          agentId={agent.id}
          run={displayedRun}
          tasks={tasks}
          open={open}
          showRun={graph}
          library={(id) => {
            if (id) pick(id);
            if (displayedRun) {
              select(displayedRun.id);
              reviewOnReturn.current = true;
            }
            graph(undefined);
          }}
        />
      ) : (
        <div className="agentLayout">
          <div className="agentSide">
            <section className="agentBox agentList">
              {agents.map((a) => (
                <button
                  key={a.id}
                  aria-pressed={a.id === agent.id}
                  onClick={() => selectAgent(a)}
                >
                  {a.supervisor ? <Workflow /> : <Bot />}
                  <span>
                    <strong>{a.name}</strong>
                    <small>
                      {autonomy[effective(a, panel)]} · v{a.version}
                    </small>
                  </span>
                </button>
              ))}
            </section>
            <section className="agentBox agentPolicy">
              <h3>
                <ShieldCheck />
                Autonomy limits
              </h3>
              {(["workspace", "project"] as const).map((scope) => (
                <button
                  key={scope}
                  aria-label={
                    (scope === "workspace" ? "Workspace" : "Project") +
                    " policy"
                  }
                  disabled={
                    locked ||
                    !manage ||
                    (scope === "workspace" && org.me.role !== "Owner")
                  }
                  onClick={() => edit({ kind: "policy", scope })}
                >
                  <span>{scope}</span>
                  <b>{autonomy[panel[scope].limit]}</b>
                  <Settings2 />
                </button>
              ))}
              <small>The lowest limit in the supervisor chain applies.</small>
            </section>
          </div>
          <div className="agentMain">
            <section className="agentBox agentLaunch">
              <div className="agentRow">
                <span className="agentGlyph">
                  <Bot />
                </span>
                <h2>{agent.name}</h2>
                {manage && (
                  <>
                    <button
                      className="outline"
                      disabled={locked}
                      onClick={() => edit({ kind: "agent", agent })}
                    >
                      <Settings2 />
                      Edit agent
                    </button>
                    <button
                      className="icon"
                      title="Duplicate agent"
                      aria-label="Duplicate agent"
                      disabled={locked}
                      onClick={() => edit({ kind: "agent", agent, copy: true })}
                    >
                      <Copy />
                    </button>
                  </>
                )}
              </div>
              <div className="agentPath">
                <GitBranch />
                {[panel.workspace.supervisor, ...chain.map((a) => a.name)]
                  .filter(Boolean)
                  .join(" → ")}
              </div>
              <div className="agentRow">
                {agent.skills.map((id) => (
                  <span className="agentBadge" key={id}>
                    {panel.skills.find((s) => s.id === id)?.name}
                  </span>
                ))}
              </div>
              <p>
                {autonomy[cap]} · Manual{agent.onCreate ? " · New tasks" : ""}
                {agent.everyHours
                  ? " · Every " + agent.everyHours + "h"
                  : ""} ·{" "}
                {agent.onCreate || agent.everyHours
                  ? "Up to " + agent.dailyLimit + " automatic runs per day"
                  : "Automatic triggers off"}
              </p>
              {panel.triggerErrors[agent.id] && (
                <div role="alert">
                  Last automatic run · {panel.triggerErrors[agent.id]}
                </div>
              )}
              {canRun && (
                <>
                  <div className="agentRow agentPicker">
                    <select
                      aria-label="Choose task for agent"
                      disabled={locked || !cap}
                      value={task?.id ?? ""}
                      onChange={(e) => {
                        choose(Number(e.target.value));
                        clear();
                      }}
                    >
                      <option value="">
                        {options.length
                          ? "Select an unfinished task"
                          : "No eligible tasks"}
                      </option>
                      {options.map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.key} · {t.title}
                        </option>
                      ))}
                    </select>
                    <button
                      className="primary"
                      disabled={locked || !task || !cap}
                      onClick={() =>
                        task &&
                        save({
                          op: "run",
                          agentId: agent.id,
                          version: agent.version,
                          taskId: task.id,
                          revision: task.revision,
                        })
                      }
                    >
                      {cap === 2 ? <Sparkles /> : <Play />}
                      {cap === 2
                        ? "Propose plan"
                        : cap === 1
                          ? "Get suggestions"
                          : "Disabled"}
                    </button>
                  </div>
                  <small>
                    {cap === 2
                      ? "Tasks only change after approval. Use - [ ] lines in a task description for parallel implementation steps."
                      : cap === 1
                        ? "Read-only suggestions. No tasks will be created."
                        : "Check this agent and its supervisor limits to enable runs."}
                  </small>
                </>
              )}
            </section>
            <div className="agentRow historyPicker" ref={history}>
              <h2>Run history</h2>
              <small>{pending} pending</small>
              {!!runs.length && (
                <select
                  aria-label="Select run"
                  value={run?.id}
                  onChange={(e) => {
                    clear();
                    select(Number(e.target.value));
                  }}
                >
                  {runs.map((r) => (
                    <option value={r.id} key={r.id}>
                      #{r.id} · {r.source} · {r.agent} · {r.state}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {run ? (
              <Review
                key={run.id}
                trace={() => {
                  clear();
                  graph(run.id);
                }}
                run={run}
                tasks={tasks}
                open={open}
                decide={(approve) =>
                  save({ op: "decide", runId: run.id, approve })
                }
                busy={locked}
                canApprove={canRun && access.includes("createTasks")}
              />
            ) : (
              <div className="agentBox agentEmpty">
                <GitBranch />
                <strong>No runs yet</strong>
                <p>Choose an agent and a task to see a proposal here.</p>
              </div>
            )}
          </div>
        </div>
      )}
      {dialog && (
        <AgentEditor
          {...{ dialog, panel, org, error, save }}
          busy={locked}
          close={() => edit()}
        />
      )}
    </div>
  );
}
