import { phases, type Step, type Skill, type Agent } from "../src/agents";
import { taskFields, type Project, type Task } from "../src/model";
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
) {
  const blocked = peers.filter(
    (t) =>
      task.dependencies.includes(t.id) &&
      t.stage !== "Done" &&
      t.state === "Active",
  );
  const children = peers.filter(
    (t) => t.parentId === task.id && t.state === "Active",
  );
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
  const checklist = unchecked(task.description);
  const steps: Step[] = [];
  let needs: number[] = [];
  for (const phase of phases) {
    const wave: number[] = [];
    for (const id of agent.skills) {
      const skill = skills.find((s) => s.id === id);
      if (!skill)
        throw new Invalid("This agent references an unavailable skill.", 409);
      if (skill.phase !== phase) continue;
      const titles =
        skill.id === "deliver" && checklist.length
          ? checklist
          : [skill.step.replaceAll("{task}", () => task.title)];
      if (!planning) {
        summary.push(
          skill.name +
            " · " +
            (skill.id === "deliver" && checklist.length
              ? "Check " + checklist.length + " remaining checklist items."
              : skill.description),
        );
        continue;
      }
      if (steps.length + titles.length > 20)
        throw new Invalid(
          "This plan exceeds 20 steps. Split the parent checklist into smaller tasks.",
        );
      for (const title of titles) {
        const description = [
          skill.id === "deliver"
            ? "Complete this work and record evidence for review."
            : skill.description,
          title.length > 180 ? title : "",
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
  if (!planning && agent.instructions) summary.push(agent.instructions);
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
