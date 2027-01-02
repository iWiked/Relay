import { focusFor } from "../src/agent-focus";
import type { Agent, Skill } from "../src/agents";
import type { Task } from "../src/model";

// Only explicit work items become parallel tasks. Acceptance checks describe
// evidence, not additional implementation. Keep free-form prose on the parent.
export function taskFacts(t: Pick<Task, "title" | "description">) {
  const checks: string[] = [],
    requirements: string[] = [],
    questions: string[] = [],
    open: string[] = [];
  let actual = "",
    target: string[] | undefined;
  const lines = t.description
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const line of lines) {
    const box = /^[-*]\s+\[([ xX])\]\s+(.+)/.exec(line);
    if (box) {
      if (box[1] === " ")
        (target === checks || target === questions ? target : open).push(
          box[2].trim(),
        );
      continue;
    }
    const heading =
      /^(?:#+\s*)?(expected(?: behavior| result)?|acceptance criteria|done when|requirements?|deliverables?|actual(?: behavior| result)?|observed|open questions?|questions?)\s*:\s*(.*)$/i.exec(
        line,
      );
    if (heading) {
      const [, label, value] = heading;
      if (/actual|observed/i.test(label)) {
        actual = value;
        target = undefined;
        continue;
      }
      target = /expected|criteria|done/i.test(label)
        ? checks
        : /question/i.test(label)
          ? questions
          : requirements;
      if (value) target.push(value);
      continue;
    }
    const bullet = /^(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
    if (bullet && target) target.push(bullet[1]);
    else {
      target = undefined;
      if (line.endsWith("?")) questions.push(line);
    }
  }
  const subject =
    t.title
      .replace(
        /^(?:(?:define success for|implement|verify|(?:create |draft )?(?:a )?plan for|research|investigate|evaluate)\s+)+/i,
        "",
      )
      .trim() || t.title;
  const research =
    /^(?:research|investigate|compare|evaluate|assess|explore)\b/i.test(
      t.title,
    ) ||
    /^(?:research|investigate|compare|evaluate|assess|explore)\b/i.test(
      lines[0] ?? "",
    );
  const claims = [
    ...new Set(
      (t.title + " " + t.description).match(
        /\b(?:(?:completely|totally|fully|entirely|absolutely)\s+[\w-]+|(?:zero|no|0)\s+(?:risk|downside|harm|defects?|failures?|downtime)|always|never|100\s*%)/gi,
      ) ?? [],
    ),
  ];
  return {
    subject,
    actual,
    checks,
    questions,
    work: [...requirements, ...open],
    research:
      research ||
      !!questions.length ||
      (!!claims.length &&
        !actual &&
        !checks.length &&
        !requirements.length &&
        !open.length),
    claims,
  };
}
type Facts = ReturnType<typeof taskFacts>;
export function analysis(
  agent: Agent,
  skills: Skill[],
  task: Task,
  peers: Task[],
  facts: Facts,
) {
  const { subject, work, questions, actual, checks, claims } = facts;
  const children = peers.filter(
    (p) => p.parentId === task.id && p.state === "Active",
  );
  const waiting = peers.filter(
    (p) =>
      task.dependencies.includes(p.id) &&
      (p.stage !== "Done" || p.state !== "Active"),
  );
  const { specialty } = focusFor(agent);
  const missing = claims.length
    ? claims.map((c) => "“" + c + "”").join(", ")
    : subject;
  const lines: string[] = [];
  switch (specialty) {
    case "Planner":
      if (work.length)
        lines.push("Requested deliverables · " + work.join(" · "));
      if (children.length)
        lines.push(
          "Already planned · " +
            children.map((c) => c.key + " " + c.title).join(" · "),
        );
      if (!work.length && !children.length)
        lines.push(
          facts.research
            ? "Research decision · What evidence would justify proceeding with " +
                subject +
                "?"
            : "Scope decision · What observable result would complete " +
                subject +
                "?",
        );
      break;
    case "Supervisor":
      lines.push(
        children.length +
          " linked steps · " +
          children.filter((c) => c.stage === "Done").length +
          " done · " +
          children.filter((c) => !c.owner && c.stage !== "Done").length +
          " unassigned and open.",
      );
      if (!task.owner)
        lines.push("No one owns the handoff for " + subject + ".");
      break;
    case "Researcher":
      lines.push(
        ...(questions.length
          ? questions
          : ["What evidence would support or contradict " + missing + "?"]
        ).map((q) => "Open question · " + q),
      );
      lines.push(
        "Evidence needed · Identify a source, how it was measured and what would change the decision for " +
          subject +
          ".",
      );
      break;
    case "Developer":
      lines.push(
        actual
          ? "Reproduce · " + actual
          : "First increment · " + (work[0] ?? subject),
      );
      if (checks[0]) lines.push("Expected result · " + checks[0]);
      else
        lines.push(
          "Missing example · Which input should produce which output?",
        );
      break;
    case "Reviewer":
      lines.push(
        ...(checks.length ? checks : work).map((c) =>
          checks.length
            ? "Acceptance check · " + c
            : "Missing pass condition · " + c,
        ),
      );
      if (!checks.length && !work.length)
        lines.push(
          "No explicit pass condition for " +
            missing +
            ". Ask for a measurable threshold and a counterexample.",
        );
      break;
    case "Security":
      lines.push(
        "Access review · Who needs access to " +
          subject +
          "? Which operation must remain unavailable to everyone else?",
      );
      if (!task.team)
        lines.push(
          "No team is assigned. Confirm who owns the permission decision.",
        );
      break;
    case "Documentation":
      lines.push(
        "Worked example · " + (work[0] ?? subject),
        checks[0]
          ? "What the reader should see · " + checks[0]
          : "Missing example result · What should the reader see after this step?",
      );
      break;
    case "Analyst":
      lines.push(
        "Baseline · " +
          (actual || "No current measurement supplied for " + subject),
        "Target · " +
          (checks[0] || "Define a measurement and threshold for " + missing),
      );
      break;
    case "Custom":
      for (const skill of skills.filter((s) => agent.skills.includes(s.id)))
        lines.push(
          skill.name +
            " · " +
            skill.description.replaceAll("{task}", () => subject),
        );
  }
  if (claims.length)
    lines.push(
      "Unverified wording · " +
        missing +
        ". Define the limits of this claim and the evidence needed before relying on it.",
    );
  if (waiting.length)
    lines.push(
      "Blocked by · " + waiting.map((t) => t.key + " " + t.title).join(" · "),
    );
  if (agent.instructions)
    lines.push("Agent instructions · " + agent.instructions);
  return lines
    .slice(0, 20)
    .map((line) => (line.length > 1200 ? line.slice(0, 1199) + "…" : line));
}

// Built-in skills may omit an already-defined phase or expand into several
// specific checks. A custom skill always keeps its author's exact template.
export function skillSteps(
  skill: Skill,
  task: Task,
  f: Facts,
  selected: string[],
): { title: string; detail: string }[] {
  const { subject, work, questions, actual, checks, research, claims } = f;
  switch (skill.id) {
    case "scope":
      if (actual)
        return [
          {
            title: "Reproduce “" + actual + "”",
            detail:
              "Record the starting conditions and observed behavior before making changes.",
          },
        ];
      if (research)
        return [
          {
            title:
              claims.length && !questions.length
                ? "Define what “" + claims[0] + "” would mean for " + subject
                : "Clarify the intended use of " + subject,
            detail: claims.length
              ? "Separate the requested behavior from unverified claims · " +
                claims.join(", ")
              : "State the decision that this research must inform and the questions it cannot settle.",
          },
        ];
      if (
        checks.length &&
        work.length &&
        selected.includes("deliver") &&
        selected.includes("verify")
      )
        return [];
      break;
    case "research":
      if (questions.length)
        return questions.map((title) => ({
          title,
          detail:
            "Find evidence for and against each answer. Record the source and confidence.",
        }));
      if (research)
        return [
          {
            title: "Compare evidence for " + subject,
            detail:
              "Distinguish documented facts from assumptions and list missing sources.",
          },
        ];
      break;
    case "deliver":
      if (work.length)
        return work.map((title) => ({
          title,
          detail:
            "Record what changed for “" +
            title +
            "” and the evidence a reviewer can check.",
        }));
      if (actual && checks.length)
        return [
          {
            title: task.title,
            detail:
              "Change the observed behavior “" +
              actual +
              "” to meet the stated expectation · " +
              checks.join(" · "),
          },
        ];
      if (research)
        return (
          questions.length && !selected.includes("research")
            ? questions
            : ["Identify the minimum requirements for " + subject]
        ).map((title) => ({
          title,
          detail:
            "For each proposed requirement, record a source, an uncertainty and the evidence still needed. Leave the design open.",
        }));
      return [
        {
          title: skill.step.replaceAll("{task}", () => task.title),
          detail: "Complete this work and record evidence for review.",
        },
      ];
    case "verify":
      if (checks.length)
        return checks.map((check) => ({
          title: "Check that " + check,
          detail:
            (actual ? "Starting behavior · " + actual + "\n" : "") +
            "Record a passing example and a case that fails this condition.",
        }));
      if (research)
        return [
          {
            title:
              claims.length && !questions.length
                ? "List evidence missing for “" + claims[0] + "”"
                : "Identify unresolved decisions for " + subject,
            detail:
              "List unsupported assumptions, questions requiring expert review and reasons to pause.",
          },
        ];
      break;
  }
  return [
    {
      title: skill.step.replaceAll("{task}", () => task.title),
      detail: skill.description,
    },
  ];
}
