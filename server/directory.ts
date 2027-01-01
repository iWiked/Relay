import { isDeepStrictEqual } from "node:util";
import type { Express, Response } from "express";
import type Database from "better-sqlite3";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { validUsername, usernameHelp } from "../src/username";
import {
  org,
  roles,
  inspect,
  domainAllowed,
  invitationRoleAllowed,
  requiresMfa,
  isOwner,
  isAdmin,
  actions,
  name,
  ref,
  settings,
  assignment,
  permission,
  team,
  section,
  projectAccess,
  type Action,
  type Org,
  type Member,
  type ProjectAccess,
} from "../src/access";
import { Invalid, type Actor, type Config } from "./identity";

export type Context = { org: Org; id: number; me: Member; actor: Actor };
export function context(res: Response): Context {
  return res.locals.access;
}
const positive = z.number().int().positive();
const tokenHash = (s: string) => createHash("sha256").update(s).digest("hex");
function requireAccess(
  ok: unknown,
  msg = "Access denied",
  status = 403,
): asserts ok {
  if (!ok) throw new Invalid(msg, status);
}
export function check(c: Context, action: Action, pid?: number) {
  const d = inspect(c.org, c.me, action, pid?.toString());
  if (!d.allow) throw new Invalid(d.reason, 403);
}
function fresh(actor: Actor) {
  requireAccess(
    Date.now() - actor.created < 600000,
    "Sign out and back in before making this sensitive change.",
  );
}
function createMember(a: Actor, role: string): Member {
  return { id: a.id, name: a.name, email: a.email, state: "Active", role };
}
function empty(a: Actor, title: string, kind: Org["kind"]): Org {
  return {
    name: title,
    kind,
    primary: a.id,
    members: [createMember(a, "Owner")],
    settings: {
      description: "",
      logo: "",
      discoverable: false,
      invites: true,
      links: false,
      guests: true,
      requireMfa: false,
      domains: [],
      timeout: 43200,
      forcePrivate: false,
    },
    teams: [],
    sections: [],
    departments: [],
    roles: [],
    projects: {},
    assignments: [],
    invites: [],
    requests: [],
  };
}
function keepSuspended(o: Org, previous: string[] | undefined, next: string[]) {
  const suspended = new Set(
    o.members.filter((m) => m.state === "Suspended").map((m) => m.id),
  );
  return [
    ...new Set([
      ...next,
      ...(previous ?? []).filter((id) => suspended.has(id)),
    ]),
  ];
}
function validateProject(c: Context, p: ProjectAccess) {
  const o = c.org;
  requireAccess(
    !p.section || o.sections.some((s) => s.id === p.section),
    "Invalid section",
    400,
  );
  requireAccess(
    p.teams.every((id) => o.teams.some((t) => t.id === id)) &&
      p.grants.every(
        (id) =>
          o.members.some((m) => m.id === id && m.state === "Active") ||
          o.teams.some((t) => t.id === id),
      ),
    "Unknown access grant",
    400,
  );
  if (p.restricted) fresh(c.actor);
}
export function registerProject(c: Context, id: number) {
  const o = c.org;
  o.projects[id] = {
    visibility:
      o.kind === "Personal" || o.settings.forcePrivate
        ? "Private"
        : o.kind === "Company"
          ? "Team"
          : "Organization",
    creator: c.me.id,
    section: "",
    restricted: false,
    grants: [],
    teams: [],
  };
}
export function directory(
  app: Express,
  db: Database.Database,
  config: Config,
  authenticate: (req: import("express").Request) => Promise<Actor>,
  onReassignment: (
    c: Context,
    id: number,
    field: "owner" | "team",
    before: string,
  ) => void,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspaces(id INTEGER PRIMARY KEY AUTOINCREMENT, personal TEXT UNIQUE, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, space INTEGER, actor TEXT, event TEXT,target TEXT, previous TEXT, next TEXT, time INTEGER,result TEXT,projectId INTEGER);
 CREATE TABLE IF NOT EXISTS usage(session TEXT,space INTEGER,seen INTEGER, PRIMARY KEY(session,space));`);
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='space'")
      .get()
  )
    db.exec("ALTER TABLE projects ADD COLUMN space INTEGER");
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('activity') WHERE name='actor'")
      .get()
  )
    db.exec("ALTER TABLE activity ADD COLUMN actor TEXT DEFAULT 'You'");
  const read = (id: number) => {
    const text = db
      .prepare("SELECT body FROM workspaces WHERE id=?")
      .pluck()
      .get(id);
    if (typeof text !== "string") throw new Invalid("Unknown workspace", 404);
    return org.parse(JSON.parse(text));
  };
  const ids = () =>
    db.prepare("SELECT id FROM workspaces").pluck().all().map(Number);
  const save = (c: Context) => {
    const now = Date.now();
    c.org.invites = c.org.invites.filter(
      (i) => i.remaining > 0 && i.expires > now,
    );
    db.prepare("UPDATE workspaces SET body=? WHERE id=?").run(
      JSON.stringify(org.parse(c.org)),
      c.id,
    );
  };
  const audit = (
    c: Context,
    event: string,
    target = "",
    previous = "",
    next = "",
    pid?: number,
    result = "Success",
  ) => {
    db.prepare(
      "INSERT INTO audit(space,actor,event,target,previous,next,time,result,projectId) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(
      c.id,
      c.actor.email,
      event,
      target,
      previous,
      next,
      Date.now(),
      result,
      pid ?? null,
    );
  };
  function prune() {
    const then = new Date();
    then.setUTCFullYear(then.getUTCFullYear() - 1);
    for (const table of ["audit", "securityLog"])
      db.prepare("DELETE FROM " + table + " WHERE time<=?").run(then.getTime());
    db.exec(
      "DELETE FROM proofs WHERE sessionId NOT IN (SELECT id FROM session); DELETE FROM usage WHERE session NOT IN (SELECT id FROM session)",
    );
  }
  prune();
  const timer = setInterval(() => {
    try {
      prune();
    } catch {
      console.error(
        "Relay directory cleanup failed. Retrying at the next hourly sweep.",
      );
    }
  }, 3600000);
  timer.unref();
  const create = db.transaction((actor: Actor, body: Org) => {
    const id = Number(
      db
        .prepare("INSERT INTO workspaces(personal,body) VALUES(?,?)")
        .run(body.kind === "Personal" ? actor.id : null, JSON.stringify(body))
        .lastInsertRowid,
    );
    const c = { actor, id, org: body, me: body.members[0] };
    audit(c, "Workspace created", body.name, "", body.kind);
    return c;
  });
  function personal(a: Actor) {
    const id = db
      .prepare("SELECT id FROM workspaces WHERE personal=?")
      .pluck()
      .get(a.id);
    return Number(id ?? create(a, empty(a, "Personal", "Personal")).id);
  }
  function claim(c: Context) {
    requireAccess(c.org.kind === "Personal", "Select your personal workspace.");
    const projects = db
      .prepare("SELECT id FROM projects WHERE space IS NULL")
      .pluck()
      .all()
      .map(Number);
    requireAccess(projects.length, "No unclaimed projects.", 409);
    for (const id of projects) registerProject(c, id);
    db.prepare("UPDATE projects SET space=? WHERE space IS NULL").run(c.id);
    save(c);
    audit(c, "Local projects claimed", String(projects.length));
  }
  function current(actor: Actor, id: number, touch = true) {
    const o = read(id);
    const me = o.members.find((m) => m.id === actor.id && m.state === "Active");
    requireAccess(me, "Workspace membership required");
    requireAccess(
      domainAllowed(o, actor.email),
      "Email domain is not permitted",
    );
    requireAccess(
      !requiresMfa(o, me) || actor.mfa,
      "Set up two-factor authentication before entering this workspace.",
    );
    const last = db
      .prepare("SELECT seen FROM usage WHERE session=? AND space=?")
      .pluck()
      .get(actor.session, id);
    requireAccess(
      Date.now() - Number(last ?? actor.created) < o.settings.timeout * 60000,
      "Session inactive. Sign in again.",
    );
    if (touch)
      db.prepare("INSERT OR REPLACE INTO usage VALUES(?,?,?)").run(
        actor.session,
        id,
        Date.now(),
      );
    return { actor, id, org: o, me };
  }
  app.use("/api", async (req, res, next) => {
    const a = await authenticate(req);
    res.locals.actor = a;
    res.locals.personal = personal(a);
    next();
  });
  const lookup = db.prepare("SELECT username FROM user WHERE id=?").pluck();
  function withUsername(m: Member) {
    return { ...m, username: lookup.get(m.id) };
  }
  app.post("/api/username", (req, res) => {
    const a: Actor = res.locals.actor;
    const { username } = z
      .strictObject({
        username: z.string().refine(validUsername, usernameHelp).toLowerCase(),
      })
      .parse(req.body);
    db.transaction(() => {
      if (
        db
          .prepare("SELECT 1 FROM user WHERE username=? AND id<>?")
          .get(username, a.id)
      )
        throw new Invalid("That username is already taken.", 409);
      db.prepare("UPDATE user SET username=?, updatedAt=? WHERE id=?").run(
        username,
        Date.now(),
        a.id,
      );
      db.prepare("INSERT INTO securityLog(actor,event,time) VALUES(?,?,?)").run(
        a.id,
        "Username changed",
        Date.now(),
      );
    }).immediate();
    res.json({ username });
  });
  app.get("/api/me", (_, res) => {
    const a: Actor = res.locals.actor;
    const spaces = [],
      discover = [],
      invitations = [];
    for (const id of ids()) {
      const o = read(id);
      const m = o.members.find((m) => m.id === a.id);
      if (m?.state === "Active")
        spaces.push({
          id,
          name: o.name,
          kind: o.kind,
          role: m.role,
          locked: requiresMfa(o, m) && !a.mfa,
        });
      else if (!m || m.state === "Removed") {
        if (o.settings.discoverable)
          discover.push({
            id,
            name: o.name,
            logo: o.settings.logo,
            description: o.settings.description,
            pending: o.requests.some((r) => r.id === a.id),
          });
        for (const inv of o.invites)
          if (
            o.settings.invites &&
            inv.email === a.email &&
            inv.expires > Date.now() &&
            inv.remaining
          )
            invitations.push({ id, name: o.name, invite: inv.id });
      }
    }
    const security = db
      .prepare(
        "SELECT event,time FROM securityLog WHERE actor=? ORDER BY time DESC LIMIT 50",
      )
      .all(a.id);
    res.json({
      user: {
        id: a.id,
        name: a.name,
        username: lookup.get(a.id),
        email: a.email,
        mfa: a.mfa,
      },
      personal: res.locals.personal,
      spaces,
      discover,
      invitations,
      security,
      claim:
        !!config.claim &&
        !!db.prepare("SELECT 1 FROM projects WHERE space IS NULL").get(),
    });
  });
  app.post("/api/organizations", (req, res) => {
    const a: Actor = res.locals.actor;
    const input = z
      .object({
        kind: z.enum(["Standard", "Company"]),
        name,
        discoverable: z.boolean().default(false),
        confirm: z.boolean().default(false),
      })
      .parse(req.body);
    requireAccess(
      input.kind !== "Company" || a.mfa,
      "Set up two-factor authentication before creating a company.",
    );
    requireAccess(
      !input.discoverable || input.confirm,
      "Confirm public discovery.",
      400,
    );
    const o = empty(a, input.name, input.kind);
    o.settings.discoverable = input.discoverable;
    res.json({ id: create(a, o).id });
  });
  app.post("/api/join", (req, res) => {
    const a: Actor = res.locals.actor;
    const { id, token, invite, request } = z
      .object({
        id: positive,
        token: z.string().optional(),
        invite: z.string().optional(),
        request: z.boolean().optional(),
      })
      .parse(req.body);
    const o = read(id);
    const m = o.members.find((m) => m.id === a.id);
    requireAccess(
      !m || m.state === "Removed",
      "Already a member or suspended.",
    );
    requireAccess(domainAllowed(o, a.email), "Email domain is not permitted");
    const who = createMember(a, "Member");
    const c = { actor: a, id, org: o, me: who };
    if (request) {
      requireAccess(o.settings.discoverable);
      requireAccess(
        !o.requests.some((r) => r.id === a.id),
        "Already requested.",
        409,
      );
      o.requests.push(who);
    } else {
      const i = o.invites.find(
        (i) =>
          i.expires > Date.now() &&
          i.remaining > 0 &&
          (i.email
            ? o.settings.invites &&
              i.email === a.email &&
              (i.id === invite || (!!token && tokenHash(token) === i.hash))
            : o.settings.links && !!token && tokenHash(token) === i.hash),
      );
      requireAccess(i, "Invitation unavailable or expired.");
      requireAccess(i.role !== "Guest" || o.settings.guests);
      who.role = i.role;
      requireAccess(
        !requiresMfa(o, who) || a.mfa,
        "Enroll in two-factor authentication first.",
      );
      i.remaining--;
      o.members = o.members.filter((m) => m.id !== a.id).concat(who);
      o.requests = o.requests.filter((r) => r.id !== a.id);
      for (const t of o.teams) if (t.id === i.team) t.users.push(a.id);
    }
    db.transaction(() => {
      save(c);
      audit(
        c,
        request ? "Membership requested" : "Invitation accepted",
        who.email,
        "",
        who.role,
      );
    })();
    res.json({ id });
  });
  app.use("/api", (req, res, next) => {
    const id = positive.parse(
      Number(
        req.headers["x-workspace"] ??
          req.query.workspace ??
          res.locals.personal,
      ),
    );
    // These endpoints refresh automatically, even at an unattended desk.
    // Recheck the session on each read without extending its idle lifetime.
    const passive =
      (req.method === "GET" || req.method === "HEAD") &&
      /^\/projects\/\d+\/agents\/(work|memory|reviews)(\/|$)/i.test(req.path);
    res.locals.access = current(res.locals.actor, id, !passive);
    next();
  });
  app.post("/api/claim", (req, res) => {
    requireAccess(
      config.claim && config.claim === req.body?.code,
      "Use the code in .data/claim.txt on the original machine.",
    );
    db.transaction(claim)(context(res));
    res.json({ ok: true });
  });
  app.get("/api/management", (_, res) => {
    const c = context(res),
      o = c.org;
    const admin = isAdmin(c.me),
      owner = isOwner(c.me);
    const can = (a: Action) => inspect(o, c.me, a).allow;
    const members = o.members
      .filter((m) => admin || m.state === "Active")
      .filter((m) => c.me.role !== "Guest" || m.id === c.me.id);
    const projects = Object.fromEntries(
      Object.entries(o.projects)
        .filter(([pid]) => inspect(o, c.me, "view", pid).allow)
        .map(([id, p]) => [id, owner ? p : { ...p, grants: [] }]),
    );
    const sections = o.sections
      .filter(
        (s) =>
          owner ||
          !s.restricted ||
          s.grants.includes(c.me.id) ||
          o.teams.some(
            (t) => s.grants.includes(t.id) && t.users.includes(c.me.id),
          ),
      )
      .map((s) => (owner ? s : { ...s, grants: [] }));
    const guest = c.me.role === "Guest";
    const teams = guest
      ? o.teams
          .filter((t) => t.users.includes(c.me.id))
          .map((t) => ({
            ...t,
            users: [c.me.id],
            managers: t.managers.filter((id) => id === c.me.id),
          }))
      : o.teams;
    res.json({
      ...o,
      projects,
      teams,
      departments: guest ? [] : o.departments,
      sections: guest
        ? sections.filter((s) =>
            Object.values(projects).some((p) => p.section === s.id),
          )
        : sections,
      members: members.map(withUsername),
      settings: owner ? o.settings : { ...o.settings, domains: [] },
      requests: admin ? o.requests : [],
      invites: can("invite")
        ? o.invites
            .filter((i) => i.remaining > 0 && i.expires > Date.now())
            .map((i) => ({ ...i, hash: "" }))
        : [],
      roles: admin ? o.roles : [],
      assignments: owner ? o.assignments : [],
      allowed: actions.filter(can),
      me: withUsername(c.me),
    });
  });
  app.get("/api/inspect", (req, res) => {
    const c = context(res),
      pid = req.query.project ? String(req.query.project) : undefined;
    const who = c.org.members.find(
      (m) => m.id === (req.query.member ?? c.me.id),
    );
    requireAccess(who && (isAdmin(c.me) || who.id === c.me.id));
    if (pid) requireAccess(inspect(c.org, c.me, "view", pid).allow);
    const eligible =
      domainAllowed(c.org, who.email) &&
      (!requiresMfa(c.org, who) ||
        !!db
          .prepare("SELECT twoFactorEnabled FROM user WHERE id=?")
          .pluck()
          .get(who.id));
    res.json(
      actions.map((action) => ({
        action,
        ...(eligible
          ? inspect(c.org, who, action, pid)
          : {
              allow: false,
              reason: "Account security requirements not met",
              steps: [],
            }),
      })),
    );
  });
  app.get("/api/audit", (_req, res) => {
    const c = context(res);
    prune();
    const permitted = (pid?: number) =>
      inspect(c.org, c.me, "audit", pid?.toString()).allow;
    requireAccess(
      permitted() ||
        Object.keys(c.org.projects).some((id) => permitted(Number(id))),
    );
    const rows = db
      .prepare("SELECT * FROM audit WHERE space=? ORDER BY id DESC")
      .all(c.id) as Array<{ projectId: number | null; event: string }>;
    res.json(
      rows.filter(
        (row) =>
          (!row.event.startsWith("Restricted") || isOwner(c.me)) &&
          (row.projectId ? permitted(row.projectId) : permitted()),
      ),
    );
  });
  app.post("/api/manage", async (req, res) => {
    const c = context(res);
    const op = ref.parse(req.body?.op);
    requireAccess(
      c.org.kind !== "Personal",
      "Personal workspaces cannot be shared.",
    );
    let delivery: Parameters<Config["deliver"]>[0] | undefined;
    let link = "";
    const result = db.transaction(() => {
      const o = c.org,
        m = c.me,
        a = c.actor,
        body = req.body;
      const owner = () => requireAccess(isOwner(m), "Owner access required.");
      const primary = () =>
        requireAccess(o.primary === a.id, "Primary owner required.");
      const admin = () =>
        requireAccess(isAdmin(m), "Administrator access required.");
      const active = (id: string) =>
        o.members.some((u) => u.id === id && u.state === "Active");
      const editableRole = (role: string) =>
        roles.includes(role as (typeof roles)[number]) ||
        o.roles.some((r) => r.name === role);
      const hasMfa = (id: string) =>
        !!db
          .prepare("SELECT twoFactorEnabled FROM user WHERE id=?")
          .pluck()
          .get(id);
      let target = "",
        before = "",
        after = "",
        pid: number | undefined,
        event = op;
      // Form edits replace a whole record. Compare the exact snapshot the
      // editor loaded, without invalidating unrelated administration forms.
      function unchanged(current: unknown) {
        requireAccess(
          isDeepStrictEqual(body.expected, current),
          "Settings changed. Reload Relay before saving again.",
          409,
        );
      }
      const restrictedTeam = (id: string) =>
        o.sections.some((s) => s.restricted && s.grants.includes(id)) ||
        Object.values(o.projects).some(
          (p) => p.restricted && p.grants.includes(id),
        );
      switch (op) {
        case "settings": {
          owner();
          fresh(a);
          unchanged(o.settings);
          const next = settings.parse(body.settings);
          if (!o.settings.discoverable && next.discoverable)
            requireAccess(
              body.confirm === true,
              "Confirm public discovery.",
              400,
            );
          requireAccess(
            o.members
              .filter((u) => isOwner(u) && u.state !== "Removed")
              .every((u) => domainAllowed({ ...o, settings: next }, u.email)),
            "Allow all owner domains.",
            400,
          );
          requireAccess(
            !next.requireMfa || a.mfa,
            "Enable your own two-factor authentication first.",
          );
          before = JSON.stringify(o.settings);
          after = JSON.stringify(next);
          if (!next.links) o.invites = o.invites.filter((i) => i.email);
          if (!next.invites) o.invites = o.invites.filter((i) => !i.email);
          if (!next.guests)
            o.invites = o.invites.filter((i) => i.role !== "Guest");
          if (!next.discoverable) o.requests = [];
          o.settings = next;
          break;
        }
        case "invite": {
          check(c, "invite");
          const input = z
            .object({
              email: z.union([z.literal(""), z.email().toLowerCase()]),
              role: name,
              team: z.string().default(""),
              days: positive.max(30).default(7),
              uses: positive.max(100).default(1),
            })
            .parse(body);
          requireAccess(
            input.email ? o.settings.invites : o.settings.links,
            "Enable this invitation method in settings.",
          );
          requireAccess(
            editableRole(input.role) &&
              invitationRoleAllowed(
                m,
                input.role,
                !!input.email,
                o.settings.guests,
              ),
            "This role is unavailable for your invitation method or permissions.",
          );
          requireAccess(
            !input.email || domainAllowed(o, input.email),
            "Domain not permitted.",
          );
          if (input.team)
            requireAccess(
              isOwner(m) && o.teams.some((t) => t.id === input.team),
              "Only owners can preassign teams.",
            );
          if (input.team && restrictedTeam(input.team)) fresh(a);
          const token = randomBytes(32).toString("hex");
          link = config.baseURL + "/#join=" + c.id + "." + token;
          o.invites.push({
            id: randomUUID(),
            hash: tokenHash(token),
            email: input.email,
            role: input.role,
            team: input.team,
            expires: Date.now() + input.days * 86400000,
            remaining: input.email ? 1 : input.uses,
          });
          if (input.email)
            delivery = {
              email: input.email,
              subject: "Invitation to " + o.name,
              url: link,
            };
          target = input.email || "Link";
          after = input.role;
          break;
        }
        case "revoke":
          admin();
          target = ref.parse(body.id);
          requireAccess(
            o.invites.some(
              (i) =>
                i.id === target && i.remaining > 0 && i.expires > Date.now(),
            ),
            "Invitation unavailable or expired.",
            404,
          );
          o.invites = o.invites.filter((i) => i.id !== target);
          break;
        case "approve":
        case "reject": {
          admin();
          const request = o.requests.find((u) => u.id === body.id);
          requireAccess(request, "No pending request.", 404);
          target = request.email;
          if (op === "approve") {
            requireAccess(
              domainAllowed(o, request.email) &&
                !o.members.some(
                  (u) => u.id === request.id && u.state !== "Removed",
                ),
            );
            o.members = o.members
              .filter((u) => u.id !== request.id)
              .concat(request);
          }
          o.requests = o.requests.filter((r) => r.id !== request.id);
          break;
        }
        case "transfer": {
          primary();
          fresh(a);
          const next = o.members.find(
            (u) => u.id === body.id && u.state === "Active" && isOwner(u),
          );
          requireAccess(
            next &&
              domainAllowed(o, next.email) &&
              (!requiresMfa(o, next) || hasMfa(next.id)),
            "Choose an eligible active owner.",
          );
          before = m.email;
          after = next.email;
          o.primary = next.id;
          break;
        }
        case "delete": {
          primary();
          fresh(a);
          requireAccess(
            body.confirm === o.name,
            "Type the full workspace name.",
          );
          for (const table of ["files", "comments"])
            db.prepare(
              "DELETE FROM " +
                table +
                " WHERE taskId IN (SELECT id FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE space=?))",
            ).run(c.id);
          for (const table of ["activity", "tasks"])
            db.prepare(
              "DELETE FROM " +
                table +
                " WHERE projectId IN (SELECT id FROM projects WHERE space=?)",
            ).run(c.id);
          db.prepare("DELETE FROM projects WHERE space=?").run(c.id);
          db.prepare("DELETE FROM usage WHERE space=?").run(c.id);
          db.prepare("DELETE FROM workspaces WHERE id=?").run(c.id);
          audit(c, op, o.name);
          return { exit: true };
        }
        case "membership": {
          const u = o.members.find((u) => u.id === body.id);
          requireAccess(
            u && u.id !== o.primary && u.state !== "Removed",
            "Transfer primary ownership first.",
          );
          const self = u.id === m.id;
          const state = memberState.parse(body.state ?? u.state);
          const role = name.parse(body.role ?? u.role);
          requireAccess(editableRole(role), "Unknown role.", 400);
          if (self && isOwner(u))
            throw new Invalid(
              "Only the primary owner can remove an owner.",
              403,
            );
          if (self)
            requireAccess(
              state === "Removed" && role === u.role,
              "You can only leave.",
            );
          else {
            admin();
            if (isOwner(u) || role === "Owner") {
              primary();
              fresh(a);
            } else if (
              isAdmin(u) ||
              (u.role !== role &&
                !["Manager", "Member", "Viewer", "Guest"].includes(role))
            )
              owner();
          }
          if (state === "Active" || (role === "Owner" && state !== "Removed"))
            requireAccess(
              domainAllowed(o, u.email),
              "This email domain is not permitted.",
            );
          if (
            body.expected !== undefined ||
            (body.state !== undefined && body.role !== undefined)
          )
            unchanged({ role: u.role, state: u.state });
          if (state === "Active" && requiresMfa(o, { ...u, role }))
            requireAccess(
              hasMfa(u.id),
              "This account needs two-factor authentication.",
            );
          target = u.email;
          before = u.role + " / " + u.state;
          after = role + " / " + state;
          if (state === "Removed") {
            const to = o.members.find(
              (x) =>
                x.id === body.reassign && x.id !== u.id && x.state === "Active",
            );
            for (const t of o.teams) {
              t.users = t.users.filter((id) => id !== u.id);
              t.managers = t.managers.filter((id) => id !== u.id);
            }
            for (const s of o.sections)
              s.grants = s.grants.filter((id) => id !== u.id);
            for (const [id, p] of Object.entries(o.projects)) {
              p.grants = p.grants.filter((id) => id !== u.id);
              const replacement =
                to &&
                inspect(o, m, "view", id).allow &&
                inspect(o, to, "view", id).allow
                  ? to
                  : undefined;
              if (p.creator === u.id) p.creator = replacement?.id ?? o.primary;
              const updated = db
                .prepare(
                  "UPDATE tasks SET fields=json_set(fields,'$.owner',?),revision=revision+1 WHERE projectId=? AND json_extract(fields,'$.owner')=? RETURNING id",
                )
                .pluck()
                .all(replacement?.email ?? "", Number(id), u.email);
              for (const taskId of updated)
                onReassignment(c, Number(taskId), "owner", u.email);
            }
            o.assignments = o.assignments.filter((r) => r.subject !== u.id);
            o.invites = o.invites.filter((i) => i.email !== u.email);
          }
          u.role = role;
          u.state = state;
          break;
        }
        case "role": {
          owner();
          const r = permission.parse(body.role);
          requireAccess(
            !roles.some((n) => n.toLowerCase() === r.name.toLowerCase()),
            "Reserved role name.",
            400,
          );
          target = r.name;
          const old = o.roles.find((x) => x.name === r.name);
          unchanged(old);
          before = JSON.stringify(old ?? {});
          after = JSON.stringify(r);
          o.roles = o.roles.filter((x) => x.name !== r.name).concat(r);
          break;
        }
        case "assign": {
          owner();
          const r = assignment.parse(body.assignment);
          requireAccess(
            active(r.subject) || o.teams.some((t) => t.id === r.subject),
          );
          requireAccess(
            r.role !== "Owner" &&
              r.role !== "Administrator" &&
              editableRole(r.role),
            "Invalid scoped role.",
          );
          const scopes = {
            Organization: [""],
            Department: o.departments.map((t) => t.id),
            Team: o.teams.map((t) => t.id),
            Section: o.sections.map((t) => t.id),
            Project: Object.keys(o.projects),
          };
          requireAccess(
            scopes[r.level].includes(r.target),
            "Scope does not exist.",
            400,
          );
          target = r.subject;
          const match = (x: typeof r) =>
            x.level === r.level &&
            x.target === r.target &&
            x.subject === r.subject &&
            x.role === r.role;
          o.assignments = o.assignments.filter((x) => !match(x));
          if (!body.remove) o.assignments.push(r);
          if (r.level === "Project") pid = Number(r.target);
          if (r.level === "Section") event = "Restricted scope assignment";
          after = (body.remove ? "Removed " : "Granted ") + JSON.stringify(r);
          break;
        }
        case "department":
          owner();
          requireAccess(o.kind === "Company");
          target = name.parse(body.name);
          o.departments.push({ id: randomUUID(), name: target });
          break;
        case "team": {
          const old = o.teams.find((t) => t.id === body.team?.id);
          if (!old?.managers.includes(m.id)) check(c, "manageTeams");
          unchanged(old);
          const t = team.parse({ ...body.team, id: old?.id ?? randomUUID() });
          requireAccess(
            !t.department || o.departments.some((d) => d.id === t.department),
            "Invalid department.",
            400,
          );
          requireAccess(
            t.users.every(active) &&
              t.managers.every((id) => t.users.includes(id)),
            "Managers must be active team members.",
            400,
          );
          t.users = keepSuspended(o, old?.users, t.users);
          t.managers = keepSuspended(o, old?.managers, t.managers);
          if (!isOwner(m)) {
            requireAccess(
              !o.assignments.some(
                (r) => r.subject === t.id || r.target === t.id,
              ) &&
                !o.sections.some((s) => s.grants.includes(t.id)) &&
                !Object.values(o.projects).some(
                  (p) => p.grants.includes(t.id) || p.teams.includes(t.id),
                ) &&
                !t.department &&
                !old?.department,
              "Only owners can edit access-bearing teams.",
            );
          }
          requireAccess(
            !o.teams.some(
              (x) =>
                x.id !== t.id && x.name.toLowerCase() === t.name.toLowerCase(),
            ),
            "Choose a unique team name.",
            400,
          );
          if (
            old &&
            restrictedTeam(t.id) &&
            (!isDeepStrictEqual(new Set(t.users), new Set(old.users)) ||
              !isDeepStrictEqual(new Set(t.managers), new Set(old.managers)))
          )
            fresh(a);
          if (old && old.name !== t.name) {
            requireAccess(isOwner(m), "Only owners can rename teams.");
            const updated = db
              .prepare(
                "UPDATE tasks SET fields=json_set(fields,'$.team',?),revision=revision+1 WHERE projectId IN (SELECT id FROM projects WHERE space=?) AND json_extract(fields,'$.team')=? RETURNING id",
              )
              .pluck()
              .all(t.name, c.id, old.name);
            db.prepare(
              "UPDATE savedViews SET filters=json_set(filters,'$.team',?) WHERE projectId IN (SELECT id FROM projects WHERE space=?) AND json_extract(filters,'$.team')=?",
            ).run(t.name, c.id, old.name);
            for (const taskId of updated)
              onReassignment(c, Number(taskId), "team", old.name);
          }
          target = t.name;
          before = JSON.stringify(old ?? {});
          after = JSON.stringify(t);
          o.teams = o.teams.filter((x) => x.id !== t.id).concat(t);
          break;
        }
        case "section": {
          owner();
          fresh(a);
          const old = o.sections.find((s) => s.id === body.section?.id);
          unchanged(old);
          const s = section.parse({
            ...body.section,
            id: old?.id ?? randomUUID(),
          });
          requireAccess(
            s.grants.every(
              (id) => active(id) || o.teams.some((t) => t.id === id),
            ),
          );
          s.grants = keepSuspended(o, old?.grants, s.grants);
          event = "Restricted section settings";
          target = s.name;
          before = JSON.stringify(old ?? {});
          after = JSON.stringify(s);
          o.sections = o.sections.filter((x) => x.id !== s.id).concat(s);
          break;
        }
        case "project": {
          owner();
          fresh(a);
          pid = positive.parse(body.id);
          const old = o.projects[pid];
          requireAccess(old, "Unknown project", 404);
          unchanged(old);
          const p = projectAccess.parse({
            ...body.access,
            creator: old.creator,
          });
          validateProject(c, p);
          p.grants = keepSuspended(o, old.grants, p.grants);
          if (old.restricted || p.restricted || old.section !== p.section)
            event = "Restricted project settings";
          before = JSON.stringify(old);
          after = JSON.stringify(p);
          target = String(pid);
          o.projects[pid] = p;
          break;
        }
        default:
          throw new Invalid("Unknown management action.");
      }
      save(c);
      audit(c, event, target, before, after, pid);
      return { exit: !active(m.id) };
    });
    try {
      const outcome = result();
      if (delivery)
        try {
          await config.deliver(delivery);
        } catch {
          res.json({
            ...outcome,
            link,
            warning:
              "Invitation created but delivery failed. Share the link manually.",
          });
          return;
        }
      res.json({ ...outcome, link });
    } catch (e) {
      audit(c, "Denied " + op, "", "", "", undefined, "Failed");
      throw e;
    }
  });
  return {
    save,
    audit,
    claim,
    personal,
    read,
    current,
    stop: () => clearInterval(timer),
  };
}
const memberState = z.enum(["Active", "Suspended", "Removed"]);
