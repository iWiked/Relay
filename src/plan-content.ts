import type { Step } from "./agents";
import type { Task } from "./model";
export type Assumption = {
  source: "Task" | "Parent" | "User" | "Model";
  text: string;
  replaces?: string;
};
export type StageContent = {
  objective: string;
  instructions: string;
  deliverable: string;
  acceptance: string;
  questions: string[];
};
export function renderStage(content: StageContent) {
  return [
    content.instructions,
    "Deliverable · " + content.deliverable,
    "Done when · " + content.acceptance,
    ...content.questions.map((q) => "Open question · " + q),
  ].join("\n\n");
}
// Keep task descriptions portable and editable in plain text, including older tasks.
// Only offer the field editor for a lossless round trip.
export function parseStage(
  objective: string,
  description: string,
): StageContent | undefined {
  const [instructions, rest, ...extras] =
    description.split("\n\nDeliverable · ");
  if (!rest || extras.length) return;
  const [deliverable, checks, ...more] = rest.split("\n\nDone when · ");
  if (checks === undefined || more.length) return;
  const [acceptance, ...questions] = checks.split("\n\nOpen question · ");
  const fields = {
    objective,
    instructions,
    deliverable,
    acceptance,
    questions,
  };
  return renderStage(fields) === description ? fields : undefined;
}

// Every earlier prerequisite must be present, including dependencies reached
// through an unchanged task. Never silently apply a change to a skipped step.
export function eligibleSteps(steps: Step[], selected: Set<number>) {
  const included = new Set<number>();
  for (const [i, step] of steps.entries())
    if (
      (selected.has(i) || step.target?.action === "Keep") &&
      step.needs.every((n) => included.has(n))
    )
      included.add(i);
  return included;
}

const segments = /(\r?\n|(?<=[.!?])\s+)/;
export function correctedText(value: string, edits: Assumption[]) {
  // Work from the original sentences so swapping assumptions is order-independent.
  const replacements = new Map(
    edits.filter((e) => e.replaces).map((e) => [e.replaces!, e.text]),
  );
  return value
    .split(segments)
    .map((part) => {
      const original = part.trim();
      const replacement = replacements.get(original);
      return replacement === undefined
        ? part
        : part.replace(original, () => replacement);
    })
    .join("");
}

export function assumptionsFor(
  task: Task,
  parent: Task | undefined,
  direction: string | undefined,
  steps: Step[],
  fromModel: boolean,
) {
  const entries: Assumption[] = [];
  function collect(source: Assumption["source"], value: string) {
    for (const line of value.split(segments)) {
      const text = line.trim();
      if (
        /\b(?:without|avoid|never|do not|don[’\x27]t)\s+(?:assuming|assume)\b/i.test(
          text,
        )
      )
        continue;
      if (
        !/\b(?:baseline\s*[:—-]|assumptions?\s*[:—-]|assume(?:d)?\b|assuming\b|presume(?:d)?\b)/i.test(
          text,
        )
      )
        continue;
      if (!entries.some((a) => a.text.toLowerCase() === text.toLowerCase()))
        entries.push({ source, text });
    }
  }
  collect("Task", task.description);
  if (parent) collect("Parent", parent.description);
  if (direction) collect("User", direction);
  if (fromModel)
    for (const step of steps)
      collect(
        "Model",
        step.content
          ? [step.content.deliverable, step.content.acceptance].join("\n")
          : step.description,
      );
  return entries;
}
