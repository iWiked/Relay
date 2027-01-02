import express, { type Request } from "express";
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  inspect,
  isOwner,
  repositoryActions,
  type RepositoryAction,
} from "../src/access";
import {
  repositoryCommand,
  type Library,
  type Candidate,
  type Repository,
} from "../src/repositories";
import { context, type Context, type directory } from "./directory";
import { Invalid, type Actor } from "./identity";
import {
  GitHubError,
  type GitHub,
  type Metadata,
  type SessionGrant,
} from "./github";

type Row = Candidate & {
  id: number;
  space: number;
  revision: number;
  metadata: string;
  synced: number;
  error: string;
  restricted: number;
  grants: string;
  changed: number;
  due: number;
};
type Link = { project: number; repo: number; main: number; approved: string };
const callbackPath = "/github/relay/callback";
const random = () => randomBytes(32).toString("base64url");
const unavailable = () =>
  new Invalid(
    "Repository access unavailable. Refresh your GitHub authorization and workspace permissions.",
    403,
  );
const stale = () =>
  new Invalid(
    "Repository or access changed. Refresh the library and try again.",
    409,
  );
const keys = (c: Context) => [c.id, c.actor.session, c.actor.id].join(":");
const same = (a: Candidate, b: Pick<Candidate, "installation" | "github">) =>
  a.installation === b.installation && a.github === b.github;
function subjects(c: Context) {
  const teams = c.org.teams.filter((t) => t.users.includes(c.me.id));
  return [
    "member:" + c.me.id,
    ...teams.map((t) => "team:" + t.id),
    ...teams
      .filter((t) => t.department)
      .map((t) => "department:" + t.department),
  ];
}
function allowed(c: Context, r: Row) {
  return (
    !r.restricted ||
    isOwner(c.me) ||
    (JSON.parse(r.grants) as string[]).some((s) => subjects(c).includes(s))
  );
}

export function repositoryService(
  app: express.Express,
  db: Database.Database,
  base: string,
  actor: (req: Request) => Promise<Actor>,
  spaces: ReturnType<typeof directory>,
  gh?: GitHub,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS repositories(
 id INTEGER PRIMARY KEY AUTOINCREMENT,space INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 github INTEGER NOT NULL,installation INTEGER NOT NULL,name TEXT NOT NULL,
 metadata TEXT NOT NULL,synced INTEGER NOT NULL,due INTEGER NOT NULL,error TEXT NOT NULL DEFAULT '',
 restricted INTEGER NOT NULL DEFAULT 0,grants TEXT NOT NULL DEFAULT '[]',revision INTEGER NOT NULL DEFAULT 1,
 changed INTEGER NOT NULL DEFAULT 0, UNIQUE(space,github));
 CREATE TABLE IF NOT EXISTS repository_links(
 repo INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
 project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 main INTEGER NOT NULL,approved TEXT NOT NULL DEFAULT '',PRIMARY KEY(repo,project));
 CREATE UNIQUE INDEX IF NOT EXISTS repository_primary ON repository_links(project) WHERE main=1;
 CREATE INDEX IF NOT EXISTS repository_sync ON repositories(due);`);
  const byId = db.prepare("SELECT * FROM repositories WHERE id=? AND space=?");
  const find = (space: number, id: number) =>
    byId.get(id, space) as Row | undefined;
  const binding = db.prepare(
    "SELECT * FROM repository_links WHERE repo=? AND project=?",
  );
  const link = (repo: number, project: number) =>
    binding.get(repo, project) as Link | undefined;
  const accounts = db
    .prepare(
      "SELECT accountId FROM account WHERE userId=? AND providerId='github'",
    )
    .pluck();
  const account = (c: Context) =>
    accounts.get(c.actor.id) as string | undefined;
  const sessions = new Map<string, SessionGrant>();
  const pending = new Map<
    string,
    {
      space: number;
      key: string;
      account: string;
      verifier: string;
      exchanging?: boolean;
      expires: number;
    }
  >();
  function grant(c: Context) {
    const key = keys(c),
      g = sessions.get(key);
    if (!g) return;
    if (g.expires <= Date.now() || g.account !== account(c)) {
      sessions.delete(key);
      return;
    }
    return g;
  }
  async function recheck(req: Request, c: Context, g?: SessionGrant) {
    const user = await actor(req);
    if (user.id !== c.actor.id || user.session !== c.actor.session)
      throw unavailable();
    const fresh = spaces.current(user, c.id, false);
    if (g && grant(fresh) !== g) throw unavailable();
    return fresh;
  }
  const audit = (c: Context, message: string, id: number, project?: number) =>
    spaces.audit(c, message, String(id), "", "", project);
  const callback = base + callbackPath;
  app.get(callbackPath, async (req, res) => {
    const state = String(req.query.state ?? ""),
      p = pending.get(state);
    if (!p || p.exchanging) return res.redirect(303, "/#repositories-error");
    p.exchanging = true;
    res.set("Referrer-Policy", "no-referrer");
    try {
      if (
        !gh ||
        p.expires <= Date.now() ||
        typeof req.query.code !== "string" ||
        !req.query.code
      )
        throw unavailable();
      const c = spaces.current(await actor(req), p.space, false);
      if (keys(c) !== p.key || account(c) !== p.account) throw unavailable();
      const user = await gh.exchange(callback, req.query.code, p.verifier);
      const fresh = await recheck(req, c);
      if (
        pending.get(state) !== p ||
        user.account !== p.account ||
        account(fresh) !== user.account ||
        Date.now() >= p.expires
      )
        throw unavailable();
      audit(fresh, "GitHub App authorized", fresh.id);
      sessions.set(p.key, user);
      res.redirect(303, "/#repositories");
    } catch {
      res.redirect(303, "/#repositories-error");
    } finally {
      pending.delete(state);
    }
  });
  let closed = false,
    running = false;
  // Webhooks are wake-ups only. Never trust payload names, branches or commits.
  app.post(
    "/github/relay/webhook",
    express.raw({ type: "application/json", limit: "1mb", inflate: false }),
    (req, res) => {
      if (
        !gh?.validateHook ||
        !Buffer.isBuffer(req.body) ||
        !gh.validateHook(req.body, req.get("x-hub-signature-256") ?? "")
      )
        throw new Invalid("Invalid delivery.", 403);
      let payload: unknown;
      try {
        payload = JSON.parse(req.body.toString("utf8"));
      } catch {
        throw new Invalid("Malformed delivery.");
      }
      const info = z
        .object({
          installation: z
            .object({ id: z.number().int().positive() })
            .optional(),
          repository: z.object({ id: z.number().int().positive() }).optional(),
        })
        .parse(payload);
      if (info.installation) {
        db.prepare(
          "UPDATE repositories SET due=0,revision=revision+1 WHERE installation=? AND (? IS NULL OR github=?)",
        ).run(
          info.installation.id,
          info.repository?.id ?? null,
          info.repository?.id ?? null,
        );
      }
      res.sendStatus(202);
    },
  );
  function saveSync(r: Row, meta: Metadata | undefined, failure?: GitHubError) {
    const prior = JSON.parse(r.metadata) as Metadata;
    const changed =
      !!meta &&
      (meta.permissions !== prior.permissions ||
        meta.private !== prior.private ||
        meta.name !== prior.name);
    const now = Date.now(),
      at = now + (gh?.interval ?? 900000);
    const details = meta ?? { ...prior, rate: failure?.rate ?? prior.rate };
    const result = db
      .prepare(
        `UPDATE repositories SET metadata=?,name=?,synced=?,due=?,error=?,changed=?,revision=revision+1 WHERE space=? AND id=? AND revision=?`,
      )
      .run(
        JSON.stringify(details),
        details.name,
        meta ? now : r.synced,
        Math.max(at, failure?.rate?.reset ?? 0),
        failure?.message ?? "",
        Number(changed),
        r.space,
        r.id,
        r.revision,
      );
    if (!result.changes) throw stale();
    if (changed || failure)
      db.prepare("UPDATE repository_links SET approved='' WHERE repo=?").run(
        r.id,
      );
  }
  async function syncResult(r: Row) {
    try {
      return { meta: await gh!.sync(r) };
    } catch (e) {
      return { failure: e instanceof GitHubError ? e : new GitHubError() };
    }
  }
  async function tick() {
    const now = Date.now();
    for (const [key, p] of pending) if (p.expires <= now) pending.delete(key);
    for (const [key, g] of sessions) if (g.expires <= now) sessions.delete(key);
    if (!gh || closed || running) return;
    running = true;
    try {
      const rows = db
        .prepare(
          "SELECT * FROM repositories WHERE due<=? ORDER BY due,id LIMIT 10",
        )
        .all(now) as Row[];
      for (const row of rows) {
        if (closed) return;
        if (find(row.space, row.id)?.revision !== row.revision) continue;
        const { meta, failure } = await syncResult(row);
        if (closed) return;
        if (find(row.space, row.id)?.revision === row.revision)
          db.transaction(saveSync).immediate(row, meta, failure);
      }
    } finally {
      running = false;
    }
  }
  const timer = setInterval(
    () => void tick().catch(() => console.error("Repository sync failed.")),
    60000,
  );
  timer.unref();
  function policy(
    c: Context,
    r: Row,
    pid: number | undefined,
    reachable: boolean,
  ) {
    const scope = pid ? String(pid) : undefined;
    const linked = pid ? link(r.id, pid) : undefined;
    const hasAccess = allowed(c, r);
    const can = (a: RepositoryAction) => inspect(c.org, c.me, a, scope);
    const manage = can("manageRepository").allow;
    const visible =
      hasAccess &&
      can("viewRepository").allow &&
      (pid
        ? !!linked || manage
        : isOwner(c.me) || can("connectRepository").allow || manage);
    const rights = {} as Repository["rights"];
    for (const action of repositoryActions) {
      const base = can(action);
      let reason = "";
      if (!visible) reason = "Repository or project restriction";
      else if (!reachable) reason = "GitHub access unavailable";
      else if (action === "readCode" || action === "grantAgentAccess") {
        if (!linked) reason = "Link to this project first";
        else if (!can("readCode").allow) reason = "Read code is required";
        else if (
          action === "grantAgentAccess" &&
          !inspect(c.org, c.me, "manageAgents", scope).allow
        )
          reason = "Manage agents is required";
      }
      rights[action] = reason
        ? { allow: false, reason, steps: [...base.steps, base.reason] }
        : base;
    }
    return { visible, rights, linked };
  }

  const endpoint = "/api/repositories";
  const all = (c: Context) =>
    db
      .prepare(
        "SELECT * FROM repositories WHERE space=? ORDER BY name COLLATE NOCASE",
      )
      .all(c.id) as Row[];
  async function remote<T>(fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Invalid) throw e;
      throw new GitHubError();
    }
  }
  app.get(endpoint, async (req, res) => {
    const initial = context(res);
    const pid = z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .parse(req.query.project);
    if (pid && !inspect(initial.org, initial.me, "view", String(pid)).allow)
      throw unavailable();
    const g = grant(initial);
    let choices: Candidate[] = [],
      error = "";
    if (gh && g)
      try {
        choices = await remote(() => gh.list(g.token));
      } catch (e) {
        error =
          e instanceof GitHubError
            ? e.message
            : "Check your GitHub connection.";
      }
    const c = await recheck(req, initial, g);
    if (pid && !inspect(c.org, c.me, "view", String(pid)).allow)
      throw unavailable();
    const canConnect = inspect(c.org, c.me, "connectRepository").allow;
    const owner = isOwner(c.me);
    const rows = all(c);
    const items: Repository[] = [];
    for (const r of rows) {
      const current = choices.find((x) => same(x, r));
      const { visible, rights, linked } = policy(c, r, pid, !!current);
      if (!visible) continue;
      const meta = JSON.parse(r.metadata) as Metadata;
      if (!current && !owner) continue;
      const accessible = !!current;
      items.push({
        id: r.id,
        revision: r.revision,
        accessible,
        rights,
        name: current?.name ?? "Unavailable repository #" + r.id,
        restricted: !!r.restricted,
        grants: owner ? JSON.parse(r.grants) : [],
        branch: accessible ? meta.branch : "",
        sha: accessible ? meta.sha : "",
        private: accessible && meta.private,
        synced: accessible ? r.synced : 0,
        error: accessible
          ? r.error ||
            (r.due <= Date.now() || meta.name !== current?.name
              ? "Sync pending"
              : "")
          : "Check GitHub access or reconnect.",
        changed: accessible && !!r.changed,
        approved: accessible ? (linked?.approved ?? "") : "",
        role: linked ? (linked.main ? "Primary" : "Additional") : "Unlinked",
      });
    }
    const recent = rows
      .filter((r) => items.some((i) => i.id === r.id && i.accessible))
      .sort((a, b) => b.synced - a.synced)[0];
    const result: Library = {
      configured: !!gh,
      authorized: !!g,
      linked: !!account(c),
      canConnect,
      owner,
      interval: gh?.interval ?? 0,
      installUrl: gh?.installUrl ?? "",
      webhook: !!gh?.validateHook,
      error,
      choices: canConnect
        ? choices.filter((x) => !rows.some((r) => r.github === x.github))
        : [],
      items,
      rate: recent ? (JSON.parse(recent.metadata) as Metadata).rate : undefined,
    };
    res.json(result);
  });
  function selected(c: Context, ref: { id: number; revision: number }) {
    const row = find(c.id, ref.id);
    if (!row || !allowed(c, row)) throw unavailable();
    if (row.revision !== ref.revision) throw stale();
    return row;
  }
  function requireOwner(c: Context) {
    if (!isOwner(c.me) || Date.now() - c.actor.created >= 600000)
      throw new Invalid(
        "Sign in again as workspace owner to change library access.",
        403,
      );
  }
  function setLink(
    c: Context,
    r: Row,
    pid: number,
    role: Repository["role"],
    choices: Candidate[],
  ) {
    const primary = db
      .prepare("SELECT repo FROM repository_links WHERE project=? AND main=1")
      .pluck()
      .get(pid) as number | undefined;
    if (primary === r.id && role !== "Primary") {
      if (
        db
          .prepare("SELECT 1 FROM repository_links WHERE project=? AND repo<>?")
          .get(pid, r.id)
      )
        throw new Invalid("Choose another primary repository first.", 409);
      if (role === "Additional")
        throw new Invalid("The first repository must be primary.");
    }
    if (role === "Additional" && !primary)
      throw new Invalid("Choose a primary repository first.");
    if (role === "Primary" && primary && primary !== r.id) {
      const old = find(c.id, primary);
      if (
        !old ||
        (!isOwner(c.me) && !choices.some((x) => same(x, old))) ||
        !policy(c, old, pid, true).rights.manageRepository.allow
      )
        throw unavailable();
      db.prepare(
        "UPDATE repository_links SET main=0 WHERE project=? AND repo=?",
      ).run(pid, primary);
      db.prepare("UPDATE repositories SET revision=revision+1 WHERE id=?").run(
        primary,
      );
    }
    if (role === "Unlinked")
      db.prepare("DELETE FROM repository_links WHERE repo=? AND project=?").run(
        r.id,
        pid,
      );
    else
      db.prepare(
        "INSERT INTO repository_links(repo,project,main) VALUES(?,?,?) ON CONFLICT(repo,project) DO UPDATE SET main=excluded.main",
      ).run(r.id, pid, Number(role === "Primary"));
    audit(c, "Repository link · " + role, r.id, pid);
  }
  app.post(endpoint, async (req, res) => {
    const initial = context(res);
    const a = repositoryCommand.parse(req.body);
    const key = keys(initial);
    function clearPending() {
      for (const [state, p] of pending)
        if (p.key === key) pending.delete(state);
    }
    if (a.op === "forget") {
      clearPending();
      sessions.delete(key);
      audit(initial, "GitHub App session cleared", initial.id);
      return res.json({ ok: true });
    }
    if (a.op === "disconnect") {
      const r = selected(initial, a);
      requireOwner(initial);
      db.transaction(() => {
        const links = db
          .prepare(
            "SELECT project FROM repository_links WHERE repo=? AND main=1",
          )
          .all(r.id) as { project: number }[];
        for (const { project } of links) {
          const next = db
            .prepare(
              "SELECT repo FROM repository_links WHERE project=? AND repo<>? ORDER BY repo LIMIT 1",
            )
            .pluck()
            .get(project, r.id);
          if (next)
            throw new Invalid(
              "Choose a replacement primary in each linked project first.",
              409,
            );
        }
        db.prepare("DELETE FROM repositories WHERE id=?").run(r.id);
        audit(initial, "Repository disconnected", r.id);
      }).immediate();
      return res.json({ ok: true });
    }
    if (!gh) throw new Invalid("Configure the Relay GitHub App first.", 503);
    if (a.op === "authorize") {
      const id = account(initial);
      if (!id) throw new Invalid("Link GitHub in Account security first.", 403);
      const state = random(),
        verifier = random();
      clearPending();
      pending.set(state, {
        space: initial.id,
        key,
        verifier,
        account: id,
        expires: Date.now() + 600000,
      });
      return res.json({ url: gh.authorize(callback, state, verifier) });
    }
    const g = grant(initial);
    if (!g) throw unavailable();
    if (a.op === "connect") {
      if (!inspect(initial.org, initial.me, "connectRepository").allow)
        throw unavailable();
      const repo = (await remote(() => gh.list(g.token))).find((x) =>
        same(x, a),
      );
      if (!repo || !(await remote(() => gh.admin(g.token, repo))))
        throw new Invalid(
          "Connecting requires GitHub repository administrator access.",
          403,
        );
      const meta = await remote(() => gh.sync(repo));
      const c = await recheck(req, initial, g);
      if (
        !inspect(c.org, c.me, "connectRepository").allow ||
        meta.name !== repo.name
      )
        throw unavailable();
      const id = db
        .transaction(() => {
          if (all(c).some((r) => r.github === a.github))
            throw new Invalid(
              "Repository unavailable or already connected.",
              409,
            );
          const now = Date.now();
          const id = Number(
            db
              .prepare(
                "INSERT INTO repositories(space,github,installation,name,metadata,synced,due) VALUES(?,?,?,?,?,?,?)",
              )
              .run(
                c.id,
                repo.github,
                repo.installation,
                repo.name,
                JSON.stringify(meta),
                now,
                now + gh.interval,
              ).lastInsertRowid,
          );
          audit(c, "Repository connected", id);
          return id;
        })
        .immediate();
      return res.json({ id });
    }
    const pid = "project" in a ? a.project : undefined;
    const action: RepositoryAction =
      a.op === "file"
        ? "readCode"
        : a.op === "agent"
          ? "grantAgentAccess"
          : "manageRepository";
    const verify = (c: Context) => {
      const r = selected(c, a);
      if (!policy(c, r, pid, true).rights[action].allow) throw unavailable();
      return r;
    };
    if (a.op === "access") requireOwner(initial);
    const row = verify(initial);
    const choices = await remote(() => gh.list(g.token));
    const candidate = choices.find((x) => same(x, row));
    if (!candidate) throw unavailable();
    const c = await recheck(req, initial, g);
    const r = verify(c);
    if (a.op === "refresh") {
      const { meta, failure } = await syncResult(r);
      const fresh = await recheck(req, c, g);
      db.transaction(() => {
        saveSync(verify(fresh), meta, failure);
        audit(
          fresh,
          failure ? "Repository refresh failed" : "Repository refreshed",
          r.id,
        );
      }).immediate();
      if (failure) throw failure;
      return res.json({ ok: true });
    }
    if (a.op === "file" || (a.op === "agent" && a.enabled)) {
      const info = JSON.parse(r.metadata) as Metadata;
      if (
        r.error ||
        r.due <= Date.now() ||
        info.sha !== a.sha ||
        info.name !== candidate.name
      )
        throw stale();
    }
    if (a.op === "file") {
      const content = await remote(() =>
        gh.file(g.token, candidate, a.sha, a.path),
      );
      if (
        !(await remote(() => gh.list(g.token))).some(
          (x) => same(x, r) && x.name === candidate.name,
        )
      )
        throw unavailable();
      const current = await recheck(req, c, g);
      if (verify(current).due <= Date.now()) throw stale();
      audit(current, "Repository file viewed at " + a.sha, r.id, a.project);
      return res.json({ content, sha: a.sha });
    }
    db.transaction(() => {
      if (a.op === "access") {
        requireOwner(c);
        const valid = new Set([
          ...c.org.members
            .filter((m) => m.state === "Active")
            .map((x) => "member:" + x.id),
          ...c.org.teams.map((x) => "team:" + x.id),
          ...c.org.departments.map((x) => "department:" + x.id),
        ]);
        if (a.grants.some((s) => !valid.has(s)))
          throw new Invalid("Choose current members and groups.");
        db.prepare(
          "UPDATE repositories SET restricted=?,grants=? WHERE id=?",
        ).run(
          Number(a.restricted),
          JSON.stringify(a.restricted ? [...new Set(a.grants)] : []),
          r.id,
        );
        db.prepare("UPDATE repository_links SET approved='' WHERE repo=?").run(
          r.id,
        );
        audit(
          c,
          a.restricted
            ? "Repository restricted"
            : "Repository restrictions removed",
          r.id,
        );
      } else if (a.op === "link") setLink(c, r, a.project, a.role, choices);
      else {
        db.prepare(
          "UPDATE repository_links SET approved=? WHERE repo=? AND project=?",
        ).run(a.enabled ? a.sha : "", r.id, a.project);
        audit(
          c,
          a.enabled
            ? "Agent access approved at " + a.sha
            : "Agent access revoked",
          r.id,
          a.project,
        );
      }
      db.prepare("UPDATE repositories SET revision=revision+1 WHERE id=?").run(
        r.id,
      );
    }).immediate();
    return res.json({ ok: true });
  });
  return {
    tick,
    stop() {
      closed = true;
      clearInterval(timer);
      sessions.clear();
      pending.clear();
    },
  };
}
