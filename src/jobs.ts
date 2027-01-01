export type JobKind =
  | "Research brief"
  | "Code draft"
  | "Draft review"
  | "Correction"
  | "Fixture test";
export type JobState =
  | "Queued"
  | "Running"
  | "Stopping"
  | "Cancelled"
  | "Completed"
  | "Failed"
  | "Discarded"
  | "Interrupted";
export type JobSummary = {
  id: number;
  revision: number;
  taskId: number;
  title: string;
  runId: number;
  kind: JobKind;
  agent: string;
  by: string;
  state: JobState;
  outcome: string;
  attemptId: number | null;
  created: number;
  canCancel: boolean;
  canPreview: boolean;
  needsText: boolean;
  events: { state: JobState; by: string; created: number }[];
};
export type QueuePage = {
  jobs: JobSummary[];
  busy: boolean;
  recovery?: string;
  before?: number;
};
