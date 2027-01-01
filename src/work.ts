import type { TestConfig, TestReport } from "./fixture";
import type { NoteRef } from "./memory";
import type { ModelUsage } from "./agents";
export type Exercise = {
  version: string;
  file: string;
  instructions: string;
  starter: string;
};
export type ChangeLine = { kind: "same" | "removed" | "added"; text: string };
export type WorkerPolicy = {
  tests?: boolean;
  runner?: TestConfig;
  drafts?: boolean;
  enabled: boolean;
  revision: number;
  briefs?: boolean;
};
export type BriefText = {
  findings: string;
  openQuestions: string;
  nextSteps: string;
};
export type Excerpt = {
  sourceId: number;
  revision: number;
  start: number;
  end: number;
  text: string;
};
export type Transfer = {
  excerpt: Excerpt;
  by: string;
  created: number;
  agentId: string;
  agent: string;
  sourceAgent: string;
  resultId: number | null;
};
export type ReviewTarget = {
  sourceId: number;
  revision: number;
  testId: number | null;
};
export type DraftAdvice = {
  diagnosis: string;
  recommendation: string;
  verification: string;
};
export type DraftReview = ReviewTarget & {
  version: number;
  route: string[];
  stale?: boolean;
  advice?: DraftAdvice;
  usage?: ModelUsage;
};
export type Correction = {
  reviewId?: number;
  sourceId: number;
  revision: number;
  testId: number;
};
export type WorkerTrace = {
  step: number;
  taskId: number;
  id: number;
  agent: string;
  by: string;
  kind: "Brief" | "Checklist" | "Code draft" | "Draft attempt" | "Draft review";
  reviewTarget?: ReviewTarget;
  tests?: TestReport[];
  draftAttempt?: Pick<
    BriefAttempt,
    | "id"
    | "model"
    | "fixtureVersion"
    | "status"
    | "reason"
    | "retryOf"
    | "correction"
    | "created"
  >;
  stale: string;
  decision: WorkerRecord["decision"];
  transfer?: Transfer;
  attempts: string[];
};
export type BriefAttempt = {
  review?: DraftReview;
  correction?: Correction;
  fixtureVersion?: string;
  handoffSource?: number;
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
export type BriefInput = ChecklistInput & {
  reviewTarget?: ReviewTarget;
  correction?: Correction;
  retryOf?: number;
  fixtureVersion?: string;
};
export type BriefPreview = {
  fixture?: Exercise;
  ticket: string;
  content: string;
  model: string;
  remaining: number;
  attempt: number;
  route: string[];
};
export type ChecklistInput = {
  handoff?: Excerpt;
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
  draft?: {
    correction?: Correction & { attempt: number };
    fixture: Exercise;
    body: string;
    usage: ModelUsage;
    settingsRevision: number;
    attemptId: number;
  };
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
  tests?: TestReport[];
  changes?: ChangeLine[];
  correctionAttempts?: number;
  handoff?: Transfer;
  outgoing?: Transfer;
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
  loop?: import("./loop").Loop;
  loopCheckpoint?: string;
  testing: TestConfig & { canTest: boolean };
  enabled: boolean;
  canAssign: boolean;
  taskId: number;
  revision: number;
  title: string;
  source: WorkerSource | null;
  blocker: string;
  canWait?: boolean;
  workers: {
    id: string;
    name: string;
    version: number;
    reason: string;
    briefReason: string;
    draftReason: string;
    reviewReason: string;
  }[];
  briefs: boolean;
  fixture?: Exercise;
  model: string;
  attempts: BriefAttempt[];
  history: WorkerRecord[];
};
