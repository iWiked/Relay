export const retentionDays = [0, 7, 30, 90] as const;
export type RetentionDays = (typeof retentionDays)[number];
export const noteLimit = 100;
export const noteLength = 500;
export type MemoryNote = {
  id: number;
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
