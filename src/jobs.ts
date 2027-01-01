export type ReminderInput = {
  local: string;
  zone: string;
  repeat: "once" | "daily" | "weekly";
};
export type Reminder = ReminderInput & {
  firstDue: number;
  nextDue: number | null;
  lastDue: number | null;
};
export type JobEvent =
  | "Parallel execution enabled"
  | "Parallel execution disabled"
  | JobState
  | "Scheduled"
  | "Reminder cleared"
  | "Reminder due"
  | "Paused"
  | "Resumed"
  | "Reminders suspended"
  | "Reminders enabled"
  | "Retry queued";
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
  paused: boolean;
  blocked: string;
  waitReason: string;
  reminder?: Reminder;
  retryOf?: number;
  retryId?: number;
  canRetry: boolean;
  canPause: boolean;
  canSchedule: boolean;
  canPreview: boolean;
  needsText: boolean;
  events: { state: JobEvent; by: string; created: number }[];
};
export type QueuePage = {
  jobs: JobSummary[];
  busy: boolean;
  capacity: {
    exclusive: boolean;
    model: boolean;
    vm: boolean;
    enabled: boolean;
    revision: number;
  };
  settings: { enabled: boolean; revision: number; owner: boolean };
  due: number;
  recovery?: string;
  before?: number;
};

export type QueueGroup = "queued" | "running" | "history";
export type GraphJob = Pick<
  JobSummary,
  "id" | "taskId" | "state" | "kind" | "attemptId" | "outcome"
> & {
  status: string;
  reason: string;
};
export function jobStatus(
  job: Pick<
    JobSummary,
    "state" | "paused" | "reminder" | "blocked" | "waitReason"
  >,
) {
  if (job.state !== "Queued") return job.state;
  if (job.paused) return "Paused";
  if (job.reminder && !job.reminder.lastDue) return "Scheduled";
  if (job.blocked) return "Blocked";
  if (job.waitReason) return "Waiting";
  return job.reminder?.lastDue ? "Reminder due" : job.state;
}
