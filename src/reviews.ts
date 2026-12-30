import type { NoteRef } from "./memory";

export type ExchangeKind = "review" | "delegation";
export type ReviewRequest = {
  kind?: ExchangeKind;
  recipientVersion?: number;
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
  kind: ExchangeKind;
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
  answer?: { summary: string[]; stale: boolean };
  notes: NoteRef[];
};

type Recipient = {
  id: string;
  route: string[];
  version: number;
  retry: boolean;
};
export type ReviewHistory = {
  delegates: Recipient[];
  parentId: number;
  slots: number;
  reviewers: Recipient[];
  attempts: ReviewAttempt[];
};
