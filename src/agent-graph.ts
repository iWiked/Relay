import { autonomy, effective, type Library, type Run } from "./agents";
import { testLabel } from "./fixture";
import type { WorkerTrace } from "./work";
import type { NoteSource } from "./memory";

export type GraphNode = {
  id: string;
  kind:
    | "memory"
    | "policy"
    | "supervisor"
    | "agent"
    | "trigger"
    | "output"
    | "step"
    | "worker"
    | "handoff";
  title: string;
  label: string;
  detail: string[];
  parents: string[];
  taskId?: number;
  agentId?: string;
};
export const card = { width: 208, height: 70 };
const pitchX = card.width + 28,
  pitchY = card.height + 40,
  margin = 26;

// Parents precede their children. Align each node one row below its last
// prerequisite, keeping siblings in the same order as their supervisor.
function layout(nodes: GraphNode[], memoryRank = 0) {
  const depth = new Map<string, number>();
  const rows: GraphNode[][] = [];
  for (const node of nodes) {
    const rank =
      node.kind === "memory"
        ? memoryRank
        : Math.max(-1, ...node.parents.map((id) => depth.get(id)!)) + 1;
    depth.set(node.id, rank);
    (rows[rank] ??= []).push(node);
  }
  const columns = Math.max(...rows.map((row) => row.length));
  const width = margin * 2 + card.width + (columns - 1) * pitchX;
  const height = margin * 2 + card.height + (rows.length - 1) * pitchY;
  const placed = rows.flatMap((row, rank) =>
    row.map((node, index) => ({
      ...node,
      x: margin + ((columns - row.length) / 2 + index) * pitchX,
      y: margin + rank * pitchY,
    })),
  );
  return { width, height, nodes: placed };
}

export function hierarchy(lib: Library) {
  const nodes: GraphNode[] = [
    {
      id: "workspace",
      kind: "policy",
      title: lib.workspace.supervisor || "Workspace policy",
      label: "Limit · " + autonomy[lib.workspace.limit],
      parents: [],
      detail: [
        "Workspace maximum · " + autonomy[lib.workspace.limit],
        "Project maximum · " + autonomy[lib.project.limit],
        "The lowest limit along the selected route applies.",
      ],
    },
  ];
  function visit(parent: string) {
    for (const a of lib.agents.filter((a) => a.reportsTo === parent)) {
      const cap = effective(a, lib);
      nodes.push({
        id: a.id,
        kind: a.supervisor ? "supervisor" : "agent",
        title: a.name,
        agentId: a.id,
        label: autonomy[cap] + " · v" + a.version,
        parents: [parent || "workspace"],
        detail: [
          "Configured · " + autonomy[a.level],
          "Effective · " + autonomy[cap],
          "Skills · " +
            lib.skills
              .filter((s) => a.skills.includes(s.id))
              .map((s) => s.name)
              .join(", "),
          "Triggers · " +
            [
              "Manual",
              a.onCreate && "New task",
              a.everyHours && "Every " + a.everyHours + "h",
            ]
              .filter(Boolean)
              .join(", "),
        ],
      });
      visit(a.id);
    }
  }
  visit("");
  return layout(nodes);
}

// Run routes contain historical labels, not stable references to the live
// hierarchy. Use position IDs so repeated names and later edits stay distinct.
export function trace(
  run: Run,
  sources: NoteSource[] = [],
  work: WorkerTrace[] = [],
) {
  const nodes: GraphNode[] = [
    {
      id: "source",
      kind: "trigger",
      title: run.source,
      label: run.trigger,
      parents: [],
      taskId: run.taskId,
      detail: [
        run.title,
        run.events[0],
        "Requested by " + run.by,
        new Date(run.created).toLocaleString(),
      ],
    },
  ];
  for (const source of sources) {
    nodes.push({
      id: "memory-" + source.id,
      kind: "memory",
      title: source.title,
      label: source.available
        ? run.usage
          ? "Ollama context"
          : "Review criterion"
        : "Unavailable",
      parents: [],
      detail: source.detail,
    });
  }
  run.route.forEach((title, i) => {
    const last = i === run.route.length - 1;
    nodes.push({
      id: "route-" + i,
      kind: last ? "agent" : "supervisor",
      title,
      parents: [
        i ? "route-" + (i - 1) : "source",
        ...(last ? sources.map((s) => "memory-" + s.id) : []),
      ],
      label: last ? "Agent · v" + run.version : "Supervisor",
      detail: last
        ? [
            "Run #" + run.id + " · v" + run.version,
            run.usage
              ? run.usage.provider + " · " + run.usage.model
              : "Local rules",
            run.events[2],
          ]
        : [run.events[1], "Routed to " + run.route[i + 1]],
    });
  });
  nodes.push({
    id: "output",
    kind: "output",
    title: run.steps.length ? "Proposed plan" : "Suggestions",
    label: run.stale ? "Out of date" : run.state,
    parents: [nodes.at(-1)!.id],
    detail: [
      run.events[2],
      ...run.summary,
      ...(run.selfReview
        ? ["Reviewer · " + run.selfReview.coverage, ...run.selfReview.warnings]
        : []),
      ...(run.decision
        ? [
            "Plan " + run.state.toLowerCase() + " by " + run.decision.by,
            new Date(run.decision.at).toLocaleString(),
          ]
        : []),
    ],
  });
  const stepId = (i: number) => "step-" + i;
  run.steps.forEach((step, i) =>
    nodes.push({
      id: stepId(i),
      kind: "step",
      title: step.title,
      label:
        i +
        1 +
        " · " +
        (run.decision?.skipped?.includes(i) ? "Skipped" : step.phase),
      parents: step.needs.length ? step.needs.map(stepId) : ["output"],
      detail: [step.description],
      taskId:
        (run.decision?.targets ?? run.decision?.created)?.[i] ?? undefined,
    }),
  );
  // Results and transfers form a separate branch. They are never task prerequisites.
  const incoming = new Map<number, string>();
  for (const row of work) {
    if (
      (run.decision?.targets ?? run.decision?.created)?.[row.step] !==
      row.taskId
    )
      continue;
    if (row.kind === "Draft review" && row.reviewTarget) {
      const { sourceId, testId } = row.reviewTarget;
      nodes.push({
        id: "draft-review-" + row.id,
        kind: "worker",
        taskId: row.taskId,
        title: row.agent + " · Review #" + row.id,
        label: row.stale ? "Historical" : row.attempts[0],
        parents: ["result-" + sourceId],
        detail: [
          "Requested by " + row.by,
          "Draft #" +
            sourceId +
            (testId ? " · Test #" + testId : " · Untested"),
          ...row.attempts,
          ...(row.stale ? [row.stale] : []),
        ],
      });
      continue;
    }
    const attempt = row.draftAttempt;
    const correction = attempt?.correction;
    const correctionParent = correction?.reviewId
      ? "draft-review-" + correction.reviewId
      : correction
        ? "result-" + correction.sourceId
        : undefined;
    const draftDetails = attempt
      ? [
          "Attempt #" +
            attempt.id +
            " · " +
            attempt.status +
            " · " +
            attempt.fixtureVersion,
          attempt.model + " · " + new Date(attempt.created).toLocaleString(),
          ...(correction
            ? [
                "Correction of draft #" +
                  correction.sourceId +
                  " · Test #" +
                  correction.testId,
              ]
            : []),
          ...(correction?.reviewId
            ? ["Suggestion from review #" + correction.reviewId]
            : []),
          ...(attempt.retryOf ? ["Retry of #" + attempt.retryOf] : []),
          ...(attempt.reason ? [attempt.reason] : []),
        ]
      : [];
    if (row.kind === "Draft attempt" && attempt) {
      nodes.push({
        id: "draft-attempt-" + attempt.id,
        kind: "worker",
        taskId: row.taskId,
        title: row.agent + " · Draft attempt #" + attempt.id,
        label: attempt.status,
        parents: [
          correctionParent
            ? correctionParent
            : attempt.retryOf
              ? "draft-attempt-" + attempt.retryOf
              : stepId(row.step),
        ],
        detail: ["Requested by " + row.by, ...draftDetails],
      });
      continue;
    }
    const id = "result-" + row.id;
    const decision = row.decision;
    const state = decision
      ? decision.accepted
        ? "Accepted"
        : "Rejected"
      : "Pending";
    nodes.push({
      id,
      kind: "worker",
      taskId: row.taskId,
      title: row.agent + " · " + row.kind + " #" + row.id,
      label:
        (row.stale ? "Historical" : state) +
        (row.kind === "Code draft" ? " · " + testLabel(row.tests) : ""),
      parents: [
        correctionParent
          ? correctionParent
          : (incoming.get(row.id) ??
            (attempt?.retryOf
              ? "draft-attempt-" + attempt.retryOf
              : stepId(row.step))),
      ],
      detail: [
        "Requested by " + row.by,
        ...draftDetails,
        ...(row.tests ?? []).map(
          (t) =>
            "Test #" +
            t.id +
            " · " +
            t.status +
            " · " +
            t.harness +
            " · " +
            t.by,
        ),
        ...(decision ? [state + " by " + decision.by] : []),
        ...(row.stale ? [row.stale] : []),
      ],
    });
    const link = row.transfer;
    if (!link) continue;
    const bridge = "handoff-" + row.id;
    if (link.resultId) incoming.set(link.resultId, bridge);
    nodes.push({
      id: bridge,
      kind: "handoff",
      taskId: row.taskId,
      title: "Hand off to " + link.agent,
      label: "From result #" + row.id,
      parents: [id],
      detail: [
        "Requested by " + link.by,
        new Date(link.created).toLocaleString(),
        link.excerpt.text,
        ...row.attempts,
      ],
    });
  }
  // Place note inputs beside the last supervisor so links only span one row.
  return layout(nodes, Math.max(0, run.route.length - 1));
}

export type Graph = ReturnType<typeof layout>;
export function upstream(graph: Graph, selected: string) {
  const ids = new Set([selected]);
  for (let i = graph.nodes.length - 1; i >= 0; i--) {
    const node = graph.nodes[i];
    if (ids.has(node.id)) node.parents.forEach((id) => ids.add(id));
  }
  return ids;
}
