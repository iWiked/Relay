import { templates, type Definition, type Specialty } from "./agents";

// A specialty describes the result. It never grants tools or permissions.
const profiles = {
  Planner: [
    "Delivery plan",
    "Identify the smallest useful outcome, what blocks it and what can run in parallel.",
    "What can we cut or reorder to deliver the first usable result sooner?",
  ],
  Supervisor: [
    "Coordination brief",
    "Find ownership gaps and blocked handoffs. Explain which decision unlocks the next person.",
    "Where is this work most likely to stall and what decision would unblock it?",
  ],
  Researcher: [
    "Evidence brief",
    "Compare plausible options and separate supplied evidence from assumptions. Name the most useful missing fact.",
    "Which questions should we resolve first? For each, name the evidence that would help. Leave unknowns open.",
  ],
  Developer: [
    "Implementation approach",
    "Explain the smallest change that would meet the requirement. Include an example input, expected output and an edge case. Do not invent codebase details.",
    "How would you implement this, and which edge case would you handle first?",
  ],
  Reviewer: [
    "Acceptance review",
    "Test the stated requirements against concrete scenarios. Prioritize missing or ambiguous acceptance checks and their expected results.",
    "Which stated requirements are ambiguous? Quote each one and ask for a concrete pass condition.",
  ],
  Security: [
    "Access and data review",
    "Identify who should be allowed to do what, which data is sensitive and how to verify the boundary safely.",
    "What access decisions and data handling rules need to be explicit here?",
  ],
  Documentation: [
    "User guide",
    "Draft an example a user can follow. Include prerequisites, observable results and a recovery step. Flag unknown UI details.",
    "Write a short worked example for someone using this for the first time.",
  ],
  Analyst: [
    "Measurement plan",
    "Define a measurable outcome, baseline, comparison and decision threshold. Mark missing values instead of guessing.",
    "What should we measure to decide whether this change helped?",
  ],
  Custom: [
    "Specialist advice",
    "Use the chosen skills and instructions to answer the task directly. State any missing information.",
    "What is the most useful result you can give me for this task?",
  ],
} satisfies Record<Specialty | "Custom", [string, string, string]>;

export function focusFor(agent: Pick<Definition, "specialty" | "skills">) {
  // Older agents stored skills without the template that created them.
  const specialty: Specialty | "Custom" =
    agent.specialty ??
    templates.find(
      (t) =>
        t.skills.length === agent.skills.length &&
        t.skills.every((id) => agent.skills.includes(id)),
    )?.name ??
    "Custom";
  const [output, purpose, question] = profiles[specialty];
  return { specialty, output, purpose, question };
}
