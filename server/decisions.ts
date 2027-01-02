import type { Step } from "../src/agents";
import type { Task } from "../src/model";
import { taskFacts } from "./task-focus";

type Text = Pick<Task, "title" | "description">;
type Point = {
  phrase: string;
  question: string;
  title: string;
  draft: string;
  done: string;
};

// For early research, retain the user's exact behavior, exclusion and claim.
// Never infer how an unspecified product works from its name.
export function decisions(task: Text, parent?: Text): Point[] {
  const facts = taskFacts(task);
  if (
    !facts.research ||
    facts.questions.length ||
    facts.work.length ||
    facts.actual ||
    facts.checks.length
  )
    return [];
  const sources = [task.description, parent?.description ?? ""];
  function phrase(pattern: RegExp) {
    return sources
      .map((s) => pattern.exec(s)?.[1]?.trim())
      .find((s) => s && s.length <= 100);
  }
  // Prefer a user activity over project-team wording such as “we can design”.
  const action =
    phrase(
      /\b(?:you|users?|people|customers?|members?|operators?|they)\s+(?:can|should be able to|must be able to|need to|want to)\s+([^.!?;,\n]+?)(?=\s+(?:with|without|that|but|so that|while)\b|[.!?;,\n]|$)/i,
    ) ??
    phrase(
      /\bwe\s+(?:can|should be able to|must be able to|need to|want to)\s+([^.!?;,\n]+?)(?=\s+(?:with|without|that|but|so that|while)\b|[.!?;,\n]|$)/i,
    );
  const exclusion = phrase(
    /\b((?:no(?!\s+(?:risk|harm|downside|downtime|defects?|failures?)\b)|without|excluding|must not)\s+[^.!?;,\n]+?)(?=\s+(?:etc|and|or|but|while|that)\b|[.!?;,\n]|$)/i,
  );
  const claims = [...facts.claims, ...(parent ? taskFacts(parent).claims : [])];
  const claim = claims.find((s) => /^(?:0|zero|no) /i.test(s)) ?? claims[0];
  const points: Point[] = [];
  const pair = action?.split(/\s+and\s+/i);
  if (action)
    points.push({
      phrase: action,
      title: "Write a user scenario for “" + action + "”",
      question:
        "Which part of “" +
        action +
        "” must the user experience, and what would count as a failed attempt?",
      draft:
        "As a user I want to " +
        action +
        (exclusion ? " while respecting “" + exclusion + "”" : "") +
        ". " +
        (pair?.length === 2
          ? "Would being able to " +
            pair[0] +
            " but unable to " +
            pair[1] +
            " fail the requirement?"
          : "Seeing a description of this action is insufficient. The user must be able to complete it."),
      done: "A reader can distinguish one successful use from a near miss using the observable difference in the scenario.",
    });
  if (exclusion)
    points.push({
      phrase: exclusion,
      title: "Set the boundary for “" + exclusion + "”",
      question:
        "What exactly does “" +
        exclusion +
        "” cover, and which evidence would confirm it?",
      draft:
        "Requirement · " +
        exclusion +
        ". Mark a proposal as unverified if its only evidence is a statement that it meets “" +
        exclusion +
        "”. Record the source, what it covers and any gaps before accepting it.",
      done: "Name what is covered, what would violate the exclusion and who can verify the evidence. Leave the status unverified until evidence is reviewed.",
    });
  if (claim)
    points.push({
      phrase: claim,
      title: "Replace “" + claim + "” with one checkable condition",
      question:
        "Which specific outcome does “" +
        claim +
        "” refer to, and under what conditions could it fail?",
      draft:
        "Unverified goal · " +
        claim +
        ". " +
        (exclusion
          ? "Even if “" +
            exclusion +
            "” is verified, that alone does not establish “" +
            claim +
            "”. Record a separate failure case for the broader claim."
          : "A single successful example does not establish this broader claim. Record a situation where the outcome could change."),
      done: "Record a concrete failure case, how it could be detected and what needs qualified review. Keep the broader claim open.",
    });
  return points.length >= 2 ? points : [];
}

export function decisionPlan(points: Point[], questions?: string[]) {
  const steps: Step[] = points.map((p, i) => ({
    phase: "Work",
    title: p.title,
    needs: [],
    description:
      (questions?.[i] ?? p.question) +
      "\n\nDraft · " +
      p.draft +
      "\n\nDone when · " +
      p.done,
  }));
  return {
    steps,
    summary: [
      "Decisions to record · " +
        points.map((p) => "“" + p.phrase + "”").join(" · "),
      "Review each draft before choosing a design. Claims remain unverified.",
    ],
  };
}
