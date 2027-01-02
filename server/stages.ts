import type { Agent, Step } from "../src/agents";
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

export function stageSteps(
  stages: Stage[],
  details?: { deliverable: string; doneWhen: string }[],
): Step[] {
  return stages.map(({ title, text, number, needs }, i) => {
    const subject = title.replace(/^\d+\.\s*/, "");
    const specific = text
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
    const deliverable =
      details?.[i].deliverable ??
      /(?:deliverable[s]?:\s*|deliver\s+)([^\n]+?)(?:\.(?=\s|$)|\n|$)/i.exec(
        text,
      )?.[1] ??
      "Stage " + number + " record · " + (specific || subject);
    const done =
      details?.[i].doneWhen ??
      /(?:done when|acceptance criteria):\s*([^\n]+)/i.exec(text)?.[1] ??
      "The “" +
        subject +
        "” record includes " +
        (specific
          ? "evidence for “" + specific + "”"
          : "the result and the check used to confirm it") +
        (needs.length
          ? " and references the outputs of stage " +
            needs.map((i) => i + 1).join(", ")
          : "") +
        ". Record any exceptions.";
    return {
      title,
      phase: /\b(verify|validation|test|review|gate|readiness|retest)\b/i.test(
        title,
      )
        ? "Verify"
        : number === 1
          ? "Prepare"
          : "Work",
      description:
        text + "\n\nDeliverable · " + deliverable + "\n\nDone when · " + done,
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
