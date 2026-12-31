import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  eligible,
  loopBlocker,
  loopBusy,
  roles,
  type LoopTeam,
  type Loop,
} from "../src/loop";
import type { WorkerActivity } from "../src/work";
import { Invalid } from "./identity";

const agent = z.string().min(1).max(64);
const control = {
  taskId: z.number().int().positive(),
  checkpoint: z.string().length(64),
};
export const loopCommands = [
  z.strictObject({
    op: z.literal("startLoop"),
    ...control,
    team: z.strictObject({
      researcher: agent,
      developer: agent,
      reviewer: agent,
    }),
  }),
  z.strictObject({
    op: z.enum(["pauseLoop", "resumeLoop", "endLoop"]),
    ...control,
  }),
] as const;

type Command = z.infer<(typeof loopCommands)[number]>;
type Saved = Omit<Loop, "changed"> & { snapshot: string };
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function loopService(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_guides(
  projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  taskId INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, guide TEXT)`);
  const read = db.prepare(
    "SELECT revision,guide FROM worker_guides WHERE projectId=? AND taskId=?",
  );
  const save =
    db.prepare(`INSERT INTO worker_guides(projectId,taskId,revision,guide) VALUES(?,?,1,?)
    ON CONFLICT(taskId) DO UPDATE SET revision=revision+1,guide=excluded.guide`);

  return function attach(
    pid: number,
    data: WorkerActivity,
    modelRevision: number,
    routes: Map<string, string>,
  ) {
    const row = read.get(pid, data.taskId) as
      { revision: number; guide: string | null } | undefined;
    const saved: Saved | undefined = row?.guide
      ? JSON.parse(row.guide)
      : undefined;
    const snapshot = (team: LoopTeam) =>
      digest([modelRevision, roles.map((role) => routes.get(team[role]))]);
    if (saved) {
      const { snapshot: original, ...guide } = saved;
      data.loop = { ...guide, changed: original !== snapshot(guide.team) };
    }
    // Include the latest activity so a stale tab cannot take over a newer guide
    // or silently skip work that arrived while the user was choosing a team.
    const latest = data.history[0],
      attempt = data.attempts[0];
    const checkpoint = digest([
      pid,
      data.taskId,
      data.revision,
      row?.revision,
      modelRevision,
      [...routes],
      latest?.id,
      latest?.revision,
      latest?.tests?.[0]?.id,
      attempt?.id,
      attempt?.status,
    ]);
    if (data.testing.canTest) data.loopCheckpoint = checkpoint;
    return (input: Command) => {
      if (!data.testing.canTest)
        throw new Invalid(
          "Managing feedback loops requires Manage agents, Run agents and Edit tasks.",
          403,
        );
      if (input.checkpoint !== checkpoint || loopBusy(data))
        throw new Invalid(
          "Worker activity changed or is busy. Refresh and try again.",
          409,
        );
      let next: Saved | null;
      if (input.op === "startLoop") {
        const problem = loopBlocker(data);
        if (problem) throw new Invalid(problem, 409);
        if (saved || data.history.some((h) => !h.stale && !h.decision))
          throw new Invalid(
            "End the current guide and decide pending work first.",
            409,
          );
        const team = input.team;
        if (
          new Set(Object.values(team)).size !== 3 ||
          roles.some(
            (role) => !eligible(data, role).some((w) => w.id === team[role]),
          )
        )
          throw new Invalid("Choose three distinct eligible workers.", 409);
        next = {
          team,
          snapshot: snapshot(team),
          paused: false,
          afterResult: latest?.id ?? 0,
          afterAttempt: attempt?.id ?? 0,
        };
      } else {
        if (
          !saved ||
          (input.op === "pauseLoop" && saved.paused) ||
          (input.op === "resumeLoop" && !saved.paused)
        )
          throw new Invalid("Refresh the feedback loop first.", 409);
        next =
          input.op === "endLoop"
            ? null
            : { ...saved, paused: input.op === "pauseLoop" };
      }
      save.run(pid, data.taskId, next ? JSON.stringify(next) : null);
      return { before: saved?.team, after: next?.team };
    };
  };
}
