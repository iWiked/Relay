import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bot,
  BookOpen,
  ClipboardList,
  CornerUpRight,
  Maximize,
  Minus,
  Plus,
  ShieldCheck,
  SquareCheckBig,
  Workflow,
  Zap,
} from "lucide-react";
import type { GraphJob } from "./jobs";
import type { WorkerTrace } from "./work";
import type { NoteSource } from "./memory";
import type { AgentPanel, Run } from "./agents";
import type { Task } from "./model";
import { card, hierarchy, trace, upstream, type Graph } from "./agent-graph";
import "./agent-map.css";

const icons = {
  policy: ShieldCheck,
  memory: BookOpen,
  agent: Bot,
  supervisor: Workflow,
  step: SquareCheckBig,
  trigger: Zap,
  output: ClipboardList,
  worker: Bot,
  handoff: CornerUpRight,
};
type Props = {
  work: WorkerTrace[];
  jobs: GraphJob[];
  focusStep?: { run: number; task: number };
  liveState: "loading" | "loaded" | "unavailable";
  viewActivity: (run: number, task: number) => void;
  viewQueue: (id: number) => void;
  viewWorker: (id: number) => void;
  panel: AgentPanel;
  sources: NoteSource[];
  agentId: string;
  run?: Run;
  tasks: Task[];
  open: (task: Task) => void;
  showRun: (id: number) => void;
  library: (agentId?: string) => void;
};

function currentJob(jobs: GraphJob[], node: Graph["nodes"][number]) {
  return node.kind === "step"
    ? jobs.find((j) => j.taskId === node.taskId)
    : undefined;
}

function Canvas({
  jobs,
  graph,
  selected,
  choose,
}: {
  jobs: GraphJob[];
  graph: Graph;
  selected: string;
  choose: (id: string) => void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | "fit">();
  const marker = useId();
  const path = upstream(graph, selected);
  const current = graph.nodes.find((n) => n.id === selected)!;
  const fit =
    Math.min(1, size.width / graph.width, size.height / graph.height) || 1;
  const scale = zoom === "fit" ? fit : (zoom ?? Math.max(0.9, fit));
  const width = graph.width * scale,
    height = graph.height * scale;
  useLayoutEffect(() => {
    const view = pane.current!;
    const observer = new ResizeObserver(() =>
      resize({ width: view.clientWidth, height: view.clientHeight }),
    );
    observer.observe(view);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const view = pane.current!;
    view.scrollLeft = (current.x + card.width / 2) * scale - size.width / 2;
    view.scrollTop = (current.y + card.height / 2) * scale - size.height / 2;
  }, [current.x, current.y, scale, size.width, size.height, selected]);
  function zoomButton(delta: number) {
    setZoom(
      Math.min(
        1.5,
        Math.max(Math.min(0.5, fit), Math.round((scale + delta) * 100) / 100),
      ),
    );
  }
  return (
    <div className="mapViewport">
      <div
        ref={pane}
        className="mapPane"
        role="region"
        aria-label="Communication graph"
        tabIndex={0}
        onPointerDown={(e) => {
          if (
            e.pointerType !== "mouse" ||
            e.button !== 0 ||
            (e.target as Element).closest("button")
          )
            return;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const view = e.currentTarget;
          if (
            e.pointerType === "mouse" &&
            view.hasPointerCapture(e.pointerId)
          ) {
            view.scrollLeft -= e.movementX;
            view.scrollTop -= e.movementY;
          }
        }}
      >
        <div className="mapBounds" style={{ width, height }}>
          <div
            className="mapScene"
            style={{
              width: graph.width,
              height: graph.height,
              transform: "scale(" + scale + ")",
            }}
          >
            <svg
              className="mapEdges"
              aria-hidden="true"
              width={graph.width}
              height={graph.height}
            >
              <defs>
                {["normal", "active"].map((state) => (
                  <marker
                    key={state}
                    id={marker + state}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" className={state} />
                  </marker>
                ))}
              </defs>
              {graph.nodes.map((child) =>
                child.parents.map((id) => {
                  const parent = graph.nodes.find((n) => n.id === id)!;
                  const x = parent.x + card.width / 2,
                    y = parent.y + card.height;
                  const endX = child.x + card.width / 2,
                    endY = child.y - 4;
                  const mid = (y + endY) / 2;
                  const state = path.has(child.id) ? "active" : "normal";
                  return (
                    <path
                      key={child.id + "-" + id}
                      d={["M", x, y, "C", x, mid, endX, mid, endX, endY].join(
                        " ",
                      )}
                      strokeDasharray={
                        child.kind === "handoff" || child.kind === "worker"
                          ? "5 4"
                          : undefined
                      }
                      className={state}
                      markerEnd={"url(#" + marker + state + ")"}
                    />
                  );
                }),
              )}
            </svg>
            {graph.nodes.map((n) => {
              const Icon = icons[n.kind];
              const job = currentJob(jobs, n);
              return (
                <button
                  key={n.id}
                  className={
                    "mapNode " + n.kind + (path.has(n.id) ? " upstream" : "")
                  }
                  aria-pressed={n.id === selected}
                  title={n.title}
                  style={{ ...card, left: n.x, top: n.y }}
                  onClick={() => choose(n.id)}
                >
                  <span className="mapIcon">
                    <Icon />
                  </span>
                  <span>
                    <small>{n.label}</small>
                    <strong>{n.title}</strong>
                    {job && (
                      <small className="mapJob" data-status={job.status}>
                        #{job.id} · {job.status}
                      </small>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mapZoom">
        <button
          className="icon"
          title="Zoom out"
          aria-label="Zoom out"
          disabled={scale <= Math.min(0.5, fit)}
          onClick={() => zoomButton(-0.15)}
        >
          <Minus />
        </button>
        <button
          title="Actual size"
          aria-label="Actual size"
          onClick={() => setZoom(1)}
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          className="icon"
          title="Zoom in"
          aria-label="Zoom in"
          disabled={scale >= 1.5}
          onClick={() => zoomButton(0.15)}
        >
          <Plus />
        </button>
        <button
          className="icon"
          title="Fit graph"
          aria-label="Fit graph"
          onClick={() => setZoom("fit")}
        >
          <Maximize />
        </button>
      </div>
    </div>
  );
}

export function AgentMap({
  jobs,
  focusStep,
  liveState,
  viewQueue,
  viewActivity,
  work,
  viewWorker,
  panel,
  sources,
  agentId,
  run,
  tasks,
  open,
  showRun,
  library,
}: Props) {
  const graph = run ? trace(run, sources, work) : hierarchy(panel);
  const [id, choose] = useState(run ? "source" : agentId);
  useLayoutEffect(() => {
    if (!focusStep || run?.id !== focusStep.run) return;
    const index =
      (run.decision?.targets ?? run.decision?.created)?.indexOf(
        focusStep.task,
      ) ?? -1;
    if (index >= 0) choose("step-" + index);
  }, [focusStep, run?.id]);
  const node = graph.nodes.find((n) => n.id === id) ?? graph.nodes[0];
  const incoming = graph.nodes.filter((n) => node.parents.includes(n.id));
  const outgoing = graph.nodes.filter((n) => n.parents.includes(node.id));
  const task = tasks.find((t) => t.id === node.taskId);
  const Icon = icons[node.kind];
  const currentJobs =
    node.kind === "step" ? jobs.filter((j) => j.taskId === node.taskId) : [];
  function links(
    title: string,
    items: Graph["nodes"],
    direction: "up" | "down",
  ) {
    const Arrow = direction === "up" ? ArrowUp : ArrowDown;
    return (
      items.length > 0 && (
        <div className="mapLinks">
          <h3>{title}</h3>
          {items.map((n) => (
            <button key={n.id} onClick={() => choose(n.id)}>
              <Arrow />
              {n.title}
            </button>
          ))}
        </div>
      )
    );
  }
  return (
    <section className="mapShell">
      <div className="mapToolbar">
        <select
          aria-label="Graph source"
          value={run?.id ?? 0}
          onChange={(e) => showRun(Number(e.target.value))}
        >
          <option value={0}>Project hierarchy</option>
          {panel.runs.map((r) => (
            <option key={r.id} value={r.id}>
              Run #{r.id} · {r.source} · {r.agent} · {r.state}
            </option>
          ))}
        </select>
        <small>
          {run
            ? work.length
              ? "Dashed links show worker activity"
              : "Recorded route and proposed dependencies"
            : "Current supervisors and autonomy limits"}
        </small>
        <select
          aria-label="Find graph node"
          value={node.id}
          onChange={(e) => choose(e.target.value)}
        >
          {graph.nodes.map((n) => {
            const job = currentJob(jobs, n);
            return (
              <option key={n.id} value={n.id}>
                {n.title} · {n.label}
                {job && " · " + job.status}
              </option>
            );
          })}
        </select>
      </div>
      <div className="mapLayout">
        <Canvas jobs={jobs} graph={graph} selected={node.id} choose={choose} />
        <section
          key={node.id}
          className="mapInspector"
          aria-label="Node details"
        >
          <div className="mapIdentity" aria-live="polite">
            <span className="mapIcon">
              <Icon />
            </span>
            <div>
              <small>{node.label}</small>
              <h2>{node.title}</h2>
            </div>
          </div>
          {node.kind === "step" && task && (
            <section className="mapExecution" aria-label="Step execution">
              <h3>Worker jobs</h3>
              <div role="status">
                {liveState === "loading" && "Loading jobs…"}
                {liveState === "unavailable" && "Job status unavailable."}
                {liveState === "loaded" &&
                  !currentJobs.length &&
                  "No jobs recorded."}
                {currentJobs.map((job) => (
                  <div key={job.id}>
                    <strong className="mapJob" data-status={job.status}>
                      #{job.id} · {job.status}
                    </strong>
                    <p>
                      {job.kind}
                      {job.attemptId &&
                        (job.kind === "Fixture test"
                          ? " · Test #"
                          : " · Attempt #") + job.attemptId}
                      {job.outcome && " · " + job.outcome}
                    </p>
                    {job.reason && <p>{job.reason}</p>}
                  </div>
                ))}
              </div>
              {run?.state === "Approved" && (
                <button
                  className="outline"
                  onClick={() => viewActivity(run.id, task.id)}
                >
                  Step timeline
                </button>
              )}
              <button className="outline" onClick={() => viewQueue(task.id)}>
                View task queue
              </button>
              <button className="text" onClick={() => viewWorker(task.id)}>
                View worker activity
              </button>
            </section>
          )}
          {node.detail.map((detail, i) => (
            <p key={i}>{detail}</p>
          ))}
          {task && (node.kind === "worker" || node.kind === "handoff") && (
            <button className="outline" onClick={() => viewWorker(task.id)}>
              View worker activity
            </button>
          )}
          {task && (
            <button className="text" onClick={() => open(task)}>
              <CornerUpRight />
              Open {task.key}
            </button>
          )}
          {run ? (
            <button className="outline" onClick={() => library()}>
              View run #{run.id}
              <ArrowRight />
            </button>
          ) : (
            node.agentId && (
              <button className="outline" onClick={() => library(node.agentId)}>
                Open in library
                <ArrowRight />
              </button>
            )
          )}
          {links(
            node.kind === "step" && incoming[0]?.kind === "step"
              ? "Depends on"
              : "From",
            incoming,
            "up",
          )}
          {links("Next", outgoing, "down")}
        </section>
      </div>
    </section>
  );
}
