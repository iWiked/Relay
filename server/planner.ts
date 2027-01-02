import { phases, type Step, type Skill, type Agent } from "../src/agents";
import { taskFields, type Project, type Task } from "../src/model";
import { analysis, skillSteps, taskFacts } from "./task-focus";
import { decisions, decisionPlan } from "./decisions";
import { focusFor } from "../src/agent-focus";
import { outline, stageSteps, stageSummary, supportsStages } from "./stages";
import { Invalid } from "./identity";

// The local provider consumes structured skills. It has no tools, credentials or network.
export function unchecked(description: string) {
  return description
    .split(/\r?\n/)
    .map((line) => /^\s*[-*]\s+\[ \]\s+(.+)$/.exec(line)?.[1].trim())
    .filter((line): line is string => !!line);
}

export function propose(
  agent: Agent,
  skills: Skill[],
  task: Task,
  project: Project,
  peers: Task[],
  planning: boolean,
  generated = false,
  parent?: Task,
) {
  const facts = taskFacts(task);
  const points = decisions(task, parent);
  const role = focusFor(agent).specialty;
  if (role === "Planner" && supportsStages(agent)) {
    const stages = outline(task.description);
    if (stages.length) {
      const summary = stageSummary(stages, task.description);
      if (parent)
        summary.push(
          "Parent request · " +
            (parent.description || parent.title).slice(0, 600),
        );
      if (agent.instructions)
        summary.push("Agent instructions · " + agent.instructions);
      if (!planning)
        summary.push(
          ...stages.map(
            (s) =>
              s.title +
              " · " +
              (s.needs.length
                ? "After " + s.needs.map((n) => n + 1).join(", ")
                : "Ready to start"),
          ),
        );
      return { steps: planning ? stageSteps(stages) : ([] as Step[]), summary };
    }
  }
  if (!planning) {
    const summary = analysis(agent, skills, task, peers, facts);
    if (
      points.length &&
      ["Planner", "Researcher", "Reviewer", "Analyst"].includes(role)
    ) {
      const details = points.map((p) =>
        role === "Planner"
          ? p.title
          : role === "Researcher"
            ? p.question
            : role === "Reviewer"
              ? "Pass condition for “" + p.phrase + "” · " + p.done
              : p.draft,
      );
      if (role !== "Planner")
        summary.splice(0, role === "Researcher" || role === "Analyst" ? 2 : 1);
      summary.unshift(...details);
    }
    if (parent)
      summary.push(
        "Parent request · " +
          (parent.description || parent.title).slice(0, 600),
      );
    return { steps: [] as Step[], summary };
  }
  const blocked = peers.filter(
    (t) =>
      task.dependencies.includes(t.id) &&
      t.stage !== "Done" &&
      t.state === "Active",
  );
  const children = peers.filter(
    (t) => t.parentId === task.id && t.state === "Active",
  );
  const existing = new Set(children.map((c) => c.title.toLowerCase()));
  const newWork = facts.work.filter(
    (title) => !existing.has(title.slice(0, 180).toLowerCase()),
  );
  const extending =
    newWork.length < facts.work.length && agent.skills.includes("deliver");
  if (extending) facts.work = newWork;
  function advice() {
    return {
      steps: [] as Step[],
      summary: [
        "This task is already part of a plan. Add new work items or ask the agent a specific question to avoid repeating the plan.",
        ...analysis(agent, skills, task, peers, facts),
      ],
    };
  }
  if (
    (generated || extending) &&
    !newWork.length &&
    !facts.checks.length &&
    !facts.questions.length &&
    !facts.actual
  )
    return advice();
  if (
    points.length &&
    role === "Planner" &&
    agent.skills.length === 3 &&
    ["scope", "deliver", "verify"].every((s) => agent.skills.includes(s))
  ) {
    const plan = decisionPlan(points);
    plan.steps = plan.steps.filter(
      (step) => !existing.has(step.title.toLowerCase()),
    );
    if (!plan.steps.length) return advice();
    if (blocked.length)
      plan.summary.push(
        "Resolve blockers first · " + blocked.map((t) => t.key).join(", "),
      );
    if (agent.instructions)
      plan.summary.push("Agent instructions · " + agent.instructions);
    return plan;
  }
  const summary: string[] = [];
  if (!task.description)
    summary.push("Add acceptance criteria to the description.");
  if (!task.owner) summary.push("Choose an owner before work starts.");
  if (!task.due) summary.push("Agree on a due date.");
  if (blocked.length)
    summary.push(
      "Resolve blockers first · " + blocked.map((t) => t.key).join(", "),
    );
  if (children.length)
    summary.push(
      children.length +
        " active subtasks already exist. Check for overlapping work.",
    );
  if (facts.claims.length)
    summary.unshift(
      "Treat these as unverified claims · " + facts.claims.join(", "),
    );
  const steps: Step[] = [];
  let needs: number[] = [];
  for (const phase of phases) {
    const wave: number[] = [];
    for (const id of agent.skills) {
      const skill = skills.find((s) => s.id === id);
      if (!skill)
        throw new Invalid("This agent references an unavailable skill.", 409);
      if (skill.phase !== phase) continue;
      if (
        extending &&
        (id === "scope" || (id === "deliver" && !newWork.length))
      )
        continue;
      const items = skillSteps(skill, task, facts, agent.skills).filter(
        (item) => !existing.has(item.title.slice(0, 180).toLowerCase()),
      );
      if (steps.length + items.length > 20)
        throw new Invalid(
          "This plan exceeds 20 steps. Split the parent checklist into smaller tasks.",
        );
      for (const { title, detail } of items) {
        const description = [
          detail,
          title.length > 180 ? title : "",
          parent &&
            "Parent request · " +
              (parent.description || parent.title).slice(0, 600),
          project.goal && "Project goal · " + project.goal,
          agent.instructions,
        ]
          .filter(Boolean)
          .join("\n\n");
        wave.push(steps.length);
        steps.push({ phase, title: title.slice(0, 180), description, needs });
      }
    }
    if (wave.length) needs = wave;
  }
  if (!steps.length) return advice();
  if (!summary.length)
    summary.push(
      "Review this proposal against the parent task before approving.",
    );
  return { steps, summary };
}

// Each edge points to an earlier node. This also rejects cycles and unresolved IDs.
export function validateGraph(steps: Step[]) {
  if (
    steps.some(
      (step) =>
        !taskFields.shape.description.safeParse(step.description).success,
    )
  )
    throw new Invalid(
      "A proposed step exceeds the task description limit. Split long checklist items into smaller tasks.",
    );
  if (
    !steps.length ||
    steps.length > 20 ||
    steps.some(
      (step, i) =>
        !step.title.trim() ||
        !step.needs.every((n) => Number.isInteger(n) && n >= 0 && n < i) ||
        new Set(step.needs).size !== step.needs.length,
    )
  )
    throw new Invalid("Invalid plan dependencies.", 409);
}
