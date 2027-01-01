import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { UncertainModelCall, type ModelProvider } from "./ai";
import { Invalid } from "./identity";
import type { Task } from "../src/model";

export class CapacityBusy extends Invalid {}
export type Resource = "model" | "vm";
type Slot = {
  resource: Resource;
  token: string;
  owner: string | null;
  projectId: number | null;
  taskId: number | null;
  heartbeat: number;
  shared: number;
};
const staleAfter = 300000;
function related(byId: ReadonlyMap<number, Task>, a: number, b: number) {
  function reaches(start: number, end: number) {
    const seen = new Set<number>(),
      pending = [start];
    while (pending.length) {
      const id = pending.pop()!;
      if (id === end) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const task = byId.get(id);
      if (!task) return true;
      if (task.parentId) pending.push(task.parentId);
      pending.push(...task.dependencies);
    }
    return false;
  }
  return reaches(a, b) || reaches(b, a);
}

export function workerSlot(
  db: Database.Database,
  tasks: (pid: number) => Task[] = () => [],
) {
  const owner = randomUUID();
  db.transaction(() => {
    const legacy = db
      .prepare("SELECT 1 FROM pragma_table_info('worker_slot') WHERE name='id'")
      .get();
    if (legacy) db.exec("ALTER TABLE worker_slot RENAME TO worker_slot_legacy");
    db.exec(`CREATE TABLE IF NOT EXISTS worker_slot(
     resource TEXT PRIMARY KEY CHECK(resource IN ('model','vm')),token TEXT NOT NULL UNIQUE,
     owner TEXT,projectId INTEGER,taskId INTEGER,jobId INTEGER,since INTEGER NOT NULL,heartbeat INTEGER NOT NULL,shared INTEGER NOT NULL,UNIQUE(projectId,taskId));
     CREATE TABLE IF NOT EXISTS worker_parallel(
       projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
       enabled INTEGER NOT NULL,revision INTEGER NOT NULL);
     CREATE TABLE IF NOT EXISTS worker_turns(
       turn INTEGER PRIMARY KEY AUTOINCREMENT, resource TEXT NOT NULL,
       projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, UNIQUE(resource,projectId));`);
    // Unknown external processes survive upgrades and task deletion. Recovery is explicit.
    if (legacy)
      db.exec(`INSERT INTO worker_slot(resource,token,since,heartbeat,shared)
     SELECT resource,'legacy',since,since,0 FROM worker_slot_legacy;
     DROP TABLE worker_slot_legacy;`);
    const recovered = Number(process.env.RELAY_MODEL_RECOVERED_AT);
    if (
      Number.isSafeInteger(recovered) &&
      recovered > 0 &&
      recovered <= Date.now()
    )
      db.prepare(
        "DELETE FROM worker_slot WHERE resource='model' AND since<?",
      ).run(recovered);
  }).immediate();

  const rows = () => db.prepare("SELECT * FROM worker_slot").all() as Slot[];
  function policy(pid: number) {
    const setting = db
      .prepare("SELECT enabled,revision FROM worker_parallel WHERE projectId=?")
      .get(pid) as { enabled: number; revision: number } | undefined;
    return { enabled: !!setting?.enabled, revision: setting?.revision ?? 0 };
  }
  function setPolicy(pid: number, revision: number, enabled: boolean) {
    const current = policy(pid);
    if (current.revision !== revision || current.enabled === enabled)
      throw new Invalid("Parallel settings changed. Refresh the queue.", 409);
    if (!enabled)
      db.prepare("UPDATE worker_slot SET shared=0 WHERE projectId=?").run(pid);
    db.prepare(
      `INSERT INTO worker_parallel VALUES(?,?,?)
    ON CONFLICT(projectId) DO UPDATE SET enabled=excluded.enabled, revision=excluded.revision`,
    ).run(pid, +enabled, revision + 1);
  }
  function recoveryState() {
    const now = Date.now();
    const resources = new Set<Resource>();
    for (const slot of rows()) {
      if (slot.owner !== owner || slot.heartbeat < now - staleAfter)
        resources.add(slot.resource);
    }
    if (db.prepare("SELECT 1 FROM fixture_lock").get()) resources.add("vm");
    const recovery = resources.has("model")
      ? "A model call was interrupted. Ask the operator to verify the model has stopped and release the worker slot."
      : resources.has("vm")
        ? "VM cleanup is unconfirmed. Ask the operator to recheck the runner."
        : undefined;
    return { recovery, recoveryResources: [...resources] };
  }
  function recovery() {
    return recoveryState().recovery;
  }
  function draining(pid: number, jobId: number) {
    return !!db
      .prepare(
        "SELECT 1 FROM worker_slot WHERE resource='model' AND projectId=? AND jobId=? AND owner=? AND heartbeat>=?",
      )
      .get(pid, jobId, owner, Date.now() - staleAfter);
  }
  // Queue rows share a snapshot. Admission always builds a new one inside the claim.
  function availability(pid: number, taskMap?: ReadonlyMap<number, Task>) {
    const active = rows();
    const setting = policy(pid);
    const capacity = {
      ...setting,
      exclusive: active.some(
        (r) =>
          !r.shared ||
          !r.projectId ||
          !setting.enabled ||
          !policy(r.projectId).enabled,
      ),
      model: active.some((r) => r.resource === "model"),
      vm: active.some((r) => r.resource === "vm"),
    };
    function wait(resource: Resource, taskId?: number, exclusive = false) {
      if (capacity[resource])
        return resource === "model"
          ? "Waiting for the model slot."
          : "Waiting for the VM slot.";
      const other = active[0];
      if (!other) return "";
      if (exclusive || capacity.exclusive)
        return "Waiting for the shared worker slot.";
      if (taskId && other.taskId && pid === other.projectId) {
        const byId = taskMap ?? new Map(tasks(pid).map((t) => [t.id, t]));
        if (related(byId, taskId, other.taskId))
          return "Waiting for work on this task or a related task.";
      }
      return "";
    }
    return { capacity, wait };
  }
  function checkIdle(
    resource: Resource = "model",
    pid = 0,
    taskId?: number,
    exclusive = false,
  ) {
    const reason = recovery();
    if (reason) throw new Invalid(reason, 409);
    const blocked = availability(pid).wait(resource, taskId, exclusive);
    if (blocked)
      throw new CapacityBusy(blocked + " Preview again when available.", 429);
  }
  const uncertain = new Set<string>();
  function guardProvider(provider: ModelProvider): ModelProvider {
    async function monitor<T>(operation: () => Promise<T>) {
      const current = rows().find(
        (r) => r.resource === "model" && r.owner === owner,
      );
      try {
        return await operation();
      } catch (error) {
        if (current && error instanceof UncertainModelCall)
          uncertain.add(current.token);
        throw error;
      }
    }
    return {
      models: () => provider.models(),
      inspectContext: (name, input) => provider.inspectContext(name, input),
      async prepare(name) {
        const model = await monitor(() => provider.prepare(name));
        return {
          generate: (input, prompt) =>
            monitor(() => model.generate(input, prompt)),
        };
      },
    };
  }
  function heartbeat() {
    const now = Date.now();
    db.prepare(
      "UPDATE worker_slot SET heartbeat=? WHERE owner=? AND heartbeat>=?",
    ).run(now, owner, now - staleAfter);
  }
  // Called in the same transaction as quota, attempt/report and job reservation.
  function claim(
    resource: Resource,
    pid: number,
    taskId?: number,
    jobId?: number,
    exclusive = false,
  ) {
    checkIdle(resource, pid, taskId, exclusive);
    const token = randomUUID(),
      now = Date.now();
    const shared = !exclusive && policy(pid).enabled;
    db.prepare(
      "INSERT INTO worker_slot(resource,token,owner,projectId,taskId,jobId,since,heartbeat,shared) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(
      resource,
      token,
      owner,
      pid,
      taskId ?? null,
      jobId ?? null,
      now,
      now,
      +shared,
    );
    if (jobId)
      db.prepare(
        "INSERT OR REPLACE INTO worker_turns(resource,projectId) VALUES(?,?)",
      ).run(resource, pid);
    function verify() {
      if (
        !db
          .prepare(
            "SELECT 1 FROM worker_slot WHERE resource=? AND token=? AND owner=? AND heartbeat>=?",
          )
          .get(resource, token, owner, Date.now() - staleAfter)
      )
        throw new Invalid(
          "The worker lease changed. Check worker activity.",
          409,
        );
    }
    // A failed commit can roll the first release back before finally runs.
    let retain = false;
    function release() {
      retain ||= uncertain.delete(token);
      const sql = retain
        ? "UPDATE worker_slot SET owner=NULL"
        : "DELETE FROM worker_slot";
      db.prepare(
        sql + " WHERE resource=? AND token=? AND owner=? AND heartbeat>=?",
      ).run(resource, token, owner, Date.now() - staleAfter);
    }
    return { verify, release };
  }

  // Only confirmations arriving together contend. Sort by the least recently
  // served project, then the oldest job. Never wait for an external run to finish.
  type Entry = {
    reject: (err: unknown) => void;
    pid: number;
    job: number;
    resource: Resource;
    run: () => Promise<void>;
  };
  let batch: Entry[] = [];
  async function flush() {
    const contenders = batch;
    batch = [];
    try {
      const last = db
        .prepare(
          "SELECT COALESCE(MAX(turn),0) FROM worker_turns WHERE projectId=? AND (resource=? OR ?=0)",
        )
        .pluck();
      const ordered = contenders.map((entry) => ({
        ...entry,
        turn: last.get(
          entry.pid,
          entry.resource,
          +policy(entry.pid).enabled,
        ) as number,
      }));
      ordered.sort((a, b) => a.turn - b.turn || a.job - b.job);
      for (const entry of ordered) await entry.run();
    } catch (error) {
      for (const entry of contenders) entry.reject(error);
    }
  }
  function submit<T>(
    resource: Resource,
    pid: number,
    job: number | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    if (!job) return run();
    return new Promise<T>((resolve, reject) => {
      if (!batch.length) setTimeout(() => void flush(), 20);
      batch.push({
        pid,
        job,
        resource,
        reject,
        run: async () => {
          try {
            resolve(await run());
          } catch (e) {
            reject(e);
          }
        },
      });
    });
  }
  return {
    guardProvider,
    heartbeat,
    checkIdle,
    claim,
    submit,
    policy,
    setPolicy,
    availability,
    recovery,
    recoveryState,
    draining,
  };
}
export type Capacity = ReturnType<typeof workerSlot>;
