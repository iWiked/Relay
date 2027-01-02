import type { Step } from "../src/agents";
import type { Task } from "../src/model";
import { Invalid } from "./identity";

const prefix = /^\s*(?:(?:step|stage|phase)\s+)?(\d+)[.):-]\s+/i;
function words(text: string) {
  return new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter(
        (w) =>
          w.length >= 3 &&
          ![
            "the",
            "and",
            "for",
            "with",
            "from",
            "into",
            "stage",
            "step",
            "review",
            "design",
            "create",
            "check",
            "build",
            "prepare",
            "make",
            "write",
            "draft",
          ].includes(w),
      ),
  );
}
function name(text: string) {
  return text.replace(prefix, "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Only replace an exact, untouched block previously approved for this child.
// A user's edits to the block or surrounding notes are never discarded.
export function retainedText(text: string, previous?: string) {
  if (previous && (text === previous || text.endsWith("\n\n" + previous)))
    return text.slice(0, -previous.length).trimEnd();
  return text;
}
export function mergedDescription(child: Task, step: Step) {
  const text = child.description.slice(
    0,
    child.description.length - (step.target?.replaceLength ?? 0),
  );
  return text.includes(step.description)
    ? text
    : [text, step.description].filter(Boolean).join("\n\n");
}

// Targets are selected from authorized live children only, never from model IDs.
// A matching ordinal alone is not evidence that two tasks describe the same work.
export function reconcile(
  steps: Step[],
  children: Task[],
  eligible: (child: Task) => boolean,
  prior: Map<number, string>,
) {
  const seen = new Set<number>();
  const result = steps.map((s): Step => {
    const ordinal = prefix.exec(s.title)?.[1];
    const candidates = children.filter((child) => {
      const number = prefix.exec(child.title)?.[1];
      return (
        (ordinal && number === ordinal) || name(s.title) === name(child.title)
      );
    });
    if (!candidates.length) return s;
    const child = candidates[0];
    if (!eligible(child))
      throw new Invalid(
        "A matching subtask is outside this agent’s scope. Review the related tasks.",
        409,
      );
    const source = words(
      s.title + " " + s.description.split("\n\nDeliverable")[0],
    );
    const childWords = words(child.title);
    const overlaps = [...childWords].filter((w) => source.has(w)).length;
    if (
      candidates.length !== 1 ||
      (!!ordinal &&
        prefix.test(child.title) &&
        prefix.exec(child.title)?.[1] !== ordinal) ||
      seen.has(child.id) ||
      (name(s.title) !== name(child.title) &&
        (overlaps < 2 ||
          (overlaps < childWords.size * 0.6 &&
            !name(child.title).startsWith(name(s.title) + " "))))
    ) {
      throw new Invalid(
        "Ambiguous subtask match for “" +
          s.title +
          "”. Align stage numbers and titles before planning.",
        409,
      );
    }
    seen.add(child.id);
    const retained = retainedText(child.description, prior.get(child.id));
    const replaceLength = child.description.length - retained.length;
    if (
      child.stage !== "Done" &&
      !replaceLength &&
      s.content &&
      child.description.includes("\n\nDeliverable · ") &&
      !child.description.includes(s.description)
    ) {
      throw new Invalid(
        "The stage fields on " +
          child.key +
          " differ from the approved text. Reconcile the manual edits before replacing this block.",
        409,
      );
    }
    return {
      ...s,
      title: child.title,
      target: {
        id: child.id,
        key: child.key,
        revision: child.revision,
        ...(replaceLength && child.stage !== "Done" ? { replaceLength } : {}),
        action: child.stage === "Done" ? "Keep" : "Update",
      },
    };
  });
  for (const step of result) {
    if (!step.target || step.target.action === "Keep") continue;
    const child = children.find((t) => t.id === step.target!.id)!;
    const merged = mergedDescription(child, step);
    if (merged.length > 10000)
      throw new Invalid(
        "The revised description is too long. Shorten the existing subtask or split the stage.",
        409,
      );
    if (child.description === merged) step.target.linksOnly = true;
    if (
      child.description === merged &&
      step.needs.every((i) =>
        child.dependencies.includes(result[i].target?.id ?? 0),
      )
    )
      step.target.action = "Keep";
  }
  return result;
}
