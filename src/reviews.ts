import type { NoteRef } from "./memory";

export type ReviewRequest = {
  parentId: number;
  recipientId: string;
  mode: "rules" | "ollama";
  question: string;
  notes?: NoteRef[];
  requestId: string;
};

export type ReviewPreview = {
  version: number;
  ticket: string;
  model: string;
  content: string;
  requester: string;
  source: string[];
  route: string[];
  remaining: number;
};

export type ReviewAttempt = {
  id: number;
  recipientId: string;
  route: string[];
  version: number;
  requester: string;
  question: string;
  model: string;
  created: number;
  completed: number | null;
  status: "Running" | "Answered" | "Failed" | "Discarded";
  reason: string | null;
  replyId: number | null;
  notes: NoteRef[];
};

export type ReviewHistory = {
  parentId: number;
  slots: number;
  reviewers: { id: string; route: string[]; version: number; retry: boolean }[];
  attempts: ReviewAttempt[];
};
