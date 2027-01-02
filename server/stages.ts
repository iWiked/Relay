import type { Agent, Step } from "../src/agents";
import { renderStage } from "../src/plan-content";
import { Invalid } from "./identity";

export function supportsStages(agent: Agent) {
  return (
    agent.skills.includes("deliver") &&
    agent.skills.every((id) => ["scope", "deliver", "verify"].includes(id))
  );
}

export type Stage = {
  number: number;
  title: string;
  text: string;
  needs: number[];
};

const heading =
  /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:(?:stage|phase|step)\s+)?(\d{1,3})[.):\-]\s+(.+)$/i;

// Numbered instructions stand on their own. A numbered list under a
// requirements/acceptance heading still belongs to the checklist parser.
export function outline(description: string): Stage[] {
  const sections: { number: number; lines: string[] }[] = [];
  let list = false;
  let indent: number | undefined;
  for (const line of description.split(/\r?\n/)) {
    if (
      /^\s*(?:#+\s*)?(?:requirements?|deliverables?|acceptance criteria|expected(?: behavior| result)?|questions?|done when)\s*:\s*$/i.test(
        line,
      ) &&
      !sections.length
    ) {
      list = true;
      continue;
    }
    if (
      /^\s*(?:#+\s*)?(?:stages|steps|plan|phases|workflow)\s*:\s*$/i.test(line)
    )
      list = false;
    const match = heading.exec(line);
    const depth = line.length - line.trimStart().length;
    if (match && !list && (indent === undefined || depth <= indent)) {
      indent = depth;
      sections.push({ number: Number(match[1]), lines: [match[2].trim()] });
    } else if (sections.length) sections.at(-1)!.lines.push(line);
  }
  if (sections.length < 2) return [];
  if (sections.length > 20 || sections.some((s, i) => s.number !== i + 1))
    throw new Invalid(
      "Use consecutive stage numbers starting at 1, up to 20 stages. Split a longer plan before running it.",
      400,
    );
  // A sequential list joins all outstanding branches. Explicit earlier
  // references form a DAG. "Parallel with" borrows the other branch's inputs.
  const frontier = new Set<number>();
  const stages: Stage[] = [];
  for (const { number, lines } of sections) {
    const text = lines.join("\n").trim();
    const subject = lines[0]
      .replaceAll("**", "")
      .split(/[.:]\s+/)[0]
      .replace(/[.:]$/, "")
      .trim();
    const dependency =
      /(?:depends on|prerequisites?|after(?=\s+(?:stage|step|phase)))\s*:?\s*(?:stages?|phases?|steps?)?\s*#?(\d+(?:\s*(?:,\s*(?:and\s+)?|and\s+|&\s*)(?:(?:stage|phase|step)\s+)?#?\d+)*)\b/i.exec(
        text,
      );
    const parallel =
      /\bparallel (?:with|to)\s+(?:(?:stage|phase|step)\s+)?#?(\d+)/i.exec(
        text,
      );
    const explicitlyIndependent =
      /(?:^|[.;]\s*)(?:independent(?:\s+step)?|no dependencies|depends on:\s*none)(?:[.:;]|$)/i.test(
        text,
      );
    let needs = [...frontier];
    if (dependency)
      needs = Array.from(
        new Set(dependency[1].match(/\d+/g)!.map((n) => Number(n) - 1)),
      );
    else if (parallel) {
      const sibling = stages[Number(parallel[1]) - 1];
      if (!sibling)
        throw new Invalid(
          "Stage " + number + " must reference an earlier parallel stage.",
          400,
        );
      needs = [...sibling.needs];
    } else if (explicitlyIndependent) needs = [];
    if (needs.some((i) => i < 0 || i >= stages.length))
      throw new Invalid(
        "Stage " + number + " must depend only on earlier stages.",
        400,
      );
    for (const n of needs) frontier.delete(n);
    frontier.add(number - 1);
    stages.push({
      number,
      title: (number + ". " + subject).slice(0, 180),
      text,
      needs,
    });
  }
  return stages;
}

// Move labelled clauses into their own fields without removing instructions
// after the clause or treating dots in file names as sentence boundaries.
export function stageFields(text: string) {
  const outputs: string[] = [],
    checks: string[] = [],
    questions: string[] = [];
  const instructions = text
    .replace(
      /(^|(?<=[.!?;])\s+|\n)[ \t]*(deliverables?|done when|acceptance criteria|(?:open )?questions?):[ \t]*([^\n]+?)(?=\.(?:\s|$)|\n|$)\.?/gim,
      (_, prefix: string, label: string, value: string) => {
        const field = /^deliver/i.test(label)
          ? outputs
          : /question/i.test(label)
            ? questions
            : checks;
        field.push(value.trim());
        return prefix;
      },
    )
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return { instructions, outputs, checks, questions };
}

export function stageSteps(
  stages: Stage[],
  details?: { deliverable: string; doneWhen: string }[],
): Step[] {
  return stages.map(({ title, text, number, needs }, i) => {
    const subject = title.replace(/^\d+\.\s*/, "");
    const { instructions, outputs, checks, questions } = stageFields(text);
    const specific = instructions
      .split(/(?:\.\s+|\n+)/)
      .map((s) => s.trim())
      .slice(1)
      .filter(
        (s) =>
          s &&
          !/^(?:depends on|after stage|in parallel|done when|acceptance criteria|deliverables?:)/i.test(
            s,
          ),
      )
      .join(". ")
      .slice(0, 400);
    const proposal = details?.[i];
    const gate =
      /\b(gate|go\s*[\/-]\s*no[ -]?go|readiness|decide whether|approval decision)\b/i.test(
        text,
      );
    const inventedSignoff =
      /\b(project lead|sign[ -]?off|signed off|clearance|authorization)\b/i;
    const output = proposal?.deliverable;
    const deliverable =
      outputs.join("; ") ||
      (gate
        ? "Decision record for “" +
          subject +
          "” with evidence, risks and alternatives"
        : output &&
            !(inventedSignoff.test(output) && !inventedSignoff.test(text))
          ? output
          : /deliver\s+([^\n]+?)(?:\.(?=\s|$)|\n|$)/i.exec(text)?.[1] ||
            "Stage " + number + " record · " + (specific || subject));
    const proposed = proposal?.doneWhen;
    const acceptance =
      checks.join("; ") ||
      (gate
        ? "Record the decision for “" +
          subject +
          "” with evidence, outstanding risks and next steps. Proceed, revise, defer or stop are valid outcomes."
        : proposed &&
            !(inventedSignoff.test(proposed) && !inventedSignoff.test(text))
          ? proposed
          : "The “" +
            subject +
            "” record includes " +
            (specific
              ? "evidence for “" + specific + "”"
              : "the result and the check used to confirm it") +
            (needs.length
              ? " and references the outputs of stage " +
                needs.map((i) => i + 1).join(", ")
              : "") +
            ". Record any exceptions.");
    const content = {
      objective: subject,
      instructions: instructions || subject,
      deliverable,
      acceptance,
      questions,
    };
    return {
      title,
      phase: /\b(verify|validation|test|review|gate|readiness|retest)\b/i.test(
        title,
      )
        ? "Verify"
        : number === 1
          ? "Prepare"
          : "Work",
      content,
      description: renderStage(content),
      needs,
    };
  });
}

export function stageSummary(stages: Stage[], source: string) {
  const first = source.split(/\r?\n/).findIndex((line) => heading.test(line));
  const intro = source.split(/\r?\n/).slice(0, first).join("\n").trim();
  return [
    stages.length +
      " stages · Numbering sets the default order. Explicit dependencies and parallel branches take precedence.",
    ...(intro ? ["Source context · " + intro] : []),
  ];
}
