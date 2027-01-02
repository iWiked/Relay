import type { NoteRef } from "./memory";
import { z } from "zod";
import { priorities } from "./model";

export const autonomy = [
  "Disabled",
  "Assistant",
  "Planner",
  "Supervised",
  "Autonomous",
] as const;
// Higher levels are part of the design, never valid runtime capabilities in Phase 3.1.
export const level = z.number().int().min(0).max(2);
const name = z.string().trim().min(1).max(64);
export const phases = ["Prepare", "Work", "Verify"] as const;
export const skillInput = z.strictObject({
  name,
  phase: z.enum(phases),
  step: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(600),
});
export type Skill = z.infer<typeof skillInput> & { id: string };
export const specialties = [
  "Planner",
  "Supervisor",
  "Researcher",
  "Developer",
  "Reviewer",
  "Security",
  "Documentation",
  "Analyst",
] as const;
export type Specialty = (typeof specialties)[number];
export const agentInput = z.strictObject({
  name,
  level,
  instructions: z.string().trim().max(1000),
  specialty: z.enum(specialties).optional(),
  supervisor: z.boolean(),
  checklist: z.boolean().optional(),
  brief: z.boolean().optional(),
  codeDraft: z.boolean().optional(),
  codeReview: z.boolean().optional(),
  reportsTo: z.string().max(64),
  team: z.string().max(100),
  skills: z
    .array(name)
    .min(1)
    .max(8)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Select each skill once.",
    ),
  onCreate: z.boolean(),
  everyHours: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(24),
    z.literal(168),
  ]),
  priority: z.union([z.literal(""), z.enum(priorities)]),
  cooldown: z.number().int().min(0).max(1440),
  dailyLimit: z.number().int().min(1).max(50),
});
export type Definition = z.infer<typeof agentInput>;
export type Agent = Definition & { id: string; version: number };
export type Policy = { revision: number; limit: number; supervisor: string };
export type Library = {
  agents: Agent[];
  skills: Skill[];
  workspace: Policy;
  project: Policy;
};
export type Step = {
  content?: import("./plan-content").StageContent;
  phase: Skill["phase"];
  title: string;
  description: string;
  needs: number[];
  target?: {
    id: number;
    revision: number;
    key: string;
    action: "Keep" | "Update";
    replaceLength?: number;
    linksOnly?: boolean;
  };
};
export type Trigger =
  "Delegation" | "Peer review" | "Manual" | "Task created" | "Schedule";
export type Activation =
  | "question.delegated"
  | "review.requested"
  | "run.requested"
  | "schedule.due"
  | "task.created";
export type RunEvent =
  Activation | "supervisor.routed" | "plan.proposed" | "advice.ready";
export type AISettings = {
  model: string;
  revision: number;
  dailyLimit: number;
  used: number;
};
export type CloudBudget = {
  limitMicros: number;
  usedMicros: number;
  reserveMicros: number;
  model: string;
};
export type Preview = { ticket: string; content: string; budget: CloudBudget };
export type ModelUsage = {
  provider: "Ollama" | "OpenAI";
  costMicros?: number;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
};
export type PlanReview = {
  reviewer: "Reviewer";
  coverage: string;
  links: number;
  warnings: string[];
};
export type Proposal = {
  assumptions?: import("./plan-content").Assumption[];
  selfReview?: PlanReview;
  supersededBy?: number;
  supersedes?: number[];
  revisedFrom?: number;
  answerFrom?: number;
  subtaskCount?: number;
  parentContext?: { id: number; revision: number; key: string };
  analysis?: { specialty: Specialty | "Custom"; question?: string };
  reviewOf?: number;
  delegationOf?: number;
  notes?: NoteRef[];
  usage?: ModelUsage;
  agent: string;
  version: number;
  source: string;
  title: string;
  trigger: Trigger;
  by: string;
  route: string[];
  summary: string[];
  steps: Step[];
  events: RunEvent[];
};
export function parentRunId(run: Proposal) {
  return run.reviewOf ?? run.delegationOf;
}
export type Run = Proposal & {
  id: number;
  taskId: number;
  agentId: string;
  created: number;
  state: "Suggested" | "Pending" | "Approved" | "Rejected" | "Superseded";
  stale: boolean;
  decision: null | {
    by: string;
    at: number;
    created: number[];
    assumptionsConfirmed?: boolean;
    destination?: "Backlog" | "To Do";
    targets?: (number | null)[];
    skipped?: number[];
    updated?: number[];
  };
};
export type AgentPanel = Library & {
  workers: import("./work").WorkerPolicy;
  ai: AISettings;
  cloud?: CloudBudget;
  runs: Run[];
  versions: Agent[];
  triggerErrors: Record<string, string>;
};
export const baseSkills: Skill[] = [
  {
    id: "scope",
    name: "Scope",
    phase: "Prepare",
    step: "Define success for {task}",
    description:
      "Write the acceptance criteria and identify dependencies before starting.",
  },
  {
    id: "research",
    name: "Research",
    phase: "Prepare",
    step: "Gather evidence for {task}",
    description:
      "Collect sources and compare possible approaches. Record trade-offs and open questions.",
  },
  {
    id: "deliver",
    name: "Implementation",
    phase: "Work",
    step: "Implement {task}",
    description:
      "Complete the agreed work and record the result. An unchecked Markdown checklist in the parent splits this into parallel tasks.",
  },
  {
    id: "verify",
    name: "Review",
    phase: "Verify",
    step: "Verify {task}",
    description:
      "Check each acceptance criterion and record results, outstanding issues and any follow-up.",
  },
  {
    id: "security",
    name: "Security review",
    phase: "Verify",
    step: "Review access controls for {task}",
    description:
      "Confirm permission boundaries and check that sensitive information is protected.",
  },
  {
    id: "docs",
    name: "Documentation",
    phase: "Work",
    step: "Document {task}",
    description:
      "Describe the intended audience, setup steps, and a worked example.",
  },
  {
    id: "measure",
    name: "Analysis",
    phase: "Work",
    step: "Measure outcomes for {task}",
    description:
      "Compare current and desired outcomes, then summarize the biggest gaps.",
  },
];
export const templates: { name: Specialty; skills: string[] }[] = [
  { name: "Planner", skills: ["scope", "deliver", "verify"] },
  { name: "Supervisor", skills: ["scope", "research", "verify"] },
  { name: "Researcher", skills: ["research", "docs"] },
  { name: "Developer", skills: ["deliver", "verify"] },
  { name: "Reviewer", skills: ["verify"] },
  { name: "Security", skills: ["security"] },
  { name: "Documentation", skills: ["docs", "verify"] },
  { name: "Analyst", skills: ["research", "measure"] },
];
export function fromTemplate(index: number): Definition {
  const template = templates[index];
  return {
    name: template?.name ?? "",
    specialty: template?.name,
    level: 2,
    instructions: "",
    supervisor: template?.name === "Supervisor",
    reportsTo: "supervisor",
    team: "",
    skills: template?.skills ?? [],
    onCreate: false,
    everyHours: 0,
    priority: "",
    cooldown: 5,
    dailyLimit: 10,
  };
}
export const defaults: Agent[] = [
  {
    ...fromTemplate(1),
    id: "supervisor",
    version: 1,
    name: "Project supervisor",
    reportsTo: "",
  },
  { ...fromTemplate(0), id: "planner", version: 1 },
];
export function lineage(agent: Agent, agents: Agent[]) {
  const path = [agent];
  while (path[0].reportsTo) {
    const next = agents.find((a) => a.id === path[0].reportsTo);
    if (
      !next?.supervisor ||
      path.some((a) => a.id === next.id) ||
      path.length >= 4
    )
      return [];
    path.unshift(next);
  }
  return path[0].id === "supervisor" ? path : [];
}
export function effective(agent: Agent, library: Library) {
  const chain = lineage(agent, library.agents);
  return chain.length
    ? Math.min(
        2,
        library.workspace.limit,
        library.project.limit,
        ...chain.map((a) => a.level),
      )
    : 0;
}
