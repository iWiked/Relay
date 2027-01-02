import type { Step, PlanReview } from "../src/agents";
import type { Task } from "../src/model";
import { taskFacts } from "./task-focus";
import { Invalid } from "./identity";
import { outline, stageFields } from "./stages";
import { renderStage } from "../src/plan-content";

// Guard obvious claims in an advisory critique. This cannot verify factual
// claims, and the review remains untrusted even when no wording matches.
export function containsVerdict(lines: string[]) {
  return lines.some((line) =>
    /\b(?:safety (?:is |has been )?(?:verified|established|certified|confirmed|guaranteed)|(?:is|are|deemed|certified|completely) (?:safe|harmless)|(?:plan|design|release|product) (?:is |has been )?(?:approved|cleared)|(?:clearance|approval) (?:is |has been )?(?:issued|granted)|i (?:approve|certify|authorize)|safe (?:for|to)|zero risk)\b/i.test(
      line,
    ),
  );
}

// Existing manual links can turn an acyclic proposal into a cycle. New tasks
// have temporary negative IDs until the approval transaction allocates them.
function reviewDependencies(steps: Step[], peers: Task[]) {
  if (!steps.some((s) => s.target)) return;
  const graph = new Map(peers.map((p) => [p.id, p.dependencies]));
  const ids = steps.map((s, i) => s.target?.id ?? -(i + 1));
  steps.forEach((s, i) => {
    if (s.target?.action === "Keep") return;
    graph.set(ids[i], [
      ...(graph.get(ids[i]) ?? []),
      ...s.needs.map((n) => ids[n]),
    ]);
  });
  for (const [i, step] of steps.entries()) {
    if (!step.target) continue;
    const child = peers.find((p) => p.id === step.target!.id)!;
    if (
      child.stage === "Done" &&
      step.needs.some((n) => {
        const prerequisite = steps[n].target;
        return (
          !prerequisite ||
          peers.find((p) => p.id === prerequisite.id)?.stage !== "Done"
        );
      })
    )
      throw new Invalid(
        "A completed stage has unfinished prerequisites. Review its status before planning.",
        409,
      );
    const outside = child.dependencies.filter(
      (id) => !step.needs.some((n) => ids[n] === id),
    );
    if (outside.some((id) => ids.includes(id) && ids.indexOf(id) !== i))
      throw new Invalid(
        "The stage order would conflict with existing dependency links or create a cycle. Review those links before revising the plan.",
        409,
      );
  }
  for (const id of ids) {
    const pending = [...(graph.get(id) ?? [])];
    const visited = new Set<number>();
    while (pending.length) {
      const next = pending.pop()!;
      if (next === id)
        throw new Invalid(
          "Reviewer found a cycle with existing dependency links. Check the stage order.",
          409,
        );
      if (visited.has(next)) continue;
      visited.add(next);
      pending.push(...(graph.get(next) ?? []));
    }
  }
}

// The built-in Reviewer has no tools or model calls. It checks the original
// request, independently of the planner's summary, before a proposal is saved.
export function reviewPlan(
  task: Task,
  steps: Step[],
  peers: Task[],
  source?: string,
): PlanReview {
  reviewDependencies(steps, peers);
  const stages = source ? outline(source) : [];
  const warnings: string[] = [];
  const facts = taskFacts(task);
  const explicit = [...facts.work, ...facts.checks, ...facts.questions];
  const evidence = steps
    .map((s) => s.title + "\n" + s.description)
    .join("\n")
    .toLowerCase();
  const missing = explicit.filter((s) => !evidence.includes(s.toLowerCase()));
  if (stages.length) {
    if (steps.length !== stages.length)
      throw new Invalid(
        "Reviewer found missing or extra stages. Check the numbered plan.",
        409,
      );
    for (const [i, stage] of stages.entries()) {
      const step = steps[i];
      if (step.target?.action === "Keep") continue;
      const fields = stageFields(stage.text);
      if (
        !step.content ||
        renderStage(step.content) !== step.description ||
        !step.content.instructions.includes(fields.instructions) ||
        fields.outputs.some((s) => !step.content!.deliverable.includes(s)) ||
        fields.checks.some((s) => !step.content!.acceptance.includes(s)) ||
        fields.questions.some((s) => !step.content!.questions.includes(s)) ||
        !step.description.includes("Deliverable · ") ||
        !step.description.includes("Done when · ") ||
        stage.needs.some((n) => !step.needs.includes(n))
      )
        throw new Invalid(
          "Reviewer could not confirm the requirements or prerequisites of stage " +
            stage.number +
            ".",
          409,
        );
    }
  }
  if (
    steps.some(
      (s) =>
        s.target &&
        peers
          .find((p) => p.id === s.target!.id)
          ?.dependencies.some((id) => !steps.some((x) => x.target?.id === id)),
    )
  )
    warnings.push(
      "Existing dependencies outside this plan still apply. Check the linked tasks before starting.",
    );
  if (missing.length)
    warnings.push(
      "Check requirements not quoted in the plan · " +
        missing.slice(0, 4).join(" · ").slice(0, 500),
    );
  if (
    new Set(steps.map((s) => s.title.trim().toLowerCase())).size !==
    steps.length
  )
    warnings.push("Repeated step titles. Check for overlapping work.");
  const kept = steps.filter((s) => s.target?.action === "Keep").length;
  if (kept)
    warnings.push(
      kept +
        " existing step(s) will remain unchanged. Confirm they satisfy the stage requirements.",
    );
  if (facts.claims.length)
    warnings.push(
      "Unverified wording · " + facts.claims.join(" · ").slice(0, 300),
    );
  const checks = steps.filter(
    (s) => s.description.includes("Done when · ") || s.phase === "Verify",
  ).length;
  if (!checks)
    warnings.push(
      "No explicit completion checks found. Add acceptance criteria before approving.",
    );
  return {
    reviewer: "Reviewer",
    coverage: stages.length
      ? stages.length + " stages accounted for"
      : explicit.length
        ? explicit.length -
          missing.length +
          " of " +
          explicit.length +
          " explicit requirements found"
        : "No explicit requirement list supplied",
    links: steps.reduce((n, s) => n + s.needs.length, 0),
    warnings,
  };
}
