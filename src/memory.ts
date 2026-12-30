export const retentionDays = [0, 7, 30, 90] as const;
export type RetentionDays = (typeof retentionDays)[number];
export const noteLimit = 100;
export const noteLength = 500;
// Replacement changes the ID. A retention cut can also change the deadline
// in place, so use that timestamp as the revision of this immutable note.
export type NoteRef = { id: number; revision: number };
export type MemoryNote = NoteRef & {
  agentId: string | null;
  sourceId: number | null;
  sourceKey: string | null;
  author: string;
  created: number;
  expires: number;
  // Inactive sources are still counted and can be forgotten.
  text: string | null;
};
export type MemorySnapshot = {
  projectId: number;
  revision: number;
  days: RetentionDays;
  now: number;
  agents: { id: string; name: string }[];
  notes: MemoryNote[];
};
export type RetentionPreview = {
  ticket: string;
  days: RetentionDays;
  remove: number;
  shorten: number;
};

export const selectionLimit = 4;
export type LocalPreview = { ticket: string; model: string; content: string };
export type NoteSource = {
  id: number;
  title: string;
  detail: string[];
  available: boolean;
};
