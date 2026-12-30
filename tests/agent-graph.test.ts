import { excerptText } from "../src/handoff";
import test from "node:test";
import assert from "node:assert/strict";
import {
  hierarchy,
  trace,
  card,
  upstream,
  type Graph,
} from "../src/agent-graph";
import { defaults, baseSkills, fromTemplate, type Run } from "../src/agents";

function checkLayout(graph: Graph) {
  const { nodes, width, height } = graph;
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length);
  nodes.forEach((n, i) => {
    assert.ok(
      n.x >= 0 &&
        n.x + card.width <= width &&
        n.y >= 0 &&
        n.y + card.height <= height,
    );
    for (const id of n.parents)
      assert.ok(
        nodes.slice(0, i).some((p) => p.id === id && p.y + card.height < n.y),
      );
    for (const other of nodes.slice(i + 1))
      assert.ok(
        Math.abs(other.y - n.y) >= card.height ||
          Math.abs(other.x - n.x) >= card.width,
      );
  });
}

test("Agent graph · a full library keeps branches separate and inherits the lowest ceiling", () => {
  const workspace = { limit: 2, revision: 1, supervisor: "Lead" };
  const agents = [
    ...defaults,
    { ...fromTemplate(1), level: 1, id: "lead", name: "Lead", version: 1 },
    ...Array.from({ length: 21 }, (_, i) => ({
      ...fromTemplate(0),
      id: String(i),
      name: "Agent " + i,
      version: 1,
      reportsTo: i % 2 ? "lead" : "supervisor",
    })),
  ];
  const graph = hierarchy({
    workspace,
    project: { ...workspace, supervisor: "" },
    agents,
    skills: baseSkills,
  });
  assert.equal(graph.nodes.length, 25);
  checkLayout(graph);
  assert.deepEqual(
    upstream(graph, "1"),
    new Set(["workspace", "supervisor", "lead", "1"]),
  );
  assert.match(graph.nodes.find((n) => n.id === "1")!.label, /Assistant/);
  assert.match(graph.nodes.find((n) => n.id === "2")!.label, /Planner/);
});
test("Agent graph · a 20-step plan keeps same-name nodes distinct and shows every prerequisite", () => {
  const run: Run = {
    id: 1,
    agentId: "planner",
    agent: "Plan",
    by: "Tester",
    taskId: 1,
    title: "Release",
    source: "REL-1",
    trigger: "Manual",
    events: ["run.requested", "supervisor.routed", "plan.proposed"],
    summary: [],
    route: ["Lead", "Lead", "Plan"],
    created: 1,
    decision: null,
    state: "Pending",
    stale: false,
    version: 1,
    steps: Array.from({ length: 20 }, (_, i) => ({
      title: "Check",
      description: "",
      phase: i === 19 ? "Verify" : "Work",
      needs: i === 19 ? Array.from({ length: 19 }, (_, index) => index) : [],
    })),
  };
  const graph = trace(run);
  checkLayout(graph);
  assert.equal(upstream(graph, "step-19").size, 25);
  assert.equal(upstream(graph, "step-1").has("step-0"), false);
  assert.equal(graph.nodes.filter((n) => n.taskId).length, 1);
  const advice = trace({
    ...run,
    steps: [],
    state: "Suggested",
    events: ["run.requested", "supervisor.routed", "advice.ready"],
  });
  assert.equal(advice.nodes.at(-1)?.title, "Suggestions");
  assert.equal(advice.nodes.length, 5);
});

test("Worker handoff · ranges respect Unicode and normalized newlines", () => {
  const text = "🧪".repeat(1001);
  assert.equal(excerptText(text, { start: 0, end: 2000 }), text.slice(0, 2000));
  for (const range of [
    { start: 0, end: 2002 },
    { start: 1, end: 4 },
    { start: 0, end: 3 },
    { start: 4, end: 4 },
    { start: 1.5, end: 4 },
  ])
    assert.equal(excerptText(text, range), undefined);
  assert.equal(excerptText("   ", { start: 0, end: 3 }), undefined);
});
