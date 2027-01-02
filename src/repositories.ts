import { z } from "zod";
import type { Decision, RepositoryAction } from "./access";

const id = z.number().int().positive();
const ref = { id, revision: id };
const project = { ...ref, project: id };
export const filePath = z
  .string()
  .min(1)
  .max(400)
  .refine(
    (p) =>
      p
        .split("/")
        .every(
          (s) => /^[A-Za-z0-9_.@ +()-]+$/.test(s) && s !== "." && s !== "..",
        ),
    "Enter a relative file path.",
  );
export const repositoryCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("authorize") }),
  z.strictObject({ op: z.literal("forget") }),
  z.strictObject({ op: z.literal("connect"), installation: id, github: id }),
  z.strictObject({ op: z.literal("disconnect"), ...ref }),
  z.strictObject({ op: z.literal("refresh"), ...ref }),
  z.strictObject({
    op: z.literal("access"),
    ...ref,
    restricted: z.boolean(),
    grants: z.array(z.string().min(1).max(110)).max(500),
  }),
  z.strictObject({
    op: z.literal("link"),
    ...project,
    role: z.enum(["Primary", "Additional", "Unlinked"]),
  }),
  z.strictObject({
    op: z.literal("agent"),
    ...project,
    enabled: z.boolean(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
  z.strictObject({
    op: z.literal("file"),
    ...project,
    path: filePath,
    sha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
]);
export type RepositoryCommand = z.infer<typeof repositoryCommand>;
export type Candidate = { github: number; installation: number; name: string };
export type Repository = {
  id: number;
  revision: number;
  name: string;
  branch: string;
  sha: string;
  private: boolean;
  synced: number;
  error: string;
  changed: boolean;
  restricted: boolean;
  grants: string[];
  accessible: boolean;
  rights: Record<RepositoryAction, Decision>;
  role: "Primary" | "Additional" | "Unlinked";
  approved: string;
};
export type Library = {
  configured: boolean;
  linked: boolean;
  authorized: boolean;
  installUrl: string;
  webhook: boolean;
  interval: number;
  canConnect: boolean;
  owner: boolean;
  error: string;
  choices: Candidate[];
  items: Repository[];
  rate?: { limit: number; remaining: number; reset: number };
};
