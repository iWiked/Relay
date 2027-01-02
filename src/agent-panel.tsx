import {
  RelatedTasks,
  related,
  references,
  PlanRevision,
} from "./agent-revision";
import { PlanComparison } from "./plan-comparison";
import { eligibleSteps } from "./plan-content";
import { focusFor } from "./agent-focus";
import { Activity, type Scope } from "./agent-activity";
import { Modal } from "./ui";
import { JobQueue } from "./agent-jobs";
import type { GraphJob } from "./jobs";
import type { WorkerTrace } from "./work";
import { WorkerSettings, WorkerDialog } from "./agent-work";
import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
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
  parentRunId,
  effective,
  lineage,
  phases,
  type AgentPanel,
  type Agent,
  type Run,
} from "./agents";
import { CloudReview, dollars, ModelSettings } from "./ai-settings";
import type { NoteSource } from "./memory";
import { ContextPicker, RunContext, useRunSources } from "./agent-context";
import { AgentMemory } from "./agent-memory";
import { AgentExchanges } from "./agent-reviews";
import { AgentMap } from "./agent-map";
import { AgentEditor, type AgentDialog } from "./agent-editor";
import { message, request, type Management } from "./session";
import type { Project, Task, Workspace } from "./model";
import type { Change } from "./editor";

type Props = {
  showCreated: (id: number, ids: number[]) => void;
  refreshWorkspace: () => Promise<void>;
  space: number;
  org: Management;
  data: Workspace;
  project: Project;
  taskId?: number;
  traceId?: number;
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
  showCreated,
  moveCreated,
  busy,
  canApprove,
  canEdit,
  trace,
  remember,
  reviews,
  revision,
  history,
  comparison,
  sources,
}: {
  history: (id: number) => void;
  comparison: React.ReactNode;
  revision?: React.ReactNode;
  reviews: React.ReactNode;
  sources: NoteSource[];
  run: Run;
  open: Props["open"];
  tasks: Task[];
  showCreated: Props["showCreated"];
  moveCreated: (tasks: Task[]) => void;
  decide: (
    approve: boolean,
    destination?: "Backlog" | "To Do",
    confirmed?: boolean,
    include?: number[],
  ) => void;
  busy: boolean;
  canApprove: boolean;
  canEdit: boolean;
  trace: () => void;
  remember?: () => void;
}) {
  const [confirmed, confirmScope] = useState(false);
  const [destination, setDestination] = useState<"Backlog" | "To Do">(
    "Backlog",
  );
  const created = run.decision?.created ?? [];
  const backlog = tasks.filter(
    (t) =>
      created.includes(t.id) &&
      t.stage === "Backlog" &&
      t.parentId === run.taskId,
  );
  const task = tasks.find((t) => t.id === run.taskId);
  const key = (id: number) => tasks.find((t) => t.id === id);
  const changeIds = run.steps.flatMap((s, i) =>
    s.target?.action === "Keep" ? [] : [i],
  );
  const [chosen, choose] = useState(() => new Set(changeIds));
  const included = eligibleSteps(run.steps, chosen);
  const applied = changeIds.filter((i) => included.has(i));
  const partial = applied.length !== changeIds.length;
  const updates = applied.filter(
    (i) => run.steps[i].target?.action === "Update",
  ).length;
  const additions = applied.length - updates;
  function toggleStep(index: number, checked: boolean) {
    const next = new Set(chosen);
    if (checked) next.add(index);
    else next.delete(index);
    const allowed = eligibleSteps(run.steps, next);
    choose(new Set(changeIds.filter((i) => allowed.has(i))));
  }
  const changes = [
    updates && updates + " update" + (updates === 1 ? "" : "s"),
    additions && additions + " new task" + (additions === 1 ? "" : "s"),
  ]
    .filter(Boolean)
    .join(" and ");
  const mapped = run.steps.some((s) => s.target);
  const targets = run.decision?.targets ?? run.decision?.created;
  const ordered = run.steps.some(
    (s, i) =>
      s.target ||
      s.needs.some((n) => run.steps[n].phase === s.phase) ||
      (i && phases.indexOf(s.phase) < phases.indexOf(run.steps[i - 1].phase)),
  );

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
        {remember && task?.state === "Active" && (
          <button className="outline" disabled={busy} onClick={remember}>
            <BookOpen />
            Save to memory
          </button>
        )}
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
      <small>
        {run.usage
          ? run.usage.provider +
            " · " +
            run.usage.model +
            " · " +
            (run.usage.inputTokens ?? "—") +
            " input tokens · " +
            (run.usage.outputTokens ?? "—") +
            " output tokens" +
            (run.usage.costMicros === undefined
              ? ""
              : " · " + dollars(run.usage.costMicros, 6) + " estimated")
          : "Local rules"}
      </small>
      <RunContext sources={sources} model={run.usage?.provider === "Ollama"} />
      {comparison}
      {run.revisedFrom && (
        <button className="text" onClick={() => history(run.revisedFrom!)}>
          Revised from plan #{run.revisedFrom}
        </button>
      )}
      {run.answerFrom && (
        <button className="text" onClick={() => history(run.answerFrom!)}>
          Based on answer #{run.answerFrom}
        </button>
      )}
      {run.supersededBy && (
        <button className="text" onClick={() => history(run.supersededBy!)}>
          Replaced by plan #{run.supersededBy}
        </button>
      )}
      {run.supersedes
        ?.filter((id) => id !== run.revisedFrom)
        .map((id) => (
          <button key={id} className="text" onClick={() => history(id)}>
            Replaces plan #{id}
          </button>
        ))}
      {run.state === "Superseded" && !run.supersededBy && (
        <small>
          Earlier task revision. Generate a new proposal for the current task.
        </small>
      )}
      {!!run.assumptions?.length && (
        <div className="agentFocus">
          <strong>Planning assumptions</strong>
          {run.assumptions.map((item, i) => (
            <div key={i}>
              <b>{item.source}</b> · {item.text}
              {item.replaces && <small>Replaces “{item.replaces}”</small>}
            </div>
          ))}
          {run.state === "Pending" && canApprove && (
            <>
              <label className="agentParent">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirmScope(e.target.checked)}
                  disabled={busy || run.stale}
                />
                Confirm these assumptions for this plan
              </label>
              <small>
                {run.notes?.length
                  ? "Revisit the saved-note preview to change scope."
                  : "Use Regenerate plan to correct assumptions."}{" "}
                Confirmation sets scope only and cannot establish safety.
              </small>
            </>
          )}
          {run.decision?.assumptionsConfirmed && (
            <small>Confirmed by {run.decision.by} at approval.</small>
          )}
        </div>
      )}
      {run.selfReview && (
        <div className="agentFocus">
          <strong>Reviewer · Local checks</strong>
          <span>
            {run.selfReview.coverage} · {run.selfReview.links} dependency links
          </span>
          {run.selfReview.warnings.map((w, i) => (
            <small key={i}>{w}</small>
          ))}
          <small>Check the evidence and assumptions before approval.</small>
        </div>
      )}
      {run.subtaskCount && (
        <small>
          Includes {run.subtaskCount} linked{" "}
          {run.subtaskCount === 1 ? "subtask" : "subtasks"}
        </small>
      )}
      {run.parentContext && (
        <small>
          Includes parent {run.parentContext.key} · revision{" "}
          {run.parentContext.revision}
        </small>
      )}
      {run.analysis && (
        <div className="agentFocus">
          <strong>
            {run.analysis.specialty} ·{" "}
            {run.analysis.question ? "Answer" : "Task analysis"}
          </strong>
          {run.analysis.question && <p>{run.analysis.question}</p>}
          <small>Advice only. No subtasks were created.</small>
        </div>
      )}
      {run.summary.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {run.steps.length > 0 && (
        <>
          {run.state === "Pending" && canApprove && changeIds.length > 1 && (
            <div className="agentFocus">
              <strong>
                {applied.length} of {changeIds.length} changes selected
              </strong>
              <small>
                Removing a prerequisite also removes its dependent changes.
                Skipped tasks remain untouched. Approval closes this proposal.
              </small>
              {partial && (
                <button
                  className="text"
                  disabled={busy}
                  onClick={() => choose(new Set(changeIds))}
                >
                  Select all changes
                </button>
              )}
            </div>
          )}
          <div className="planGrid">
            {(ordered ? ["Dependency order"] : phases).map((phase) => {
              const items = run.steps
                .map((s, i) => ({ ...s, i }))
                .filter((s) => ordered || s.phase === phase);
              return (
                !!items.length && (
                  <div key={phase} className="planPhase">
                    <h3>
                      {phase}{" "}
                      <small>
                        {!ordered && items.length > 1 ? "· parallel" : ""}
                      </small>
                    </h3>
                    {items.map((s) => {
                      const skipped = run.decision?.skipped?.includes(s.i);
                      const child = skipped
                        ? undefined
                        : key(targets?.[s.i] ?? s.target?.id ?? 0);
                      return (
                        <div className="planStep" key={s.i}>
                          <span>{s.i + 1}</span>
                          <div>
                            <strong>{s.title}</strong>
                            {skipped && <small>Skipped at approval</small>}
                            {run.state === "Pending" &&
                              canApprove &&
                              changeIds.length > 1 &&
                              s.target?.action !== "Keep" && (
                                <label className="agentParent">
                                  <input
                                    type="checkbox"
                                    checked={included.has(s.i)}
                                    disabled={
                                      busy ||
                                      run.stale ||
                                      s.needs.some((n) => !included.has(n))
                                    }
                                    onChange={(e) =>
                                      toggleStep(s.i, e.target.checked)
                                    }
                                  />{" "}
                                  Include step {s.i + 1}
                                </label>
                              )}
                            {mapped && !skipped && (
                              <small>
                                {s.target
                                  ? s.target.action + " · " + s.target.key
                                  : "Create new task"}
                              </small>
                            )}
                            <small>
                              {s.needs.length
                                ? "After " +
                                  s.needs.map((n) => n + 1).join(", ")
                                : "Ready to start"}
                            </small>
                            {s.target?.action === "Update" && (
                              <small>
                                {s.target.linksOnly
                                  ? "Only dependency links change."
                                  : s.target.replaceLength
                                    ? "Replaces the last approved block."
                                    : "Adds details to the existing description."}{" "}
                                Existing notes and dependency links stay in
                                place.
                              </small>
                            )}
                            {s.description.includes("\n\nDone when · ") ? (
                              <p className="stepOutcome">{s.description}</p>
                            ) : (
                              <details>
                                <summary>Details</summary>
                                <p>{s.description}</p>
                              </details>
                            )}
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
      {revision}
      {reviews}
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
      {run.state === "Pending" && canApprove && additions > 0 && (
        <label>
          New task destination
          <select
            disabled={busy}
            value={destination}
            onChange={(e) =>
              setDestination(e.target.value as "Backlog" | "To Do")
            }
          >
            <option value="Backlog">Backlog</option>
            <option value="To Do">Board · To Do</option>
          </select>
        </label>
      )}
      {run.state === "Pending" &&
        (canApprove && (!updates || canEdit) ? (
          <div className="agentRow">
            <button
              className="primary"
              disabled={
                busy ||
                !task ||
                !applied.length ||
                run.stale ||
                (!!run.assumptions?.length && !confirmed) ||
                sources.some((s) => !s.available)
              }
              onClick={() =>
                decide(
                  true,
                  destination,
                  confirmed,
                  partial ? applied : undefined,
                )
              }
            >
              <ShieldCheck /> Approve{" "}
              {partial
                ? applied.length +
                  (applied.length === 1
                    ? " selected change"
                    : " selected changes")
                : mapped
                  ? changes
                  : run.steps.length +
                    " " +
                    (run.steps.length === 1 ? "subtask" : "subtasks")}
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
                  ? mapped
                    ? "Approval updates marked subtasks in place. New tasks go to " +
                      destination +
                      "."
                    : "Approval adds the steps to " + destination + "."
                  : "Parent unavailable. Reject this proposal or restore the task."}
            </small>
          </div>
        ) : (
          <small>
            Approval requires Run agents and Create tasks
            {updates ? " plus Edit tasks" : ""}.
          </small>
        ))}
      {run.state === "Approved" && (
        <div className="agentRow">
          <span role="status">
            {!!run.decision?.skipped?.length && (
              <span>{run.decision.skipped.length} skipped · </span>
            )}
            {!!run.decision?.updated?.length && (
              <span>{run.decision.updated.length} updated · </span>
            )}
            {created.length} {created.length === 1 ? "subtask" : "subtasks"}{" "}
            added to{" "}
            {run.decision?.destination === "To Do" ? "Board" : "Backlog"}.
          </span>
          {!!created.length && (
            <button
              className="outline"
              onClick={() => showCreated(run.id, created)}
            >
              View new tasks
            </button>
          )}
          {canEdit && backlog.length > 0 && (
            <button
              className="outline"
              disabled={busy}
              onClick={() => moveCreated(backlog)}
            >
              Move to Board ({backlog.length})
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function Agents({
  showCreated,
  refreshWorkspace,
  space,
  org,
  data,
  project,
  taskId,
  traceId,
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
    linkedId?: number;
  }>();
  const panel = loaded?.panel;
  const [problem, setProblem] = useState("");
  const [reload, refresh] = useState(0);
  const [agentId, pick] = useState("planner");
  const [selected, choose] = useState(taskId ?? 0);
  const [runId, select] = useState<number | undefined>(traceId);
  const [linkedId, link] = useState<number | undefined>(traceId);
  // Undefined opens the library. Zero displays the current hierarchy.
  const [graphId, graph] = useState<number | undefined>(traceId);
  const header = useRef<HTMLDivElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const reviewOnReturn = useRef(false);
  useEffect(() => {
    if (graphId === undefined && reviewOnReturn.current) {
      reviewOnReturn.current = false;
      history.current?.focus();
      history.current?.scrollIntoView({ block: "start" });
    } else header.current?.scrollIntoView({ block: "nearest" });
  }, [graphId]);
  const [cloudRequest, review] = useState<{
    agentId: string;
    version: number;
    taskId: number;
    revision: number;
  }>();
  const [memory, openMemory] = useState<{ source?: Run }>();
  const [contextOpen, pickContext] = useState(false);
  const runs = panel?.runs ?? [];
  // An explicit link must never fall back to a different plan's decisions.
  const taskRuns = taskId ? runs.filter((r) => r.taskId === taskId) : [];
  const run =
    runId !== undefined
      ? runs.find((r) => r.id === runId)
      : taskId
        ? (taskRuns.find((r) => r.state === "Pending") ??
          taskRuns.find((r) => r.steps.length) ??
          taskRuns[0])
        : runs[0];
  const loadingLink =
    linkedId !== undefined &&
    linkedId === runId &&
    loaded?.linkedId !== linkedId;
  const displayedRun = runs.find((r) => r.id === graphId);
  const inspecting = graphId === undefined ? run : displayedRun;
  const sources = useRunSources(
    { path, space },
    memory || (!manage && !canRun) ? undefined : inspecting,
    graphId !== undefined,
  );
  const [workerSettings, showWorkers] = useState(false);
  const [activity, showActivity] = useState<Scope>();
  const [queue, showQueue] = useState<boolean | number>(false);
  const [traceRevision, refreshTrace] = useState(0);
  const [focusStep, focus] = useState<
    { run: number; task: number } | undefined
  >(traceId && taskId ? { run: traceId, task: taskId } : undefined);
  const [workerTask, viewWorkers] = useState<number>();
  const [workTrace, setWorkTrace] = useState<{
    run: Run;
    rows: WorkerTrace[];
    jobs: GraphJob[];
    error?: string;
  }>();
  useEffect(() => {
    setWorkTrace((previous) =>
      previous?.run === displayedRun ? previous : undefined,
    );
    if (
      !displayedRun ||
      displayedRun.state !== "Approved" ||
      workerTask ||
      activity ||
      queue
    )
      return;
    const run = displayedRun;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (!active) return;
      if (document.hidden) {
        timer = setTimeout(load, 4000);
        return;
      }
      try {
        const result = await request<{ rows: WorkerTrace[]; jobs: GraphJob[] }>(
          path + "/work/trace?runId=" + run.id + "&view=live",
          undefined,
          space,
        );
        if (!active) return;
        setWorkTrace({ run, ...result });
        timer = setTimeout(
          load,
          result.jobs.some(
            (j) => j.state === "Running" || j.state === "Stopping",
          )
            ? 1500
            : 4000,
        );
      } catch (e) {
        if (active)
          setWorkTrace({ run, rows: [], jobs: [], error: message(e) });
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [displayedRun, workerTask, queue, activity, space, path, traceRevision]);
  const [settings, configure] = useState(false);
  const [generating, generate] = useState(false);
  const [brief, setBrief] = useState<{
    key: string;
    ask: string;
    direction: string;
    excluded: number[];
  }>();
  const [dialog, show] = useState<AgentDialog>();
  useEffect(() => {
    if (!manage && !canRun) return;
    let active = true;
    setProblem("");
    const search = new URLSearchParams();
    if (linkedId) search.set("runId", String(linkedId));
    if (taskId) search.set("taskId", String(taskId));
    request<AgentPanel>(
      path + (search.size ? "?" + search : ""),
      undefined,
      space,
    )
      .then((d) => {
        if (active) setLoaded({ panel: d, workspace: data, linkedId });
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
  }, [path, space, reload, data, manage, canRun, linkedId, taskId]);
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
  const { ai, cloud } = panel;
  const paid = cloud && cloud.limitMicros > 0;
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
  const context = task
    ? related(task, tasks, agent, panel, org)
    : { children: [] };
  const parent = context.parent;
  const specialty = focusFor(agent);
  const briefKey = [
    space,
    project.id,
    agent.id,
    agent.version,
    task?.id,
    task?.revision,
    parent?.revision,
  ].join(":");
  const input =
    brief?.key === briefKey
      ? brief
      : {
          key: briefKey,
          ask: specialty.question,
          direction: "",
          excluded: [],
        };
  const selectedContext = references(context, input.excluded);
  const { parentRevision } = selectedContext;
  const pending = runs.filter((r) => r.state === "Pending").length;
  // A workspace refresh can render before the effect starts the library request.
  // Keep writes locked until this exact snapshot has matching agent data.
  const locked = busy || loaded.workspace !== data;
  function showPlan(id: number, task: number) {
    showActivity(undefined);
    showQueue(false);
    viewWorkers(undefined);
    focus({ run: id, task });
    link(id);
    select(id);
    graph(id);
  }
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
    configure(false);
  }
  async function modelRun(answer = false) {
    if (!task || locked) return;
    generate(true);
    try {
      const result = await change(path, {
        op: "generate",
        ...selectedContext,
        ...(answer ? { ask: input.ask.trim() } : {}),
        ...(input.direction.trim()
          ? { direction: input.direction.trim() }
          : {}),
        agentId: agent.id,
        version: agent.version,
        taskId: task.id,
        revision: task.revision,
        settingsRevision: ai.revision,
      });
      if (
        result &&
        typeof result === "object" &&
        "id" in result &&
        typeof result.id === "number"
      )
        select(result.id);
      else refresh((n) => n + 1);
    } finally {
      generate(false);
    }
  }
  function reviewsFor(item: Run | undefined, trace: boolean) {
    if (!canRun || !item || (!item.steps.length && !parentRunId(item)))
      return null;
    return (
      <AgentExchanges
        key={item.id}
        run={item}
        {...{ path, space, ai, trace }}
        busy={locked}
        refresh={() => refresh((n) => n + 1)}
        pin={() => select(item.id)}
        open={(id) => {
          clear();
          select(id);
          link(id);
          if (graphId !== undefined) reviewOnReturn.current = true;
          else history.current?.focus();
          graph(undefined);
        }}
      />
    );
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
        <span className="agentLocal">
          {paid
            ? "OpenAI · Confirm each request"
            : ai.model
              ? "Ollama configured · Local only"
              : "Local rules · No API costs"}
        </span>
        <button
          className="outline"
          disabled={locked}
          onClick={() => showActivity({})}
        >
          Activity
        </button>
        <button
          className="outline"
          disabled={locked}
          onClick={() => showQueue(true)}
        >
          Queue
        </button>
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
        <button
          className="outline"
          disabled={locked}
          onClick={() => {
            clear();
            openMemory({});
          }}
        >
          <BookOpen />
          Memory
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
        <>
          {reviewsFor(displayedRun, true)}
          {displayedRun?.state === "Approved" && (
            <section
              className="agentRow workerTrace"
              aria-label="Worker activity"
            >
              <strong>Worker activity</strong>
              {displayedRun.decision?.created.map((id) => {
                const child = tasks.find((t) => t.id === id);
                return (
                  child && (
                    <button
                      key={id}
                      className="outline"
                      onClick={() => viewWorkers(id)}
                    >
                      {child.key} · {child.title}
                    </button>
                  )
                );
              })}
            </section>
          )}
          {workTrace?.error && (
            <p role="alert">
              {workTrace.error}{" "}
              <button
                className="outline"
                onClick={() => refreshTrace((n) => n + 1)}
              >
                Retry graph update
              </button>
            </p>
          )}
          <AgentMap
            work={
              workTrace && workTrace.run === displayedRun ? workTrace.rows : []
            }
            jobs={
              workTrace && workTrace.run === displayedRun ? workTrace.jobs : []
            }
            liveState={
              workTrace && workTrace.run === displayedRun
                ? workTrace.error
                  ? "unavailable"
                  : "loaded"
                : "loading"
            }
            focusStep={focusStep}
            viewQueue={showQueue}
            viewActivity={(runId, taskId) => showActivity({ runId, taskId })}
            viewWorker={viewWorkers}
            key={displayedRun?.id ?? 0}
            panel={panel}
            agentId={agent.id}
            run={displayedRun}
            sources={sources}
            tasks={tasks}
            open={open}
            showRun={(id) => {
              focus(undefined);
              graph(id);
            }}
            library={(id) => {
              if (id) pick(id);
              if (displayedRun) {
                select(displayedRun.id);
                reviewOnReturn.current = true;
              }
              graph(undefined);
            }}
          />
        </>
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
              {org.me.role === "Owner" && (
                <button
                  aria-label="AI settings"
                  disabled={locked}
                  onClick={() => {
                    clear();
                    configure(true);
                  }}
                >
                  <span>AI settings</span>
                  <b>{paid ? "Enabled" : ai.model ? "Ollama" : "Off"}</b>
                  <Settings2 />
                </button>
              )}
              {org.me.role === "Owner" && (
                <button
                  aria-label="Checklist workers"
                  disabled={locked}
                  onClick={() => {
                    clear();
                    showWorkers(true);
                  }}
                >
                  <span>Checklist workers</span>
                  <b>{panel.workers.enabled ? "On" : "Off"}</b>
                  <Settings2 />
                </button>
              )}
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
              <div className="agentFocus">
                <strong>{specialty.output}</strong>
                <span>{specialty.purpose}</span>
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
              {(panel.workers.enabled || agent.checklist) && (
                <small>
                  Checklist worker ·{" "}
                  {!panel.workers.enabled
                    ? "Project disabled"
                    : !agent.checklist
                      ? "Not granted"
                      : cap !== 2
                        ? "Requires level 2"
                        : "Enabled"}
                </small>
              )}
              {(panel.workers.briefs || agent.brief) && (
                <small>
                  Ollama brief ·{" "}
                  {!panel.workers.briefs
                    ? "Project disabled"
                    : !agent.brief
                      ? "Not granted"
                      : cap !== 2
                        ? "Requires level 2"
                        : !ai.model
                          ? "Select a model"
                          : "Enabled"}
                </small>
              )}
              {(panel.workers.drafts || agent.codeDraft) && (
                <small>
                  Code draft ·{" "}
                  {!panel.workers.drafts
                    ? "Project disabled"
                    : !agent.codeDraft
                      ? "Not granted"
                      : cap !== 2
                        ? "Requires level 2"
                        : !ai.model
                          ? "Select a model"
                          : "Enabled"}
                </small>
              )}
              {(panel.workers.drafts || agent.codeReview) && (
                <small>
                  Draft review ·{" "}
                  {!panel.workers.drafts
                    ? "Project disabled"
                    : !agent.codeReview
                      ? "Not granted"
                      : cap !== 2
                        ? "Requires level 2"
                        : !ai.model
                          ? "Select a model"
                          : "Enabled"}
                </small>
              )}
              {panel.triggerErrors[agent.id] && (
                <div role="alert">
                  Last automatic run · {panel.triggerErrors[agent.id]}
                </div>
              )}
              {canRun && (
                <>
                  {task && !!cap && (
                    <RelatedTasks
                      context={context}
                      excluded={input.excluded}
                      disabled={locked}
                      setExcluded={(excluded) =>
                        setBrief({ ...input, excluded })
                      }
                    />
                  )}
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
                      className="outline"
                      disabled={locked || !task || !cap}
                      onClick={() => {
                        clear();
                        pickContext(true);
                      }}
                    >
                      <BookOpen />
                      Context
                    </button>
                    {cap === 2 && (
                      <button
                        className="outline"
                        disabled={locked || !task}
                        onClick={() =>
                          task &&
                          save({
                            op: "run",
                            analyze: true,
                            parentRevision,
                            agentId: agent.id,
                            version: agent.version,
                            taskId: task.id,
                            revision: task.revision,
                          })
                        }
                      >
                        Analyze task
                      </button>
                    )}
                    <button
                      className="primary"
                      disabled={locked || !task || !cap}
                      onClick={() =>
                        task &&
                        save({
                          op: "run",
                          parentRevision,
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
                  {ai.model && task && !!cap && (
                    <div className="agentAsk" key={briefKey}>
                      <label>
                        Task constraints for Ollama
                        <textarea
                          rows={2}
                          maxLength={600}
                          placeholder="What must stay true? What should the agent avoid assuming?"
                          value={input.direction}
                          disabled={locked}
                          onChange={(e) =>
                            setBrief({ ...input, direction: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Question for {agent.name}
                        <textarea
                          rows={2}
                          maxLength={600}
                          value={input.ask}
                          disabled={locked}
                          onChange={(e) =>
                            setBrief({ ...input, ask: e.target.value })
                          }
                        />
                      </label>
                      <div className="agentRow">
                        <button
                          className="primary"
                          disabled={
                            locked ||
                            !input.ask.trim() ||
                            ai.used >= ai.dailyLimit
                          }
                          onClick={() => modelRun(true)}
                        >
                          Ask agent
                        </button>
                        <small>
                          Ollama · Saves the question and answer in project
                          history. No subtasks.
                        </small>
                      </div>
                    </div>
                  )}
                  {paid && (
                    <div className="agentRow">
                      <button
                        className="outline"
                        disabled={
                          locked ||
                          !task ||
                          !cap ||
                          cloud.usedMicros + cloud.reserveMicros >
                            cloud.limitMicros
                        }
                        onClick={() => {
                          clear();
                          if (task)
                            review({
                              agentId: agent.id,
                              version: agent.version,
                              taskId: task.id,
                              revision: task.revision,
                            });
                        }}
                      >
                        Review OpenAI request
                      </button>
                      <small>
                        {dollars(cloud.usedMicros, 6)} of{" "}
                        {dollars(cloud.limitMicros)} this month ·{" "}
                        {dollars(cloud.reserveMicros)} required per request
                      </small>
                    </div>
                  )}
                  {ai.model && (
                    <div className="agentRow">
                      <button
                        className="outline"
                        disabled={
                          locked || !task || !cap || ai.used >= ai.dailyLimit
                        }
                        onClick={() => modelRun()}
                      >
                        <Bot />
                        {generating ? "Running locally…" : "Run with Ollama"}
                      </button>
                      <small>
                        {ai.model} · {ai.used}/{ai.dailyLimit} attempts today
                        {ai.used >= ai.dailyLimit
                          ? " · Resets at midnight UTC"
                          : ""}
                      </small>
                    </div>
                  )}
                  {generating && (
                    <small role="status">
                      Loading {ai.model} if needed, then drafting. The first run
                      may take several minutes.
                    </small>
                  )}
                  {ai.model && (
                    <small>
                      Ollama reads the task title, description, priority, goal,
                      skills, instructions and any constraints above. Run with
                      Ollama uses those constraints without the question. Review
                      the output for unsupported assumptions before relying on
                      it.
                    </small>
                  )}
                  <small>
                    {cap === 2
                      ? "Analyze task gives local advice. Propose plan uses local rules and needs your approval." +
                        (ai.model
                          ? ""
                          : " For a tailored answer, enable Ollama in AI settings.")
                      : cap === 1
                        ? "Read-only suggestions. No tasks will be created."
                        : "Check this agent and its supervisor limits to enable runs."}
                  </small>
                </>
              )}
            </section>
            <div className="agentRow historyPicker" ref={history} tabIndex={-1}>
              <h2>Run history</h2>
              <small>{pending} pending</small>
              {!!runs.length && (
                <select
                  aria-label="Select run"
                  value={run?.id ?? ""}
                  onChange={(e) => {
                    clear();
                    select(Number(e.target.value));
                  }}
                >
                  {!run && (
                    <option value="" disabled>
                      Choose a project run
                    </option>
                  )}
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
                comparison={
                  <PlanComparison
                    run={run}
                    runs={runs}
                    path={path}
                    space={space}
                  />
                }
                history={(id) => {
                  link(id);
                  select(id);
                }}
                revision={
                  canRun &&
                  tasks
                    .filter((t) => t.id === run.taskId)
                    .map((t) => (
                      <PlanRevision
                        key={run.id}
                        run={run}
                        critique={async (input) => {
                          const response = await change(path, input);
                          if (
                            response &&
                            typeof response === "object" &&
                            "findings" in response &&
                            Array.isArray(response.findings)
                          )
                            return response.findings as string[];
                          refresh((n) => n + 1);
                          return undefined;
                        }}
                        task={t}
                        panel={panel}
                        tasks={tasks}
                        org={org}
                        busy={locked}
                        save={save}
                      />
                    ))
                }
                reviews={reviewsFor(run, false)}
                sources={sources}
                remember={
                  manage ? () => openMemory({ source: run }) : undefined
                }
                trace={() => {
                  clear();
                  graph(run.id);
                }}
                run={run}
                tasks={tasks}
                open={open}
                showCreated={showCreated}
                moveCreated={(items) => {
                  if (
                    confirm(
                      "Move these Backlog tasks to To Do? " +
                        items.map((t) => t.key).join(", "),
                    )
                  )
                    void change("tasks/batch", {
                      projectId: project.id,
                      parentId: run.taskId,
                      tasks: items.map(({ id, revision }) => ({
                        id,
                        revision,
                      })),
                      action: "edit",
                      changes: { stage: "To Do" },
                    });
                }}
                decide={(approve, destination, confirmed, include) =>
                  save({
                    op: "decide",
                    runId: run.id,
                    approve,
                    destination,
                    confirmed,
                    include,
                  })
                }
                busy={locked}
                canApprove={canRun && access.includes("createTasks")}
                canEdit={access.includes("editTasks")}
              />
            ) : (
              <div className="agentBox agentEmpty">
                <GitBranch />
                <strong>
                  {loadingLink
                    ? "Loading linked run…"
                    : runId
                      ? "Run unavailable"
                      : taskId && runs.length
                        ? "No runs for this task"
                        : "No runs yet"}
                </strong>
                {!loadingLink && (
                  <p>
                    {runId
                      ? "Refresh Agents or choose another run."
                      : "Choose an agent and a task to see a proposal here."}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {contextOpen && task && canRun && (
        <ContextPicker
          {...{ path, space, ai, agent, task }}
          close={() => {
            pickContext(false);
            refresh((n) => n + 1);
          }}
          complete={(id) => {
            select(id);
            pickContext(false);
            refresh((n) => n + 1);
            history.current?.scrollIntoView({ block: "start" });
          }}
        />
      )}
      {memory && (
        <AgentMemory
          {...{ path, space, manage }}
          owner={org.me.role === "Owner"}
          source={memory.source}
          close={() => {
            openMemory(undefined);
            refresh((n) => n + 1);
          }}
        />
      )}
      {cloudRequest && (
        <CloudReview
          {...{ path, space }}
          input={cloudRequest}
          busy={locked}
          close={() => review(undefined)}
          confirm={async (ticket) => {
            const result = await change(path, {
              op: "openai",
              ...cloudRequest,
              ticket,
            });
            if (
              result &&
              typeof result === "object" &&
              "id" in result &&
              typeof result.id === "number"
            )
              select(result.id);
            else refresh((n) => n + 1);
            review(undefined);
          }}
        />
      )}
      {activity && (
        <Activity
          key={space + "-" + project.id}
          path={path + "/work"}
          project={project.name}
          initial={activity}
          space={space}
          close={() => showActivity(undefined)}
          queue={(task) => {
            showActivity(undefined);
            showQueue(task ?? true);
          }}
          plan={showPlan}
        />
      )}
      {queue && (
        <Modal
          title={typeof queue === "number" ? "Task queue" : "Project queue"}
          close={() => showQueue(false)}
        >
          <JobQueue
            key={project.id + "-" + queue}
            taskId={typeof queue === "number" ? queue : undefined}
            allTasks={
              typeof queue === "number" ? () => showQueue(true) : undefined
            }
            path={path + "/work"}
            space={space}
            activity={(id) => {
              showQueue(false);
              viewWorkers(id);
            }}
            trace={showPlan}
            taskQueue={showQueue}
          />
        </Modal>
      )}
      {workerTask && (
        <WorkerDialog
          projectId={project.id}
          space={space}
          taskId={workerTask}
          trace={(id) => showPlan(id, workerTask)}
          close={() => viewWorkers(undefined)}
        />
      )}
      {workerSettings && (
        <WorkerSettings
          policy={panel.workers}
          busy={locked}
          error={error}
          close={() => {
            showWorkers(false);
            clear();
          }}
          save={async (enabled, briefs, drafts, tests) => {
            const result = await change(path + "/work", {
              op: "policy",
              revision: panel.workers.revision,
              enabled,
              briefs,
              drafts,
              tests,
            });
            if (result) {
              showWorkers(false);
              refresh((n) => n + 1);
            }
          }}
        />
      )}
      {settings && (
        <ModelSettings
          {...{ ai, cloud, path, space, error, save }}
          busy={locked}
          close={() => {
            configure(false);
            clear();
          }}
        />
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
