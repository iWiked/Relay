import type { NoteRef } from "./memory";
import type { ModelUsage } from "./agents";
export type WorkerPolicy = {
  enabled: boolean;
  revision: number;
  briefs?: boolean;
};
export type BriefText = {
  findings: string;
  openQuestions: string;
  nextSteps: string;
};
export type BriefAttempt = {
  id: number;
  requestId?: string;
  agentId: string;
  agent: string;
  by: string;
  model: string;
  created: number;
  finished: number | null;
  status: "Running" | "Cancelled" | "Failed" | "Discarded" | "Completed";
  attempt: number;
  retryOf: number | null;
  resultId: number | null;
  canCancel: boolean;
  canRetry: boolean;
  notes: NoteRef[];
  reason: string;
};
export type BriefInput = ChecklistInput & { retryOf?: number };
export type BriefPreview = {
  ticket: string;
  content: string;
  model: string;
  remaining: number;
  attempt: number;
  route: string[];
};
export type ChecklistInput = {
  taskId: number;
  revision: number;
  agentId: string;
  version: number;
  criterion: string;
  includeDescription: boolean;
  requestId: string;
  notes?: NoteRef[];
};
export type ChecklistItem = { text: string; sources: string[] };
export type WorkerSource = {
  runId: number;
  step: number;
  title: string;
  parentKey: string;
};
type Revision = { id: number; revision: number };
export type Checklist = {
  inputs: {
    planId: number;
    step: number;
    policy: number;
    project: number;
    workspaceLimit: number;
    projectLimit: number;
    agents: { id: string; name: string; version: number }[];
    task: Revision;
    parent: Revision | null;
    dependencies: Revision[];
  };
  agent: string;
  agentId: string;
  version: number;
  route: string[];
  title: string;
  checks: ChecklistItem[];
  noteSourceRevisions?: (number | null)[];
  notes?: NoteRef[];
  brief?: {
    text: BriefText;
    usage: ModelUsage;
    settingsRevision: number;
    attemptId: number;
  };
  includeDescription: boolean;
};
export type ChecklistPreview = {
  ticket: string;
  result: Checklist;
  goal: string;
  priority: string;
  description: string;
  instructions: string;
  skills: string[];
};
export type WorkerRecord = Checklist & {
  id: number;
  created: number;
  by: string;
  revision: number;
  stale: string;
  decision: null | {
    accepted: boolean;
    by: string;
    at: number;
    reason: string;
  };
};
export type WorkerActivity = {
  enabled: boolean;
  canAssign: boolean;
  taskId: number;
  revision: number;
  title: string;
  source: WorkerSource | null;
  blocker: string;
  workers: {
    id: string;
    name: string;
    version: number;
    reason: string;
    briefReason: string;
  }[];
  briefs: boolean;
  model: string;
  attempts: BriefAttempt[];
  history: WorkerRecord[];
};
