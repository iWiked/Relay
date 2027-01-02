import { waitRecorder } from "../server/waits";
import { nextStep } from "../src/loop";
import { advanceReminder, firstReminder } from "../server/schedule";
import { workerSlot } from "../server/jobs";
import type { QueuePage } from "../src/jobs";
import type { Runner, Outcome } from "../server/runner";
import { harness, type TestPreview } from "../src/fixture";
import { trace as workerGraph } from "../src/agent-graph";
import { evidence } from "../src/handoff";
import type { BriefInput, BriefPreview } from "../src/work";
import type {
  WorkerActivity,
  ChecklistInput,
  ChecklistPreview,
} from "../src/work";
import type { MemorySnapshot, RetentionPreview } from "../src/memory";
import { URI, TOTP } from "otpauth";
import Database from "better-sqlite3";
import express from "express";
import test, { type TestContext } from "node:test";
import type {
  ReviewHistory,
  ReviewPreview,
  ReviewRequest,
} from "../src/reviews";
import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { snapshot, emptyFilters, type Task } from "../src/model";
import { fromTemplate, type AgentPanel } from "../src/agents";
import { openAIConfig, type OpenAIConfig } from "../server/openai";
import { readJSON, ollama, type ModelProvider } from "../server/ai";
import { validateGraph } from "../server/planner";
import { workspace } from "../server/api";

import { smtpSettings, providerConfig } from "../server/providers";
import type { Config } from "../server/identity";

async function start(
  path: string,
  failNotice = false,
  integrations: Pick<Config, "providers" | "inbox"> = {},
  modelProvider?: ModelProvider,
  cloud?: OpenAIConfig,
  runner?: Runner,
  github?: import("../server/github").GitHub,
) {
  let link = "";
  const outer = express();
  const server = outer.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Expected TCP port");
  const port = addr.port;
  const origin = "http://127.0.0.1:" + port;
  const { app, close, tickAgents, tickRepositories } = await workspace(
    path,
    {
      baseURL: origin,
      ...integrations,
      claim: "test-claim",
      secret: "test-only-long-ephemeral-config-71e0b18d",
      deliver: async (msg) => {
        if (failNotice && msg.subject === "Your Relay password changed")
          throw Error("test mail unavailable");
        link = msg.url;
      },
    },
    modelProvider,
    cloud,
    runner,
    github,
  );
  outer.use(app);
  const base = "http://127.0.0.1:" + port + "/api/";
  const credentials = {
    email: "one@example.org",
    password: "Testing-only-5742",
  };
  async function auth(path: string, data: object) {
    return fetch(base + "auth/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(data),
    });
  }
  const signup = await auth("sign-up/email", { ...credentials, name: "You" });
  if (link)
    await fetch(base + "auth/verify-email" + new URL(link).search, {
      redirect: "manual",
    });
  const signin = await auth("sign-in/email", credentials);
  if (!signin.ok) {
    server.close();
    close();
    throw Error(
      "Test sign-in failed " + signin.status + " signup " + signup.status,
    );
  }
  const cookie = signin.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  async function request(
    route: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) {
    return fetch("http://127.0.0.1:" + port + "/api/" + route, {
      method,
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }
  return {
    request,
    tickRepositories,
    tickAgents,
    cookie,
    base,
    auth,
    origin,
    credentials,
    latest: () => link,
    stop: () => {
      server.close();
      close();
    },
  };
}
test("task changes and creator persist across server restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const path = join(dir, "db");
  let api = await start(path);
  t.after(() => {
    api.stop();
    rmSync(dir, { recursive: true });
  });
  const project = await (
    await api.request("projects", { name: "Launch", goal: "Ship v1" })
  ).json();
  const task = await (
    await api.request("tasks", { projectId: project.id, title: "Deploy" })
  ).json();
  assert.equal(task.creator, "You");
  const saved = await api.request(
    "tasks/" + task.id,
    { revision: task.revision, stage: "Review", owner: "Lee" },
    "PATCH",
  );
  assert.equal(saved.status, 200);
  api.stop();
  api = await start(path);
  const data = await (await api.request("workspace")).json();
  assert.equal(data.tasks[0].stage, "Review");
  assert.equal(data.tasks[0].owner, "Lee");
  assert.equal(data.projects[0].goal, "Ship v1");
  assert.equal(data.activity.length, 3);
});
test("links stay inside a project, reject loops, and do not overwrite later edits", async (t) => {
  const api = await start(":memory:");
  t.after(api.stop);
  const call = api.request;
  for (const name of ["One", "Two"]) await call("projects", { name });
  const a = await (await call("tasks", { projectId: 1, title: "Plan" })).json();
  const b = await (
    await call("tasks", {
      projectId: 1,
      title: "Build",
      parentId: a.id,
      dependencies: [a.id],
    })
  ).json();
  assert.equal(b.parentId, a.id);
  for (const changes of [
    { parentId: b.id },
    { dependencies: [b.id] },
    { dependencies: [a.id] },
    { due: "2026-01-01", start: "2026-01-02" },
    { title: " " },
    { creator: "Other" },
  ]) {
    assert.equal(
      (await call("tasks/1", { revision: 1, ...changes }, "PATCH")).status,
      400,
    );
  }
  assert.equal(
    (await call("tasks", { projectId: 2, title: "Leak", parentId: 1 })).status,
    400,
  );
  assert.equal(
    (await call("tasks/1", { revision: 1, stage: "Done" }, "PATCH")).status,
    200,
  );
  assert.equal(
    (await call("tasks/1", { revision: 1, stage: "Review" }, "PATCH")).status,
    409,
  );
  const data = await (await call("workspace")).json();
  assert.equal(data.tasks.length, 2);
  assert.equal(data.tasks[0].stage, "Done");
  assert.equal(data.activity.length, 5);
});
test("comments and downloads belong to an existing task", async (t) => {
  const { request, stop, cookie } = await start(":memory:");
  t.after(stop);
  await request("projects", { name: "Plan" });
  await request("tasks", { projectId: 1, title: "Spec" });
  assert.equal((await request("tasks/1/comments", { body: "  " })).status, 400);
  assert.equal(
    (await request("tasks/1/comments", { body: "Looks good" })).status,
    201,
  );
  const data = await (await request("workspace")).json();
  assert.equal(data.comments[0].body, "Looks good");
  const upload = await fetch(
    new URL("tasks/1/files?name=test.txt", (await request("workspace")).url),
    {
      method: "POST",
      headers: { "content-type": "application/octet-stream", cookie },
      body: "test",
    },
  );
  assert.equal(upload.status, 201);
  const download = await request("files/1");
  assert.match(
    download.headers.get("content-disposition") ?? "",
    /^attachment/,
  );
  assert.equal(await download.text(), "test");
});
test("renaming a project preserves the goal unless explicitly cleared", async (t) => {
  const { request, stop } = await start(":memory:");
  t.after(stop);
  await request("projects", { name: "Initial", goal: "Send invitations" });
  const saved = await request(
    "projects/1",
    { name: "Preview", revision: 1 },
    "PATCH",
  );
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).goal, "Send invitations");
  const cleared = await request(
    "projects/1",
    { revision: 2, goal: "" },
    "PATCH",
  );
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).name, "Preview");
  assert.equal(
    (await (await request("workspace")).json()).projects[0].goal,
    "",
  );
});
test("Relay applies browser privacy defaults to successful and failed responses", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const ok = await a.request("workspace");
  const denied = await fetch(a.base + "workspace");
  assert.equal(ok.status, 200);
  assert.equal(denied.status, 401);
  const wrongOrigin = await fetch(a.base + "workspace", {
    headers: { origin: a.origin.replace("127.0.0.1", "localhost") },
  });
  assert.equal(wrongOrigin.status, 403);
  for (const { headers } of [ok, denied]) {
    assert.equal(headers.get("cache-control"), "no-store");
    assert.equal(headers.get("referrer-policy"), "strict-origin");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.match(
      headers.get("content-security-policy") ?? "",
      /frame-ancestors 'none'/,
    );
    assert.equal(headers.has("x-powered-by"), false);
  }
});
test("Google prompts use the configured HTTPS origin and secure cookies", async (t) => {
  const baseURL = "https://localhost:4322";
  const config: Config = {
    baseURL,
    secret: "test-only-local-https-configuration-0971",
    providers: {
      google: { clientId: "test-web-client", clientSecret: "test-only" },
    },
    deliver: async () => {},
  };
  await assert.rejects(
    workspace(":memory:", { ...config, baseURL: "https://example.org" }),
    /local origin/,
  );
  const store = await workspace(":memory:", config);
  t.after(store.close);
  const post = (route: string, origin: string) =>
    store.auth.handler(
      new Request(baseURL + "/api/auth/" + route, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: "{}",
      }),
    );
  const prompt = await post("google/prompt", baseURL);
  assert.equal(prompt.status, 200);
  assert.equal((await prompt.json()).enabled, true);
  assert.ok(
    prompt.headers
      .getSetCookie()
      .some(
        (c) => c.startsWith("relay.google.challenge=") && /; Secure/i.test(c),
      ),
  );
  assert.equal(
    (await post("google/prompt", "http://localhost:4322")).status,
    403,
  );
  const signOut = await post("sign-out", baseURL);
  assert.ok(
    signOut.headers
      .getSetCookie()
      .some(
        (c) => c.startsWith("relay.google.signed_out=") && /; Secure/i.test(c),
      ),
  );
});
test("a failed activity write rolls back the comment and keeps storage details private", async (t) => {
  const { default: Database } = await import("better-sqlite3");
  const dir = mkdtempSync(join(tmpdir(), "relay-comment-"));
  const path = join(dir, "db");
  const a = await start(path);
  const db = new Database(path);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  const project = await (await a.request("projects", { name: "Notes" })).json();
  const task = await (
    await a.request("tasks", { projectId: project.id, title: "Check notes" })
  ).json();
  const post = () =>
    a.request("tasks/" + task.id + "/comments", { body: "A single note" });
  const count = () => db.prepare("SELECT COUNT(*) FROM comments").pluck().get();
  const events = () =>
    db
      .prepare("SELECT COUNT(*) FROM activity WHERE taskId=?")
      .pluck()
      .get(task.id);
  assert.equal(events(), 1);
  db.exec(
    "CREATE TRIGGER pause_activity BEFORE INSERT ON activity BEGIN SELECT RAISE(ABORT, 'synthetic storage detail'); END",
  );
  const log = t.mock.method(console, "error", () => {});
  const failed = await post();
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), {
    error: "Could not complete request",
  });
  assert.equal(count(), 0);
  assert.equal(events(), 1);
  assert.equal(log.mock.calls.length, 1);
  assert.doesNotMatch(
    log.mock.calls[0].arguments.join(" "),
    /synthetic storage detail|A single note/,
  );
  db.exec("DROP TRIGGER pause_activity");
  assert.equal((await post()).status, 201);
  assert.equal(count(), 1);
  assert.equal(events(), 2);
});
test("workspace creation rolls back when its audit record cannot be saved", async (t) => {
  const { default: Database } = await import("better-sqlite3");
  const dir = mkdtempSync(join(tmpdir(), "relay-audit-"));
  const path = join(dir, "db");
  const a = await start(path);
  const db = new Database(path);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  const create = () =>
    a.request("organizations", { name: "Reviews", kind: "Standard" });
  const count = () =>
    db
      .prepare("SELECT COUNT(*) FROM workspaces WHERE personal IS NULL")
      .pluck()
      .get();
  assert.equal((await a.request("me")).status, 200);
  db.exec(
    "CREATE TRIGGER pause_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  t.mock.method(console, "error", () => {});
  assert.equal((await create()).status, 500);
  assert.equal(count(), 0);
  db.exec("DROP TRIGGER pause_audit");
  assert.equal((await create()).status, 200);
  assert.equal(count(), 1);
});
test("invitations distinguish direct roles from links and report stale revocation", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Planning", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const read = async () => (await owner("management")).json();
  const settings = (await read()).settings;
  const manage = (body: object) => owner("manage", body);
  assert.equal(
    (
      await manage({
        op: "settings",
        expected: settings,
        settings: { ...settings, links: true },
      })
    ).status,
    200,
  );
  assert.equal(
    (await manage({ op: "invite", role: "Manager", email: "" })).status,
    403,
  );
  assert.equal(
    (await manage({ op: "invite", role: "Manager", email: "lead@example.org" }))
      .status,
    200,
  );
  const invitation = (await read()).invites[0];
  assert.equal(invitation.hash, "");
  const revoke = () => manage({ op: "revoke", id: invitation.id });
  assert.equal((await revoke()).status, 200);
  assert.equal((await revoke()).status, 404);
  assert.deepEqual((await read()).invites, []);
  const created = await manage({ op: "invite", role: "Member", email: "" });
  assert.equal(created.status, 200);
  const token = new URL((await created.json()).link).hash.split(".")[1];
  const first = client(a, await account(a, "first@example.org"));
  const second = client(a, await account(a, "next@example.org"));
  assert.equal((await first("join", { id, token })).status, 200);
  assert.deepEqual((await read()).invites, []);
  assert.equal((await second("join", { id, token })).status, 403);
  const expiring = await manage({
    op: "invite",
    role: "Member",
    email: "",
    days: 1,
  });
  const last = new URL((await expiring.json()).link).hash.split(".")[1];
  const { expires } = (await read()).invites[0];
  const clock = t.mock.method(Date, "now", () => expires - 1);
  assert.equal((await read()).invites.length, 1);
  clock.mock.mockImplementation(() => expires);
  assert.deepEqual((await read()).invites, []);
  assert.equal((await second("join", { id, token: last })).status, 403);
});
test("a comment-only member can post while the task and its revision stay unchanged", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Review", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const email = "reviewer@example.org";
  const reviewer = client(a, await account(a, email), id);
  const role = {
    name: "Commenter",
    rules: { view: "Allow", comment: "Allow" },
  };
  assert.equal((await owner("manage", { op: "role", role })).status, 200);
  assert.equal(
    (await owner("manage", { op: "invite", role: role.name, email })).status,
    200,
  );
  const { invite } = (await (await reviewer("me")).json()).invitations[0];
  assert.equal((await reviewer("join", { id, invite })).status, 200);
  const project = await (await owner("projects", { name: "Draft" })).json();
  const task = await (
    await owner("tasks", { projectId: project.id, title: "Read draft" })
  ).json();
  assert.equal(
    (await reviewer("projects/" + project.id + "/agents")).status,
    403,
  );
  assert.equal(
    (
      await reviewer("projects/" + project.id + "/agents", {
        op: "run",
        agentId: "planner",
        version: 1,
        taskId: task.id,
        revision: 1,
      })
    ).status,
    403,
  );
  const path = "tasks/" + task.id;
  assert.equal(
    (await reviewer(path + "/comments", { body: "Looks good" })).status,
    201,
  );
  assert.equal(
    (
      await reviewer(
        path,
        { revision: task.revision, title: "Rename" },
        "PATCH",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await reviewer("tasks/batch", {
        projectId: project.id,
        tasks: [{ id: task.id, revision: 1 }],
        action: "trash",
      })
    ).status,
    403,
  );
  assert.equal(
    (await reviewer(path + "/duplicate", { revision: 1, subtasks: true }))
      .status,
    403,
  );
  assert.equal(
    (
      await reviewer(
        "projects/" + project.id,
        { revision: 1, columns: [] },
        "PATCH",
      )
    ).status,
    403,
  );
  const state = await (await reviewer("workspace")).json();
  assert.deepEqual(state.permissions[project.id], ["view", "comment"]);
  assert.deepEqual(state.tasks, [task]);
  assert.equal(state.comments[0].body, "Looks good");
});
test("signed-out requests and cross-workspace identifiers cannot return protected records", async (t) => {
  const api = await start(":memory:");
  t.after(api.stop);
  const p = await (await api.request("projects", { name: "Private" })).json();
  assert.equal((await fetch(api.base + "workspace")).status, 401);
  const org = await (
    await api.request("organizations", { name: "Outside", kind: "Standard" })
  ).json();
  const other = await fetch(api.base + "tasks", {
    method: "POST",
    headers: {
      cookie: api.cookie,
      "x-workspace": String(org.id),
      "content-type": "application/json",
    },
    body: JSON.stringify({ projectId: p.id, title: "Oops" }),
  });
  assert.equal(other.status, 404);
});
type Api = Awaited<ReturnType<typeof start>>;
function sessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .filter((x) => !x.endsWith("="))
    .join("; ");
}
function client(a: Api, cookie: string, space?: number) {
  return async (route: string, body?: object, method = body ? "POST" : "GET") =>
    fetch(a.base + route, {
      method,
      headers: {
        "Content-Type": "application/json",
        origin: a.origin,
        cookie,
        ...(space ? { "x-workspace": String(space) } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
}
async function account(a: Api, email: string) {
  const input = { email, password: "Another-secure-test-234", name: "Jordan" };
  assert.equal((await a.auth("sign-up/email", input)).status, 200);
  const url = a.latest();
  await fetch(url, { redirect: "manual" });
  const login = await a.auth("sign-in/email", input);
  assert.equal(login.status, 200);
  return sessionCookie(login);
}
test("verified accounts, single-use invitations, access restrictions and suspension isolate files and history", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const b = await account(a, "second@example.org");
  const profile = await (await client(a, b)("me")).json();
  const { id } = await (
    await a.request("organizations", { name: "Studio", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id),
    other = client(a, b, id);
  const project = await (await owner("projects", { name: "Budget" })).json();
  const task = await (
    await owner("tasks", { title: "Forecast", projectId: project.id })
  ).json();
  const upload = await fetch(
    a.base + "tasks/" + task.id + "/files?name=data.txt",
    {
      method: "POST",
      headers: {
        cookie: a.cookie,
        "x-workspace": String(id),
        "content-type": "application/octet-stream",
      },
      body: "sensitive",
    },
  );
  assert.equal(upload.status, 201);
  assert.equal((await other("workspace")).status, 403);
  assert.equal((await client(a, b)("files/1")).status, 404);
  assert.equal(
    (
      await owner("manage", {
        op: "invite",
        email: profile.user.email,
        role: "Administrator",
      })
    ).status,
    200,
  );
  const invite = (await (await client(a, b)("me")).json()).invitations[0]
    .invite;
  assert.equal((await client(a, b)("join", { id, invite })).status, 200);
  assert.equal((await client(a, b)("join", { id, invite })).status, 403);
  assert.equal((await other("files/1")).status, 200);
  const view = {
    projectId: project.id,
    mode: "Board",
    name: "Mine",
    filters: emptyFilters,
  };
  assert.equal((await other("views", view)).status, 200);
  assert.equal((await (await owner("workspace")).json()).views.length, 0);
  assert.equal(
    (
      await owner(
        "tasks/" + task.id,
        { revision: 1, owner: profile.user.email },
        "PATCH",
      )
    ).status,
    200,
  );
  const handle = "@" + profile.user.username;
  await owner("tasks/" + task.id + "/comments", {
    body: handle + " hello " + handle.toUpperCase(),
  });
  const inbox = snapshot.parse(await (await other("workspace")).json());
  assert.equal(inbox.notifications.length, 2);
  assert.equal(inbox.views.length, 1);
  const note = { id: inbox.notifications[0].id };
  assert.equal((await owner("notifications/read", note)).status, 404);
  assert.equal((await other("notifications/read", note)).status, 200);
  assert.equal(
    (await (await other("workspace")).json()).notifications[0].seen,
    1,
  );
  const o = await (await owner("management")).json();
  const access = { ...o.projects[project.id], restricted: true };
  assert.equal(
    (
      await owner("manage", {
        op: "project",
        id: project.id,
        expected: o.projects[project.id],
        access,
      })
    ).status,
    200,
  );
  assert.equal((await other("projects/" + project.id + "/agents")).status, 404);
  const hidden = await (await other("workspace")).json();
  for (const key of [
    "projects",
    "tasks",
    "files",
    "comments",
    "activity",
    "inactive",
    "views",
    "notifications",
  ])
    assert.deepEqual(hidden[key], []);
  assert.equal((await other("files/1")).status, 404);
  assert.equal((await other("notifications/read", note)).status, 404);
  assert.equal((await other("views", view)).status, 404);
  assert.equal(
    (await other("tasks/1", { revision: 1, title: "Changed" }, "PATCH")).status,
    404,
  );
  assert.equal(
    (
      await other("manage", {
        op: "project",
        id: project.id,
        access: { ...access, restricted: false },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await owner("manage", {
        op: "membership",
        id: profile.user.id,
        state: "Suspended",
      })
    ).status,
    200,
  );
  assert.equal((await other("workspace")).status, 403);
  assert.equal((await client(a, b)("workspace")).status, 200);
  assert.ok(
    (await (await owner("audit")).json()).some(
      (x: { event: string }) => x.event === "membership",
    ),
  );
});
test("company enrollment requires TOTP, then signed-out recovery code login restores access", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const input = { kind: "Company", name: "Umbrella" };
  const session = client(a, a.cookie);
  assert.equal((await session("organizations", input)).status, 403);
  const enroll = await session("auth/two-factor/enable", {
    password: a.credentials.password,
  });
  assert.equal(enroll.status, 200);
  const { totpURI, backupCodes } = await enroll.json();
  const otp = URI.parse(totpURI);
  assert.ok(otp instanceof TOTP);
  const verified = await session("auth/two-factor/verify-totp", {
    code: otp.generate(),
  });
  assert.equal(verified.status, 200);
  const signed = client(a, sessionCookie(verified) || a.cookie);
  assert.equal((await signed("me")).status, 200);
  assert.equal((await signed("organizations", input)).status, 200);
  const { user } = await (await signed("me")).json();
  await signed("auth/sign-out", {});
  const usernameLogin = await a.auth("sign-in/username", {
    username: user.username,
    password: a.credentials.password,
  });
  assert.equal((await usernameLogin.json()).twoFactorRedirect, true);
  assert.equal(
    (await client(a, sessionCookie(usernameLogin))("me")).status,
    401,
  );
  const first = await a.auth("sign-in/email", a.credentials);
  assert.equal((await first.json()).twoFactorRedirect, true);
  const challenge = client(a, sessionCookie(first));
  assert.equal((await challenge("me")).status, 401);
  const recovered = await challenge("auth/two-factor/verify-backup-code", {
    code: backupCodes[0],
  });
  assert.equal(recovered.status, 200);
  const restored = client(a, sessionCookie(recovered));
  assert.equal((await restored("me")).status, 200);
});
test("role inheritance uses scoped deny precedence, including mandatory section restrictions", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const b = await account(a, "engineer@example.org");
  const m = (await (await client(a, b)("me")).json()).user;
  const { id } = await (
    await a.request("organizations", {
      name: "Engineering",
      kind: "Standard",
      discoverable: true,
      confirm: true,
    })
  ).json();
  const owner = client(a, a.cookie, id),
    other = client(a, b, id);
  assert.equal((await client(a, b)("join", { id, request: true })).status, 200);
  async function manage(data: object) {
    assert.equal((await owner("manage", data)).status, 200);
  }
  await manage({ op: "approve", id: m.id });
  const p = await (await owner("projects", { name: "Release" })).json();
  const create = () => other("tasks", { title: "Ship", projectId: p.id });
  assert.equal((await create()).status, 201);
  await manage({
    op: "role",
    role: {
      name: "Planner",
      rules: { createTasks: "Allow", editProjects: "Deny" },
    },
  });
  const assignment = {
    subject: m.id,
    role: "Planner",
    target: String(p.id),
    level: "Project",
  };
  await manage({ op: "assign", assignment });
  await manage({
    op: "assign",
    assignment: { ...assignment, role: "Manager" },
  });
  const scoped = await (await other("inspect?project=" + p.id)).json();
  for (const key of ["createProjects", "manageTeams", "invite"]) {
    assert.equal(
      scoped.find((x: { action: string }) => x.action === key).allow,
      false,
    );
  }
  assert.equal((await other("projects", { name: "Outside" })).status, 403);
  await manage({ op: "assign", assignment: { ...assignment, role: "Viewer" } });
  assert.equal((await create()).status, 403);
  const why = await (await other("inspect?project=" + p.id)).json();
  assert.equal(
    why.find((x: { action: string }) => x.action === "createTasks").allow,
    false,
  );
  await manage({
    op: "section",
    section: { name: "Secret", restricted: true, grants: [] },
  });
  const o = await (await owner("management")).json();
  await manage({
    op: "project",
    expected: o.projects[p.id],
    id: p.id,
    access: { ...o.projects[p.id], section: o.sections[0].id, grants: [m.id] },
  });
  assert.equal((await create()).status, 404);
});
test("local import is explicit, one-time, and preserves legacy tasks and attachments", async (t) => {
  const { default: Database } = await import("better-sqlite3");
  const dir = mkdtempSync(join(tmpdir(), "relay-import-"));
  const file = join(dir, "original");
  const legacy = new Database(file);
  legacy.exec(`
 CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,goal TEXT,key TEXT UNIQUE,revision INTEGER DEFAULT 1);
 CREATE TABLE tasks(id INTEGER PRIMARY KEY,projectId INTEGER,fields TEXT,creator TEXT,revision INTEGER DEFAULT 1);
 CREATE TABLE activity(id INTEGER PRIMARY KEY,projectId INTEGER,taskId INTEGER,message TEXT,time TEXT);
 CREATE TABLE files(id INTEGER PRIMARY KEY,taskId INTEGER,name TEXT,content BLOB);
 INSERT INTO projects VALUES(1,'Original','Goal','ORI',1);
 INSERT INTO activity VALUES(1,1,1,'created ORI-1','2025-01-01');
 INSERT INTO files VALUES(1,1,'a.txt',x'4142');`);
  const { defaults } = await import("../src/model");
  legacy
    .prepare("INSERT INTO tasks VALUES(1,1,?,'You',3)")
    .run(JSON.stringify({ ...defaults, title: "Original task" }));
  legacy.close();
  const a = await start(file);
  t.after(() => {
    a.stop();
    rmSync(dir, { recursive: true });
  });
  assert.equal((await a.request("files/1")).status, 404);
  assert.equal((await a.request("claim", { code: "invalid" })).status, 403);
  assert.equal((await a.request("claim", { code: "test-claim" })).status, 200);
  assert.equal((await a.request("claim", { code: "test-claim" })).status, 409);
  const state = await (await a.request("workspace")).json();
  assert.equal(state.tasks[0].revision, 3);
  assert.equal(state.tasks[0].state, "Active");
  assert.deepEqual(state.projects[0].columns, [
    "To Do",
    "In Progress",
    "Review",
    "Done",
  ]);
  assert.equal(state.activity[0].actor, "You");
  assert.equal(await (await a.request("files/1")).text(), "AB");
});
test("team access follows membership and primary transfer requires an active owner", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const b = await account(a, "a2@example.org");
  const m = (await (await client(a, b)("me")).json()).user;
  const { id } = await (
    await a.request("organizations", { name: "Team project", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id),
    peer = client(a, b, id);
  async function manage(input: object, code = 200) {
    const res = await owner("manage", input);
    assert.equal(res.status, code);
  }
  await manage({ op: "invite", email: m.email, role: "Member" });
  const invite = (await (await client(a, b)("me")).json()).invitations[0]
    .invite;
  await client(a, b)("join", { id, invite });
  await manage({ op: "transfer", id: m.id }, 403);
  const p = await (
    await owner("projects", { name: "P", visibility: "Team" })
  ).json();
  await manage({
    op: "team",
    team: {
      name: "Design",
      users: [m.id],
      managers: [],
      department: "",
      description: "",
    },
  });
  const o = await (await owner("management")).json();
  await manage({
    op: "project",
    expected: o.projects[p.id],
    id: p.id,
    access: { ...o.projects[p.id], teams: [o.teams[0].id] },
  });
  assert.equal((await (await peer("workspace")).json()).projects.length, 1);
  await manage({ op: "membership", id: m.id, state: "Suspended" });
  const edit = { op: "membership", id: m.id, role: "Viewer", state: "Active" };
  await manage({ ...edit, expected: { role: "Member", state: "Active" } }, 409);
  await manage(edit, 409);
  assert.equal((await peer("workspace")).status, 403);
  await manage({
    op: "team",
    expected: o.teams[0],
    team: { ...o.teams[0], description: "New description", users: [] },
  });
  await manage({
    op: "membership",
    id: m.id,
    role: "Member",
    state: "Active",
    expected: { role: "Member", state: "Suspended" },
  });
  assert.equal(
    (await (await peer("workspace")).json()).projects.length,
    1,
    "Suspension must preserve team access across edits",
  );
  const currentOrg = await (await owner("management")).json();
  await manage({
    op: "team",
    expected: currentOrg.teams[0],
    team: { ...o.teams[0], users: [] },
  });
  assert.equal((await (await peer("workspace")).json()).projects.length, 0);
  await manage({
    op: "project",
    id: p.id,
    expected: currentOrg.projects[p.id],
    access: {
      ...o.projects[p.id],
      visibility: "Organization",
      teams: [o.teams[0].id],
    },
  });
  await manage({
    op: "assign",
    assignment: {
      role: "Viewer",
      level: "Team",
      target: o.teams[0].id,
      subject: m.id,
    },
  });
  assert.equal(
    (await peer("tasks", { projectId: p.id, title: "Scope test" })).status,
    403,
  );
  await manage({ op: "membership", id: m.id, role: "Owner" });
  assert.equal(
    (await peer("manage", { op: "membership", id: m.id, state: "Removed" }))
      .status,
    403,
  );
  await manage({ op: "transfer", id: m.id });
  await manage({ op: "delete", confirm: "Team project" }, 403);
  assert.equal(
    (await peer("manage", { op: "delete", confirm: "Team project" })).status,
    200,
  );
  assert.equal((await owner("workspace")).status, 404);
});
test("password reset invalidates existing sessions and accepts only the new password", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const r = await a.auth("request-password-reset", {
    email: a.credentials.email,
    redirectTo: a.origin + "/",
  });
  assert.equal(r.status, 200);
  const redirect = await fetch(a.latest(), { redirect: "manual" });
  const token = new URL(redirect.headers.get("location")!).searchParams.get(
    "token",
  );
  assert.ok(token);
  const next = "New-test-password-2026";
  assert.equal(
    (await a.auth("reset-password", { token, newPassword: next })).status,
    200,
  );
  assert.equal((await a.request("me")).status, 401);
  assert.equal((await a.auth("sign-in/email", a.credentials)).status, 401);
  assert.equal(
    (
      await a.auth("sign-in/email", {
        email: a.credentials.email,
        password: next,
      })
    ).status,
    200,
  );
});
test("a failed notification cannot turn a committed password reset into a failure", async (t) => {
  const a = await start(":memory:", true);
  t.after(a.stop);
  await a.auth("request-password-reset", {
    email: a.credentials.email,
    redirectTo: a.origin + "/",
  });
  const redirect = await fetch(a.latest(), { redirect: "manual" });
  const token = new URL(redirect.headers.get("location")!).searchParams.get(
    "token",
  );
  const next = "Another-reset-test-49";
  assert.equal(
    (await a.auth("reset-password", { token, newPassword: next })).status,
    200,
  );
  const login = await a.auth("sign-in/email", {
    email: a.credentials.email,
    password: next,
  });
  assert.equal(login.status, 200);
  const state = await (await client(a, sessionCookie(login))("me")).json();
  assert.ok(
    state.security.some(
      (r: { event: string }) => r.event === "Security notification failed",
    ),
  );
});
test("removing a member while uploading rejects the pending commit and invitation replay", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const b = await account(a, "upload@example.org"),
    person = client(a, b);
  const m = (await (await person("me")).json()).user;
  const { id } = await (
    await a.request("organizations", { name: "Collab", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const p = await (await owner("projects", { name: "Shared" })).json();
  await owner("manage", { op: "invite", email: m.email, role: "Member" });
  const invite = (await (await person("me")).json()).invitations[0].invite;
  await person("join", { id, invite });
  const task = await (
    await owner("tasks", { title: "Review", owner: m.email, projectId: p.id })
  ).json();
  const { request } = await import("node:http");
  const upload = request(
    a.base + "tasks/" + task.id + "/files?name=example.txt",
    {
      method: "POST",
      headers: {
        cookie: b,
        "x-workspace": String(id),
        "content-type": "application/octet-stream",
      },
    },
  );
  const response = once(upload, "response");
  upload.write("start");
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(
    (await owner("manage", { op: "membership", id: m.id, state: "Removed" }))
      .status,
    200,
  );
  upload.end("end");
  const [result] = await response;
  result.resume();
  assert.equal(result.statusCode, 403);
  assert.equal((await person("join", { id, invite })).status, 403);
  const state = await (await owner("workspace")).json();
  assert.equal(state.files.length, 0);
  assert.equal(state.tasks[0].owner, "");
});
test("administrators can suspend and restore custom roles without replacing them", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Roles", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  await owner("manage", {
    op: "role",
    role: { name: "Reader", rules: { view: "Allow" } },
  });
  async function add(email: string, role: string) {
    const cookie = await account(a, email);
    const who = client(a, cookie);
    await owner("manage", { op: "invite", email, role });
    const info = await (await who("me")).json();
    assert.equal(
      (await who("join", { id, invite: info.invitations[0].invite })).status,
      200,
    );
    return { id: info.user.id, call: client(a, cookie, id) };
  }
  const admin = await add("admin@example.org", "Administrator");
  const reader = await add("reader@example.net", "Reader");
  for (const state of ["Suspended", "Active"]) {
    assert.equal(
      (
        await admin.call("manage", {
          op: "membership",
          id: reader.id,
          expected: {
            role: "Reader",
            state: state === "Active" ? "Suspended" : "Active",
          },
          state,
          role: "Reader",
        })
      ).status,
      200,
    );
  }
  const info = await (await reader.call("management")).json();
  assert.equal(info.me.role, "Reader");
  const o = await (await owner("management")).json();
  assert.equal(
    (
      await owner("manage", {
        op: "settings",
        expected: o.settings,
        settings: { ...o.settings, domains: ["example.org"] },
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner("manage", { op: "membership", id: reader.id, role: "Owner" }))
      .status,
    403,
  );
});
test("usernames are unique across accounts, editable, and preserve verification", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { user } = await (await a.request("me")).json();
  assert.match(user.username, /^user_[a-f0-9]{12}$/);
  const signup = {
    name: "Another",
    email: "another@example.org",
    username: "Hello_2",
    password: a.credentials.password,
  };
  for (const username of ["ab", "2foo", "foo.bar", "a".repeat(25)])
    assert.equal((await a.request("username", { username })).status, 400);
  const created = await a.auth("sign-up/email", signup);
  assert.equal(created.status, 200);
  assert.equal((await created.json()).user.username, "hello_2");
  const login = { username: "HELLO_2", password: signup.password };
  assert.equal((await a.auth("sign-in/username", login)).status, 403);
  await fetch(a.latest(), { redirect: "manual" });
  assert.equal((await a.auth("sign-in/username", login)).status, 200);
  assert.equal(
    (
      await a.auth("sign-up/email", {
        ...signup,
        email: "third@example.org",
        username: "hello_2",
      })
    ).status,
    400,
  );
  assert.equal(
    (await a.request("username", { username: "hEllo_2" })).status,
    409,
  );
  assert.equal(
    (await a.request("username", { username: "bad input" })).status,
    400,
  );
  assert.equal(
    (await a.request("username", { username: "Mine", id: "someone" })).status,
    400,
  );
  assert.equal((await a.request("username", { username: "Mine" })).status, 200);
  assert.equal((await (await a.request("me")).json()).user.username, "mine");
  const m = await (await a.request("management")).json();
  assert.equal(m.me.username, "mine");
  assert.equal(m.members[0].username, "mine");
  assert.equal(
    (await a.auth("sign-in/username", { ...login, username: user.username }))
      .status,
    401,
  );
  assert.equal((await a.auth("sign-in/email", a.credentials)).status, 200);
});

test("legacy users get stable usernames during migration", async (t) => {
  const { default: Database } = await import("better-sqlite3");
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const path = join(dir, "legacy.sqlite");
  t.after(() => rmSync(dir, { recursive: true }));
  const db = new Database(path);
  db.exec(
    "CREATE TABLE user(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,emailVerified INTEGER NOT NULL,image TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,twoFactorEnabled INTEGER); INSERT INTO user VALUES('old','You','old@example.org',1,NULL,1,1,0),('old2','You','other@example.org',1,NULL,1,1,0)",
  );
  db.close();
  const read = () => {
    const db = new Database(path);
    const names = db
      .prepare("SELECT username FROM user WHERE id LIKE 'old%' ORDER BY id")
      .pluck()
      .all() as string[];
    db.close();
    return names;
  };
  (await start(path)).stop();
  const first = read();
  assert.equal(new Set(first).size, 2);
  for (const name of first) assert.match(name, /^user_[a-f0-9]{12}$/);
  (await start(path)).stop();
  assert.deepEqual(read(), first);
});

test("personal mail sends only to the configured inbox and reports provider failures", async () => {
  const settings = {
    RELAY_INBOX: "Me@example.org",
    RESEND_API_KEY: "dummy-key",
  };
  assert.throws(() => providerConfig({ RELAY_INBOX: settings.RELAY_INBOX }));
  let attempts = 0;
  const cfg = providerConfig(settings, async (url, options) => {
    attempts++;
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(
      new Headers(options?.headers).get("authorization"),
      "Bearer dummy-key",
    );
    assert.equal(options?.redirect, "error");
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body.to, ["me@example.org"]);
    assert.match(body.text, /verify-email/);
    return Response.json({ id: "success" });
  });
  const msg = {
    email: "me@example.org",
    subject: "Verify",
    url: "http://127.0.0.1:4321/api/auth/verify-email",
  };
  await assert.rejects(
    cfg.deliver!({ ...msg, email: "another@example.org" }),
    /configured Resend inbox/,
  );
  await cfg.deliver!(msg);
  assert.equal(attempts, 1);
  const fail = providerConfig(
    settings,
    async () => new Response("sensitive text", { status: 403 }),
  );
  await assert.rejects(fail.deliver!(msg), /could not send email/);
});

test("provider setup exposes only capabilities and uses registered OAuth callbacks", async (t) => {
  const { providers, inbox } = providerConfig({
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret",
    GITHUB_CLIENT_ID: "github-id",
    GITHUB_CLIENT_SECRET: "github-secret",
    RELAY_INBOX: "one@example.org",
    RESEND_API_KEY: "dummy",
  });
  const a = await start(":memory:", false, { providers, inbox });
  t.after(a.stop);
  assert.deepEqual(await (await a.request("setup")).json(), {
    local: false,
    personalMail: true,
    providers: ["google", "github"],
  });
  assert.equal(
    (
      await a.auth("sign-up/email", {
        ...a.credentials,
        name: "Test",
        email: "other@example.org",
      })
    ).status,
    400,
  );
  for (const provider of ["google", "github"]) {
    const response = await a.auth("sign-in/social", {
      provider,
      callbackURL: a.origin + "/",
      disableRedirect: true,
    });
    assert.equal(response.status, 200);
    const target = new URL((await response.json()).url);
    assert.equal(
      target.hostname,
      provider === "google" ? "accounts.google.com" : "github.com",
    );
    assert.equal(
      target.searchParams.get("redirect_uri"),
      a.base + "auth/callback/" + provider,
    );
    assert.equal(target.searchParams.get("client_id"), provider + "-id");
    assert.ok(!target.href.includes("-secret"));
  }
});

// Exercise Better Auth's real Google verification and callback code with a local issuer fixture.
async function googleFixture(t: TestContext) {
  const clientId = "relay-test.apps.googleusercontent.com";
  const a = await start(":memory:", false, {
    providers: { google: { clientId, clientSecret: "test-only-secret" } },
  });
  t.after(a.stop);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const key = {
    ...publicKey.export({ format: "jwk" }),
    kid: "fixture",
    alg: "RS256",
    use: "sig",
  };
  const encode = (data: object) =>
    Buffer.from(JSON.stringify(data)).toString("base64url");
  function issue(claims: object) {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: "https://accounts.google.com",
      aud: clientId,
      iat: now,
      exp: now + 300,
      sub: "123456",
      name: "Taylor",
      email: "taylor@example.org",
      email_verified: true,
      ...claims,
    };
    const data = encode({ alg: "RS256", kid: key.kid }) + "." + encode(payload);
    return (
      data +
      "." +
      sign("sha256", Buffer.from(data), privateKey).toString("base64url")
    );
  }
  let redirectToken = "";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href === "https://www.googleapis.com/oauth2/v3/certs")
        return Response.json({ keys: [key] });
      if (url.href === "https://oauth2.googleapis.com/token")
        return Response.json({
          id_token: redirectToken,
          access_token: "fixture",
          token_type: "Bearer",
          expires_in: 3600,
        });
      assert.equal(url.origin, a.origin, "Unexpected external request");
      return realFetch(input, init);
    },
  );
  async function prompt(claims: object = {}) {
    const response = await a.auth("google/prompt", {});
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.clientId, clientId);
    assert.equal(data.clientSecret, undefined);
    assert.ok(data.nonce);
    const cookie = sessionCookie(response);
    const body = {
      provider: "google",
      idToken: {
        nonce: data.nonce,
        token: issue({ nonce: data.nonce, ...claims }),
      },
    };
    return {
      body,
      cookie,
      login: () => client(a, cookie)("auth/sign-in/social", body),
    };
  }
  async function redirect(claims: object, link = false) {
    redirectToken = issue(claims);
    const start = await client(a, link ? a.cookie : "")(
      link ? "auth/link-social" : "auth/sign-in/social",
      {
        provider: "google",
        callbackURL: a.origin + "/",
        disableRedirect: true,
      },
    );
    assert.equal(start.status, 200);
    const target = new URL((await start.json()).url);
    const callback = new URL(target.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", target.searchParams.get("state")!);
    callback.searchParams.set("code", "test-code");
    return fetch(callback, {
      headers: {
        cookie: [link ? a.cookie : "", sessionCookie(start)]
          .filter(Boolean)
          .join("; "),
      },
      redirect: "manual",
    });
  }
  return { a, prompt, redirect };
}

test("first Google One Tap creates a personal account and returning Google sign-ins use the same ID", async (t) => {
  const { a, prompt, redirect } = await googleFixture(t);
  const first = await (await prompt()).login();
  assert.equal(first.status, 200);
  const me = await (await client(a, sessionCookie(first))("me")).json();
  assert.equal(me.user.email, "taylor@example.org");
  assert.match(me.user.username, /^user_/);
  assert.ok(me.personal);
  const returning = await (await prompt()).login();
  assert.equal(returning.status, 200);
  assert.equal((await returning.json()).user.id, me.user.id);
  const fallback = await redirect({});
  assert.equal(fallback.headers.get("location"), a.origin + "/");
  assert.equal(
    (await (await client(a, sessionCookie(fallback))("me")).json()).personal,
    me.personal,
  );
});

test("matching emails require verified explicit linking, then Google One Tap reuses the original account", async (t) => {
  const { a, prompt, redirect } = await googleFixture(t);
  const existing = { email: a.credentials.email };
  const first = await (await prompt(existing)).login();
  assert.equal(first.status, 401);
  assert.equal((await first.json()).message, "account not linked");
  const blocked = await redirect(existing);
  assert.equal(
    blocked.headers.get("location"),
    a.origin + "/?error=account_not_linked",
  );
  assert.equal(
    (await a.auth("link-social", { provider: "google" })).status,
    401,
  );
  const accounts = async () =>
    (await (await a.request("auth/list-accounts")).json()).map(
      (x: { providerId: string }) => x.providerId,
    );
  assert.deepEqual(await accounts(), ["credential"]);
  const linked = await redirect(existing, true);
  assert.equal(linked.headers.get("location"), a.origin + "/");
  assert.deepEqual((await accounts()).sort(), ["credential", "google"]);
  const result = await (await prompt(existing)).login();
  assert.equal(result.status, 200);
  assert.equal(
    (await result.json()).user.id,
    (await (await a.request("me")).json()).user.id,
  );
  assert.equal((await a.auth("sign-in/email", a.credentials)).status, 200);
});

test("Google button provisions a new user, explicit sign-out pauses One Tap but permits button sign-in", async (t) => {
  const { a, redirect, prompt } = await googleFixture(t);
  const login = await redirect({});
  assert.equal(login.headers.get("location"), a.origin + "/");
  const signed = client(a, sessionCookie(login));
  const original = await (await signed("me")).json();
  assert.equal(original.user.email, "taylor@example.org");
  assert.deepEqual(await (await signed("auth/google/prompt", {})).json(), {
    enabled: false,
  });
  const pending = await prompt();
  const out = await signed("auth/sign-out", {});
  const paused = client(a, sessionCookie(out));
  assert.match(sessionCookie(out), /signed_out=1/);
  assert.deepEqual(await (await paused("auth/google/prompt", {})).json(), {
    enabled: false,
  });
  assert.equal(
    (
      await client(a, pending.cookie + "; " + sessionCookie(out))(
        "auth/sign-in/social",
        pending.body,
      )
    ).status,
    401,
  );
  assert.equal((await signed("me")).status, 401);
  const manual = await paused("auth/sign-in/social", { provider: "google" });
  assert.equal(manual.status, 200);
  assert.equal(
    new URL((await manual.json()).url).hostname,
    "accounts.google.com",
  );
});

test("a successfully used Google credential cannot be replayed", async (t) => {
  const { prompt } = await googleFixture(t);
  const attempt = await prompt();
  assert.equal((await attempt.login()).status, 200);
  assert.equal((await attempt.login()).status, 401);
});
test("One Tap rejects a missing browser challenge and a mismatched token nonce", async (t) => {
  const { a, prompt } = await googleFixture(t);
  const p = await prompt({ nonce: "another-browser" });
  assert.equal((await a.auth("sign-in/social", p.body)).status, 401);
  assert.equal((await p.login()).status, 401);
});
test("Google tokens must have a matching audience and a verified email", async (t) => {
  const { prompt } = await googleFixture(t);
  assert.equal(
    (await (await prompt({ aud: "another-client" })).login()).status,
    401,
  );
  assert.equal(
    (await (await prompt({ email_verified: false })).login()).status,
    403,
  );
});
test("Google sign-in preserves Relay two-factor protection on a linked account", async (t) => {
  const { a, redirect, prompt } = await googleFixture(t);
  const existing = { email: a.credentials.email };
  const linked = await redirect(existing, true);
  assert.equal(linked.headers.get("location"), a.origin + "/");
  const session = client(a, a.cookie);
  const enroll = await session("auth/two-factor/enable", {
    password: a.credentials.password,
  });
  const { totpURI, backupCodes } = await enroll.json();
  const otp = URI.parse(totpURI);
  assert.ok(otp instanceof TOTP);
  const verified = await session("auth/two-factor/verify-totp", {
    code: otp.generate(),
  });
  assert.equal(verified.status, 200);
  const login = await (await prompt(existing)).login();
  assert.equal(login.status, 200);
  const pending = client(a, sessionCookie(login));
  assert.equal((await pending("me")).status, 428);
  assert.equal(
    (await pending("auth/link-social", { provider: "google" })).status,
    403,
  );
  const proof = await pending("auth/two-factor/verify-backup-code", {
    code: backupCodes[0],
  });
  assert.equal(proof.status, 200);
  assert.equal(
    (await client(a, sessionCookie(proof) || sessionCookie(login))("me"))
      .status,
    200,
  );
});

test("Phase 2.5 task lifecycle preserves links and history and rejects stale batches", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const call = a.request;
  await call("projects", { name: "Orbit" });
  await call("tasks", { projectId: 1, title: "Release" });
  await call("tasks", {
    projectId: 1,
    title: "Notes",
    parentId: 1,
    dependencies: [1],
  });
  await call("tasks/1/comments", { body: "Check layouts" });
  const first = { id: 1, revision: 1 },
    second = { id: 2, revision: 1 };
  const batch = (tasks: object[], action: string, changes?: object) =>
    call("tasks/batch", { projectId: 1, tasks, action, changes });
  const state = async () =>
    snapshot.parse(await (await call("workspace")).json());
  assert.equal(
    (await batch([first, { ...second, revision: 2 }], "archive")).status,
    409,
  );
  assert.equal((await state()).tasks.length, 2);
  assert.equal((await batch([first], "archive")).status, 200);
  assert.equal((await call("tasks/1/comments", { body: "late" })).status, 409);
  assert.equal(
    (await call("tasks/1", { revision: 2, title: "late" }, "PATCH")).status,
    409,
  );
  let data = await state();
  assert.equal(data.tasks[0].parentId, 1);
  assert.equal(data.inactive[0].state, "Archived");
  assert.equal((await batch([{ id: 1, revision: 2 }], "trash")).status, 200);
  assert.equal((await state()).inactive[0].state, "Trash");
  assert.equal((await batch([{ id: 1, revision: 3 }], "restore")).status, 200);
  assert.equal(
    (
      await batch([{ id: 1, revision: 4 }, second], "edit", {
        stage: "Review",
        priority: "High",
      })
    ).status,
    200,
  );
  data = await state();
  assert.equal(data.inactive.length, 0);
  assert.equal(data.comments[0].body, "Check layouts");
  assert.deepEqual(
    data.tasks.map((t) => t.stage),
    ["Review", "Review"],
  );
  assert.ok(
    data.activity.find(
      (e) =>
        e.taskId === 1 &&
        e.details.includes("Medium") &&
        e.details.includes("High"),
    ),
  );
});
test("Phase 2.5 duplicates remap nested links and workflows migrate occupied columns", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const call = a.request;
  await call("projects", { name: "Orbit" });
  await call("tasks", { projectId: 1, title: "Release", stage: "Review" });
  await call("tasks", {
    projectId: 1,
    title: "Notes",
    parentId: 1,
    dependencies: [1],
  });
  await call("tasks", {
    projectId: 1,
    title: "Draft",
    parentId: 2,
    dependencies: [1, 2],
  });
  await call("tasks/1/comments", { body: "Private draft" });
  const state = async () =>
    snapshot.parse(await (await call("workspace")).json());
  const duplicate = () =>
    call("tasks/1/duplicate", { revision: 1, subtasks: true });
  assert.equal((await duplicate()).status, 201);
  let data = await state();
  assert.equal(data.tasks.length, 6);
  assert.equal(data.tasks[3].title, "Copy of Release");
  assert.deepEqual(data.tasks[5].dependencies, [4, 5]);
  assert.equal(data.tasks[5].parentId, 5);
  assert.equal(data.comments.length, 1);
  assert.equal(
    (
      await call("views", {
        projectId: 1,
        mode: "Board",
        name: "Review work",
        filters: { ...emptyFilters, status: "Review" },
      })
    ).status,
    200,
  );
  const workflow = (columns: object[]) =>
    call("projects/1", { revision: 1, columns }, "PATCH");
  assert.equal((await workflow([])).status, 409);
  assert.equal((await workflow([{ name: "done", from: null }])).status, 400);
  assert.equal(
    (
      await workflow([
        { name: "QA", from: "Review" },
        { name: "Ready", from: null },
      ])
    ).status,
    200,
  );
  data = await state();
  assert.deepEqual(data.projects[0].columns, ["To Do", "QA", "Ready", "Done"]);
  assert.equal(data.tasks[3].stage, "QA");
  assert.equal(data.views[0].filters.status, "QA");
  assert.equal((await duplicate()).status, 409);
  assert.equal(
    (await call("tasks", { projectId: 1, title: "Other", stage: "Review" }))
      .status,
    400,
  );
  assert.equal(
    (await call("tasks", { projectId: 1, title: "Other", stage: "Ready" }))
      .status,
    201,
  );
});

test("Phase 2.5 batches roll back late validation failures and cannot cross project boundaries", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  for (const name of ["One", "Two"]) await a.request("projects", { name });
  for (const projectId of [1, 1, 2])
    await a.request("tasks", {
      projectId,
      title: "Work",
      start: projectId === 1 ? "2026-04-01" : "",
    });
  await a.request("tasks/2", { revision: 1, start: "2026-04-12" }, "PATCH");
  const batch = (id: number, revision: number) =>
    a.request("tasks/batch", {
      action: "edit",
      projectId: 1,
      tasks: [
        { id: 1, revision: 1 },
        { id, revision },
      ],
      changes: { due: "2026-04-04" },
    });
  assert.equal((await batch(2, 2)).status, 400);
  assert.equal((await batch(3, 1)).status, 404);
  const { tasks, activity } = snapshot.parse(
    await (await a.request("workspace")).json(),
  );
  assert.equal(tasks[0].revision, 1);
  assert.equal(tasks[0].due, "");
  assert.equal(activity.length, 6);
});

async function agentProject(
  t: TestContext,
  provider?: ModelProvider,
  cloud?: OpenAIConfig,
  file = ":memory:",
  runner?: Runner,
) {
  const a = await start(file, false, {}, provider, cloud, runner);
  t.after(a.stop);
  const call = a.request;
  await call("projects", { name: "Launch", goal: "Ship the app" });
  const create = (title: string, extra = {}) =>
    call("tasks", { projectId: 1, title, ...extra });
  const agents = (body?: object) => call("projects/1/agents", body);
  const read = async (): Promise<AgentPanel> => (await agents()).json();
  const tasks = async () =>
    snapshot.parse(await (await call("workspace")).json()).tasks;
  const run = {
    op: "run",
    agentId: "planner",
    taskId: 1,
    revision: 1,
    version: 1,
  };
  return { a, call, create, agents, read, tasks, run };
}
test("Agents · parallel proposals stay read-only until one human approval creates the graph", async (t) => {
  const { agents, create, read, tasks, run } = await agentProject(t);
  await create("Launch", {
    description: "- [ ] Wire API\n- [ ] Build view\n- [x] Done",
  });
  assert.equal((await read()).runs.length, 0);
  assert.equal((await agents(run)).status, 200);
  const plan = (await read()).runs[0];
  assert.equal(plan.state, "Pending");
  assert.equal(plan.stale, false);
  assert.deepEqual(plan.events, [
    "run.requested",
    "supervisor.routed",
    "plan.proposed",
  ]);
  assert.deepEqual(plan.route, ["Project supervisor", "Planner"]);
  assert.deepEqual(
    plan.steps.map((s) => s.needs),
    [[], [0], [0], [1, 2]],
  );
  assert.equal(plan.steps[1].title, "Wire API");
  assert.throws(
    () => validateGraph([{ ...plan.steps[0], needs: [0] }]),
    /dependencies/,
  );
  assert.equal((await agents(run)).status, 409);
  assert.equal((await tasks()).length, 1);
  const approve = { op: "decide", runId: plan.id, approve: true };
  assert.equal((await agents({ ...approve, steps: [] })).status, 400);
  assert.equal((await agents(approve)).status, 200);
  assert.equal((await agents(approve)).status, 409);
  const children = (await tasks()).slice(1);
  assert.deepEqual(
    children.map((t) => t.dependencies),
    [[], [2], [2], [3, 4]],
  );
  assert.ok(
    children.every(
      (t) => t.parentId === 1 && t.stage === "Backlog" && t.creator === "You",
    ),
  );
  assert.deepEqual((await read()).runs[0].decision?.created, [2, 3, 4, 5]);
});
test("Agents · permissions and hierarchy enforce caps, immutable versions and cycle checks", async (t) => {
  const { agents, create, read, tasks, run } = await agentProject(t);
  await create("Launch");
  const policy = {
    op: "policy",
    scope: "workspace",
    revision: 0,
    supervisor: "Relay lead",
  };
  assert.equal((await agents({ ...policy, limit: 3 })).status, 400);
  assert.equal((await agents({ ...policy, limit: 1 })).status, 200);
  assert.equal((await agents({ ...policy, limit: 0 })).status, 409);
  assert.equal((await agents(run)).status, 200);
  let panel = await read();
  assert.equal(panel.runs[0].state, "Suggested");
  assert.deepEqual(panel.runs[0].route, [
    "Relay lead",
    "Project supervisor",
    "Planner",
  ]);
  assert.equal(panel.runs[0].steps.length, 0);
  assert.equal(
    (await agents({ op: "decide", runId: panel.runs[0].id, approve: true }))
      .status,
    409,
  );
  const lead = { ...fromTemplate(1), name: "Lead" };
  const { id } = await (
    await agents({ op: "agent", version: 0, body: lead })
  ).json();
  assert.ok(id);
  assert.equal(
    (
      await agents({
        op: "agent",
        id,
        version: 1,
        body: { ...lead, reportsTo: id },
      })
    ).status,
    400,
  );
  const edit = {
    op: "agent",
    id: "planner",
    version: 1,
    body: { ...fromTemplate(0), reportsTo: id, level: 0 },
  };
  assert.equal((await agents(edit)).status, 200);
  assert.equal((await agents(edit)).status, 409);
  assert.equal((await agents({ ...run, version: 2 })).status, 403);
  panel = await read();
  assert.equal(panel.versions.filter((a) => a.id === "planner").length, 2);
  assert.equal((await tasks()).length, 1);
});
test("Agents · plans cannot cross projects or apply to changed parents, policies or siblings", async (t) => {
  const { call, agents, create, read, tasks, run } = await agentProject(t);
  await create("Release");
  await call("projects", { name: "Other" });
  const other = (body: object) => call("projects/2/agents", body);
  assert.equal((await other(run)).status, 409);
  const { id } = await (await agents(run)).json();
  const decide = { op: "decide", runId: id, approve: true };
  assert.equal((await other(decide)).status, 404);
  await create("Existing child", { parentId: 1 });
  assert.equal((await read()).runs[0].stale, true);
  assert.equal((await agents(decide)).status, 409);
  assert.equal((await agents({ ...decide, approve: false })).status, 200);
  assert.equal((await read()).runs[0].state, "Rejected");
  const next = await (await agents(run)).json();
  await call("tasks/1", { title: "Different", revision: 1 }, "PATCH");
  assert.equal((await agents({ ...decide, runId: next.id })).status, 409);
  const last = await (await agents({ ...run, revision: 2 })).json();
  assert.equal(
    (
      await agents({
        op: "policy",
        scope: "project",
        revision: 0,
        limit: 0,
        supervisor: "",
      })
    ).status,
    200,
  );
  assert.equal((await agents({ ...decide, runId: last.id })).status, 409);
  assert.equal((await agents({ ...run, revision: 2 })).status, 403);
  assert.equal((await tasks()).length, 2);
});
test("Agents · explicit event and hourly rules honor priority, cooldown, caps and no recursive planning", async (t) => {
  const { a, create, agents, read, tasks } = await agentProject(t);
  const body = {
    ...fromTemplate(0),
    onCreate: true,
    everyHours: 1,
    priority: "High",
    cooldown: 5,
    dailyLimit: 2,
  };
  const clock = Date.now();
  assert.equal(
    (await agents({ op: "agent", id: "planner", version: 1, body })).status,
    200,
  );
  await create("Ignore");
  assert.equal(
    (
      await create("Oversized", {
        priority: "High",
        description: "- [ ] Item\n".repeat(21),
      })
    ).status,
    201,
  );
  assert.match((await read()).triggerErrors.planner, /20 steps/);
  await a.request("tasks/2", { revision: 1, stage: "Done" }, "PATCH");
  await create("Important", { priority: "High" });
  await create("Another", { priority: "High" });
  const first = await read();
  assert.equal(first.runs.length, 1);
  assert.deepEqual(first.triggerErrors, {});
  assert.equal(first.runs[0].trigger, "Task created");
  assert.equal(first.runs[0].taskId, 3);
  assert.equal(
    (await agents({ op: "decide", runId: first.runs[0].id, approve: true }))
      .status,
    200,
  );
  assert.equal((await read()).runs.length, 1);
  const advance = t.mock.method(Date, "now", () => clock + 3700000);
  a.tickAgents();
  a.tickAgents();
  advance.mock.mockImplementation(() => clock + 7400000);
  a.tickAgents();
  advance.mock.restore();
  const pending = (await read()).runs;
  assert.equal(pending.length, 2);
  assert.equal(pending[0].trigger, "Schedule");
  assert.equal(pending[0].taskId, 4);
  assert.equal((await tasks()).length, 7);
});

test("Agents · saved proposals survive restart and failed approval rolls back every child", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-plan-"));
  const path = join(dir, "db");
  let api = await start(path);
  t.after(() => {
    api.stop();
    rmSync(dir, { recursive: true });
  });
  await api.request("projects", { name: "Launch" });
  await api.request("tasks", { projectId: 1, title: "Release" });
  const send = (body?: object) => api.request("projects/1/agents", body);
  const read = async (): Promise<AgentPanel> => (await send()).json();
  const { id } = await (
    await send({
      op: "skill",
      body: {
        name: "Demo",
        step: "Demo {task}",
        phase: "Verify",
        description: "Share results internally.",
      },
    })
  ).json();
  const body = { ...fromTemplate(0), skills: ["scope", id] };
  assert.equal(
    (await send({ op: "agent", id: "planner", version: 1, body })).status,
    200,
  );
  assert.equal(
    (
      await send({
        op: "run",
        agentId: "planner",
        version: 2,
        taskId: 1,
        revision: 1,
      })
    ).status,
    200,
  );
  api.stop();
  api = await start(path);
  const panel = await read();
  assert.ok(panel.skills.some((s) => s.id === id));
  assert.equal(panel.runs[0].version, 2);
  assert.equal(panel.runs[0].steps[1].title, "Demo Release");
  const decision = { op: "decide", runId: panel.runs[0].id, approve: true };
  const db = new Database(path);
  try {
    db.exec(
      "CREATE TRIGGER stop_demo BEFORE INSERT ON tasks WHEN json_extract(NEW.fields,'$.title')='Demo Release' BEGIN SELECT RAISE(ABORT,'test'); END",
    );
    assert.equal((await send(decision)).status, 500);
    assert.equal(db.prepare("SELECT count(*) FROM tasks").pluck().get(), 1);
    assert.equal((await read()).runs[0].state, "Pending");
    db.exec("DROP TRIGGER stop_demo");
    assert.equal((await send(decision)).status, 200);
    assert.equal(db.prepare("SELECT count(*) FROM tasks").pluck().get(), 3);
  } finally {
    db.close();
  }
});
test("Agents · a suspended manager cannot keep triggering new proposals or save an in-flight draft", async (t) => {
  let suspend!: () => Promise<Response>;
  let suspensionStatus: number | undefined;
  const provider = fixtureModel(async () => {
    suspensionStatus = (await suspend()).status;
    return {
      summary: ["Check the release."],
      steps: [
        {
          phase: "Verify",
          title: "Check",
          description: "Review scope.",
          example: "Inspect a sample report.",
          doneWhen: "It meets the export rules.",
        },
      ],
    };
  });
  const a = await start(":memory:", false, {}, provider);
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Launch", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const email = "lead@example.org";
  const cookie = await account(a, email);
  const lead = client(a, cookie, id);
  const who = client(a, cookie);
  await owner("manage", { op: "invite", role: "Manager", email });
  const profile = await (await who("me")).json();
  assert.equal(
    (await who("join", { id, invite: profile.invitations[0].invite })).status,
    200,
  );
  const project = await (await owner("projects", { name: "Feature" })).json();
  const path = "projects/" + project.id + "/agents";
  const input = {
    op: "agent",
    version: 1,
    id: "planner",
    body: { ...fromTemplate(0), onCreate: true, cooldown: 0 },
  };
  assert.equal((await lead(path + "/models")).status, 403);
  assert.equal(
    (await lead(path, { op: "warmup", settingsRevision: 1 })).status,
    403,
  );
  assert.equal((await lead(path, { ...aiSettings, model: "" })).status, 403);
  assert.equal((await lead(path, input)).status, 200);
  const create = (title: string) =>
    owner("tasks", { projectId: project.id, title });
  const before = await create("Before");
  assert.equal(before.status, 201);
  const task = await before.json();
  const runs = async () =>
    ((await (await owner(path)).json()) as AgentPanel).runs;
  assert.equal((await runs()).length, 1);
  assert.equal((await owner(path, aiSettings)).status, 200);
  suspend = () =>
    owner("manage", {
      op: "membership",
      id: profile.user.id,
      state: "Suspended",
    });
  // The Planner already has a pending proposal. Use a second agent on the same task.
  const draft = await lead(path, {
    op: "generate",
    agentId: "supervisor",
    version: 1,
    taskId: task.id,
    revision: task.revision,
    settingsRevision: 1,
  });
  assert.equal(suspensionStatus, 200);
  assert.equal(draft.status, 403);
  assert.equal((await runs()).length, 1);
  assert.equal((await lead(path)).status, 403);
  assert.equal((await create("After")).status, 201);
  assert.equal((await runs()).length, 1);
});

const aiSettings = {
  op: "ai",
  model: "qwen3.5:4b",
  dailyLimit: 2,
  revision: 0,
};
function fixtureModel(
  reply: (request: Record<string, unknown>) => unknown | Promise<unknown>,
  control: {
    resident?: () => number;
    warm?: (request: unknown) => Promise<Response> | Response;
  } = {},
) {
  return ollama(async (url, init) => {
    assert.equal(init?.redirect, "error");
    const root = "http://127.0.0.1:11434/api/";
    if (url === root + "tags")
      return Response.json({
        models: [aiSettings.model, "other:cloud"].map((name) => ({
          name,
          details: { format: "gguf" },
        })),
      });
    if (url === root + "show")
      return Response.json({
        capabilities: ["completion", "thinking"],
        model_info: { "general.architecture": "test" },
      });
    if (url === root + "ps") {
      const context = control.resident?.();
      return Response.json({
        models: context
          ? [{ name: aiSettings.model, context_length: context }]
          : [],
      });
    }
    assert.equal(url, root + "chat");
    const request = JSON.parse(String(init?.body));
    if (!request.messages)
      return (
        control.warm?.(request) ??
        Response.json({ done: true, done_reason: "load" })
      );
    const data = await reply(request);
    return Response.json({
      done: true,
      done_reason: "stop",
      message: { role: "assistant", content: JSON.stringify(data) },
      prompt_eval_count: 150,
      eval_count: 42,
    });
  });
}
test("AI · settings are opt-in, requests exclude unrelated data and only approval creates tasks", async (t) => {
  let seen = "";
  const provider = fixtureModel((request) => {
    seen = JSON.stringify(request);
    return {
      summary: ["Check both clients."],
      steps: ["Verify", "Work", "Work"].map((phase, i) => ({
        phase,
        title: "Proposal " + i,
        description: "Prepare release notes " + i,
        example: "A sample entry " + i,
        doneWhen: "Check the entry against build " + i,
      })),
    };
  });
  const { run, agents, create, read, tasks, call } = await agentProject(
    t,
    provider,
  );
  await create("Release", { description: "Test both", owner: "Private Name" });
  await create("Unrelated title");
  const ask = { ...run, op: "generate", settingsRevision: 1 };
  assert.equal((await agents(ask)).status, 409);
  assert.equal(
    (await agents({ ...aiSettings, model: "bad:cloud" })).status,
    400,
  );
  assert.deepEqual(await (await call("projects/1/agents/models")).json(), {
    models: [aiSettings.model],
  });
  assert.equal((await agents(aiSettings)).status, 200);
  assert.equal((await agents(aiSettings)).status, 409);
  assert.equal((await agents(ask)).status, 200);
  assert.match(seen, /Test both/);
  assert.doesNotMatch(seen, /Private Name|Unrelated title|one@example/);
  const panel = await read();
  const draft = panel.runs[0];
  assert.equal(draft.usage?.outputTokens, 42);
  assert.deepEqual(
    draft.steps.map((s) => s.needs),
    [[], [], [0, 1]],
  );
  assert.equal((await tasks()).length, 2);
  assert.equal((await agents(ask)).status, 409);
  assert.equal((await read()).ai.used, 1);
  assert.equal(
    (await agents({ op: "decide", runId: draft.id, approve: true })).status,
    200,
  );
  assert.deepEqual((await tasks()).at(-1)?.dependencies, [3, 4]);
});
test("AI · invalid replies count toward the daily cap and cannot write or override task fields", async (t) => {
  const provider = fixtureModel(() => ({
    summary: ["Test"],
    steps: [
      { title: "Extra", description: "Text", phase: "Work", owner: "someone" },
    ],
  }));
  const { agents, run, read, create, tasks } = await agentProject(t, provider);
  await create("Original");
  await agents({ ...aiSettings, dailyLimit: 1 });
  const ask = { ...run, op: "generate", settingsRevision: 1 };
  assert.equal((await agents(ask)).status, 502);
  assert.equal((await agents(ask)).status, 429);
  assert.equal(
    (await agents({ ...aiSettings, revision: 1, dailyLimit: 1 })).status,
    200,
  );
  assert.equal((await agents({ ...ask, settingsRevision: 2 })).status, 429);
  assert.equal((await read()).runs.length, 0);
  assert.equal((await tasks()).length, 1);
  assert.equal((await agents(run)).status, 200);
  assert.equal((await read()).runs[0].usage, undefined);
});
test("AI · task revisions are checked again after inference, with no simultaneous requests", async (t) => {
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const provider = fixtureModel(async () => {
    entered();
    await pending;
    return { summary: ["Ask for a date."] };
  });
  const { agents, create, read, run, call } = await agentProject(t, provider);
  await create("Original");
  await agents(aiSettings);
  await agents({
    op: "policy",
    scope: "project",
    revision: 0,
    limit: 1,
    supervisor: "",
  });
  const ask = { ...run, op: "generate", settingsRevision: 1 };
  const first = agents(ask);
  await Promise.race([
    started,
    first.then(() => {
      throw Error("Unexpected early response");
    }),
  ]);
  try {
    assert.equal((await agents(ask)).status, 429);
    assert.equal(
      (await call("tasks/1", { title: "Changed", revision: 1 }, "PATCH"))
        .status,
      200,
    );
  } finally {
    release();
  }
  assert.equal((await first).status, 409);
  assert.equal((await read()).runs.length, 0);
  assert.equal((await agents({ ...ask, revision: 2 })).status, 200);
  const advice = (await read()).runs[0];
  assert.equal(advice.state, "Suggested");
  assert.deepEqual(advice.steps, []);
});

test("AI · remote aliases and unavailable models stop before sending the task", async (t) => {
  let attempted = false;
  const provider = ollama(async (url) => {
    if (String(url).endsWith("/tags"))
      return Response.json({
        models: [{ name: aiSettings.model, details: { format: "gguf" } }],
      });
    if (String(url).endsWith("/show"))
      return Response.json({
        remote_host: "https://example.org",
        capabilities: ["completion"],
        model_info: { "general.architecture": "test" },
      });
    attempted = true;
    throw Error("Unexpected call");
  });
  const { agents, run, create, read } = await agentProject(t, provider);
  await create("Private task");
  assert.equal(
    (await agents({ ...aiSettings, model: "missing:latest" })).status,
    409,
  );
  assert.equal((await agents(aiSettings)).status, 200);
  assert.equal(
    (await agents({ ...run, op: "generate", settingsRevision: 1 })).status,
    409,
  );
  assert.equal(attempted, false);
  assert.equal((await read()).runs.length, 0);
});

function paidFixture(
  cents: number,
  send: typeof fetch,
  email = "one@example.org",
) {
  return openAIConfig(
    {
      RELAY_OPENAI_OWNER_EMAIL: email,
      RELAY_OPENAI_API_KEY: "test-only",
      RELAY_OPENAI_MONTHLY_CENTS: String(cents),
    },
    send,
  );
}
test("OpenAI · no key use at zero cap or for a different account", async (t) => {
  let calls = 0;
  const send = async () => {
    calls++;
    return Response.json({});
  };
  assert.equal(openAIConfig({}), undefined);
  assert.throws(() => openAIConfig({ RELAY_OPENAI_MONTHLY_CENTS: "-1" }));
  for (const config of [
    paidFixture(0, send),
    paidFixture(500, send, "other@example.org"),
  ]) {
    const { create, agents, run, read } = await agentProject(
      t,
      undefined,
      config,
    );
    await create("Private");
    assert.equal((await read()).cloud?.limitMicros, 0);
    assert.equal((await agents({ ...run, op: "preview" })).status, 403);
    assert.equal(
      (
        await agents({
          ...run,
          op: "openai",
          ticket: "e091c30a-0d39-4ad8-acda-f77778df4332",
        })
      ).status,
      403,
    );
  }
  assert.equal(calls, 0);
});
test("OpenAI · preview is local, one-use, revision-bound and bills only reported token estimates", async (t) => {
  const calls: string[] = [];
  const cloud = paidFixture(4, async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init?.redirect, "error");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store, false);
    assert.equal(body.text.format.strict, true);
    calls.push(body.input);
    return Response.json({
      status: "completed",
      output: [
        { type: "reasoning" },
        {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: JSON.stringify({ summary: ["Check deadline."] }),
            },
          ],
        },
      ],
      usage: { input_tokens: 120, output_tokens: 20 },
    });
  });
  const { create, call, agents, run, read } = await agentProject(
    t,
    undefined,
    cloud,
  );
  await create("Original", { owner: "Not shared" });
  await agents({
    op: "policy",
    scope: "project",
    revision: 0,
    limit: 1,
    supervisor: "",
  });
  const old = await (await agents({ ...run, op: "preview" })).json();
  await call("tasks/1", { title: "Changed", revision: 1 }, "PATCH");
  const updated = { ...run, revision: 2 };
  assert.equal(
    (await agents({ ...updated, op: "openai", ticket: old.ticket })).status,
    409,
  );
  const preview = await (await agents({ ...updated, op: "preview" })).json();
  assert.equal(calls.length, 0);
  assert.doesNotMatch(JSON.stringify(preview), /test-only|Not shared/);
  const request = { ...updated, op: "openai", ticket: preview.ticket };
  assert.equal((await agents(request)).status, 200);
  assert.equal((await agents(request)).status, 409);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0]), JSON.parse(preview.content));
  const panel = await read();
  assert.equal(panel.cloud?.usedMicros, 70);
  assert.equal(panel.runs[0].usage?.costMicros, 70);
  assert.equal(panel.runs[0].state, "Suggested");
});
test("OpenAI · failures retain budget across restart, suppress raw errors and never retry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-budget-"));
  const path = join(dir, "db");
  let calls = 0;
  const config = paidFixture(3, async () => {
    calls++;
    throw Error("sensitive provider error");
  });
  let a = await start(path, false, {}, undefined, config);
  t.after(() => {
    a.stop();
    rmSync(dir, { recursive: true });
  });
  await a.request("projects", { name: "Check" });
  await a.request("tasks", { projectId: 1, title: "Test" });
  const send = (body: object) => a.request("projects/1/agents", body);
  const input = {
    op: "preview",
    taskId: 1,
    agentId: "planner",
    revision: 1,
    version: 1,
  };
  const { ticket } = await (await send(input)).json();
  const r = await send({ ...input, op: "openai", ticket });
  assert.equal(r.status, 502);
  assert.doesNotMatch(await r.text(), /sensitive provider error/);
  a.stop();
  a = await start(path, false, {}, undefined, config);
  assert.equal((await send(input)).status, 429);
  assert.equal(calls, 1);
});

test("Ollama · cold starts, context changes and eviction get a separate loading and initial draft timeout", async (t) => {
  const timing = t.mock.method(
    AbortSignal,
    "timeout",
    () => new AbortController().signal,
  );
  let resident = 0;
  const warmups: unknown[] = [];
  const provider = fixtureModel(() => ({ summary: ["Ready"] }), {
    resident: () => resident,
    warm: (body) => {
      warmups.push(body);
      resident = 8192;
      return Response.json({ done: true, done_reason: "load" });
    },
  });
  const input = {
    planning: false,
    goal: "Private goal",
    task: {
      title: "Private title",
      description: "Private details",
      priority: "Medium" as const,
    },
    instructions: "",
    skills: [],
  };
  async function run() {
    const model = await provider.prepare(aiSettings.model);
    await model.generate(input);
  }
  await run();
  await run();
  resident = 4096;
  await run();
  resident = 0;
  await run();
  assert.equal(warmups.length, 3);
  for (const body of warmups)
    assert.deepEqual(body, {
      model: aiSettings.model,
      options: { num_ctx: 8192 },
      stream: false,
    });
  assert.deepEqual(
    timing.mock.calls
      .map((c) => c.arguments[0])
      .filter((n) => n !== undefined && n > 5000),
    [180000, 180000, 90000, 180000, 180000, 180000, 180000],
  );
});
test("Ollama · manual warm-up needs a saved model, uses no quota and recovers after failure", async (t) => {
  let loads = 0;
  const provider = fixtureModel(() => ({ summary: ["Unexpected"] }), {
    warm: () =>
      Response.json(
        ++loads === 1 ? { done: false } : { done: true, done_reason: "load" },
      ),
  });
  const { agents, read } = await agentProject(t, provider);
  const warm = { op: "warmup", settingsRevision: 1 };
  assert.equal((await agents(warm)).status, 409);
  await agents(aiSettings);
  assert.equal((await agents({ ...warm, model: "other:1" })).status, 400);
  assert.equal((await agents(warm)).status, 502);
  assert.equal((await agents(warm)).status, 200);
  const panel = await read();
  assert.equal(panel.ai.used, 0);
  assert.equal(panel.runs.length, 0);
  assert.equal(loads, 2);
});
test("Ollama · a task edited during warm-up never reaches the model", async (t) => {
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sent = false;
  const provider = fixtureModel(
    () => {
      sent = true;
      return { summary: ["Unexpected"] };
    },
    {
      warm: async () => {
        entered();
        await gate;
        return Response.json({ done: true, done_reason: "load" });
      },
    },
  );
  const { agents, call, create, run, read } = await agentProject(t, provider);
  await create("Original");
  await agents(aiSettings);
  const attempt = agents({ ...run, op: "generate", settingsRevision: 1 });
  await Promise.race([
    waiting,
    attempt.then(() => {
      throw Error("Unexpected early response");
    }),
  ]);
  try {
    assert.equal(
      (await agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
    assert.equal(
      (await call("tasks/1", { revision: 1, title: "Changed" }, "PATCH"))
        .status,
      200,
    );
  } finally {
    release();
  }
  assert.equal((await attempt).status, 409);
  assert.equal(sent, false);
  const panel = await read();
  assert.equal(panel.ai.used, 1);
  assert.equal(panel.runs.length, 0);
});

const memoryPath = "projects/1/agents/memory";
const dayMs = 86400000;
function saveNote(revision: number, text: string, extra: object = {}) {
  return {
    op: "save",
    projectId: 1,
    revision,
    text,
    agentId: null,
    sourceId: null,
    ...extra,
  };
}
async function memoryResult<T = MemorySnapshot>(response: Promise<Response>) {
  const r = await response;
  assert.equal(r.status, 200);
  return (await r.json()) as T;
}

test("Agent memory · notes survive restart, replacements are atomic and audit omits bodies", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-memory-")),
    path = join(dir, "db");
  let api = await start(path);
  t.after(() => {
    api.stop();
    rmSync(dir, { recursive: true });
  });
  const memory = (body?: object) => memoryResult(api.request(memoryPath, body));
  await api.request("projects", { name: "Launch" });
  const first = await memory(saveNote(0, "  PRIVATE note one  "));
  const original = first.notes[0];
  assert.equal(original.text, "PRIVATE note one");
  assert.equal(original.author, "You");
  assert.equal(original.expires - original.created, 30 * dayMs);
  assert.equal(original.agentId, null);
  const second = await memory(
    saveNote(1, "PRIVATE note two", { agentId: "planner" }),
  );
  assert.equal(second.notes.length, 2);
  api.stop();
  api = await start(path);
  assert.deepEqual((await memory()).notes, second.notes);
  const db = new Database(path);
  try {
    db.exec(
      "CREATE TRIGGER stop_memory BEFORE INSERT ON agent_notes BEGIN SELECT RAISE(ABORT,'test'); END",
    );
    const replace = saveNote(2, "PRIVATE replacement", {
      replaceId: original.id,
    });
    assert.equal((await api.request(memoryPath, replace)).status, 500);
    assert.deepEqual((await memory()).notes, second.notes);
    db.exec("DROP TRIGGER stop_memory");
    const replaced = await memory(replace);
    assert.equal(replaced.notes.length, 2);
    assert.ok(!replaced.notes.some((n) => n.id === original.id));
    assert.equal((await api.request(memoryPath, replace)).status, 409);
    const forget = {
      op: "forget",
      projectId: 1,
      revision: 3,
      id: replaced.notes[0].id,
    };
    assert.equal((await memory(forget)).notes.length, 1);
    assert.equal((await api.request(memoryPath, forget)).status, 409);
    const audit = db.prepare("SELECT * FROM audit").all();
    assert.match(JSON.stringify(audit), /Memory note forgotten/);
    assert.doesNotMatch(JSON.stringify(audit), /PRIVATE/);
    const preview = () =>
      memoryResult<RetentionPreview>(
        api.request(memoryPath, {
          op: "preview",
          days: 7,
          revision: 4,
          projectId: 1,
        }),
      );
    const earlier = await preview();
    db.prepare("UPDATE agent_notes SET created=?").run(Date.now() - 7 * dayMs);
    const shorten = (ticket: string) =>
      api.request(memoryPath, {
        op: "retention",
        days: 7,
        revision: 4,
        projectId: 1,
        ticket,
      });
    assert.equal((await shorten(earlier.ticket)).status, 409);
    const adjusted = await preview();
    assert.equal(adjusted.remove, 1);
    assert.equal(
      (await memoryResult(shorten(adjusted.ticket))).notes.length,
      0,
    );
    await memory(saveNote(5, "Temporary"));
    db.prepare("UPDATE agent_notes SET expires=?").run(Date.now() - 1);
    assert.equal((await memory()).notes.length, 0);
  } finally {
    db.close();
  }
  api.stop();
  api = await start(path);
  const after = new Database(path);
  try {
    assert.equal(
      after.prepare("SELECT count(*) FROM agent_notes").pluck().get(),
      0,
    );
  } finally {
    after.close();
  }
});

test("Agent memory · source visibility, cascade and same-named agents stay inside the project", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-source-")),
    path = join(dir, "db");
  const a = await start(path);
  t.after(() => {
    a.stop();
    rmSync(dir, { recursive: true });
  });
  for (const name of ["One", "Two"]) await a.request("projects", { name });
  await a.request("tasks", { projectId: 1, title: "Test" });
  const run = await (
    await a.request("projects/1/agents", {
      op: "run",
      agentId: "planner",
      version: 1,
      taskId: 1,
      revision: 1,
    })
  ).json();
  const other = "projects/2/agents/memory";
  const note = saveNote(0, "From run", {
    agentId: "planner",
    sourceId: run.id,
  });
  assert.equal((await a.request(other, note)).status, 409);
  assert.equal((await a.request(other, { ...note, projectId: 2 })).status, 409);
  const memory = () => memoryResult(a.request(memoryPath));
  const saved = await memoryResult(a.request(memoryPath, note));
  assert.equal(saved.notes[0].sourceId, run.id);
  assert.ok(saved.notes[0].sourceKey);
  assert.equal((await memoryResult(a.request(other))).notes.length, 0);
  assert.equal(
    (
      await a.request(other, {
        op: "forget",
        id: saved.notes[0].id,
        revision: 0,
        projectId: 2,
      })
    ).status,
    409,
  );
  const batch = (action: string, revision: number) =>
    a.request("tasks/batch", {
      projectId: 1,
      tasks: [{ id: 1, revision }],
      action,
    });
  assert.equal((await batch("archive", 1)).status, 200);
  assert.equal((await memory()).notes[0].text, null);
  assert.equal(
    (await a.request(memoryPath, { ...note, revision: 1 })).status,
    409,
  );
  assert.equal((await batch("restore", 2)).status, 200);
  assert.equal((await memory()).notes[0].text, "From run");
  const db = new Database(path);
  try {
    db.prepare("DELETE FROM activity WHERE taskId=1").run();
    db.prepare("DELETE FROM tasks WHERE id=1").run();
    assert.equal((await memory()).notes.length, 0);
    assert.equal(
      db.prepare("SELECT count(*) FROM agent_notes").pluck().get(),
      0,
    );
  } finally {
    db.close();
  }
});

test("Agent memory · members read, managers write, owners control retention and suspension removes access", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Launch", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const project = await (await owner("projects", { name: "Feature" })).json();
  const path = "projects/" + project.id + "/agents/memory";
  const email = "manager@example.org";
  const cookie = await account(a, email);
  const member = client(a, cookie, id),
    who = client(a, cookie);
  await owner("manage", { op: "invite", role: "Manager", email });
  const profile = await (await who("me")).json();
  assert.equal(
    (await who("join", { id, invite: profile.invitations[0].invite })).status,
    200,
  );
  for (const role of ["Manager", "Member", "Viewer"]) {
    if (role !== "Manager")
      assert.equal(
        (await owner("manage", { op: "membership", id: profile.user.id, role }))
          .status,
        200,
      );
    const save = saveNote(0, "Manager note", { projectId: project.id });
    if (role === "Manager")
      assert.equal((await member(path, save)).status, 200);
    else
      assert.equal((await member(path, { ...save, revision: 1 })).status, 403);
    if (role === "Viewer") assert.equal((await member(path)).status, 403);
    else {
      const info = await memoryResult(member(path));
      assert.equal(info.notes[0].text, "Manager note");
      assert.equal(
        (
          await member(path, {
            op: "preview",
            projectId: project.id,
            revision: 1,
            days: 0,
          })
        ).status,
        403,
      );
      if (role === "Member")
        assert.equal(
          (
            await member(path, {
              op: "forget",
              projectId: project.id,
              revision: 1,
              id: info.notes[0].id,
            })
          ).status,
          403,
        );
    }
  }
  await owner("manage", {
    op: "membership",
    id: profile.user.id,
    state: "Suspended",
  });
  assert.equal((await member(path)).status, 403);
});

test("Agent memory · owner previews changes, expired notes never revive and disabling clears all", async (t) => {
  const { call } = await agentProject(t);
  const memory = (body?: object) => memoryResult(call(memoryPath, body));
  const preview = (revision: number, days: number) =>
    memoryResult<RetentionPreview>(
      call(memoryPath, { op: "preview", projectId: 1, revision, days }),
    );
  const apply = (revision: number, days: number, ticket: string) => ({
    op: "retention",
    projectId: 1,
    revision,
    days,
    ticket,
  });
  const first = await memory(saveNote(0, "Thirty"));
  const up = await preview(1, 90);
  const longer = await memory(apply(1, 90, up.ticket));
  assert.equal(longer.notes[0].expires, first.notes[0].expires);
  const saved = await memory(saveNote(2, "Ninety"));
  assert.equal(saved.notes[0].expires - saved.notes[0].created, 90 * dayMs);
  const stale = await preview(3, 0);
  assert.equal(stale.remove, 2);
  await memory(saveNote(3, "Another"));
  assert.equal((await call(memoryPath, apply(3, 0, stale.ticket))).status, 409);
  const down = await preview(4, 7);
  assert.equal(down.shorten, 3);
  assert.equal((await call(memoryPath, apply(4, 0, down.ticket))).status, 409);
  const short = await memory(apply(4, 7, (await preview(4, 7)).ticket));
  for (const n of short.notes) assert.equal(n.expires - n.created, 7 * dayMs);
  const later = await memory(apply(5, 30, (await preview(5, 30)).ticket));
  assert.deepEqual(later.notes, short.notes);
  const off = await preview(6, 0);
  assert.equal(off.remove, 3);
  assert.equal((await memory()).notes.length, 3);
  assert.equal((await memory(apply(6, 0, off.ticket))).notes.length, 0);
  assert.equal((await call(memoryPath, saveNote(7, "Blocked"))).status, 409);
  assert.equal(
    (await memory(apply(7, 30, (await preview(7, 30)).ticket))).notes.length,
    0,
  );
});

test("Agent memory · input, scope, capacity and replacement limits are enforced", async (t) => {
  const { call } = await agentProject(t);
  for (const note of [
    saveNote(0, "   "),
    saveNote(0, "a".repeat(501)),
    saveNote(0, "spoof", { author: "owner" }),
  ])
    assert.equal((await call(memoryPath, note)).status, 400);
  assert.equal(
    (await call(memoryPath, saveNote(0, "other", { agentId: "missing" })))
      .status,
    409,
  );
  for (let i = 0; i < 100; i++)
    assert.equal(
      (await call(memoryPath, saveNote(i, "a".repeat(500)))).status,
      200,
    );
  assert.equal((await call(memoryPath, saveNote(100, "Too many"))).status, 409);
  const full = await memoryResult(call(memoryPath));
  const updated = await memoryResult(
    call(
      memoryPath,
      saveNote(100, "Replaced", { replaceId: full.notes[0].id }),
    ),
  );
  assert.equal(updated.notes.length, 100);
  assert.equal(updated.notes[0].text, "Replaced");
});

test("Agent memory · ordinary runs, provider input and the project library exclude note bodies", async (t) => {
  let sent = "";
  const provider = fixtureModel((request) => {
    sent = JSON.stringify(request);
    return { summary: ["Check scope."] };
  });
  const { a, call, agents, run, create, read } = await agentProject(
    t,
    provider,
    paidFixture(5, async () => {
      throw Error("No cloud sends expected");
    }),
  );
  await create("Export");
  await memoryResult(call(memoryPath, saveNote(0, "UNSHARED project")));
  await memoryResult(
    call(memoryPath, saveNote(1, "UNSHARED agent", { agentId: "planner" })),
  );
  const session = client(
    a,
    sessionCookie(await a.auth("sign-in/email", a.credentials)),
  );
  assert.equal((await memoryResult(session(memoryPath))).notes.length, 2);
  const preview = await memoryResult<RetentionPreview>(
    call(memoryPath, { op: "preview", days: 0, revision: 2, projectId: 1 }),
  );
  assert.equal(
    (
      await session(memoryPath, {
        op: "retention",
        days: 0,
        ticket: preview.ticket,
        revision: 2,
        projectId: 1,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await agents({
        op: "policy",
        scope: "project",
        revision: 0,
        limit: 1,
        supervisor: "",
      })
    ).status,
    200,
  );
  assert.equal((await agents(aiSettings)).status, 200);
  assert.equal(
    (await agents({ ...run, op: "generate", settingsRevision: 1 })).status,
    200,
  );
  assert.match(sent, /Export/);
  const cloud = await agents({ ...run, op: "preview" });
  assert.equal(cloud.status, 200);
  assert.equal((await agents(run)).status, 200);
  assert.doesNotMatch(
    sent + JSON.stringify(await read()) + (await cloud.text()),
    /UNSHARED/,
  );
});

test("Agent memory · notes become unreadable at the exact 7, 30 and 90 day cutoffs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-expiry-")),
    path = join(dir, "db");
  const api = await start(path);
  const db = new Database(path);
  t.after(() => {
    db.close();
    api.stop();
    rmSync(dir, { recursive: true });
  });
  await api.request("projects", { name: "Expiry" });
  let now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  try {
    const memory = (body?: object) =>
      memoryResult(api.request(memoryPath, body));
    let revision = 0;
    for (const days of [7, 30, 90]) {
      const change = { projectId: 1, revision, days };
      const preview = await memoryResult<RetentionPreview>(
        api.request(memoryPath, { ...change, op: "preview" }),
      );
      await memory({ ...change, op: "retention", ticket: preview.ticket });
      const saved = await memory(saveNote(revision + 1, "Deadline"));
      const note = saved.notes[0];
      assert.equal(note.expires - note.created, days * dayMs);
      // Age both timestamps together so the authentication session stays current.
      db.prepare("UPDATE agent_notes SET created=?,expires=? WHERE id=?").run(
        now + 1 - days * dayMs,
        now + 1,
        note.id,
      );
      assert.equal((await memory()).notes.length, 1);
      now++;
      assert.equal((await memory()).notes.length, 0);
      revision += 2;
    }
  } finally {
    clock.mock.restore();
  }
});

async function recallFixture(
  t: TestContext,
  provider?: ModelProvider,
  file?: string,
  runner?: Runner,
) {
  const p = await agentProject(t, provider, undefined, file, runner);
  await p.create("Export documents");
  const write = (body: object) => memoryResult(p.call(memoryPath, body));
  const add = async (
    revision: number,
    text: string,
    agentId: string | null = null,
  ) => {
    const n = (await write(saveNote(revision, text, { agentId }))).notes[0];
    return { id: n.id, revision: n.revision };
  };
  const shared = await add(0, "UTF-8 CSV");
  const assigned = await add(1, "Check empty input", "planner");
  const excluded = await add(2, "Never disclose this", "supervisor");
  return {
    ...p,
    write,
    add,
    shared,
    assigned,
    excluded,
    notes: [shared, assigned],
  };
}

test("Agent recall · scoped criteria are ordered, held by reference and invalidated on forget", async (t) => {
  const { call, agents, read, run, write, notes, excluded, tasks } =
    await recallFixture(t);
  for (const bad of [
    [excluded],
    [notes[0], notes[0]],
    [],
    [{ ...notes[0], revision: 1 }],
    [notes[0], { id: 9090, revision: 1 }],
  ]) {
    assert.ok(
      [400, 409].includes((await agents({ ...run, notes: bad })).status),
    );
  }
  assert.equal((await agents({ ...run, notes })).status, 200);
  const panel = await read();
  const plan = panel.runs[0];
  assert.deepEqual(plan.notes, notes);
  assert.equal(plan.stale, false);
  assert.doesNotMatch(
    JSON.stringify(panel),
    /UTF-8 CSV|Check empty input|Never disclose this/,
  );
  assert.equal((await agents(run)).status, 409);
  await write({ op: "forget", id: notes[0].id, revision: 3, projectId: 1 });
  assert.equal((await read()).runs[0].stale, true);
  assert.equal(
    (await agents({ op: "decide", runId: plan.id, approve: true })).status,
    409,
  );
  assert.equal((await tasks()).length, 1);
  assert.equal((await agents(run)).status, 200);
  const fresh = (await read()).runs[0];
  assert.equal(fresh.notes, undefined);
  assert.equal(
    (await agents({ op: "decide", runId: plan.id, approve: false })).status,
    200,
  );
  await write({ op: "forget", id: notes[1].id, revision: 4, projectId: 1 });
  assert.equal(
    (await agents({ op: "decide", runId: fresh.id, approve: true })).status,
    200,
  );
  assert.doesNotMatch(
    await (await call("workspace")).text(),
    /Check empty input/,
  );
});

test("Agent recall · renamed agents retain notes, copies and other projects cannot use them", async (t) => {
  const { agents, call, run, read, assigned, add, shared } =
    await recallFixture(t);
  const other = await add(3, "Also shared");
  const third = await add(4, "Three");
  const fourth = await add(5, "Four");
  const body = { ...fromTemplate(0), level: 1, name: "Lead", onCreate: true };
  await agents({ op: "agent", version: 1, id: "planner", body });
  const request = {
    ...run,
    version: 2,
    notes: [assigned, shared, other, third],
  };
  assert.equal(
    (await agents({ ...request, notes: [...request.notes, fourth] })).status,
    400,
  );
  assert.equal((await agents(request)).status, 200);
  const copy = await (
    await agents({
      op: "agent",
      version: 0,
      body: { ...body, name: "Copy", onCreate: false },
    })
  ).json();
  assert.equal(
    (await agents({ ...run, agentId: copy.id, notes: [assigned] })).status,
    409,
  );
  await call("tasks", { projectId: 1, title: "Automatic" });
  const automatic = (await read()).runs[0];
  assert.equal(automatic.trigger, "Task created");
  assert.equal(automatic.notes, undefined);
  await call("projects", { name: "Two" });
  await call("tasks", { projectId: 2, title: "Other project" });
  assert.equal(
    (await call("projects/2/agents", { ...run, taskId: 3, notes: [assigned] }))
      .status,
    409,
  );
  assert.equal(
    (await agents({ ...run, version: 2, op: "preview", notes: [shared] }))
      .status,
    400,
  );
  assert.equal(
    (
      await agents({
        ...run,
        version: 2,
        op: "openai",
        notes: [shared],
        ticket: "00000000-0000-4000-8000-000000000000",
      })
    ).status,
    400,
  );
});

function recallModel(
  control: {
    arch?: string;
    warm?: () => Promise<void>;
    respond?: (prompt: string, signal?: AbortSignal | null) => Promise<void>;
    response?: () => unknown;
    envelope?: () => Response;
    digest?: () => string;
  } = {},
) {
  const arch = control.arch ?? "qwen35";
  return ollama(async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const path = String(url).split("/").pop();
    if (path === "tags")
      return Response.json({
        models: [
          {
            name: aiSettings.model,
            digest: control.digest?.() ?? "local-1",
            details: { format: "gguf" },
          },
        ],
      });
    if (path === "show")
      return Response.json({
        model_info: {
          "general.architecture": arch,
          [arch + ".context_length"]: 8192,
          "tokenizer.ggml.model": "gpt2",
          "tokenizer.ggml.pre": arch,
        },
        capabilities: ["completion", "thinking"],
      });
    if (path === "ps") return Response.json({ models: [] });
    if (path === "chat") {
      assert.equal(body.messages, undefined);
      await control.warm?.();
      return Response.json({ done: true, done_reason: "load" });
    }
    assert.equal(path, "generate");
    assert.equal(body.raw, true);
    assert.equal(body.truncate, false);
    assert.equal(body.options.num_ctx, 8192);
    await control.respond?.(body.prompt, init?.signal);
    if (control.envelope) return control.envelope();
    return Response.json({
      done: true,
      done_reason: "stop",
      response: JSON.stringify(
        control.response?.() ?? {
          summary: ["Draft"],
          steps: [
            { phase: "Verify", title: "Check", description: "Verify output" },
          ],
        },
      ),
    });
  });
}

async function previewFixture(t: TestContext, provider: ModelProvider) {
  const p = await recallFixture(t, provider);
  assert.equal((await p.agents(aiSettings)).status, 200);
  const input = { ...p.run, notes: p.notes, settingsRevision: 1 };
  const preview = () => p.agents({ ...input, op: "localPreview" });
  const send = (ticket: string) => ({ ...input, op: "generate", ticket });
  return { ...p, preview, send };
}

test("Agent recall · only an exact confirmed Ollama preview may send selected text", async (t) => {
  let prompt = "";
  const { a, read, agents, preview, send, notes } = await previewFixture(
    t,
    recallModel({
      respond: async (text) => {
        prompt = text;
      },
    }),
  );
  const shown = await memoryResult<{ ticket: string; content: string }>(
    preview(),
  );
  assert.match(shown.content, /UTF-8 CSV/);
  assert.match(shown.content, /Check empty input/);
  assert.doesNotMatch(shown.content, /Never disclose this/);
  assert.equal(prompt, "");
  const input = send(shown.ticket);
  const other = client(
    a,
    sessionCookie(await a.auth("sign-in/email", a.credentials)),
  );
  assert.equal((await other("projects/1/agents", input)).status, 409);
  assert.equal((await agents({ ...input, notes: [notes[1]] })).status, 409);
  assert.equal((await agents({ ...input, ticket: undefined })).status, 400);
  assert.equal((await read()).ai.used, 0);
  assert.equal((await agents(input)).status, 200);
  assert.equal(prompt, shown.content);
  const saved = (await read()).runs[0];
  assert.deepEqual(saved.notes, notes);
  // Remove the pending-plan guard so a replay must fail on the ticket itself.
  assert.equal(
    (await agents({ op: "decide", runId: saved.id, approve: false })).status,
    200,
  );
  assert.equal((await agents(input)).status, 409);
  assert.equal((await read()).ai.used, 1);
});

test("Agent recall · unsupported models, changed weights and oversized prompts fail before reservation", async (t) => {
  let digest = "local-1",
    calls = 0;
  const respond = async () => {
    calls++;
  };
  const p = await previewFixture(
    t,
    recallModel({ digest: () => digest, respond }),
  );
  const { ticket } = await memoryResult<{ ticket: string }>(p.preview());
  digest = "local-2";
  assert.equal((await p.agents(p.send(ticket))).status, 409);
  assert.equal(
    (
      await p.call(
        "tasks/1",
        { revision: 1, description: "漢".repeat(2500) },
        "PATCH",
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await p.agents({
        ...p.run,
        revision: 2,
        op: "localPreview",
        settingsRevision: 1,
        notes: p.notes,
      })
    ).status,
    400,
  );
  assert.equal((await p.read()).ai.used, 0);
  const unknown = await previewFixture(
    t,
    recallModel({ arch: "unsupported", respond }),
  );
  assert.equal((await unknown.preview()).status, 409);
  assert.equal((await unknown.read()).ai.used, 0);
  assert.equal(calls, 0);
});

test("Agent recall · expiry during warm-up or inference blocks disclosure or persistence", async (t) => {
  for (const duringWarmup of [true, false]) {
    let calls = 0;
    const dir = mkdtempSync(join(tmpdir(), "recall-"));
    const file = join(dir, "db");
    let now = Date.now();
    const expire = () => {
      now++;
    };
    const a = await start(
      file,
      false,
      {},
      recallModel({
        warm: async () => {
          if (duringWarmup) expire();
        },
        respond: async () => {
          calls++;
          expire();
        },
      }),
    );
    t.after(() => {
      a.stop();
      rmSync(dir, { recursive: true });
    });
    const agents = (input?: object) => a.request("projects/1/agents", input);
    await a.request("projects", { name: "Release" });
    await a.request("tasks", { projectId: 1, title: "CSV" });
    await agents(aiSettings);
    const source = await memoryResult(
      a.request(memoryPath, saveNote(0, "Decision")),
    );
    const db = new Database(file);
    now = Date.now();
    db.prepare("UPDATE agent_notes SET expires=?").run(now + 1);
    db.close();
    const clock = t.mock.method(Date, "now", () => now);
    try {
      const args = {
        agentId: "planner",
        taskId: 1,
        revision: 1,
        version: 1,
        settingsRevision: 1,
        notes: [{ id: source.notes[0].id, revision: now + 1 }],
      };
      const { ticket } = await memoryResult<{ ticket: string }>(
        agents({ ...args, op: "localPreview" }),
      );
      const res = await agents({ ...args, op: "generate", ticket });
      assert.equal(res.status, 409);
    } finally {
      clock.mock.restore();
    }
    const p = { read: async () => (await agents()).json() };
    assert.equal(calls, duringWarmup ? 0 : 1);
    assert.equal((await p.read()).runs.length, 0);
    assert.equal((await p.read()).ai.used, 1);
  }
});

test("Agent recall · inactive sources and retention cuts invalidate prior selections", async (t) => {
  const { agents, create, call, run, read } = await agentProject(t);
  await create("Source");
  await agents(run);
  const sourceId = (await read()).runs[0].id;
  await create("Recipient");
  const {
    notes: [note],
  } = await memoryResult(
    call(memoryPath, saveNote(0, "Original decision", { sourceId })),
  );
  const args = {
    ...run,
    taskId: 2,
    notes: [{ id: note.id, revision: note.revision }],
  };
  const batch = (action: string, revision: number) =>
    call("tasks/batch", { projectId: 1, tasks: [{ id: 1, revision }], action });
  assert.equal((await batch("archive", 1)).status, 200);
  assert.equal((await agents(args)).status, 409);
  assert.equal((await batch("restore", 2)).status, 200);
  const change = { projectId: 1, revision: 1, days: 7 };
  const { ticket } = await memoryResult<RetentionPreview>(
    call(memoryPath, { ...change, op: "preview" }),
  );
  const current = await memoryResult(
    call(memoryPath, { ...change, op: "retention", ticket }),
  );
  assert.equal((await agents(args)).status, 409);
  args.notes[0].revision = current.notes[0].revision;
  assert.equal((await agents(args)).status, 200);
  const plan = (await read()).runs[0];
  assert.equal((await batch("trash", 3)).status, 200);
  assert.equal((await read()).runs[0].stale, true);
  assert.equal(
    (await agents({ op: "decide", runId: plan.id, approve: true })).status,
    409,
  );
});

test("Agent recall · schedules never reuse manual context and preview expires without spending", async (t) => {
  const { a, agents, read, preview, send, run, notes } = await previewFixture(
    t,
    recallModel(),
  );
  const { ticket } = await memoryResult<{ ticket: string }>(preview());
  const time = Date.now();
  const clock = t.mock.method(Date, "now", () => time + 120001);
  try {
    assert.equal((await agents(send(ticket))).status, 409);
  } finally {
    clock.mock.restore();
  }
  assert.equal((await read()).ai.used, 0);
  const body = { ...fromTemplate(0), level: 1, everyHours: 1 };
  assert.equal(
    (await agents({ op: "agent", version: 1, id: "planner", body })).status,
    200,
  );
  assert.equal((await agents({ ...run, version: 2, notes })).status, 200);
  const forward = t.mock.method(Date, "now", () => time + 3700000);
  try {
    a.tickAgents();
  } finally {
    forward.mock.restore();
  }
  const panel = await read();
  assert.equal(panel.runs[0].trigger, "Schedule");
  assert.equal(panel.runs[0].notes, undefined);
  assert.deepEqual(panel.runs[1].notes, notes);
  assert.equal(panel.ai.used, 0);
});

test("Agent recall · a pending plan still blocks automatic drafts after forgetting a note", async (t) => {
  const { a, agents, read, run, write, notes } = await recallFixture(t);
  const body = { ...fromTemplate(0), level: 2, everyHours: 1 };
  assert.equal(
    (await agents({ op: "agent", version: 1, id: "planner", body })).status,
    200,
  );
  assert.equal((await agents({ ...run, version: 2, notes })).status, 200);
  await write({ op: "forget", id: notes[0].id, revision: 3, projectId: 1 });
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 3700000);
  try {
    a.tickAgents();
  } finally {
    clock.mock.restore();
  }
  const { runs } = await read();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "Pending");
  assert.equal(runs[0].stale, true);
});

const reviewPath = "projects/1/agents/reviews";
async function reviewFixture(
  t: TestContext,
  control: Parameters<typeof recallModel>[0] = {},
  long = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "relay-review-"));
  const path = join(dir, "test.sqlite");
  const model = recallModel({
    response: () => ({ summary: ["Add an encoding test."] }),
    ...control,
  });
  let api = await start(path, false, {}, model);
  t.after(() => {
    api.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const restart = async () => {
    api.stop();
    api = await start(path, false, {}, model);
  };
  const call = (route: string, body?: object) => api.request(route, body);
  const agents = (body?: object) => call("projects/1/agents", body);
  const read = () => memoryResult<AgentPanel>(agents());
  const write = (body: object) => memoryResult(call(memoryPath, body));
  await call("projects", { name: "Review CSV" });
  await call("tasks", {
    projectId: 1,
    title: "Add CSV export",
    description: long
      ? Array.from({ length: 20 }, (_, i) => "- [ ] Task " + i).join("\n")
      : "- [ ] Quote fields\n- [ ] Quote fields",
  });
  const planner = {
    ...fromTemplate(0),
    skills: ["deliver"],
    instructions: long ? "a".repeat(600) : "Sender instruction in each step",
  };
  assert.equal(
    (await agents({ op: "agent", id: "planner", version: 1, body: planner }))
      .status,
    200,
  );
  const create = async (body: ReturnType<typeof fromTemplate>) =>
    (
      await memoryResult<{ id: string }>(
        agents({ op: "agent", version: 0, body }),
      )
    ).id;
  const recipientId = await create(fromTemplate(4));
  await memoryResult(agents(aiSettings));
  const add = async (
    revision: number,
    text: string,
    agentId: string | null,
  ) => {
    const note = (await write(saveNote(revision, text, { agentId }))).notes[0];
    return { id: note.id, revision: note.revision };
  };
  const shared = await add(0, "CSV exports need UTF-8 and quoted fields", null);
  const source = await add(1, "Private planner criterion", "planner");
  const target = await add(2, "Check empty results", recipientId);
  const run = {
    op: "run",
    agentId: "planner",
    taskId: 1,
    version: 2,
    revision: 1,
    notes: [source],
  };
  const parentId = (await memoryResult<{ id: number }>(agents(run))).id;
  const input: ReviewRequest = {
    requestId: randomUUID(),
    mode: "rules",
    parentId,
    recipientId,
    question: "What might be missing?",
    notes: [shared, target],
  };
  const send = (body: object) => call(reviewPath, body);
  const preview = (changes: Partial<ReviewRequest> = {}) =>
    send({ ...input, ...changes, op: "preview" });
  const confirm = async (changes: Partial<ReviewRequest> = {}) => {
    const shown = await memoryResult<ReviewPreview>(preview(changes));
    return { ...input, ...changes, op: "confirm", ticket: shown.ticket };
  };
  const history = () =>
    memoryResult<ReviewHistory>(call(reviewPath + "/" + parentId));
  const tasks = async () =>
    snapshot.parse(await (await call("workspace")).json()).tasks;
  return {
    api,
    call,
    agents,
    read,
    write,
    create,
    source,
    target,
    shared,
    run,
    parentId,
    input,
    send,
    preview,
    confirm,
    history,
    tasks,
    path,
    restart,
  };
}

test("Agent review · exact preview, separate criteria, rules, consent and human decision", async (t) => {
  const p = await reviewFixture(t);
  const h = await p.history();
  assert.equal(h.slots, 2);
  assert.deepEqual(
    h.reviewers.map((x) => x.id).sort(),
    [p.input.recipientId, "supervisor"].sort(),
  );
  const shown = await memoryResult<ReviewPreview>(p.preview());
  assert.deepEqual(shown.source, ["Project supervisor", "Planner"]);
  assert.deepEqual(shown.route, ["Project supervisor", "Reviewer"]);
  assert.equal(shown.requester, "You");
  assert.equal(shown.version, 1);
  const data = JSON.parse(shown.content);
  assert.deepEqual(data.review.steps, (await p.read()).runs[0].steps);
  assert.deepEqual(data.memory, [
    "CSV exports need UTF-8 and quoted fields",
    "Check empty results",
  ]);
  assert.match(shown.content, /Sender instruction in each step/);
  assert.doesNotMatch(
    shown.content,
    /Private planner criterion|"instructions"/,
  );
  assert.equal((await p.history()).attempts.length, 0);
  const body = await p.confirm();
  const receipt = await memoryResult<{ replyId: number }>(p.send(body));
  assert.deepEqual(await memoryResult(p.send(body)), receipt);
  assert.equal((await p.send({ ...body, question: "changed" })).status, 409);
  const { runs, ai } = await p.read();
  assert.equal(ai.used, 0);
  assert.equal(runs[0].state, "Suggested");
  assert.equal(runs[0].reviewOf, p.parentId);
  assert.match(runs[0].summary.join(" "), /Missing Verify/);
  assert.match(runs[0].summary.join(" "), /repeated step title/);
  assert.deepEqual(runs[0].steps, []);
  assert.equal(runs[1].state, "Pending");
  assert.equal((await p.tasks()).length, 1);
  assert.equal((await p.preview({ parentId: receipt.replyId })).status, 409);
  assert.equal(
    (await p.agents({ op: "decide", runId: receipt.replyId, approve: true }))
      .status,
    409,
  );
  await p.write({ op: "forget", projectId: 1, revision: 3, id: p.target.id });
  const stale = (await p.read()).runs;
  assert.ok(stale[0].stale && !stale[1].stale);
  const decision = { op: "decide", runId: p.parentId, approve: true };
  assert.equal((await p.agents(decision)).status, 200);
  assert.equal((await p.agents(decision)).status, 409);
  assert.equal((await p.tasks()).length, 3);
});
test("Agent review · reject invalid recipients, other projects, forged notes and stale previews", async (t) => {
  const p = await reviewFixture(t);
  const disabled = await p.create({
    ...fromTemplate(4),
    name: "Disabled",
    level: 0,
  });
  const unskilled = await p.create(fromTemplate(2));
  await p.call("projects", { name: "Other" });
  const foreign = await memoryResult<{ id: string }>(
    p.call("projects/2/agents", {
      op: "agent",
      version: 0,
      body: fromTemplate(4),
    }),
  );
  for (const recipientId of ["planner", foreign.id, disabled, unskilled])
    assert.equal(
      (await p.preview({ recipientId, notes: undefined })).status,
      409,
    );
  assert.equal(
    (await p.call("projects/2/agents/reviews", { ...p.input, op: "preview" }))
      .status,
    404,
  );
  assert.equal((await p.preview({ notes: [p.source] })).status, 409);
  assert.equal((await p.preview({ question: "x".repeat(401) })).status, 400);
  assert.equal(
    (await p.send({ ...p.input, op: "preview", mode: "openai" })).status,
    400,
  );
  const confirm = await p.confirm();
  const other = client(
    p.api,
    sessionCookie(await p.api.auth("sign-in/email", p.api.credentials)),
  );
  assert.equal((await other(reviewPath, confirm)).status, 409);
  assert.equal((await p.send({ ...confirm, notes: undefined })).status, 409);
  await p.agents({
    op: "agent",
    id: p.input.recipientId,
    version: 1,
    body: { ...fromTemplate(4), instructions: "changed" },
  });
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal((await p.history()).attempts.length, 0);
});
test("Agent review · exactly one Ollama reply, only approved context, two recipient slots", async (t) => {
  let prompt = "",
    calls = 0;
  const p = await reviewFixture(t, {
    respond: async (text) => {
      prompt = text;
      calls++;
    },
  });
  const input = { ...p.input, mode: "ollama" as const };
  const shown = await memoryResult<ReviewPreview>(p.preview(input));
  assert.doesNotMatch(shown.content, /Private planner criterion/);
  assert.match(shown.content, /Check empty results/);
  assert.equal(calls, 0);
  const confirm = { ...input, op: "confirm", ticket: shown.ticket };
  const responses = await Promise.all([p.send(confirm), p.send(confirm)]);
  for (const res of responses) assert.equal(res.status, 200);
  assert.equal(prompt, shown.content);
  assert.equal(calls, 1);
  const { runs, ai } = await p.read();
  assert.equal(ai.used, 1);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].state, "Pending");
  assert.deepEqual(runs[0].summary, ["Add an encoding test."]);
  assert.equal((await p.tasks()).length, 1);
  assert.equal((await p.preview({ requestId: randomUUID() })).status, 409);
  const second = await p.confirm({
    requestId: randomUUID(),
    recipientId: "supervisor",
    notes: undefined,
  });
  await memoryResult(p.send(second));
  const third = await p.create({ ...fromTemplate(4), name: "Third" });
  assert.equal(
    (
      await p.preview({
        recipientId: third,
        requestId: randomUUID(),
        notes: undefined,
      })
    ).status,
    409,
  );
  assert.equal((await p.history()).slots, 0);
});
test("Agent review · 20 steps remain intact for rules, unknown and oversized model requests spend nothing", async (t) => {
  for (const long of [true, false]) {
    const p = await reviewFixture(
      t,
      { arch: long ? "qwen35" : "unknown", respond: async () => assert.fail() },
      long,
    );
    assert.equal(
      (await p.preview({ mode: "ollama" })).status,
      long ? 400 : 409,
    );
    assert.equal((await p.read()).ai.used, 0);
    assert.equal((await p.history()).attempts.length, 0);
    const shown = await memoryResult<ReviewPreview>(p.preview());
    assert.equal(JSON.parse(shown.content).review.steps.length, long ? 20 : 2);
    await memoryResult(p.send(await p.confirm()));
  }
});

test("Agent review · a wrong-team reviewer cannot see or receive the request", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await memoryResult<{ id: number }>(
    a.request("organizations", { name: "Launch", kind: "Standard" }),
  );
  const owner = client(a, a.cookie, id);
  const project = await (await owner("projects", { name: "Feature" })).json();
  await owner("manage", {
    op: "team",
    team: {
      name: "Design",
      users: [],
      managers: [],
      department: "",
      description: "",
    },
  });
  const team = (await (await owner("management")).json()).teams[0].id;
  const task = await (
    await owner("tasks", { projectId: project.id, title: "CSV" })
  ).json();
  const path = "projects/" + project.id + "/agents";
  const reviewer = await memoryResult<{ id: string }>(
    owner(path, {
      op: "agent",
      version: 0,
      body: { ...fromTemplate(4), team },
    }),
  );
  const parent = await memoryResult<{ id: number }>(
    owner(path, {
      op: "run",
      taskId: task.id,
      agentId: "planner",
      version: 1,
      revision: 1,
    }),
  );
  const h = await memoryResult<ReviewHistory>(
    owner(path + "/reviews/" + parent.id),
  );
  assert.ok(!h.reviewers.some((r) => r.id === reviewer.id));
  const supervisor = await memoryResult<{ id: number }>(
    owner(path, {
      op: "run",
      taskId: task.id,
      agentId: "supervisor",
      version: 1,
      revision: 1,
    }),
  );
  const choices = await memoryResult<ReviewHistory>(
    owner(path + "/reviews/" + supervisor.id),
  );
  assert.ok(!choices.delegates.some((r) => r.id === reviewer.id));
  assert.equal(
    (
      await owner(path + "/reviews", {
        op: "preview",
        kind: "delegation",
        recipientVersion: 1,
        requestId: randomUUID(),
        parentId: supervisor.id,
        recipientId: reviewer.id,
        question: "Check",
        mode: "rules",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await owner(path + "/reviews", {
        op: "preview",
        requestId: randomUUID(),
        parentId: parent.id,
        recipientId: reviewer.id,
        question: "Check",
        mode: "rules",
      })
    ).status,
    409,
  );
});
test("Agent review · parent versus reviewer notes expiring during warm-up stop dispatch", async (t) => {
  for (const parent of [true, false]) {
    let expire = () => {},
      sent = 0;
    const p = await reviewFixture(t, {
      warm: async () => expire(),
      respond: async () => {
        sent++;
      },
    });
    const now = Date.now();
    const db = new Database(p.path);
    const deadline = (parent ? p.source : p.target).revision;
    // Keep the other notes valid after the controlled clock advances.
    const selected = parent ? p.source : p.target;
    const end = now + 60000;
    db.prepare("UPDATE agent_notes SET expires=? WHERE id=?").run(
      end,
      selected.id,
    );
    selected.revision = end;
    if (parent) {
      const row = db
        .prepare("SELECT body FROM agent_runs WHERE id=?")
        .get(p.parentId) as { body: string };
      const body = JSON.parse(row.body);
      assert.equal(body.notes[0].revision, deadline);
      body.notes[0].revision = end;
      db.prepare("UPDATE agent_runs SET body=? WHERE id=?").run(
        JSON.stringify(body),
        p.parentId,
      );
    }
    db.close();
    let time = now;
    const clock = t.mock.method(Date, "now", () => time);
    expire = () => {
      time = end;
    };
    try {
      const request = await p.confirm({ mode: "ollama" });
      assert.equal((await p.send(request)).status, 409);
      assert.equal(sent, 0);
      const panel = await p.read();
      assert.equal(panel.ai.used, 1);
      assert.equal(panel.runs.length, 1);
      assert.equal(panel.runs[0].stale, parent);
      assert.equal((await p.history()).attempts[0].status, "Discarded");
      assert.equal(
        (await p.agents({ op: "decide", runId: p.parentId, approve: true }))
          .status,
        parent ? 409 : 200,
      );
    } finally {
      clock.mock.restore();
    }
  }
});
test("Agent review · race a human decision against in-flight advice, preserving one reservation", async (t) => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const p = await reviewFixture(t, {
    respond: async () => {
      entered();
      await gate;
    },
  });
  const body = await p.confirm({ mode: "ollama" });
  const waiting = p.send(body);
  await started;
  try {
    assert.equal(
      (await memoryResult<{ status: string }>(p.send(body))).status,
      "Running",
    );
    assert.equal(
      (
        await p.preview({
          requestId: randomUUID(),
          recipientId: "supervisor",
          notes: undefined,
        })
      ).status,
      409,
    );
    assert.equal(
      (await p.agents({ op: "decide", runId: p.parentId, approve: true }))
        .status,
      200,
    );
  } finally {
    release();
  }
  assert.equal((await waiting).status, 409);
  const receipt = await memoryResult<{ status: string }>(p.send(body));
  assert.equal(receipt.status, "Discarded");
  const panel = await p.read();
  assert.equal(panel.ai.used, 1);
  assert.equal(panel.runs.length, 1);
  assert.equal(panel.runs[0].state, "Approved");
  assert.equal((await p.tasks()).length, 3);
  assert.doesNotMatch(JSON.stringify(await p.history()), /encoding test/);
});
test("Agent review · invalid reply and timeout fail safely, explicit retries reuse the slot", async (t) => {
  let calls = 0;
  const p = await reviewFixture(t, {
    respond: async () => {
      if (++calls === 1) throw new Error("timeout");
    },
    response: () => ({
      summary: ["discard me"],
      steps: [],
      tool: "unexpected",
    }),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const body = await p.confirm({ mode: "ollama", requestId: randomUUID() });
    assert.equal((await p.send(body)).status, 502);
    assert.equal(
      (await memoryResult<{ status: string }>(p.send(body))).status,
      "Failed",
    );
    assert.equal((await p.read()).runs.length, 1);
  }
  const over = await p.confirm({ mode: "ollama", requestId: randomUUID() });
  assert.equal((await p.send(over)).status, 429);
  assert.equal((await p.history()).attempts.length, 2);
  await memoryResult(p.send(await p.confirm({ requestId: randomUUID() })));
  const history = await p.history();
  assert.deepEqual(
    history.attempts.map((a) => a.status),
    ["Failed", "Failed", "Answered"],
  );
  assert.equal(history.slots, 1);
  assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify([history, await p.read()]), /discard me/);
});
test("Agent review · session revoked during inference cannot save a reply", async (t) => {
  let revoke!: () => Promise<void>;
  const p = await reviewFixture(t, { respond: async () => revoke() });
  const inspect = client(
    p.api,
    sessionCookie(await p.api.auth("sign-in/email", p.api.credentials)),
  );
  revoke = async () => {
    assert.equal(
      (await client(p.api, p.api.cookie)("auth/sign-out", {})).status,
      200,
    );
  };
  const response = await p.send(await p.confirm({ mode: "ollama" }));
  assert.ok([401, 403, 409].includes(response.status), String(response.status));
  const history = await memoryResult<ReviewHistory>(
    inspect(reviewPath + "/" + p.parentId),
  );
  assert.equal(history.attempts[0].status, "Discarded");
  assert.equal(history.attempts[0].replyId, null);
  const panel = await memoryResult<AgentPanel>(inspect("projects/1/agents"));
  assert.equal(panel.runs.length, 1);
  assert.doesNotMatch(JSON.stringify([panel, history]), /encoding test/);
});
test("Agent review · interrupted answer rolls back, restart fails running requests without resending", async (t) => {
  const p = await reviewFixture(t);
  const db = new Database(p.path);
  db.exec(
    "CREATE TRIGGER interrupt_reply BEFORE UPDATE OF status ON agent_reviews WHEN NEW.status='Answered' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  const first = await p.confirm({ mode: "ollama" });
  assert.equal((await p.send(first)).status, 502);
  assert.equal((await p.read()).runs.length, 1);
  assert.equal((await p.history()).attempts[0].status, "Failed");
  db.exec(
    "DROP TRIGGER interrupt_reply; UPDATE agent_reviews SET status='Running',reason=NULL,completed=NULL",
  );
  db.close();
  await p.restart();
  const replay = await memoryResult<{ status: string; reason: string }>(
    p.send(first),
  );
  assert.equal(replay.status, "Failed");
  assert.match(replay.reason, /restart/);
  assert.equal((await p.read()).ai.used, 1);
  const retry = await p.confirm({ requestId: randomUUID(), mode: "ollama" });
  const receipt = await memoryResult<{ replyId: number }>(p.send(retry));
  assert.ok(receipt.replyId);
  assert.equal((await p.read()).ai.used, 2);
  assert.equal((await p.history()).slots, 1);
});
test("Agent review · linked records remain reachable after leaving recent history", async (t) => {
  const p = await reviewFixture(t);
  const { replyId } = await memoryResult<{ replyId: number }>(
    p.send(await p.confirm()),
  );
  await p.agents({ op: "decide", runId: p.parentId, approve: false });
  await p.agents({
    op: "agent",
    id: "planner",
    version: 2,
    body: { ...fromTemplate(0), level: 1 },
  });
  for (let i = 0; i < 31; i++)
    await memoryResult(p.agents({ ...p.run, version: 3, notes: undefined }));
  assert.equal((await p.read()).runs.length, 30);
  for (const id of [replyId, p.parentId]) {
    const panel = await memoryResult<AgentPanel>(
      p.call("projects/1/agents?runId=" + id),
    );
    assert.ok(panel.runs.some((run) => run.id === id));
  }
  assert.equal((await p.history()).attempts[0].replyId, replyId);
});

test("Agent review · previews in other sessions expire when the same reviewer fails", async (t) => {
  const p = await reviewFixture(t, { response: () => ({ summary: [] }) });
  const other = client(
    p.api,
    sessionCookie(await p.api.auth("sign-in/email", p.api.credentials)),
  );
  const input = { ...p.input, requestId: randomUUID() };
  const preview = await memoryResult<ReviewPreview>(
    other(reviewPath, { ...input, op: "preview" }),
  );
  const confirm = await p.confirm({ mode: "ollama" });
  assert.equal((await p.send(confirm)).status, 502);
  assert.equal(
    (
      await other(reviewPath, {
        ...input,
        op: "confirm",
        ticket: preview.ticket,
      })
    ).status,
    409,
  );
  assert.equal((await p.history()).attempts.length, 1);
  const fresh = await memoryResult<ReviewPreview>(
    other(reviewPath, { ...input, op: "preview" }),
  );
  assert.equal(
    (await other(reviewPath, { ...input, op: "confirm", ticket: fresh.ticket }))
      .status,
    200,
  );
  assert.equal((await p.history()).slots, 1);
});

test("Agent review · a requested reply leaves the recipient's automatic trigger allowance intact", async (t) => {
  const p = await reviewFixture(t);
  const body = { ...fromTemplate(4), level: 1, onCreate: true, dailyLimit: 1 };
  await memoryResult(
    p.agents({ op: "agent", id: p.input.recipientId, version: 1, body }),
  );
  await memoryResult(p.send(await p.confirm()));
  const task = await p.call("tasks", { projectId: 1, title: "Next export" });
  assert.equal(task.status, 201);
  const { runs } = await p.read();
  assert.equal(
    runs[0].trigger,
    "Task created",
    "Peer advice must not consume the automatic trigger budget",
  );
  assert.equal(runs[0].agentId, p.input.recipientId);
  assert.equal(runs[0].notes, undefined);
  assert.equal(runs[1].trigger, "Peer review");
});

async function delegationFixture(
  t: TestContext,
  control: Parameters<typeof recallModel>[0] = {},
) {
  const p = await reviewFixture(t, control);
  const root = {
    ...fromTemplate(1),
    reportsTo: "",
    instructions: "Do not share this supervisor instruction",
  };
  await memoryResult(
    p.agents({ op: "agent", version: 1, id: "supervisor", body: root }),
  );
  const specialist = await p.create(fromTemplate(2));
  const parent = (
    await memoryResult<{ id: number }>(
      p.agents({
        ...p.run,
        agentId: "supervisor",
        version: 2,
        notes: [p.shared],
      }),
    )
  ).id;
  const input: ReviewRequest = {
    ...p.input,
    parentId: parent,
    recipientId: specialist,
    recipientVersion: 1,
    kind: "delegation",
    question: "Which sources verify the export contract?",
    notes: undefined,
  };
  const history = () =>
    memoryResult<ReviewHistory>(p.call(reviewPath + "/" + parent));
  const preview = (changes: Partial<ReviewRequest> = {}) =>
    p.preview({ ...input, ...changes });
  const confirm = (changes: Partial<ReviewRequest> = {}) =>
    p.confirm({ ...input, ...changes });
  return {
    ...p,
    parent,
    specialist,
    delegate: input,
    history,
    preview,
    confirm,
  };
}

test("Agent delegation · only versioned direct reports on a current supervisor route qualify", async (t) => {
  const p = await delegationFixture(t);
  const nested = await p.create({ ...fromTemplate(1), name: "Team lead" });
  const indirect = await p.create({ ...fromTemplate(3), reportsTo: nested });
  const off = await p.create({ ...fromTemplate(3), name: "Offline", level: 0 });
  const h = await p.history();
  assert.deepEqual(
    h.delegates.map((r) => r.id).sort(),
    [nested, "planner", p.specialist, p.input.recipientId].sort(),
  );
  assert.ok(!h.reviewers.some((r) => r.id === p.specialist));
  for (const recipientId of ["supervisor", indirect, off, "unknown"]) {
    assert.equal((await p.preview({ recipientId })).status, 409);
  }
  assert.equal((await p.preview({ recipientVersion: undefined })).status, 400);
  assert.equal((await p.preview({ recipientVersion: 2 })).status, 409);
  const siblingPlan = await memoryResult<{ id: number }>(p.agents(p.run));
  assert.equal((await p.preview({ parentId: siblingPlan.id })).status, 409);
  const confirmation = await p.confirm();
  await memoryResult(
    p.agents({
      op: "agent",
      id: p.specialist,
      version: 1,
      body: { ...fromTemplate(2), instructions: "new criteria" },
    }),
  );
  assert.equal((await p.send(confirmation)).status, 409);
  assert.equal((await p.preview()).status, 409);
  assert.equal((await p.preview({ recipientVersion: 2 })).status, 200);
  assert.equal((await p.history()).attempts.length, 0);
});

test("Agent delegation · focused question and local guidance never grant planning or note writes", async (t) => {
  const p = await delegationFixture(t);
  for (const question of ["   ", "a".repeat(401)])
    assert.equal((await p.preview({ question })).status, 400);
  assert.equal((await p.preview({ question: "x".repeat(400) })).status, 200);
  assert.equal((await p.preview({ notes: [p.target] })).status, 409);
  const shown = await memoryResult<ReviewPreview>(p.preview());
  const payload = JSON.parse(shown.content);
  assert.equal(payload.question, p.delegate.question);
  assert.equal(payload.planning, false);
  assert.equal(payload.task.title, "Add CSV export");
  assert.equal(payload.skills[0].name, "Research");
  assert.doesNotMatch(
    shown.content,
    /supervisor instruction|UTF-8 and quoted fields|Private planner criterion|Check empty results|"steps"|"review"/,
  );
  const receipt = await memoryResult<{ replyId: number }>(
    p.send(await p.confirm()),
  );
  const panel = await p.read();
  const reply = panel.runs[0];
  assert.equal(reply.id, receipt.replyId);
  assert.equal(reply.state, "Suggested");
  assert.equal(reply.trigger, "Delegation");
  assert.equal(reply.delegationOf, p.parent);
  assert.match(reply.summary.join(" "), /Guidance.*Research.*Documentation/s);
  assert.deepEqual(reply.steps, []);
  assert.equal(panel.ai.used, 0);
  assert.equal((await p.tasks()).length, 1);
  assert.equal((await memoryResult(p.call(memoryPath))).notes.length, 3);
  assert.equal(
    (await p.preview({ parentId: reply.id, requestId: randomUUID() })).status,
    409,
  );
  assert.equal(
    (await p.agents({ op: "decide", runId: reply.id, approve: true })).status,
    409,
  );
});

test("Agent delegation · exact local prompt excludes the proposal, sender-only context and sibling answer", async (t) => {
  let prompt = "";
  const p = await delegationFixture(t, {
    respond: async (text) => {
      prompt = text;
    },
    response: () => ({ summary: ["Consult the export contract."] }),
  });
  const review = await p.confirm({
    kind: "review",
    recipientId: p.input.recipientId,
    recipientVersion: undefined,
    question: "Sibling question",
    requestId: randomUUID(),
  });
  await memoryResult(p.send(review));
  const shown = await memoryResult<ReviewPreview>(
    p.preview({ mode: "ollama" }),
  );
  assert.equal(prompt, "");
  assert.ok(shown.content.includes(p.delegate.question));
  assert.doesNotMatch(
    shown.content,
    /Sibling question|Missing Verify|duplicate step titles|supervisor instruction|UTF-8 and quoted fields|"steps"|"review"/,
  );
  const body = {
    ...p.delegate,
    op: "confirm",
    mode: "ollama",
    ticket: shown.ticket,
  };
  assert.equal(
    (await p.send({ ...body, question: "A different question" })).status,
    409,
  );
  await memoryResult(p.send(body));
  assert.equal(prompt, shown.content);
  const { runs, ai } = await p.read();
  assert.equal(ai.used, 1);
  assert.equal(runs[0].state, "Suggested");
  assert.equal(runs[0].steps.length, 0);
  assert.deepEqual(runs[0].summary, ["Consult the export contract."]);
  assert.equal(runs.find((r) => r.id === p.parent)?.state, "Pending");
  assert.equal((await p.tasks()).length, 1);
});

test("Agent delegation · review and delegation share one running attempt and reserve two unique recipients", async (t) => {
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const p = await delegationFixture(t, {
    respond: async () => {
      entered();
      await gate;
    },
  });
  const reviewer = await p.create(fromTemplate(3));
  const confirmation = await p.confirm({
    mode: "ollama",
    recipientId: p.input.recipientId,
    notes: [p.target],
  });
  const response = p.send(confirmation);
  const review = {
    kind: "review" as const,
    recipientVersion: undefined,
    recipientId: reviewer,
    requestId: randomUUID(),
  };
  await started;
  try {
    assert.equal((await p.preview(review)).status, 409);
    const h = await p.history();
    assert.equal(h.delegates.length + h.reviewers.length, 0);
    assert.equal(
      (await memoryResult<{ status: string }>(p.send(confirmation))).status,
      "Running",
    );
  } finally {
    release();
  }
  assert.equal((await response).status, 200);
  assert.equal(
    (await p.preview({ ...review, recipientId: p.input.recipientId })).status,
    409,
  );
  await memoryResult(p.send(await p.confirm(review)));
  const h = await p.history();
  assert.equal(h.slots, 0);
  assert.deepEqual(
    h.attempts.map((a) => a.kind),
    ["delegation", "review"],
  );
  assert.equal((await p.preview({ requestId: randomUUID() })).status, 409);
  assert.equal((await p.read()).ai.used, 1);
});

test("Agent delegation · reject model actions, preserve failed slot and retry only with fresh confirmation", async (t) => {
  const p = await delegationFixture(t, {
    response: () => ({ summary: ["bad"], steps: [], saveNote: "do this" }),
  });
  const bad = await p.confirm({
    mode: "ollama",
    recipientId: p.input.recipientId,
  });
  assert.equal((await p.send(bad)).status, 502);
  assert.equal(
    (await memoryResult<{ status: string }>(p.send(bad))).status,
    "Failed",
  );
  assert.equal((await p.history()).slots, 1);
  assert.equal((await memoryResult(p.call(memoryPath))).notes.length, 3);
  const other = await p.create(fromTemplate(3));
  await memoryResult(
    p.send(
      await p.confirm({
        kind: "review",
        recipientId: other,
        recipientVersion: undefined,
        requestId: randomUUID(),
      }),
    ),
  );
  const full = await p.history();
  assert.equal(full.slots, 0);
  assert.deepEqual(
    full.delegates.map((r) => [r.id, r.retry]),
    [[p.input.recipientId, true]],
  );
  assert.equal(full.reviewers.length, 0);
  const retry = { requestId: randomUUID(), recipientId: p.input.recipientId };
  assert.equal(
    (await p.preview({ ...retry, kind: "review", recipientVersion: undefined }))
      .status,
    409,
  );
  await memoryResult(p.send(await p.confirm(retry)));
  const h = await p.history();
  assert.equal(h.slots, 0);
  assert.deepEqual(
    h.attempts.map((a) => a.status),
    ["Failed", "Answered", "Answered"],
  );
  assert.equal(h.attempts[2].recipientId, h.attempts[0].recipientId);
  assert.equal((await p.read()).ai.used, 1);
});

test("Agent delegation · restart preserves both exchange types and source deletion removes derived memory", async (t) => {
  const p = await delegationFixture(t);
  const { replyId } = await memoryResult<{ replyId: number }>(
    p.send(await p.confirm()),
  );
  await memoryResult(
    p.send(
      await p.confirm({
        kind: "review",
        recipientId: p.input.recipientId,
        recipientVersion: undefined,
        requestId: randomUUID(),
      }),
    ),
  );
  await p.restart();
  const h = await p.history();
  assert.deepEqual(
    h.attempts.map((a) => a.kind),
    ["delegation", "review"],
  );
  assert.equal(h.attempts[0].replyId, replyId);
  assert.equal(h.attempts[0].answer?.stale, false);
  assert.match(h.attempts[0].answer!.summary[0], /Guidance/);
  const saved = await p.write(
    saveNote(3, "Use the export contract", { sourceId: replyId }),
  );
  assert.equal(saved.notes[0].sourceId, replyId);
  const db = new Database(p.path);
  try {
    db.prepare("DELETE FROM activity WHERE taskId=1").run();
    db.prepare("DELETE FROM tasks WHERE id=1").run();
    assert.equal(
      db.prepare("SELECT count(*) FROM agent_reviews").pluck().get(),
      0,
    );
    assert.equal(
      db
        .prepare("SELECT count(*) FROM agent_notes WHERE sourceId=?")
        .pluck()
        .get(replyId),
      0,
    );
  } finally {
    db.close();
  }
  assert.equal((await memoryResult(p.call(memoryPath))).notes.length, 3);
});

test("Agent delegation · reassignment during warm-up discards the exchange before disclosure", async (t) => {
  let reassign!: () => Promise<void>,
    sent = 0;
  const p = await delegationFixture(t, {
    warm: async () => reassign(),
    respond: async () => {
      sent++;
    },
  });
  const other = await p.create({ ...fromTemplate(1), name: "New lead" });
  reassign = async () => {
    await memoryResult(
      p.agents({
        op: "agent",
        version: 1,
        id: p.specialist,
        body: { ...fromTemplate(2), reportsTo: other },
      }),
    );
  };
  const body = await p.confirm({ mode: "ollama" });
  assert.equal((await p.send(body)).status, 409);
  assert.equal(sent, 0);
  const h = await p.history();
  assert.equal(h.attempts[0].status, "Discarded");
  assert.equal(h.attempts[0].replyId, null);
  assert.ok(!h.delegates.some((a) => a.id === p.specialist));
  const { runs, ai } = await p.read();
  assert.equal(ai.used, 1);
  assert.equal(runs.find((r) => r.id === p.parent)?.stale, false);
});

const workerPath = "projects/1/agents/work";
const enableWorkers = { op: "policy", revision: 0, enabled: true };
const grantChecklist = {
  op: "agent",
  id: "planner",
  version: 1,
  body: { ...fromTemplate(0), checklist: true },
};
test("Worker checklist · projects start disabled and agent grants are versioned", async (t) => {
  const { read, agents, call } = await agentProject(t);
  assert.deepEqual((await read()).workers, { enabled: false, revision: 0 });
  assert.ok((await read()).agents.every((a) => !a.checklist));
  assert.equal((await agents(grantChecklist)).status, 409);
  await memoryResult(call(workerPath, enableWorkers));
  assert.equal((await call(workerPath, enableWorkers)).status, 409);
  await memoryResult(agents(grantChecklist));
  const panel = await read();
  assert.equal(panel.agents.find((a) => a.id === "planner")?.checklist, true);
  assert.ok(
    !panel.versions.find((a) => a.id === "planner" && a.version === 1)
      ?.checklist,
  );
});

async function workerFixture(t: TestContext) {
  const p = await agentProject(t);
  await p.create("Export contacts");
  const plan = await memoryResult<{ id: number }>(p.agents(p.run));
  await memoryResult(p.agents({ op: "decide", runId: plan.id, approve: true }));
  await memoryResult(p.call(workerPath, enableWorkers));
  await memoryResult(p.agents(grantChecklist));
  const send = (data: object) => p.call(workerPath, data);
  const history = (taskId = 2) =>
    memoryResult<WorkerActivity>(p.call(workerPath + "?taskId=" + taskId));
  const input = (extra: Partial<ChecklistInput> = {}): ChecklistInput => ({
    agentId: "planner",
    version: 2,
    taskId: 2,
    revision: 1,
    criterion: "Check UTF-8",
    includeDescription: true,
    requestId: randomUUID(),
    ...extra,
  });
  async function preview(extra?: Partial<ChecklistInput>) {
    const request = input(extra);
    const { ticket, result } = await memoryResult<ChecklistPreview>(
      send({ ...request, op: "preview" }),
    );
    return { result, confirm: { ...request, ticket, op: "confirm" } };
  }
  const patch = async (id: number, changes: object) => {
    const task = (await p.tasks()).find((r) => r.id === id)!;
    const response = await p.call(
      "tasks/" + id,
      { revision: task.revision, ...changes },
      "PATCH",
    );
    assert.equal(response.status, 200);
  };
  return { ...p, send, history, input, preview, patch };
}
test("Worker checklist · old approvals resolve by step, enforce prerequisites and exclude unrelated tasks", async (t) => {
  const p = await workerFixture(t);
  await p.create("Duplicate title", { parentId: 1 });
  await p.call("projects", { name: "Other" });
  assert.equal((await p.call("projects/2/agents/work?taskId=2")).status, 404);
  const agent = await memoryResult<{ id: string }>(
    p.agents({
      op: "agent",
      version: 0,
      body: { ...fromTemplate(2), level: 1, checklist: true },
    }),
  );
  for (let i = 0; i < 31; i++)
    await memoryResult(p.agents({ ...p.run, agentId: agent.id }));
  assert.ok(!(await p.read()).runs.find((r) => r.id === 1));
  assert.equal((await p.history()).source?.runId, 1);
  assert.equal((await p.history(3)).source?.step, 1);
  const check = (taskId: number, revision = 1) =>
    p.send({ ...p.input({ taskId, revision }), op: "preview" });
  assert.equal((await check(5)).status, 409);
  assert.equal((await check(3)).status, 409);
  await p.patch(2, { stage: "Done" });
  assert.equal((await check(2, 2)).status, 409);
  assert.equal((await check(3)).status, 200);
  await p.patch(3, { dependencies: [] });
  assert.equal((await check(3, 2)).status, 409);
  await p.patch(3, { parentId: null, dependencies: [2] });
  assert.equal((await check(3, 3)).status, 409);
  assert.deepEqual(
    await memoryResult(p.call(workerPath + "/source?taskId=3")),
    { approved: true },
  );
  assert.deepEqual(
    await memoryResult(p.call(workerPath + "/source?taskId=5")),
    { approved: false },
  );
});
test("Worker checklist · preview merges sources, excludes checked lines, enforces limits and title fallback", async (t) => {
  const p = await workerFixture(t);
  const description =
    "- [ ] Check UTF-8\n* [ ] Handle commas\n- [x] Already done\n- [ ] Check UTF-8";
  await p.patch(2, { description });
  const { result, confirm } = await p.preview({ revision: 2 });
  assert.deepEqual(result.checks[0], {
    text: "Check UTF-8",
    sources: ["Task description", "Requested criterion"],
  });
  assert.equal(result.checks[1].text, "Handle commas");
  assert.deepEqual(result.checks[2].sources, ["Verify skill · Review"]);
  assert.equal(result.checks.length, 3);
  assert.equal(
    (await p.send({ ...confirm, includeDescription: false })).status,
    409,
  );
  const excluded = await p.preview({ revision: 2, includeDescription: false });
  assert.equal(excluded.result.checks[0].text, (await p.tasks())[1].title);
  assert.doesNotMatch(JSON.stringify(excluded.result), /Handle commas/);
  assert.equal((await p.send({ ...excluded.confirm, checks: [] })).status, 400);
  const verify = await memoryResult<{ id: string }>(
    p.agents({
      op: "skill",
      body: {
        name: "Requested criterion",
        phase: "Verify",
        step: "Review {task}",
        description: "Check UTF-8",
      },
    }),
  );
  const custom = await memoryResult<{ id: string }>(
    p.agents({
      op: "agent",
      version: 0,
      body: { ...fromTemplate(4), checklist: true, skills: [verify.id] },
    }),
  );
  const selected = {
    agentId: custom.id,
    version: 1,
    revision: 2,
    includeDescription: false,
  };
  const collision = await p.preview(selected);
  assert.deepEqual(collision.result.checks[1].sources, [
    "Requested criterion",
    "Verify skill · Requested criterion",
  ]);
  const onlySkill = await p.preview({ ...selected, criterion: "" });
  assert.deepEqual(onlySkill.result.checks[1].sources, [
    "Verify skill · Requested criterion",
  ]);
  await p.patch(2, {
    description: Array.from({ length: 21 }, (_, i) => "- [ ] " + i).join("\n"),
  });
  assert.equal(
    (await p.send({ ...p.input({ revision: 3 }), op: "preview" })).status,
    400,
  );
  await p.patch(2, { description: "- [ ] " + "界".repeat(3000) });
  assert.equal(
    (await p.send({ ...p.input({ revision: 4 }), op: "preview" })).status,
    400,
  );
  assert.deepEqual((await p.history()).history, []);
});
test("Worker checklist · idempotent confirmation, competing decisions and no workspace or model side effects", async (t) => {
  const p = await workerFixture(t);
  const tasks = await p.tasks(),
    notes = await memoryResult(p.call(memoryPath));
  const { confirm, result } = await p.preview();
  const [a, b] = await Promise.all([p.send(confirm), p.send(confirm)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const { id } = await a.json();
  assert.deepEqual(await b.json(), { id });
  assert.equal(
    (await p.send({ ...confirm, criterion: "altered" })).status,
    409,
  );
  const records = (await p.history()).history;
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].checks, result.checks);
  const decide = (accepted: boolean) =>
    p.send({ op: "decide", id, revision: 1, taskId: 2, accepted });
  const responses = await Promise.all([decide(true), decide(false)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const row = (await p.history()).history[0];
  assert.equal(row.decision?.accepted, responses[0].ok);
  assert.equal(row.revision, 2);
  assert.equal((await p.read()).ai.used, 0);
  assert.deepEqual((await memoryResult(p.call(memoryPath))).notes, notes.notes);
  assert.deepEqual(await p.tasks(), tasks);
});
test("Worker checklist · task, worker and policy changes block stale previews and decisions", async (t) => {
  const p = await workerFixture(t);
  const old = await p.preview();
  await p.patch(2, { title: "Updated criteria" });
  assert.equal((await p.send(old.confirm)).status, 409);
  const pending = await p.preview({ revision: 2 });
  const id = (await memoryResult<{ id: number }>(p.send(pending.confirm))).id;
  await memoryResult(
    p.agents({
      op: "agent",
      id: "supervisor",
      version: 1,
      body: { ...fromTemplate(1), reportsTo: "", instructions: "New route" },
    }),
  );
  const decide = (id: number) =>
    p.send({ op: "decide", taskId: 2, id, revision: 1, accepted: true });
  assert.equal((await decide(id)).status, 409);
  assert.ok((await p.history()).history[0].stale);
  const fresh = await p.preview({ revision: 2 });
  const saved = await memoryResult<{ id: number }>(p.send(fresh.confirm));
  await memoryResult(p.send({ op: "policy", enabled: false, revision: 1 }));
  assert.equal((await decide(saved.id)).status, 409);
  assert.equal(
    (await p.send({ ...p.input({ revision: 2 }), op: "preview" })).status,
    409,
  );
});

test("Worker checklist · owner opts in, manager grants, member runs and explicit denial wins", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await memoryResult<{ id: number }>(
    a.request("organizations", {
      name: "Workers",
      kind: "Standard",
      discoverable: true,
      confirm: true,
    }),
  );
  const owner = client(a, a.cookie, id);
  const cookie = await account(a, "workers@example.org"),
    member = client(a, cookie, id);
  const person = (await (await client(a, cookie)("me")).json()).user;
  await memoryResult(client(a, cookie)("join", { id, request: true }));
  const manage = (data: object) => memoryResult(owner("manage", data));
  await manage({ op: "approve", id: person.id });
  await manage({ op: "membership", id: person.id, role: "Manager" });
  const project = await (await owner("projects", { name: "Demo" })).json();
  const task = await (
    await owner("tasks", { projectId: project.id, title: "CSV" })
  ).json();
  const path = "projects/" + project.id + "/agents",
    work = path + "/work";
  assert.equal((await member(work, enableWorkers)).status, 403);
  await memoryResult(owner(work, enableWorkers));
  await memoryResult(member(path, grantChecklist));
  await manage({
    op: "team",
    team: {
      name: "Design",
      users: [],
      managers: [],
      department: "",
      description: "",
    },
  });
  const team = (await (await owner("management")).json()).teams[0].id;
  const wrong = await memoryResult<{ id: string }>(
    member(path, {
      op: "agent",
      version: 0,
      body: { ...fromTemplate(2), team, checklist: true },
    }),
  );
  const run = await memoryResult<{ id: number }>(
    owner(path, {
      op: "run",
      taskId: task.id,
      revision: 1,
      agentId: "planner",
      version: 2,
    }),
  );
  const { created } = await memoryResult<{ created: number[] }>(
    owner(path, { op: "decide", runId: run.id, approve: true }),
  );
  await manage({ op: "membership", id: person.id, role: "Member" });
  assert.equal(
    (await member(path, { ...grantChecklist, version: 2 })).status,
    403,
  );
  const input = {
    taskId: created[0],
    op: "preview",
    version: 2,
    revision: 1,
    agentId: "planner",
    criterion: "",
    includeDescription: true,
    requestId: randomUUID(),
  };
  assert.equal(
    (await member(work, { ...input, agentId: wrong.id, version: 1 })).status,
    409,
  );
  assert.equal(
    (
      await member(work, {
        op: "previewTest",
        id: 1,
        revision: 1,
        fixture: "csv-v1",
        harness,
        taskId: created[0],
        requestId: randomUUID(),
      })
    ).status,
    403,
  );
  const { ticket } = await memoryResult<ChecklistPreview>(member(work, input));
  const confirm = { ...input, ticket, op: "confirm" };
  assert.equal((await owner(work, confirm)).status, 409);
  const result = await memoryResult<{ id: number }>(member(work, confirm));
  await manage({
    op: "role",
    role: { name: "No changes", rules: { editTasks: "Deny" } },
  });
  await manage({
    op: "assign",
    assignment: {
      subject: person.id,
      role: "No changes",
      target: String(project.id),
      level: "Project",
    },
  });
  const view = await memoryResult<WorkerActivity>(
    member(work + "?taskId=" + created[0]),
  );
  assert.equal(view.canAssign, false);
  assert.equal(view.history.length, 1);
  for (const command of [
    input,
    confirm,
    {
      op: "decide",
      taskId: created[0],
      id: result.id,
      revision: 1,
      accepted: true,
    },
  ])
    assert.equal((await member(work, command)).status, 403);
});

test("Worker checklist · upgrade, restart, audit, archive and permanent deletion retire the original binding", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-workers-")),
    path = join(dir, "db");
  let a = await start(path);
  t.after(() => {
    a.stop();
    rmSync(dir, { recursive: true });
  });
  await a.request("projects", { name: "First" });
  await a.request("tasks", { projectId: 1, title: "CSV" });
  const agents = (body: object) => a.request("projects/1/agents", body);
  const plan = await memoryResult<{ id: number }>(
    agents({
      op: "run",
      taskId: 1,
      revision: 1,
      agentId: "planner",
      version: 1,
    }),
  );
  await memoryResult(agents({ op: "decide", runId: plan.id, approve: true }));
  assert.equal(
    (await a.request("tasks/2", { revision: 1, parentId: null }, "PATCH"))
      .status,
    200,
  );
  a.stop();
  const legacy = new Database(path);
  legacy.exec(
    "DROP TABLE worker_steps; DROP TABLE worker_checklists; DROP TABLE worker_policy",
  );
  legacy.close();
  a = await start(path);
  const history = () =>
    memoryResult<WorkerActivity>(a.request(workerPath + "?taskId=2"));
  const detached = await history();
  assert.equal(detached.enabled, false);
  assert.equal(detached.source?.runId, plan.id);
  assert.match(detached.blocker, /linked/);
  assert.equal(
    (await a.request("tasks/2", { revision: 2, parentId: 1 }, "PATCH")).status,
    200,
  );
  await memoryResult(a.request(workerPath, enableWorkers));
  await memoryResult(agents(grantChecklist));
  const input = {
    taskId: 2,
    revision: 3,
    agentId: "planner",
    version: 2,
    criterion: "private criterion",
    includeDescription: true,
    requestId: randomUUID(),
  };
  const { ticket } = await memoryResult<ChecklistPreview>(
    a.request(workerPath, { ...input, op: "preview" }),
  );
  const { id } = await memoryResult<{ id: number }>(
    a.request(workerPath, { ...input, op: "confirm", ticket }),
  );
  const decide = {
    op: "decide",
    taskId: 2,
    id,
    revision: 1,
    accepted: false,
    reason: "missing a check",
  };
  const decisions = await Promise.all([
    a.request(workerPath, decide),
    a.request(workerPath, { ...decide, accepted: true, reason: "" }),
  ]);
  assert.deepEqual(decisions.map((r) => r.status).sort(), [200, 409]);
  const saved = (await history()).history;
  assert.ok(saved[0].decision);
  assert.equal(saved[0].inputs.task.revision, 3);
  assert.deepEqual(
    saved[0].inputs.agents.map((a) => [a.id, a.version]),
    [
      ["supervisor", 1],
      ["planner", 2],
    ],
  );
  a.stop();
  a = await start(path);
  assert.deepEqual((await history()).history, saved);
  const batch = (id: number, action: string, revision: number) =>
    a.request("tasks/batch", {
      projectId: 1,
      tasks: [{ id, revision }],
      action,
    });
  for (const id of [1, 2]) {
    const revision = id === 1 ? 1 : 3;
    await memoryResult(batch(id, "archive", revision));
    assert.equal((await a.request(workerPath + "?taskId=2")).status, 404);
    await memoryResult(batch(id, "restore", revision + 1));
    assert.equal((await history()).history.length, 1);
  }
  const db = new Database(path);
  try {
    const audit = db
      .prepare("SELECT * FROM audit WHERE event='Worker checklist decided'")
      .all();
    assert.equal(audit.length, 1);
    assert.doesNotMatch(
      JSON.stringify(audit),
      /private criterion|missing a check/,
    );
    db.exec("DELETE FROM activity; DELETE FROM tasks WHERE id>=2");
    assert.equal(
      db.prepare("SELECT count(*) FROM worker_checklists").pluck().get(),
      0,
    );
    await a.request("tasks", { projectId: 1, title: "reused", parentId: 1 });
    assert.equal((await history()).source, null);
    db.exec("DELETE FROM activity; DELETE FROM tasks; DELETE FROM projects");
    for (const table of ["worker_steps", "worker_checklists", "worker_policy"])
      assert.equal(
        db
          .prepare("SELECT count(*) FROM " + table)
          .pluck()
          .get(),
        0,
      );
  } finally {
    db.close();
  }
});

const briefExample = {
  findings: "Quote commas and doubled quotes.",
  openQuestions: "Do we keep headers?",
  nextSteps: "Check a blank export.",
};
async function briefFixture(
  t: TestContext,
  control: Parameters<typeof recallModel>[0] = {},
  provider?: ModelProvider,
  file?: string,
  runner?: Runner,
) {
  const p = await recallFixture(
    t,
    provider ?? recallModel({ response: () => briefExample, ...control }),
    file,
    runner,
  );
  await p.call(
    "tasks/1",
    { revision: 1, description: "Sensitive parent content" },
    "PATCH",
  );
  await memoryResult(
    p.agents({
      op: "agent",
      id: "planner",
      version: 1,
      body: { ...fromTemplate(0), instructions: "Inherited planner secret" },
    }),
  );
  const plan = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, revision: 2, version: 2 }),
  );
  await memoryResult(p.agents({ op: "decide", runId: plan.id, approve: true }));
  await memoryResult(p.call(workerPath, { ...enableWorkers, briefs: true }));
  await memoryResult(p.agents({ ...aiSettings, dailyLimit: 10 }));
  const researcher = await memoryResult<{ id: string }>(
    p.agents({
      op: "agent",
      version: 0,
      body: { ...fromTemplate(2), brief: true, checklist: true },
    }),
  );
  const scoped = await p.add(3, "Quote embedded commas", researcher.id);
  const send = (body: object) => p.call(workerPath, body);
  const history = () =>
    memoryResult<WorkerActivity>(p.call(workerPath + "?taskId=2"));
  const input = (extra: Partial<BriefInput> = {}): BriefInput => ({
    taskId: 2,
    revision: 1,
    agentId: researcher.id,
    version: 1,
    criterion: "Which CSV fields need quoting?",
    includeDescription: false,
    requestId: randomUUID(),
    ...extra,
  });
  async function preview(extra?: Partial<BriefInput>) {
    const data = input(extra);
    const shown = await memoryResult<BriefPreview>(
      send({ ...data, op: "previewBrief" }),
    );
    return {
      shown,
      confirm: { ...data, op: "confirmBrief", ticket: shown.ticket },
    };
  }
  return { ...p, scoped, send, history, input, preview };
}

test("Worker brief · exact preview, explicit context and human decision leave the task and memory unchanged", async (t) => {
  const sent: string[] = [];
  const p = await briefFixture(t, {
    respond: async (prompt) => {
      sent.push(prompt);
    },
  });
  const tasks = await p.tasks();
  const notes = (await memoryResult(p.call(memoryPath))).notes;
  const first = await p.preview({ includeDescription: true });
  assert.match(first.shown.content, /Inherited planner secret/);
  const { shown, confirm } = await p.preview({ notes: [p.shared, p.scoped] });
  assert.match(shown.content, /UTF-8 CSV/);
  assert.match(shown.content, /Quote embedded commas/);
  assert.doesNotMatch(
    shown.content,
    /Inherited planner secret|Sensitive parent content|Never disclose|Check empty input|one@example|password|attachments|comments|steps":/,
  );
  assert.equal(sent.length, 0);
  assert.equal(
    (await p.send({ ...confirm, includeDescription: true })).status,
    409,
  );
  const receipt = await memoryResult<{ status: string; resultId: number }>(
    p.send(confirm),
  );
  assert.equal(receipt.status, "Completed");
  assert.deepEqual(sent, [shown.content]);
  const row = (await p.history()).history[0];
  assert.deepEqual(row.brief?.text, briefExample);
  assert.deepEqual(row.notes, [p.shared, p.scoped]);
  assert.deepEqual(row.checks, []);
  assert.equal(row.id, receipt.resultId);
  assert.equal(row.decision, null);
  await memoryResult(
    p.send({
      op: "decide",
      id: row.id,
      taskId: 2,
      accepted: true,
      revision: 1,
    }),
  );
  assert.ok((await p.history()).history[0].decision?.accepted);
  const another = await p.preview();
  assert.doesNotMatch(
    another.shown.content,
    /Quote commas and doubled quotes|UTF-8 CSV|Quote embedded commas/,
  );
  assert.deepEqual(await p.tasks(), tasks);
  assert.deepEqual((await memoryResult(p.call(memoryPath))).notes, notes);
  assert.equal((await p.read()).ai.used, 1);
});

test("Worker brief · both outputs enforce note scope, order, four-note limit and expiry", async (t) => {
  const p = await briefFixture(t);
  const extra = [await p.add(4, "Headers"), await p.add(5, "Newlines")];
  const notes = [p.scoped, p.shared, ...extra];
  const fifth = await p.add(6, "UTF-16");
  for (const op of ["preview", "previewBrief"]) {
    for (const refs of [
      [p.assigned],
      [p.excluded],
      [...notes, fifth],
      [p.shared, p.shared],
    ]) {
      assert.ok(
        [400, 409].includes(
          (await p.send({ ...p.input({ notes: refs }), op })).status,
        ),
      );
    }
  }
  const data = p.input({ notes });
  const { ticket, result } = await memoryResult<ChecklistPreview>(
    p.send({ ...data, op: "preview" }),
  );
  assert.deepEqual(
    result.checks.slice(-4).map((x) => x.text),
    ["Quote embedded commas", "UTF-8 CSV", "Headers", "Newlines"],
  );
  const saved = await memoryResult<{ id: number }>(
    p.send({ ...data, op: "confirm", ticket }),
  );
  await p.write({ op: "forget", projectId: 1, revision: 7, id: p.shared.id });
  assert.ok((await p.history()).history[0].stale);
  assert.equal(
    (
      await p.send({
        op: "decide",
        taskId: 2,
        id: saved.id,
        revision: 1,
        accepted: true,
      })
    ).status,
    409,
  );
  assert.equal((await p.read()).ai.used, 0);
});

async function briefDeadline(t: TestContext, expireOnWarmup: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "brief-expiry-"));
  const file = join(dir, "db");
  let now = Date.now(),
    sent = 0;
  const p = await briefFixture(
    t,
    {
      warm: async () => {
        if (expireOnWarmup) now++;
      },
      respond: async () => {
        sent++;
      },
    },
    undefined,
    file,
  );
  t.after(() => rmSync(dir, { recursive: true }));
  const db = new Database(file);
  now = Date.now();
  db.prepare("UPDATE agent_notes SET expires=? WHERE id=?").run(
    now + 1,
    p.scoped.id,
  );
  db.close();
  const note = { id: p.scoped.id, revision: now + 1 };
  const clock = t.mock.method(Date, "now", () => now);
  try {
    const { confirm } = await p.preview({ notes: [note] });
    if (!expireOnWarmup) now++;
    assert.equal((await p.send(confirm)).status, 409);
  } finally {
    clock.mock.restore();
  }
  assert.equal(sent, 0);
  assert.equal((await p.read()).ai.used, expireOnWarmup ? 1 : 0);
  const { attempts } = await p.history();
  if (expireOnWarmup) assert.equal(attempts[0].status, "Discarded");
  else assert.equal(attempts.length, 0);
}

test("Worker brief · a note expiring before confirmation spends no attempts", async (t) => {
  await briefDeadline(t, false);
});

test("Worker brief · expired tickets before confirmation spend no attempts", async (t) => {
  const p = await briefFixture(t);
  const { confirm } = await p.preview();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 120001);
  try {
    assert.equal((await p.send(confirm)).status, 409);
  } finally {
    clock.mock.restore();
  }
  assert.equal((await p.read()).ai.used, 0);
  assert.equal((await p.history()).attempts.length, 0);
});

test("Worker brief · a ticket expiring during warm-up with no notes prevents disclosure", async (t) => {
  let sent = 0;
  let time = Date.now();
  const p = await briefFixture(t, {
    warm: async () => {
      time += 120001;
    },
    respond: async () => {
      sent++;
    },
  });
  time = Date.now();
  const clock = t.mock.method(Date, "now", () => time);
  try {
    const { confirm } = await p.preview();
    assert.equal((await p.send(confirm)).status, 409);
  } finally {
    clock.mock.restore();
  }
  assert.equal(sent, 0);
  assert.equal((await p.read()).ai.used, 1);
  assert.equal((await p.history()).attempts[0].status, "Discarded");
});

test("Worker brief · expiring a selected note during warm-up blocks disclosure", async (t) => {
  await briefDeadline(t, true);
});

test("Worker brief · duplicate confirmation, competing requests, cancellation and late output", async (t) => {
  let release!: () => void,
    start!: () => void,
    sent = 0;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (start = r));
  let transport: AbortSignal | null | undefined;
  const p = await briefFixture(t, {
    respond: async (_, signal) => {
      transport = signal;
      sent++;
      start();
      await gate;
    },
  });
  const other = await (await p.create("Second export")).json();
  const plan = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, taskId: other.id, version: 2 }),
  );
  const decision = await memoryResult<{ created: number[] }>(
    p.agents({ op: "decide", runId: plan.id, approve: true }),
  );
  const separate = p.input({ taskId: decision.created[0] });
  const { confirm } = await p.preview();
  const response = p.send(confirm);
  await Promise.race([
    started,
    response.then(() => {
      throw Error("Brief ended before generation");
    }),
  ]);
  const checklist = async () => {
    const { ticket } = await memoryResult<ChecklistPreview>(
      p.send({ ...separate, op: "preview" }),
    );
    return p.send({ ...separate, op: "confirm", ticket });
  };
  try {
    const receipt = await memoryResult<{ id: number; status: string }>(
      p.send(confirm),
    );
    assert.equal(receipt.status, "Running");
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
    assert.equal((await p.send({ ...p.input(), op: "preview" })).status, 409);
    assert.equal((await checklist()).status, 429);
    await memoryResult(p.send({ op: "cancel", id: receipt.id, taskId: 2 }));
    assert.equal(transport?.aborted, false);
    assert.equal((await checklist()).status, 429);
    const cancelled = (await p.history()).attempts[0];
    assert.equal(cancelled.status, "Cancelled");
    assert.equal(cancelled.requestId, confirm.requestId);
    assert.equal(cancelled.canRetry, false);
    assert.equal(
      (
        await p.send({
          ...p.input({ retryOf: cancelled.id }),
          op: "previewBrief",
        })
      ).status,
      409,
    );
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
  } finally {
    release();
  }
  assert.equal(
    (await memoryResult<{ status: string }>(response)).status,
    "Cancelled",
  );
  assert.equal(sent, 1);
  assert.equal((await p.read()).ai.used, 1);
  const h = await p.history();
  assert.equal(h.history.length, 0);
  assert.ok(h.attempts[0].canRetry);
  assert.equal((await checklist()).status, 200);
});

test("Worker brief · malformed and action-bearing output fail safely, manual retries stop at three", async (t) => {
  const outputs = [
    { ...briefExample, actions: ["write my secret"] },
    { findings: 42 },
    {
      ...briefExample,
      findings: "界".repeat(1700),
      nextSteps: "界".repeat(1700),
    },
  ];
  const p = await briefFixture(t, { response: () => outputs.shift() });
  let retryOf: number | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { confirm, shown } = await p.preview({ retryOf });
    assert.equal(shown.attempt, attempt);
    const result = await p.send(confirm);
    assert.equal(result.status, 502);
    assert.doesNotMatch(await result.text(), /my secret|findings|界/);
    const replay = await memoryResult<{ id: number; status: string }>(
      p.send(confirm),
    );
    assert.equal(replay.status, "Failed");
    if (retryOf)
      assert.equal(
        (await p.send({ ...p.input({ retryOf }), op: "previewBrief" })).status,
        409,
      );
    retryOf = replay.id;
  }
  assert.equal(
    (await p.send({ ...p.input({ retryOf }), op: "previewBrief" })).status,
    409,
  );
  const h = await p.history();
  assert.equal(h.attempts.length, 3);
  assert.equal(h.history.length, 0);
  assert.ok(h.attempts.every((r) => !r.canRetry));
  assert.equal((await p.read()).ai.used, 3);
});

test("Worker brief · loss of project permission during inference discards the answer", async (t) => {
  let revoke!: () => Promise<void>;
  const a = await start(
    ":memory:",
    false,
    {},
    recallModel({
      respond: async () => revoke(),
      response: () => briefExample,
    }),
  );
  t.after(a.stop);
  const { id } = await memoryResult<{ id: number }>(
    a.request("organizations", {
      name: "Briefs",
      kind: "Standard",
      discoverable: true,
      confirm: true,
    }),
  );
  const owner = client(a, a.cookie, id);
  const cookie = await account(a, "analyst@example.org"),
    member = client(a, cookie, id);
  const person = (await (await client(a, cookie)("me")).json()).user;
  await memoryResult(client(a, cookie)("join", { id, request: true }));
  await memoryResult(owner("manage", { op: "approve", id: person.id }));
  const project = await (await owner("projects", { name: "Briefs" })).json();
  const task = await (
    await owner("tasks", { projectId: project.id, title: "CSV" })
  ).json();
  const path = "projects/" + project.id + "/agents",
    work = path + "/work";
  const plan = await memoryResult<{ id: number }>(
    owner(path, {
      op: "run",
      taskId: task.id,
      agentId: "planner",
      version: 1,
      revision: 1,
    }),
  );
  const { created } = await memoryResult<{ created: number[] }>(
    owner(path, { op: "decide", runId: plan.id, approve: true }),
  );
  await memoryResult(owner(path, aiSettings));
  await memoryResult(owner(work, { ...enableWorkers, briefs: true }));
  const who = await memoryResult<{ id: string }>(
    owner(path, {
      op: "agent",
      version: 0,
      body: { ...fromTemplate(2), brief: true },
    }),
  );
  const data = {
    taskId: created[0],
    agentId: who.id,
    version: 1,
    revision: 1,
    requestId: randomUUID(),
    criterion: "Identify risks",
    includeDescription: false,
  };
  const { ticket } = await memoryResult<BriefPreview>(
    member(work, { ...data, op: "previewBrief" }),
  );
  revoke = async () => {
    await memoryResult(
      owner("manage", { op: "membership", id: person.id, state: "Suspended" }),
    );
  };
  assert.equal(
    (await member(work, { ...data, ticket, op: "confirmBrief" })).status,
    409,
  );
  const h = await memoryResult<WorkerActivity>(
    owner(work + "?taskId=" + created[0]),
  );
  assert.equal(h.attempts[0].status, "Discarded");
  assert.equal(h.history.length, 0);
  assert.equal((await member(work + "?taskId=" + created[0])).status, 403);
});

test("Worker brief · restart fails interrupted reservations without resubmitting or refunding", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-brief-")),
    path = join(dir, "db");
  let sent = 0;
  const provider = recallModel({
    respond: async () => {
      sent++;
    },
    response: () => ({ bad: true }),
  });
  let a = await start(path, false, {}, provider);
  t.after(() => {
    a.stop();
    rmSync(dir, { recursive: true });
  });
  await a.request("projects", { name: "Brief recovery" });
  await a.request("tasks", { projectId: 1, title: "CSV" });
  const agents = (body?: object) => a.request("projects/1/agents", body);
  const run = await memoryResult<{ id: number }>(
    agents({
      op: "run",
      taskId: 1,
      agentId: "planner",
      version: 1,
      revision: 1,
    }),
  );
  await memoryResult(agents({ op: "decide", runId: run.id, approve: true }));
  const grant = {
    ...grantChecklist,
    body: { ...grantChecklist.body, brief: true },
  };
  assert.equal((await agents(grant)).status, 409);
  await memoryResult(a.request(workerPath, { ...enableWorkers, briefs: true }));
  await memoryResult(agents(grant));
  await memoryResult(agents({ ...aiSettings, dailyLimit: 1 }));
  const input = {
    requestId: randomUUID(),
    agentId: "planner",
    taskId: 2,
    version: 2,
    revision: 1,
    criterion: "",
    includeDescription: false,
  };
  const { ticket } = await memoryResult<BriefPreview>(
    a.request(workerPath, { ...input, op: "previewBrief" }),
  );
  assert.equal(
    (await a.request(workerPath, { ...input, op: "confirmBrief", ticket }))
      .status,
    502,
  );
  a.stop();
  const db = new Database(path);
  try {
    assert.equal(
      db
        .prepare(
          "UPDATE worker_briefs SET status='Running',finished=NULL,reason=''",
        )
        .run().changes,
      1,
    );
  } finally {
    db.close();
  }
  a = await start(path, false, {}, provider);
  const history = await memoryResult<WorkerActivity>(
    a.request(workerPath + "?taskId=2"),
  );
  assert.match(history.attempts[0].reason, /restarted/);
  assert.equal(history.attempts[0].status, "Failed");
  assert.equal(sent, 1);
  assert.equal((await memoryResult<AgentPanel>(agents())).ai.used, 1);
  assert.equal(
    (
      await a.request(workerPath, {
        ...input,
        op: "previewBrief",
        requestId: randomUUID(),
        retryOf: history.attempts[0].id,
      })
    ).status,
    429,
  );
});

test("Worker brief · simultaneous confirms share a receipt and expired context prevents acceptance", async (t) => {
  let count = 0;
  const p = await briefFixture(t, {
    respond: async () => {
      count++;
    },
  });
  const { confirm } = await p.preview({ notes: [p.scoped] });
  const [first, second] = await Promise.all([p.send(confirm), p.send(confirm)]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal((await first.json()).id, (await second.json()).id);
  assert.equal(count, 1);
  const record = (await p.history()).history[0];
  assert.equal(record.stale, "");
  await p.write({ op: "forget", id: p.scoped.id, revision: 4, projectId: 1 });
  assert.match((await p.history()).history[0].stale, /note/);
  assert.equal(
    (
      await p.send({
        op: "decide",
        id: record.id,
        revision: 1,
        taskId: 2,
        accepted: true,
      })
    ).status,
    409,
  );
  assert.equal((await p.read()).ai.used, 1);
});

test("Worker brief · restoring a note source never revives superseded results or old previews", async (t) => {
  const p = await briefFixture(t);
  const task = await (await p.create("Source")).json();
  const source = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, taskId: task.id, version: 2 }),
  );
  const saved = await p.write(
    saveNote(4, "Export decision", { sourceId: source.id }),
  );
  const note = saved.notes[0];
  const notes = [{ id: note.id, revision: note.revision }];
  const batch = async (action: string, revision: number) =>
    assert.equal(
      (
        await p.call("tasks/batch", {
          projectId: 1,
          tasks: [{ id: task.id, revision }],
          action,
        })
      ).status,
      200,
    );
  const stale = await p.preview({ notes });
  await batch("archive", 1);
  await batch("restore", 2);
  assert.equal((await p.send(stale.confirm)).status, 409);
  assert.equal((await p.read()).ai.used, 0);
  const first = await p.preview({ notes });
  await memoryResult(p.send(first.confirm));
  const original = (await p.history()).history[0];
  await batch("archive", 3);
  const data = p.input({ notes: [p.shared] });
  const { ticket } = await memoryResult<ChecklistPreview>(
    p.send({ ...data, op: "preview" }),
  );
  await memoryResult(p.send({ ...data, op: "confirm", ticket }));
  await batch("restore", 4);
  const [replacement, prior] = (await p.history()).history;
  assert.equal(replacement.stale, "");
  assert.match(prior.stale, /source/);
  const accept = (id: number) =>
    p.send({ op: "decide", taskId: 2, id, revision: 1, accepted: true });
  assert.equal((await accept(original.id)).status, 409);
  assert.equal((await accept(replacement.id)).status, 200);
  assert.equal((await accept(original.id)).status, 409);
});

async function handoffFixture(
  t: TestContext,
  control: Parameters<typeof recallModel>[0] = {},
  file?: string,
) {
  const p = await briefFixture(t, control, undefined, file);
  async function addAgent(index: number) {
    const { id } = await memoryResult<{ id: string }>(
      p.agents({
        op: "agent",
        version: 0,
        body: { ...fromTemplate(index), brief: true, checklist: true },
      }),
    );
    return id;
  }
  const recipient = await addAgent(3);
  const sendCheck = async (data: ChecklistInput) => {
    const { ticket } = await memoryResult<ChecklistPreview>(
      p.send({ ...data, op: "preview" }),
    );
    return { ...data, op: "confirm", ticket };
  };
  const decide = (id: number, accepted = true) =>
    p.send({ op: "decide", id, taskId: 2, revision: 1, accepted });
  const original = p.input({
    criterion: "Include a header 🧪. Other private content.",
    notes: [p.scoped],
  });
  const { id } = await memoryResult<{ id: number }>(
    p.send(await sendCheck(original)),
  );
  const source = (await p.history()).history[0];
  const value = evidence(source),
    text = "Include a header 🧪.",
    start = value.indexOf(text);
  const handoff = {
    sourceId: id,
    revision: 2,
    start,
    end: start + text.length,
    text,
  };
  const next = (extra: Partial<BriefInput> = {}) =>
    p.input({ agentId: recipient, handoff, ...extra });
  return {
    ...p,
    source,
    decide,
    recipient,
    addAgent,
    next,
    sendCheck,
    handoff,
  };
}

test("Worker handoff · accepted checklist excerpt is resolved by the server and delivery is idempotent", async (t) => {
  const p = await handoffFixture(t);
  await memoryResult(p.decide(p.source.id));
  const tasks = await p.tasks();
  const padded = {
    ...p.handoff,
    text: p.handoff.text + " ",
    end: p.handoff.end + 1,
  };
  const merged = await memoryResult<ChecklistPreview>(
    p.send({
      ...p.next({ criterion: p.handoff.text, handoff: padded }),
      op: "preview",
    }),
  );
  const matches = merged.result.checks.filter(
    (c) => c.text.trim() === p.handoff.text,
  );
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].sources, [
    "Requested criterion",
    "Handoff #" + p.source.id,
  ]);
  const request = await p.sendCheck(p.next());
  const { id } = await memoryResult<{ id: number }>(p.send(request));
  assert.deepEqual(await memoryResult(p.send(request)), { id });
  const [child, original] = (await p.history()).history;
  assert.deepEqual(child.handoff, original.outgoing);
  assert.equal(child.handoff?.resultId, id);
  assert.equal(child.handoff?.excerpt.text, p.handoff.text);
  assert.ok(child.checks.some((c) => c.text === p.handoff.text));
  assert.doesNotMatch(
    JSON.stringify(child),
    /Other private content|Quote embedded commas/,
  );
  await memoryResult(p.decide(id));
  assert.deepEqual(await p.tasks(), tasks);
  const start = evidence(child).indexOf(p.handoff.text);
  assert.ok(start >= 0);
  const second = {
    ...p.handoff,
    sourceId: id,
    start,
    end: start + p.handoff.text.length,
  };
  for (const handoff of [second, p.handoff])
    assert.equal(
      (
        await p.send({
          ...p.next({ handoff, agentId: p.source.agentId }),
          op: "preview",
        })
      ).status,
      409,
    );
  assert.equal((await p.send({ ...p.next(), op: "previewBrief" })).status, 409);
});

test("Worker handoff · rejects unaccepted, unrelated, altered, invalid and self selections", async (t) => {
  const p = await handoffFixture(t);
  const preview = (extra: Partial<BriefInput> = {}) =>
    p.send({ ...p.next(extra), op: "preview" });
  assert.equal((await preview()).status, 409);
  await memoryResult(p.decide(p.source.id));
  assert.equal((await preview({ agentId: p.source.agentId })).status, 409);
  const { start, end, text } = p.handoff;
  for (const change of [
    { sourceId: 999 },
    { revision: 1 },
    { start: -1 },
    { start: end },
    { end: 10001 },
    { text: "Forged" },
    { start: start + 1 },
    { end: end - 2, text: text.slice(0, -2) },
  ]) {
    assert.ok(
      [400, 409].includes(
        (await preview({ handoff: { ...p.handoff, ...change } })).status,
      ),
    );
  }
  const data = await p.sendCheck(p.next());
  assert.equal(
    (
      await p.send({
        ...data,
        handoff: { ...p.handoff, end: end - 1, text: text.slice(0, -1) },
      })
    ).status,
    409,
  );
  assert.equal((await p.history()).history.length, 1);
  const other = await (await p.create("Other task")).json();
  const plan = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, taskId: other.id, version: 2 }),
  );
  const approved = await memoryResult<{ created: number[] }>(
    p.agents({ op: "decide", runId: plan.id, approve: true }),
  );
  assert.equal((await preview({ taskId: approved.created[0] })).status, 409);
  await p.call("projects", { name: "Second project" });
  assert.equal(
    (await p.call("projects/2/agents/work", { ...p.next(), op: "preview" }))
      .status,
    404,
  );
  assert.deepEqual(
    await (
      await p.call(
        "projects/2/agents/work/trace?runId=" + p.source.inputs.planId,
      )
    ).json(),
    [],
  );
});

test("Worker handoff · rejected decisions and outdated routes stay ineligible", async (t) => {
  const p = await handoffFixture(t);
  await memoryResult(p.decide(p.source.id, false));
  assert.equal((await p.send({ ...p.next(), op: "preview" })).status, 409);
  const next = await memoryResult<{ id: number }>(
    p.send(await p.sendCheck(p.input({ criterion: p.handoff.text }))),
  );
  await memoryResult(p.decide(next.id));
  const handoff = { ...p.handoff, sourceId: next.id };
  const confirm = await p.sendCheck(p.next({ handoff }));
  await memoryResult(
    p.agents({
      op: "agent",
      id: p.source.agentId,
      version: 1,
      body: { ...fromTemplate(2), checklist: false },
    }),
  );
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal(
    (await p.send({ ...p.next({ handoff }), op: "previewBrief" })).status,
    409,
  );
});

test("Worker handoff · two sessions cannot reserve different recipients for one source", async (t) => {
  const p = await handoffFixture(t);
  const other = await p.addAgent(4);
  await memoryResult(p.decide(p.source.id));
  const login = await p.a.auth("sign-in/email", p.a.credentials);
  const call = client(
    p.a,
    login.headers
      .getSetCookie()
      .map((s) => s.split(";")[0])
      .join("; "),
  );
  const first = await p.sendCheck(p.next());
  const data = p.next({ agentId: other });
  const { ticket } = await memoryResult<ChecklistPreview>(
    call(workerPath, { ...data, op: "preview" }),
  );
  const responses = await Promise.all([
    p.send(first),
    call(workerPath, { ...data, op: "confirm", ticket }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const [child, source] = (await p.history()).history;
  assert.equal(source.outgoing?.agentId, child.agentId);
  await memoryResult(p.decide(child.id));
  assert.equal(
    (await call(workerPath, { ...data, op: "confirm", ticket })).status,
    responses[1].status,
  );
  assert.equal((await p.history()).history.length, 2);
});

test("Worker handoff · failure locks the recipient and excerpt until an explicit retry", async (t) => {
  let calls = 0;
  const p = await handoffFixture(t, {
    response: () => (++calls === 1 ? {} : briefExample),
  });
  await memoryResult(p.decide(p.source.id));
  const first = await p.preview(p.next());
  assert.match(first.shown.content, /Include a header/);
  assert.doesNotMatch(
    first.shown.content,
    /Other private content|Quote embedded commas|Inherited planner secret/,
  );
  assert.equal((await p.send(first.confirm)).status, 502);
  const attempt = (await p.history()).attempts[0];
  assert.equal(attempt.handoffSource, p.source.id);
  assert.ok(attempt.canRetry);
  const retryOf = attempt.id;
  for (const extra of [
    {},
    { retryOf, handoff: undefined },
    { retryOf, agentId: await p.addAgent(4) },
    {
      retryOf,
      handoff: {
        ...p.handoff,
        end: p.handoff.end - 1,
        text: p.handoff.text.slice(0, -1),
      },
    },
  ]) {
    assert.equal(
      (await p.send({ ...p.next(extra), op: "previewBrief" })).status,
      409,
    );
  }
  const retry = await p.preview(p.next({ retryOf }));
  await memoryResult(p.send(retry.confirm));
  const history = await p.history();
  assert.equal(history.history[0].handoff?.excerpt.text, p.handoff.text);
  assert.equal(history.history[0].brief?.attemptId, history.attempts[0].id);
  assert.equal(calls, 2);
});

test("Worker handoff · one selected passage from an accepted brief goes to the next worker", async (t) => {
  const p = await handoffFixture(t);
  await memoryResult(p.decide(p.source.id, false));
  const brief = await p.preview({ notes: [p.shared] });
  await memoryResult(p.send(brief.confirm));
  const result = (await p.history()).history[0];
  await memoryResult(p.decide(result.id));
  const text = briefExample.openQuestions,
    start = evidence(result).indexOf(text);
  const handoff = {
    sourceId: result.id,
    revision: 2,
    start,
    end: start + text.length,
    text,
  };
  const preview = await p.preview(p.next({ handoff }));
  assert.ok(preview.shown.content.includes(text));
  for (const excluded of [
    briefExample.findings,
    briefExample.nextSteps,
    "UTF-8 CSV",
  ])
    assert.ok(!preview.shown.content.includes(excluded));
  await memoryResult(p.send(preview.confirm));
  const child = (await p.history()).history[0];
  await p.write({ op: "forget", projectId: 1, id: p.shared.id, revision: 4 });
  assert.match((await p.history()).history[0].stale, /handoff/);
  assert.equal((await p.decide(child.id)).status, 409);
});

test("Worker handoff · restart retains the evidence chain and deleting its source cascades", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "worker-handoff-")),
    file = join(dir, "db");
  const p = await handoffFixture(t, {}, file);
  await memoryResult(p.decide(p.source.id));
  const { confirm } = await p.preview(p.next());
  await memoryResult(p.send(confirm));
  const before = await p.history();
  const path = workerPath + "/trace?runId=" + p.source.inputs.planId;
  const links = await (await p.call(path)).json();
  assert.equal(links.length, 2);
  assert.equal(links[0].transfer.resultId, before.history[0].id);
  assert.equal(links[0].transfer.excerpt.text, p.handoff.text);
  p.a.stop();
  const after = await start(file);
  t.after(() => {
    after.stop();
    rmSync(dir, { recursive: true });
  });
  assert.deepEqual(await (await after.request(path)).json(), links);
  const db = new Database(file);
  try {
    db.pragma("foreign_keys = ON");
    db.prepare("DELETE FROM worker_checklists WHERE id=?").run(p.source.id);
    for (const table of [
      "worker_handoffs",
      "worker_checklists",
      "worker_briefs",
    ])
      assert.equal(
        db
          .prepare("SELECT COUNT(*) FROM " + table)
          .pluck()
          .get(),
        0,
      );
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
  assert.deepEqual(await (await after.request(path)).json(), []);
});

test("Worker handoff · source context lost during warm-up prevents excerpt disclosure", async (t) => {
  let calls = 0;
  const p = await handoffFixture(t, {
    warm: async () => {
      await p.write({
        op: "forget",
        projectId: 1,
        id: p.scoped.id,
        revision: 4,
      });
    },
    respond: async () => {
      calls++;
    },
  });
  await memoryResult(p.decide(p.source.id));
  const { confirm } = await p.preview(p.next());
  assert.equal((await p.send(confirm)).status, 409);
  const history = await p.history();
  assert.equal(calls, 0);
  assert.equal(history.attempts[0].status, "Discarded");
  assert.equal(history.attempts[0].canRetry, false);
  assert.equal(history.history.length, 1);
});

const codeFile = {
  body: [
    "export function serializeCsv(headers, rows) {",
    '  const marker = "<img src=x onerror=alert(1)>";',
    "  globalThis.__relayFixtureRan = true;",
    '  return [headers, ...rows].map(row => row.join(",")).join("\\r\\n");',
    "}",
    "",
  ].join("\n"),
};

async function draftFixture(
  t: TestContext,
  control: Parameters<typeof recallModel>[0] = {},
  file?: string,
  provider?: ModelProvider,
  runner?: Runner,
) {
  const p = await briefFixture(
    t,
    { response: () => codeFile, ...control },
    provider,
    file,
    runner,
  );
  const body = {
    ...fromTemplate(3),
    instructions: "Respect empty fields",
    codeDraft: true,
  };
  const grant = { op: "agent", version: 0, body };
  assert.equal((await p.agents(grant)).status, 409);
  await memoryResult(
    p.send({ ...enableWorkers, revision: 1, drafts: true, tests: !!runner }),
  );
  const developer = await memoryResult<{ id: string }>(p.agents(grant));
  const input = (extra: Partial<BriefInput> = {}) =>
    p.input({
      agentId: developer.id,
      criterion: "Keep the header",
      fixtureVersion: "csv-v1",
      ...extra,
    });
  async function preview(extra?: Partial<BriefInput>) {
    const data = input(extra);
    const shown = await memoryResult<BriefPreview>(
      p.send({ ...data, op: "previewDraft" }),
    );
    return {
      shown,
      confirm: { ...data, op: "confirmDraft", ticket: shown.ticket },
    };
  }
  const decide = (id: number, accepted = true) =>
    p.send({
      op: "decide",
      id,
      taskId: 2,
      revision: 1,
      accepted,
      reason: accepted ? "" : "Preserve empty fields",
    });
  return {
    ...p,
    developer,
    body,
    draftInput: input,
    previewDraft: preview,
    decide,
  };
}

test("Worker draft · independent grants, current fixture and local model are mandatory", async (t) => {
  const p = await draftFixture(t);
  const preview = (data: BriefInput) => p.send({ ...data, op: "previewDraft" });
  assert.equal(
    (await preview(p.input({ fixtureVersion: "csv-v1" }))).status,
    409,
  );
  assert.equal(
    (await preview(p.draftInput({ fixtureVersion: undefined }))).status,
    400,
  );
  assert.equal(
    (await preview(p.draftInput({ fixtureVersion: "csv-v2" }))).status,
    400,
  );
  assert.equal(
    (
      await p.send({
        ...p.draftInput({ fixtureVersion: undefined }),
        op: "previewBrief",
      })
    ).status,
    409,
  );
  const { confirm } = await p.previewDraft();
  assert.equal(
    (await p.send({ ...confirm, fixtureVersion: "csv-v2" })).status,
    400,
  );
  assert.equal(
    (
      await p.send({
        ...confirm,
        op: "confirmBrief",
        fixtureVersion: undefined,
      })
    ).status,
    409,
  );
  await memoryResult(p.agents({ ...aiSettings, revision: 1, model: "" }));
  assert.equal((await preview(p.draftInput())).status, 409);
  await memoryResult(p.agents({ ...aiSettings, revision: 2 }));
  await memoryResult(p.send({ ...enableWorkers, revision: 2, drafts: false }));
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal((await preview(p.draftInput())).status, 409);
  assert.equal((await p.read()).ai.used, 0);
});

test("Worker draft · exact prompt and server diff keep the checkout, memory and board unchanged", async (t) => {
  const sent: string[] = [];
  const p = await draftFixture(t, {
    respond: async (prompt) => {
      sent.push(prompt);
    },
  });
  const before = await p.tasks(),
    memory = await memoryResult(p.call(memoryPath));
  const { shown, confirm } = await p.previewDraft({ notes: [p.shared] });
  assert.equal(shown.fixture?.file, "csv.js");
  assert.equal(shown.fixture?.version, "csv-v1");
  const context = JSON.parse(
    shown.content.split("<|im_start|>user\n")[1].split("<|im_end|>")[0],
  );
  assert.deepEqual(context.exercise.fixture, shown.fixture);
  assert.match(shown.content, /Respect empty fields/);
  assert.match(shown.content, /UTF-8 CSV/);
  assert.doesNotMatch(
    shown.content,
    /Inherited planner secret|Sensitive parent content|Quote embedded commas|one@example/,
  );
  assert.equal(sent.length, 0);
  assert.equal(
    (await p.send({ ...confirm, criterion: "Changed" })).status,
    409,
  );
  const [a, b] = await Promise.all([p.send(confirm), p.send(confirm)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal((await a.json()).id, (await b.json()).id);
  assert.deepEqual(sent, [shown.content]);
  const [result] = (await p.history()).history;
  assert.equal(result.draft?.body, codeFile.body);
  assert.deepEqual(result.draft?.fixture, shown.fixture);
  assert.equal(result.draft?.usage.provider, "Ollama");
  assert.equal(
    result.changes
      ?.filter((l) => l.kind !== "removed")
      .map((l) => l.text)
      .join(""),
    codeFile.body,
  );
  assert.equal(
    result.changes
      ?.filter((l) => l.kind !== "added")
      .map((l) => l.text)
      .join(""),
    shown.fixture?.starter,
  );
  assert.equal((await p.read()).ai.used, 1);
  await memoryResult(p.decide(result.id));
  assert.equal((await p.decide(result.id, false)).status, 409);
  assert.ok(!("__relayFixtureRan" in globalThis));
  assert.equal(existsSync("csv.js"), false);
  assert.deepEqual(await p.tasks(), before);
  assert.deepEqual(
    (await memoryResult(p.call(memoryPath))).notes,
    memory.notes,
  );
  const trace = await (
    await p.call(workerPath + "/trace?runId=" + result.inputs.planId)
  ).json();
  assert.equal(trace[0].kind, "Code draft");
  assert.doesNotMatch(JSON.stringify(trace), /__relayFixtureRan/);
  assert.equal(
    (
      await p.send({
        ...p.input({
          handoff: {
            sourceId: result.id,
            revision: 2,
            start: 0,
            end: 6,
            text: "export",
          },
        }),
        op: "preview",
      })
    ).status,
    409,
  );
});

test("Worker draft · Researcher handoff supplies only the selected excerpt to Developer", async (t) => {
  let calls = 0;
  const p = await draftFixture(t, {
    response: () => (calls++ ? codeFile : briefExample),
  });
  const { confirm } = await p.preview({ notes: [p.scoped] });
  await memoryResult(p.send(confirm));
  const original = (await p.history()).history[0];
  await memoryResult(p.decide(original.id));
  const text = briefExample.openQuestions,
    start = evidence(original).indexOf(text);
  const next = await p.previewDraft({
    handoff: {
      sourceId: original.id,
      revision: 2,
      start,
      end: start + text.length,
      text,
    },
  });
  assert.ok(next.shown.content.includes(text));
  for (const s of [
    briefExample.findings,
    briefExample.nextSteps,
    "Quote embedded commas",
  ])
    assert.ok(!next.shown.content.includes(s));
  await memoryResult(p.send(next.confirm));
  const [result] = (await p.history()).history;
  assert.equal(result.handoff?.sourceAgent, "Researcher");
  assert.equal(result.handoff?.agent, "Developer");
  assert.equal(result.draft?.body, codeFile.body);
  await p.write({ op: "forget", projectId: 1, revision: 4, id: p.scoped.id });
  assert.ok((await p.history()).history[0].stale);
  assert.equal((await p.decide(result.id)).status, 409);
});

test("Worker draft · invalid provider output consumes an attempt and cannot turn into a brief", async (t) => {
  let count = 0;
  const p = await draftFixture(t, {
    response: () =>
      ++count === 1
        ? { ...codeFile, path: "other.js", passed: true }
        : codeFile,
  });
  await memoryResult(
    p.agents({
      op: "agent",
      version: 1,
      id: p.developer.id,
      body: { ...p.body, brief: true },
    }),
  );
  const { confirm } = await p.previewDraft({ version: 2 });
  const fail = await p.send(confirm);
  assert.equal(fail.status, 502);
  assert.doesNotMatch(await fail.text(), /other.js|__relayFixtureRan/);
  const h = await p.history();
  assert.equal(h.history.length, 0);
  const attempt = h.attempts[0];
  assert.equal(attempt.fixtureVersion, "csv-v1");
  const path = workerPath + "/trace?runId=" + h.source!.runId;
  const failedTrace = await (await p.call(path)).json();
  assert.equal(failedTrace[0].kind, "Draft attempt");
  assert.equal(failedTrace[0].draftAttempt.status, "Failed");
  assert.equal(failedTrace[0].draftAttempt.fixtureVersion, "csv-v1");
  assert.match(failedTrace[0].draftAttempt.reason, /valid CSV/);
  assert.doesNotMatch(
    JSON.stringify(failedTrace),
    /other.js|__relayFixtureRan/,
  );
  assert.ok(attempt.canRetry);
  const other = await p.send({
    ...p.draftInput({
      version: 2,
      fixtureVersion: undefined,
      retryOf: attempt.id,
    }),
    op: "previewBrief",
  });
  assert.equal(other.status, 409);
  const retry = await p.previewDraft({ version: 2, retryOf: attempt.id });
  await memoryResult(p.send(retry.confirm));
  assert.equal((await p.history()).attempts[0].attempt, 2);
  const links = await (await p.call(path)).json();
  assert.equal(links[1].draftAttempt.retryOf, attempt.id);
  const nodes = workerGraph(
    (await p.read()).runs.find((r) => r.id === h.source!.runId)!,
    [],
    links,
  ).nodes;
  const retryNode = nodes.find((n) => n.id === "result-" + links[1].id);
  assert.deepEqual(retryNode?.parents, ["draft-attempt-" + attempt.id]);
  assert.match(retryNode!.label, /Untested/);
  assert.equal(count, 2);
});

test("Worker draft · losing the grant during warm-up blocks disclosure", async (t) => {
  let sent = 0;
  const p = await draftFixture(t, {
    warm: async () => {
      await memoryResult(
        p.agents({
          op: "agent",
          version: 1,
          id: p.developer.id,
          body: { ...p.body, codeDraft: false },
        }),
      );
    },
    respond: async () => {
      sent++;
    },
  });
  const { confirm } = await p.previewDraft();
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal(sent, 0);
  assert.equal((await p.history()).attempts[0].status, "Discarded");
});

test("Worker draft · immutable accepted and rejected proposals reopen after restart without a runner", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-csv-")),
    file = join(dir, "db");
  const p = await draftFixture(t, {}, file);
  for (const accepted of [false, true]) {
    const { confirm } = await p.previewDraft();
    await memoryResult(p.send(confirm));
    await memoryResult(p.decide((await p.history()).history[0].id, accepted));
  }
  const saved = await p.history();
  assert.deepEqual(
    saved.history.map((h) => h.decision?.accepted),
    [true, false],
  );
  p.a.stop();
  const reopened = await start(file);
  t.after(() => {
    reopened.stop();
    rmSync(dir, { recursive: true });
  });
  const history = await memoryResult<WorkerActivity>(
    reopened.request(workerPath + "?taskId=2"),
  );
  assert.deepEqual(history.history, saved.history);
  assert.equal(history.history[0].draft?.body, codeFile.body);
  assert.equal(history.attempts.length, 2);
  assert.ok(!("__relayFixtureRan" in globalThis));
});

const correctCsv = [
  "Name,City",
  'Name,City\r\n"Lee, Jo",Rome\r\nJo,',
  'Address\r\n"a\nb"\r\n"b\rc"\r\n"c\r\nd"',
  '"A""B"\r\n"""ok"""',
];
const testMachine = (run: Runner["run"]): Runner => ({
  image: "synthetic-v1",
  run,
});
async function fixtureProject(t: TestContext, runner?: Runner, file?: string) {
  const p = await draftFixture(t, {}, file, undefined, runner);
  const { confirm } = await p.previewDraft({ notes: [p.shared] });
  await memoryResult(p.send(confirm));
  const result = (await p.history()).history[0];
  const testInput = () => ({
    op: "previewTest",
    taskId: 2,
    id: result.id,
    revision: 1,
    harness,
    fixture: "csv-v1",
    requestId: randomUUID(),
  });
  async function ticket() {
    const data = testInput();
    const shown = await memoryResult<TestPreview>(p.send(data));
    return {
      shown,
      launch: { ...data, op: "confirmTest", ticket: shown.ticket },
    };
  }
  const latest = async () => (await p.history()).history[0];
  return {
    ...p,
    ticket,
    result,
    latest,
    testInput,
    draftRequest: confirm.requestId,
  };
}
test("Worker fixture · operator and project opt-in, exact pending revision and harness are mandatory", async (t) => {
  const off = await fixtureProject(t);
  assert.equal((await off.send(off.testInput())).status, 409);
  assert.equal(
    (
      await off.send({
        ...enableWorkers,
        revision: 2,
        drafts: true,
        tests: true,
      })
    ).status,
    409,
  );
  const p = await fixtureProject(
    t,
    testMachine(async () => {
      throw Error("Not expected");
    }),
  );
  for (const change of [
    { id: 101 },
    { revision: 2 },
    { harness: "other" },
    { fixture: "csv-v2" },
    { body: "x" },
  ]) {
    assert.ok(
      [400, 409].includes(
        (await p.send({ ...p.testInput(), ...change })).status,
      ),
    );
  }
  const { launch } = await p.ticket();
  assert.equal((await p.send({ ...launch, revision: 2 })).status, 409);
  await memoryResult(
    p.send({ ...enableWorkers, revision: 2, drafts: true, tests: false }),
  );
  assert.equal((await p.send(launch)).status, 409);
  assert.equal((await p.send(p.testInput())).status, 409);
});
test("Worker fixture · duplicate confirmations share one report and leave decisions, tasks, memory and model usage alone", async (t) => {
  let calls = 0;
  const p = await fixtureProject(
    t,
    testMachine(async (_, release) => {
      const packet = await release();
      calls++;
      assert.deepEqual(Object.keys(packet).sort(), ["body", "inputs", "job"]);
      assert.equal(packet.body, codeFile.body);
      assert.equal(packet.inputs.length, 4);
      assert.doesNotMatch(
        JSON.stringify(packet),
        /UTF-8 CSV|Sensitive parent|example.org/,
      );
      return { outputs: correctCsv };
    }),
  );
  const tasks = await p.tasks(),
    memory = (await memoryResult(p.call(memoryPath))).notes,
    used = (await p.read()).ai.used;
  assert.equal(
    (await p.send({ ...p.testInput(), requestId: p.draftRequest })).status,
    409,
  );
  const { shown, launch } = await p.ticket();
  assert.equal(shown.body, codeFile.body);
  assert.equal(calls, 0);
  const other = await p.a.auth("sign-in/email", p.a.credentials);
  const cookie = other.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  const otherSession = await fetch(p.a.base + workerPath, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(launch),
  });
  assert.equal(otherSession.status, 409);
  const pair = await Promise.all([p.send(launch), p.send(launch)]);
  assert.equal(pair[0].status, 200);
  assert.equal(pair[1].status, 200);
  assert.equal((await pair[0].json()).id, (await pair[1].json()).id);
  assert.equal(calls, 1);
  const item = await p.latest();
  assert.equal(item.decision, null);
  assert.equal(item.tests?.length, 1);
  assert.equal(item.tests?.[0].status, "Passed");
  assert.equal(item.tests?.[0].digest, shown.digest);
  assert.deepEqual(
    item.tests?.[0].cases?.map((t) => t.name),
    shown.names,
  );
  assert.deepEqual(await p.tasks(), tasks);
  assert.deepEqual((await memoryResult(p.call(memoryPath))).notes, memory);
  assert.equal((await p.read()).ai.used, used);
  assert.ok(!("__relayFixtureRan" in globalThis));
  await memoryResult(p.decide(item.id));
  assert.equal((await p.send(p.testInput())).status, 409);
  assert.equal((await p.latest()).tests?.[0].status, "Passed");
  assert.equal(
    (
      await p.send({
        ...p.draftInput({ requestId: launch.requestId }),
        op: "previewDraft",
      })
    ).status,
    409,
  );
});
test("Worker fixture · named failures stay with the exact draft and retries never replace evidence", async (t) => {
  const answers: Outcome[] = [
    { outputs: ["", ...correctCsv.slice(1)] },
    { outputs: { passed: true } },
    { error: "Timeout" },
    { error: "Resource limit" },
  ];
  const p = await fixtureProject(
    t,
    testMachine(async (_, release) => {
      await release();
      return answers.shift()!;
    }),
  );
  for (const state of [
    "Failed",
    "Invalid output",
    "Timeout",
    "Resource limit",
  ]) {
    const { launch } = await p.ticket();
    assert.equal((await (await p.send(launch)).json()).status, state);
  }
  const current = await p.latest();
  assert.equal(current.tests?.length, 4);
  assert.deepEqual(
    current.tests?.[3].cases?.map((t) => t.passed),
    [false, true, true, true],
  );
  assert.equal(current.decision, null);
  await memoryResult(p.decide(current.id, false));
  const { confirm } = await p.previewDraft();
  await memoryResult(p.send(confirm));
  assert.deepEqual((await p.latest()).tests, []);
  const trace = await (
    await p.call(workerPath + "/trace?runId=" + current.inputs.planId)
  ).json();
  assert.equal(trace[0].tests.length, 4);
  assert.doesNotMatch(JSON.stringify(trace), /relayFixtureRan/);
});
function holdFixture() {
  let resume!: () => void, entered!: () => void;
  const started = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (resume = r));
  return {
    started,
    finish: () => resume(),
    runner: testMachine(async (_, release) => {
      await release();
      entered();
      await gate;
      return { outputs: correctCsv };
    }),
  };
}
test("Worker fixture · cancellation holds the slot until cleanup and discards late results", async (t) => {
  const held = holdFixture();
  const p = await fixtureProject(t, held.runner);
  const { launch } = await p.ticket();
  const pending = p.send(launch);
  await held.started;
  const record = (await p.latest()).tests![0];
  assert.equal(record.status, "Running");
  assert.equal((await p.decide(p.result.id)).status, 409);
  await memoryResult(p.send({ op: "cancelTest", id: record.id, taskId: 2 }));
  assert.equal((await p.decide(p.result.id)).status, 409);
  held.finish();
  assert.equal((await (await pending).json()).status, "Cancelled");
  assert.equal((await p.latest()).tests?.[0].cases, undefined);
  await memoryResult(p.decide(p.result.id));
});
test("Worker fixture · stale context before release or after execution discards results", async (t) => {
  const held = holdFixture(),
    p = await fixtureProject(t, held.runner);
  const { launch } = await p.ticket();
  const pending = p.send(launch);
  await held.started;
  await memoryResult(
    p.call("tasks/2", { revision: 1, title: "Revised" }, "PATCH"),
  );
  held.finish();
  assert.equal((await (await pending).json()).status, "Discarded");
  assert.equal((await p.latest()).tests?.[0].cases, undefined);
  let sent = false;
  const q = await fixtureProject(
    t,
    testMachine(async (_, release) => {
      await memoryResult(
        q.call("tasks/2", { revision: 1, title: "Updated" }, "PATCH"),
      );
      try {
        await release();
        sent = true;
      } catch {
        return { error: "Cancelled" };
      }
      return { outputs: correctCsv };
    }),
  );
  const next = await q.ticket();
  assert.equal((await (await q.send(next.launch)).json()).status, "Discarded");
  assert.equal(sent, false);
});
test("Worker fixture · missing isolation or unconfirmed cleanup disables further runs without host execution", async (t) => {
  for (const error of [
    "Isolation unavailable",
    "Cleanup unconfirmed",
  ] as const) {
    const p = await fixtureProject(
      t,
      testMachine(async () => ({ error })),
    );
    const { launch } = await p.ticket();
    assert.equal((await (await p.send(launch)).json()).status, error);
    assert.match((await p.history()).testing.reason!, /disabled/);
    assert.equal((await p.send(p.testInput())).status, 409);
    assert.ok(!("__relayFixtureRan" in globalThis));
  }
});
test("Worker fixture · restart interrupts stranded work and blocks replay or automatic recovery", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-tests-")),
    file = join(dir, "db");
  let count = 0;
  const machine = testMachine(async (_, release) => {
    await release();
    count++;
    return { outputs: correctCsv };
  });
  const p = await fixtureProject(t, machine, file);
  const { launch } = await p.ticket();
  await memoryResult(p.send(launch));
  p.a.stop();
  const db = new Database(file);
  db.prepare(
    "UPDATE fixture_tests SET status='Running', checks=NULL,finished=NULL",
  ).run();
  db.close();
  const reopened = await start(file, false, {}, undefined, undefined, machine);
  t.after(() => {
    reopened.stop();
    rmSync(dir, { recursive: true });
  });
  const h = await memoryResult<WorkerActivity>(
    reopened.request(workerPath + "?taskId=2"),
  );
  assert.equal(h.history[0].tests?.[0].status, "Interrupted");
  assert.match(h.testing.reason!, /disabled/);
  assert.equal((await reopened.request(workerPath, p.testInput())).status, 409);
  assert.equal(count, 1);
});

test("Worker fixture · visible managers can stop a running test even with task editing denied", async (t) => {
  const held = holdFixture();
  const a = await start(
    ":memory:",
    false,
    {},
    recallModel({ response: () => codeFile }),
    undefined,
    held.runner,
  );
  t.after(a.stop);
  const { id } = await memoryResult<{ id: number }>(
    a.request("organizations", {
      name: "CSV fixtures",
      kind: "Standard",
      discoverable: true,
      confirm: true,
    }),
  );
  const owner = client(a, a.cookie, id),
    cookie = await account(a, "tester-room@example.org"),
    manager = client(a, cookie, id);
  const person = (await (await client(a, cookie)("me")).json()).user;
  await memoryResult(client(a, cookie)("join", { id, request: true }));
  const manage = (body: object) => memoryResult(owner("manage", body));
  await manage({ op: "approve", id: person.id });
  await manage({ op: "membership", id: person.id, role: "Manager" });
  const project = await (await owner("projects", { name: "Tests" })).json();
  const task = await (
    await owner("tasks", { projectId: project.id, title: "CSV" })
  ).json();
  const path = "projects/" + project.id + "/agents",
    work = path + "/work";
  await manage({
    op: "role",
    role: { name: "View only", rules: { editTasks: "Deny" } },
  });
  await manage({
    op: "assign",
    assignment: {
      subject: person.id,
      role: "View only",
      target: String(project.id),
      level: "Project",
    },
  });
  const plan = await memoryResult<{ id: number }>(
    owner(path, {
      op: "run",
      taskId: task.id,
      revision: 1,
      agentId: "planner",
      version: 1,
    }),
  );
  const { created } = await memoryResult<{ created: number[] }>(
    owner(path, { op: "decide", runId: plan.id, approve: true }),
  );
  await memoryResult(
    owner(work, { ...enableWorkers, drafts: true, tests: true }),
  );
  await memoryResult(owner(path, aiSettings));
  const worker = await memoryResult<{ id: string }>(
    owner(path, {
      op: "agent",
      version: 0,
      body: { ...fromTemplate(3), codeDraft: true },
    }),
  );
  const data = {
    taskId: created[0],
    revision: 1,
    agentId: worker.id,
    version: 1,
    criterion: "Keep headers",
    includeDescription: false,
    fixtureVersion: "csv-v1",
    requestId: randomUUID(),
  };
  const preview = await memoryResult<BriefPreview>(
    owner(work, { op: "previewDraft", ...data }),
  );
  await memoryResult(
    owner(work, { op: "confirmDraft", ticket: preview.ticket, ...data }),
  );
  const read = () =>
    memoryResult<WorkerActivity>(manager(work + "?taskId=" + created[0]));
  const input = {
    taskId: created[0],
    revision: 1,
    id: (await read()).history[0].id,
    fixture: "csv-v1",
    harness,
    requestId: randomUUID(),
  };
  assert.equal(
    (await manager(work, { op: "previewTest", ...input })).status,
    403,
  );
  const queued = await memoryResult<{ id: number }>(
    owner(work + "/jobs", {
      op: "enqueue",
      input: { ...input, op: "previewTest", requestId: randomUUID() },
    }),
  );
  const ref = { id: queued.id, revision: 1 };
  assert.equal(
    (await manager(work + "/jobs", { ...ref, op: "preview" })).status,
    403,
  );
  const jobs = work + "/jobs";
  assert.equal(
    (await manager(jobs, { op: "reminders", enabled: false, revision: 0 }))
      .status,
    403,
  );
  assert.equal(
    (await manager(jobs, { ...ref, op: "schedule", reminder: null })).status,
    403,
  );
  assert.equal((await manager(jobs, overlap())).status, 403);
  await memoryResult(manager(jobs, { ...ref, op: "pause" }));
  await memoryResult(manager(jobs, { ...ref, revision: 2, op: "resume" }));
  await memoryResult(manager(jobs, { ...ref, revision: 3, op: "cancel" }));
  assert.equal(
    (await owner(work + "/jobs", { ...ref, op: "preview" })).status,
    409,
  );
  const { ticket } = await memoryResult<TestPreview>(
    owner(work, { op: "previewTest", ...input }),
  );
  assert.equal((await read()).loopCheckpoint, undefined);
  const authorized = await memoryResult<WorkerActivity>(
    owner(work + "?taskId=" + input.taskId),
  );
  assert.ok(authorized.loopCheckpoint);
  assert.equal(
    (
      await manager(work, {
        op: "endLoop",
        taskId: input.taskId,
        checkpoint: authorized.loopCheckpoint,
      })
    ).status,
    403,
  );
  const deniedCorrection = await manager(work, {
    ...data,
    requestId: randomUUID(),
    op: "previewDraft",
    correction: { sourceId: input.id, revision: 1, testId: 1 },
  });
  assert.equal(deniedCorrection.status, 403);
  const deniedReview = await manager(work, {
    op: "previewReview",
    taskId: input.taskId,
    requestId: randomUUID(),
    criterion: "Review",
    revision: 1,
    agentId: worker.id,
    version: 1,
    includeDescription: false,
    reviewTarget: { sourceId: input.id, revision: 1, testId: null },
  });
  assert.equal(deniedReview.status, 403);
  const waiting = owner(work, { op: "confirmTest", ...input, ticket });
  await held.started;
  try {
    const activity = await read();
    assert.equal(activity.testing.canTest, false);
    const test = activity.history[0].tests![0];
    assert.equal(test.canCancel, true);
    await memoryResult(
      manager(work, { op: "cancelTest", taskId: created[0], id: test.id }),
    );
  } finally {
    held.finish();
  }
  assert.equal((await (await waiting).json()).status, "Cancelled");
});

test("Worker fixture · an audit failure rolls back cancellation but cannot undo the runner lock", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-fault-")),
    file = join(dir, "db");
  let started!: () => void, finish!: () => void;
  const running = new Promise<void>((r) => (started = r)),
    wait = new Promise<void>((r) => (finish = r));
  let aborted = false;
  const p = await fixtureProject(
    t,
    testMachine(async (signal, release) => {
      await release();
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      started();
      await wait;
      return { error: "Cleanup unconfirmed" };
    }),
    file,
  );
  const db = new Database(file);
  t.after(() => {
    db.close();
    p.a.stop();
    rmSync(dir, { recursive: true });
  });
  const { launch } = await p.ticket();
  const pending = p.send(launch);
  await running;
  try {
    const id = (await p.latest()).tests![0].id;
    db.exec(`CREATE TRIGGER reject_fixture_audit BEFORE INSERT ON audit
    WHEN NEW.event IN ('Fixture test finished','Fixture test cancelled')
    BEGIN SELECT RAISE(ABORT,'Synthetic audit failure'); END;`);
    assert.equal(
      (await p.send({ op: "cancelTest", id, taskId: 2 })).status,
      500,
    );
    assert.equal((await p.latest()).tests![0].status, "Running");
    assert.equal(aborted, false);
  } finally {
    finish();
  }
  assert.equal((await pending).status, 500);
  assert.ok(db.prepare("SELECT 1 FROM fixture_lock").get());
  assert.match((await p.history()).testing.reason!, /disabled/);
  db.prepare("DELETE FROM fixture_lock").run();
  assert.match((await p.history()).testing.reason!, /disabled/);
});

const correctedFile = {
  body: [
    "export function serializeCsv(headers, rows) {",
    "  const q = String.fromCharCode(34);",
    '  const field = s => /[,\\r\\n"]/.test(s) ? q + s.replaceAll(q, q + q) + q : s;',
    "  return [headers, ...rows].map(row => row.map(field).join(',')).join('\\r\\n');",
    "}",
  ].join("\n"),
};
async function correctionProject(
  t: TestContext,
  options: {
    outcomes?: Outcome[];
    control?: Parameters<typeof recallModel>[0];
    file?: string;
    research?: boolean;
  } = {},
) {
  const bodies: string[] = [],
    prompts: string[] = [];
  const runner = testMachine(async (_, release) => {
    const job = await release();
    bodies.push(job.body);
    return (
      options.outcomes?.shift() ?? {
        outputs: [correctCsv[0], "private guest output", "x", "y"],
      }
    );
  });
  const p = await draftFixture(
    t,
    {
      respond: async (prompt) => {
        prompts.push(prompt);
      },
      response: () =>
        options.research && prompts.length === 1
          ? briefExample
          : prompts.length === (options.research ? 2 : 1)
            ? codeFile
            : correctedFile,
      ...options.control,
    },
    options.file,
    undefined,
    runner,
  );
  let handoff;
  if (options.research) {
    await memoryResult(
      p.send((await p.preview({ notes: [p.scoped] })).confirm),
    );
    const source = (await p.history()).history[0];
    await memoryResult(p.decide(source.id));
    const text = briefExample.findings,
      start = evidence(source).indexOf(text);
    handoff = {
      sourceId: source.id,
      revision: 2,
      start,
      end: start + text.length,
      text,
    };
  }
  await memoryResult(
    p.send((await p.previewDraft({ notes: [p.shared], handoff })).confirm),
  );
  const latest = async () => (await p.history()).history[0];
  const result = await latest();
  const testData = (id: number) => ({
    taskId: 2,
    id,
    revision: 1,
    harness,
    fixture: "csv-v1",
    requestId: randomUUID(),
  });
  async function launch() {
    const data = testData((await latest()).id);
    const shown = await memoryResult<TestPreview>(
      p.send({ ...data, op: "previewTest" }),
    );
    await memoryResult(
      p.send({ ...data, op: "confirmTest", ticket: shown.ticket }),
    );
    const current = await latest();
    return {
      sourceId: current.id,
      revision: current.revision,
      testId: current.tests![0].id,
    };
  }
  const correction = await launch();
  return {
    ...p,
    latest,
    launch,
    correction,
    result,
    bodies,
    prompts,
    testData,
    runner,
    fix: (extra: Partial<BriefInput> = {}) =>
      p.previewDraft({ correction, ...extra }),
    tryFix: (extra: Partial<BriefInput> = {}) =>
      p.send({ op: "previewDraft", ...p.draftInput({ correction, ...extra }) }),
  };
}
test("Worker correction · preview binds the exact previous file and named results, retest and decision are independent", async (t) => {
  const p = await correctionProject(t, {
    outcomes: [
      { outputs: [correctCsv[0], "private guest output", "x", "y"] },
      { outputs: correctCsv },
    ],
  });
  const tasks = await p.tasks(),
    notes = (await memoryResult(p.call(memoryPath))).notes;
  const { shown, confirm } = await p.fix({ criterion: "Fix commas" });
  const context = JSON.parse(
    shown.content.split("<|im_start|>user\n")[1].split("<|im_end|>")[0],
  );
  assert.deepEqual(context.exercise.correction, {
    previousBody: codeFile.body,
    status: "Failed",
    cases: (await p.latest()).tests![0].cases,
  });
  assert.equal(context.exercise.request, "Fix commas");
  assert.doesNotMatch(
    shown.content,
    /private guest output|UTF-8 CSV|Sensitive parent|example.org|synthetic-v1/,
  );
  assert.equal(p.prompts.length, 1);
  assert.equal(
    (await p.send({ ...confirm, criterion: "Different" })).status,
    409,
  );
  const receipt = await memoryResult(p.send(confirm));
  assert.deepEqual(await memoryResult(p.send(confirm)), receipt);
  assert.equal(p.prompts.length, 2);
  assert.equal(p.prompts[1], shown.content);
  assert.deepEqual(p.bodies, [codeFile.body]);
  const [child, source] = (await p.history()).history;
  assert.equal(child.decision, null);
  assert.deepEqual(child.tests, []);
  assert.equal(child.draft?.body, correctedFile.body);
  assert.deepEqual(child.draft?.correction, { ...p.correction, attempt: 1 });
  assert.equal(
    child.changes
      ?.filter((l) => l.kind !== "added")
      .map((l) => l.text)
      .join(""),
    codeFile.body,
  );
  assert.equal(source.decision, null);
  assert.match(source.stale, /superseded/);
  assert.equal(source.tests![0].status, "Failed");
  assert.equal((await p.decide(source.id)).status, 409);
  assert.equal((await p.tryFix()).status, 409);
  const next = await p.launch();
  assert.deepEqual(p.bodies, [codeFile.body, correctedFile.body]);
  assert.equal((await p.latest()).tests![0].status, "Passed");
  assert.equal((await p.tryFix({ correction: next })).status, 409);
  assert.equal((await p.latest()).decision, null);
  await memoryResult(p.decide(child.id));
  assert.deepEqual(await p.tasks(), tasks);
  assert.deepEqual((await memoryResult(p.call(memoryPath))).notes, notes);
  assert.equal((await p.read()).ai.used, 2);
  assert.ok(!("__relayFixtureRan" in globalThis));
});
test("Worker correction · rejects forged references, mixed inputs, replayed evidence and infrastructure errors", async (t) => {
  const p = await correctionProject(t, {
    outcomes: [
      { error: "Invalid output" },
      { error: "Invalid output" },
      { error: "Timeout" },
    ],
  });
  for (const extra of [
    { includeDescription: true },
    { retryOf: 1 },
    { notes: [p.shared] },
    { handoff: { sourceId: 1, start: 0, end: 2, text: "hi", revision: 2 } },
    { agentId: p.input().agentId },
    { version: 2 },
    { revision: 2 },
    ...[{ sourceId: 99 }, { revision: 2 }, { testId: 99 }].map((change) => ({
      correction: { ...p.correction, ...change },
    })),
  ])
    assert.equal((await p.tryFix(extra)).status, 409);
  assert.equal(
    (
      await p.tryFix({
        correction: {
          ...p.correction,
          status: "Failed",
        } as typeof p.correction,
      })
    ).status,
    400,
  );
  const { shown, confirm } = await p.fix();
  assert.match(shown.content, /"status":"Invalid output"/);
  assert.doesNotMatch(shown.content, /"cases":/);
  const second = await p.launch();
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal((await p.tryFix()).status, 409);
  const fresh = await p.fix({ correction: second });
  const timeout = await p.launch();
  assert.equal((await p.send(fresh.confirm)).status, 409);
  assert.equal((await p.tryFix({ correction: timeout })).status, 409);
  assert.equal(p.prompts.length, 1);
});
test("Worker correction · unchanged output and cancellation count across retests and descendant drafts", async (t) => {
  let calls = 0;
  let resume!: () => void, entered!: () => void;
  const started = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (resume = r));
  const p = await correctionProject(t, {
    control: {
      respond: async () => {
        if (++calls === 3) {
          entered();
          await gate;
        }
      },
      response: () => (calls < 3 ? codeFile : correctedFile),
    },
  });
  assert.equal((await p.send((await p.fix()).confirm)).status, 502);
  const failed = (await p.history()).attempts[0];
  assert.equal(failed.canRetry, false);
  assert.equal((await p.tryFix({ retryOf: failed.id })).status, 409);
  const second = await p.fix();
  assert.equal(second.shown.attempt, 2);
  const sending = p.send(second.confirm);
  await started;
  try {
    const running = (await p.history()).attempts[0];
    assert.equal((await p.decide(p.result.id)).status, 409);
    assert.equal(
      (await p.send({ ...p.testData(p.result.id), op: "previewTest" })).status,
      409,
    );
    await memoryResult(p.send({ op: "cancel", id: running.id, taskId: 2 }));
  } finally {
    resume();
  }
  assert.equal(
    (await memoryResult<{ status: string }>(sending)).status,
    "Cancelled",
  );
  assert.equal((await p.latest()).id, p.result.id);
  const third = await p.fix({ correction: await p.launch() });
  assert.equal(third.shown.attempt, 3);
  await memoryResult(p.send(third.confirm));
  const correction = await p.launch();
  assert.equal((await p.tryFix({ correction })).status, 409);
  assert.equal((await p.latest()).correctionAttempts, 3);
  assert.equal(calls, 4);
  const history = await p.history();
  const links = await (
    await p.call(workerPath + "/trace?runId=" + history.source!.runId)
  ).json();
  const graph = workerGraph(
    (await p.read()).runs.find((r) => r.id === history.source!.runId)!,
    [],
    links,
  );
  assert.equal(links.length, 4);
  for (const link of links.slice(1)) {
    const node = graph.nodes.find(
      (n) =>
        n.id ===
        (link.kind === "Draft attempt" ? "draft-attempt-" : "result-") +
          link.id,
    );
    assert.deepEqual(node?.parents, ["result-" + p.result.id]);
    assert.ok(node!.detail.some((line) => line.includes("Test #")));
  }
});
test("Worker correction · correction inherits handoff freshness without re-sending notes or research", async (t) => {
  const p = await correctionProject(t, {
    research: true,
    outcomes: [{ error: "Invalid output" }],
  });
  const { shown, confirm } = await p.fix();
  assert.ok(!shown.content.includes(briefExample.findings));
  assert.doesNotMatch(shown.content, /Quote embedded commas|UTF-8 CSV/);
  await memoryResult(p.send(confirm));
  const [child, source, research] = (await p.history()).history;
  assert.equal(child.stale, "");
  assert.equal(research.outgoing?.resultId, source.id);
  assert.equal(child.handoff, undefined);
  await p.write({ op: "forget", projectId: 1, revision: 4, id: p.scoped.id });
  assert.match((await p.latest()).stale, /inputs changed/);
  assert.equal((await p.decide(child.id)).status, 409);
  assert.equal(
    (await p.send({ ...p.testData(child.id), op: "previewTest" })).status,
    409,
  );
});
test("Worker correction · disabling tests during model warmup prevents file disclosure", async (t) => {
  let warm = 0,
    sent = 0;
  const p = await correctionProject(t, {
    control: {
      warm: async () => {
        if (++warm === 2)
          await memoryResult(
            p.send({
              ...enableWorkers,
              revision: 2,
              drafts: true,
              tests: false,
            }),
          );
      },
      respond: async () => {
        sent++;
      },
    },
  });
  const { confirm } = await p.fix();
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal(sent, 1);
  assert.equal((await p.history()).attempts[0].status, "Discarded");
  assert.equal((await p.history()).history.length, 1);
});

test("Worker correction · restart preserves file, evidence and budget, deleting source removes descendants", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-correction-")),
    file = join(dir, "db");
  const p = await correctionProject(t, { file });
  await memoryResult(p.send((await p.fix()).confirm));
  const before = await p.history();
  p.a.stop();
  const a = await start(file, false, {}, recallModel(), undefined, p.runner);
  const db = new Database(file);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  assert.deepEqual(
    (await memoryResult<WorkerActivity>(a.request(workerPath + "?taskId=2")))
      .history,
    before.history,
  );
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM worker_checklists WHERE id=?").run(p.result.id);
  for (const table of ["worker_checklists", "worker_briefs", "fixture_tests"])
    assert.equal(
      db
        .prepare("SELECT count(*) FROM " + table)
        .pluck()
        .get(),
      0,
    );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

const sampleAdvice = {
  diagnosis: "The row helper receives strings instead of rows.",
  recommendation: "Keep the header row intact and escape commas.",
  verification: "Check a quoted header independently.",
};
async function reviewProject(
  t: TestContext,
  options: {
    control?: Parameters<typeof recallModel>[0];
    outcomes?: Outcome[];
    file?: string;
    test?: boolean;
  } = {},
) {
  const prompts: string[] = [],
    files: string[] = [];
  let answer: unknown = sampleAdvice;
  const runner = testMachine(async (_, release) => {
    files.push((await release()).body);
    return (
      options.outcomes?.shift() ?? {
        outputs: [correctCsv[0], "secret guest text", "x", "y"],
      }
    );
  });
  const p = await draftFixture(
    t,
    {
      respond: async (prompt) => {
        prompts.push(prompt);
        await options.control?.respond?.(prompt);
      },
      response: () =>
        prompts.length === 1
          ? codeFile
          : prompts.at(-1)?.includes('"inspection":')
            ? answer
            : correctedFile,
      warm: options.control?.warm,
    },
    options.file,
    undefined,
    runner,
  );
  const body = { ...fromTemplate(4), codeReview: true };
  const reviewer = await memoryResult<{ id: string }>(
    p.agents({ op: "agent", body, version: 0 }),
  );
  await memoryResult(
    p.send((await p.previewDraft({ notes: [p.shared] })).confirm),
  );
  const current = async () => (await p.history()).history[0];
  const source = await current();
  const testInput = () => ({
    taskId: 2,
    id: source.id,
    revision: source.revision,
    fixture: "csv-v1",
    harness,
    requestId: randomUUID(),
    op: "previewTest",
  });
  async function runTest() {
    const data = testInput();
    const { ticket } = await memoryResult<TestPreview>(p.send(data));
    return memoryResult<{ id: number; status: string }>(
      p.send({ ...data, op: "confirmTest", ticket }),
    );
  }
  const report = options.test === false ? null : await runTest();
  const target = {
    sourceId: source.id,
    revision: source.revision,
    testId: report?.id ?? null,
  };
  const input = () =>
    p.input({
      agentId: reviewer.id,
      reviewTarget: target,
      criterion: "Check row shape",
    });
  const preview = (extra: object = {}) =>
    p.send({ ...input(), op: "previewReview", ...extra });
  async function ticket() {
    const data = input();
    const shown = await memoryResult<BriefPreview>(preview(data));
    return {
      shown,
      confirm: { ...data, op: "confirmReview", ticket: shown.ticket },
    };
  }
  const inspect = async () =>
    memoryResult<{ id: number; resultId: null; status: string }>(
      p.send((await ticket()).confirm),
    );
  const correction = (reviewId: number) => ({
    ...target,
    testId: report!.id,
    reviewId,
  });
  const use = (reviewId: number) =>
    p.send({
      ...p.draftInput({ correction: correction(reviewId) }),
      op: "previewDraft",
    });
  const revoke = () =>
    memoryResult(
      p.agents({
        op: "agent",
        id: reviewer.id,
        version: 1,
        body: { ...body, codeReview: false },
      }),
    );
  return {
    ...p,
    prompts,
    files,
    body,
    reviewer,
    current,
    source,
    report,
    runTest,
    testInput,
    target,
    input,
    preview,
    ticket,
    inspect,
    correction,
    use,
    revoke,
    runner,
    respond: (next: unknown) => {
      answer = next;
    },
  };
}
test("Draft review · exact report and file, advisory result, explicit correction selection and trace", async (t) => {
  const p = await reviewProject(t);
  const tasks = await p.tasks(),
    notes = (await memoryResult(p.call(memoryPath))).notes;
  const { shown, confirm } = await p.ticket();
  assert.equal(shown.attempt, 1);
  assert.equal(p.prompts.length, 1);
  const ctx = JSON.parse(
    shown.content.split("<|im_start|>user\n")[1].split("<|im_end|>")[0],
  );
  assert.equal(
    ctx.inspection.signature,
    "serializeCsv(headers: string[], rows: string[][]): string",
  );
  assert.equal(ctx.inspection.body, codeFile.body);
  assert.deepEqual(ctx.inspection.report, {
    status: "Failed",
    cases: (await p.current()).tests![0].cases,
  });
  assert.equal(ctx.inspection.question, "Check row shape");
  assert.doesNotMatch(
    shown.content,
    /secret guest text|UTF-8 CSV|Sensitive parent|example.org|synthetic-v1|Respect empty fields/,
  );
  assert.equal((await p.send({ ...confirm, criterion: "other" })).status, 409);
  const result = await memoryResult<{ id: number; resultId: null }>(
    p.send(confirm),
  );
  assert.equal(result.resultId, null);
  assert.deepEqual(await memoryResult(p.send(confirm)), result);
  assert.equal(p.prompts[1], shown.content);
  assert.equal(p.prompts.length, 2);
  const h = await p.history();
  assert.equal(h.history.length, 1);
  assert.equal(h.history[0].decision, null);
  assert.equal(h.attempts[0].canRetry, false);
  assert.deepEqual(h.attempts[0].review?.advice, sampleAdvice);
  assert.equal(h.attempts[0].review?.sourceId, p.source.id);
  assert.equal(h.attempts[0].review?.testId, p.report!.id);
  const noReview = await p.previewDraft({
    correction: { ...p.target, testId: p.report!.id },
  });
  assert.ok(!noReview.shown.content.includes(sampleAdvice.recommendation));
  const fix = await p.previewDraft({ correction: p.correction(result.id) });
  assert.ok(fix.shown.content.includes(sampleAdvice.recommendation));
  assert.ok(!fix.shown.content.includes(sampleAdvice.diagnosis));
  assert.ok(!fix.shown.content.includes(sampleAdvice.verification));
  assert.equal(
    (await p.send({ ...fix.confirm, correction: { ...p.target } })).status,
    409,
  );
  await memoryResult(p.send(fix.confirm));
  const child = await p.current();
  assert.equal(child.draft?.correction?.reviewId, result.id);
  assert.equal(child.decision, null);
  assert.deepEqual(child.tests, []);
  assert.equal((await p.read()).ai.used, 3);
  assert.deepEqual(p.files, [codeFile.body]);
  assert.deepEqual(tasks, await p.tasks());
  assert.deepEqual(notes, (await memoryResult(p.call(memoryPath))).notes);
  const links = await (
    await p.call(workerPath + "/trace?runId=" + p.source.inputs.planId)
  ).json();
  assert.deepEqual(
    links.map((link: { kind: string }) => link.kind),
    ["Code draft", "Draft review", "Code draft"],
  );
  assert.doesNotMatch(
    JSON.stringify(links),
    /__relayFixtureRan|intact and escape/,
  );
  const graph = workerGraph(
    (await p.read()).runs.find((r) => r.id === p.source.inputs.planId)!,
    [],
    links,
  );
  const review = "draft-review-" + result.id;
  assert.deepEqual(graph.nodes.find((n) => n.id === review)?.parents, [
    "result-" + p.source.id,
  ]);
  assert.deepEqual(
    graph.nodes.find((n) => n.id === "result-" + child.id)?.parents,
    [review],
  );
  await p.revoke();
  assert.ok((await p.current()).stale);
});
test("Draft review · untested and passed files are reviewable but cannot trigger corrections", async (t) => {
  const p = await reviewProject(t, {
    test: false,
    outcomes: [{ outputs: correctCsv }],
  });
  const { shown, confirm } = await p.ticket();
  assert.doesNotMatch(shown.content, /"report":/);
  const first = await p.inspect();
  const report = await p.runTest();
  assert.equal((await p.send(confirm)).status, 409);
  assert.equal((await p.history()).attempts[0].review?.stale, true);
  p.target.testId = report.id;
  const next = await p.ticket();
  assert.match(next.shown.content, /"status":"Passed"/);
  await memoryResult(p.send(next.confirm));
  assert.equal(
    (
      await p.send({
        ...p.draftInput({
          correction: { ...p.target, testId: report.id, reviewId: first.id },
        }),
        op: "previewDraft",
      })
    ).status,
    409,
  );
  assert.equal((await p.current()).decision, null);
  await memoryResult(p.decide(p.source.id));
  assert.equal((await p.preview()).status, 409);
});
test("Draft review · grant, role, separate identity, exact task, allowed context and latest test are required", async (t) => {
  const p = await reviewProject(t);
  for (const extra of [
    { agentId: p.developer.id },
    { agentId: "planner" },
    { version: 2 },
    { taskId: 1 },
    { revision: 2 },
    ...[
      { sourceId: 999 },
      { revision: 2 },
      { testId: null },
      { testId: 999 },
    ].map((change) => ({ reviewTarget: { ...p.target, ...change } })),
  ])
    assert.equal((await p.preview(extra)).status, 409);
  for (const extra of [
    { notes: [p.shared] },
    { includeDescription: true },
    { body: "other" },
    { fixtureVersion: "csv-v1" },
    { retryOf: 1 },
    { reviewTarget: { ...p.target, status: "Failed" } },
  ])
    assert.equal((await p.preview(extra)).status, 400);
  assert.equal(
    (
      await p.agents({
        op: "agent",
        version: 0,
        body: { ...fromTemplate(2), codeReview: true },
      })
    ).status,
    409,
  );
  const advice = await p.inspect();
  const correction = await p.previewDraft({
    correction: p.correction(advice.id),
  });
  const old = (await p.ticket()).confirm;
  const fresh = await p.runTest();
  assert.equal((await p.send(old)).status, 409);
  assert.equal((await p.send(correction.confirm)).status, 409);
  assert.equal(
    (
      await p.send({
        ...p.draftInput({
          correction: { ...p.correction(advice.id), testId: fresh.id },
        }),
        op: "previewDraft",
      })
    ).status,
    409,
  );
  p.target.testId = fresh.id;
  await p.revoke();
  assert.equal((await p.preview({ version: 2 })).status, 409);
  assert.equal(p.prompts.length, 2);
});

test("Draft review · reject malformed advice, limit tries and block ordinary retry bypasses", async (t) => {
  const p = await reviewProject(t, { outcomes: [{ error: "Invalid output" }] });
  for (const invalid of [
    { ...sampleAdvice, approved: true },
    { ...sampleAdvice, diagnosis: " " },
    { ...sampleAdvice, recommendation: "x".repeat(901) },
  ]) {
    p.respond(invalid);
    const { shown, confirm } = await p.ticket();
    assert.match(shown.content, /"status":"Invalid output"/);
    assert.equal((await p.send(confirm)).status, 502);
    const attempt = (await p.history()).attempts[0];
    assert.equal(attempt.status, "Failed");
    assert.equal(attempt.canRetry, false);
    assert.equal(attempt.review?.advice, undefined);
    assert.equal((await p.use(attempt.id)).status, 409);
  }
  assert.equal((await p.preview()).status, 409);
  assert.equal((await p.read()).ai.used, 4);
  assert.equal((await p.current()).correctionAttempts, 0);
  assert.equal((await p.current()).decision, null);
});
test("Draft review · cancellation blocks late advice, decisions and retests pause while running", async (t) => {
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (resume = r));
  const p = await reviewProject(t, {
    control: {
      respond: async (prompt) => {
        if (prompt.includes('"inspection":')) {
          entered();
          await gate;
        }
      },
    },
  });
  const { confirm } = await p.ticket();
  const sending = p.send(confirm);
  await started;
  try {
    const row = (await p.history()).attempts[0];
    assert.equal(row.status, "Running");
    assert.equal((await p.decide(p.source.id)).status, 409);
    assert.equal((await p.send(p.testInput())).status, 409);
    assert.equal((await p.preview()).status, 409);
    await memoryResult(p.send({ op: "cancel", taskId: 2, id: row.id }));
  } finally {
    resume();
  }
  assert.equal(
    (await memoryResult<{ status: string }>(sending)).status,
    "Cancelled",
  );
  assert.equal((await p.history()).attempts[0].review?.advice, undefined);
  assert.equal((await p.ticket()).shown.attempt, 2);
});
test("Draft review · revoke before disclosure or during inference, discard stale replies", async (t) => {
  for (const late of [false, true]) {
    let warm = 0;
    const p = await reviewProject(t, {
      control: {
        warm: async () => {
          if (++warm === 2 && !late) await p.revoke();
        },
        respond: async (prompt) => {
          if (late && prompt.includes('"inspection":')) await p.revoke();
        },
      },
    });
    const { confirm } = await p.ticket();
    assert.equal((await p.send(confirm)).status, 409);
    const row = (await p.history()).attempts[0];
    assert.equal(row.status, "Discarded");
    assert.equal(row.review?.advice, undefined);
    assert.equal(p.prompts.length, late ? 2 : 1);
    assert.equal((await p.current()).stale, "");
  }
});
test("Draft review · preserves evidence across restart and cascades when a draft is deleted", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-review-")),
    file = join(dir, "db");
  const p = await reviewProject(t, { file });
  const review = await p.inspect();
  const before = (await p.history()).attempts[0].review;
  p.a.stop();
  const a = await start(file, false, {}, recallModel(), undefined, p.runner);
  const db = new Database(file);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  const now = await memoryResult<WorkerActivity>(
    a.request(workerPath + "?taskId=2"),
  );
  assert.deepEqual(now.attempts[0].review, before);
  assert.equal(now.attempts[0].id, review.id);
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM worker_checklists WHERE id=?").run(p.source.id);
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_briefs").pluck().get(),
    0,
  );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

test("Draft review · a dual-granted Developer cannot review its own draft", async (t) => {
  const p = await draftFixture(t);
  await memoryResult(
    p.agents({
      op: "agent",
      id: p.developer.id,
      version: 1,
      body: { ...p.body, codeReview: true },
    }),
  );
  const other = await memoryResult<{ id: string }>(
    p.agents({
      op: "agent",
      version: 0,
      body: { ...fromTemplate(4), codeReview: true },
    }),
  );
  await memoryResult(p.send((await p.previewDraft({ version: 2 })).confirm));
  const { history, workers } = await p.history();
  const author = workers.find((a) => a.id === history[0].agentId)!;
  assert.equal(author.reviewReason, "");
  assert.equal(author.version, 2);
  const preview = (agentId: string, version: number) =>
    p.send({
      ...p.input({
        agentId,
        version,
        reviewTarget: { sourceId: history[0].id, revision: 1, testId: null },
      }),
      op: "previewReview",
    });
  assert.equal((await preview(author.id, author.version)).status, 409);
  assert.equal((await preview(other.id, 1)).status, 200);
  assert.equal((await p.read()).ai.used, 1);
});
async function loopProject(t: TestContext, file?: string) {
  const prompts: string[] = [],
    files: string[] = [];
  const runner = testMachine(async (_, release) => {
    files.push((await release()).body);
    return { outputs: files.length === 1 ? ["x", "y", "z", "q"] : correctCsv };
  });
  const p = await draftFixture(
    t,
    {
      respond: async (prompt) => {
        prompts.push(prompt);
      },
      response: () =>
        [briefExample, codeFile, sampleAdvice, correctedFile][
          prompts.length - 1
        ],
    },
    file,
    undefined,
    runner,
  );
  const body = { ...fromTemplate(4), codeReview: true };
  const reviewer = await memoryResult<{ id: string }>(
    p.agents({ op: "agent", version: 0, body }),
  );
  const team = {
    researcher: p.input().agentId,
    developer: p.developer.id,
    reviewer: reviewer.id,
  };
  const begin = {
    op: "startLoop",
    team,
    taskId: 2,
    checkpoint: (await p.history()).loopCheckpoint,
  };
  async function move(op: string) {
    return p.send({
      op,
      taskId: 2,
      checkpoint: (await p.history()).loopCheckpoint,
    });
  }
  const stage = async () => {
    const activity = await p.history();
    assert.ok(activity.loop);
    return nextStep(activity, activity.loop);
  };
  async function testDraft() {
    const item = (await p.history()).history[0];
    const input = {
      taskId: 2,
      id: item.id,
      revision: item.revision,
      fixture: "csv-v1",
      harness,
      requestId: randomUUID(),
    };
    const { ticket } = await memoryResult<TestPreview>(
      p.send({ ...input, op: "previewTest" }),
    );
    await memoryResult(p.send({ ...input, op: "confirmTest", ticket }));
    return (await p.history()).history[0].tests![0];
  }
  return {
    ...p,
    move,
    team,
    begin,
    stage,
    body,
    prompts,
    files,
    runner,
    testDraft,
  };
}
test("Feedback loop · exact handoff, reviewed failure, correction, clean retest and human decision", async (t) => {
  const p = await loopProject(t);
  const tasks = await p.tasks();
  await memoryResult(p.send(p.begin));
  assert.equal((await p.stage()).kind, "Research");
  assert.equal(p.prompts.length, 0);
  await memoryResult(p.send((await p.preview()).confirm));
  const brief = (await p.history()).history[0];
  assert.equal((await p.stage()).kind, "Check brief");
  await memoryResult(p.decide(brief.id));
  assert.deepEqual(await p.stage(), { kind: "Handoff", source: brief.id });
  const text = briefExample.findings,
    start = evidence(brief).indexOf(text);
  const handoff = {
    sourceId: brief.id,
    revision: 2,
    text,
    start,
    end: start + text.length,
  };
  await memoryResult(p.send((await p.previewDraft({ handoff })).confirm));
  const draft = (await p.history()).history[0];
  assert.equal((await p.stage()).kind, "Test");
  assert.equal(p.files.length, 0);
  const test = await p.testDraft();
  assert.equal(test.status, "Failed");
  assert.deepEqual(await p.stage(), { kind: "Review", test: test.id });
  const reviewTarget = {
    sourceId: draft.id,
    revision: draft.revision,
    testId: test.id,
  };
  const input = p.input({ agentId: p.team.reviewer, reviewTarget });
  const preview = await memoryResult<BriefPreview>(
    p.send({ ...input, op: "previewReview" }),
  );
  const review = await memoryResult<{ id: number }>(
    p.send({ ...input, op: "confirmReview", ticket: preview.ticket }),
  );
  assert.deepEqual(await p.stage(), {
    kind: "Correct",
    review: review.id,
    test: test.id,
    attempt: 1,
  });
  await memoryResult(
    p.send(
      (
        await p.previewDraft({
          correction: { ...reviewTarget, reviewId: review.id },
        })
      ).confirm,
    ),
  );
  assert.equal((await p.stage()).kind, "Test");
  assert.equal((await p.testDraft()).status, "Passed");
  assert.equal((await p.stage()).kind, "Decide");
  const fixed = (await p.history()).history[0];
  assert.equal(fixed.decision, null);
  await memoryResult(p.decide(fixed.id));
  assert.equal((await p.stage()).kind, "Finished");
  assert.equal(p.prompts.length, 4);
  assert.deepEqual(p.files, [codeFile.body, correctedFile.body]);
  assert.deepEqual(await p.tasks(), tasks);
});
test("Feedback loop · rejects forged teams, conflicting starts, stale controls and replay after ending", async (t) => {
  const p = await loopProject(t);
  for (const reviewer of ["missing", p.team.developer, p.team.researcher]) {
    assert.equal(
      (await p.send({ ...p.begin, team: { ...p.team, reviewer } })).status,
      409,
    );
  }
  const responses = await Promise.all([p.send(p.begin), p.send(p.begin)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const pause = {
    op: "pauseLoop",
    taskId: 2,
    checkpoint: (await p.history()).loopCheckpoint,
  };
  await memoryResult(p.send(pause));
  assert.equal((await p.stage()).kind, "Paused");
  await memoryResult(p.move("resumeLoop"));
  assert.equal((await p.send(pause)).status, 409);
  await memoryResult(p.move("endLoop"));
  assert.equal((await p.history()).loop, undefined);
  assert.equal((await p.send(p.begin)).status, 409);
  assert.equal(p.prompts.length, 0);
});
test("Feedback loop · revocation stops guidance and manual work stays independent", async (t) => {
  const p = await loopProject(t);
  await memoryResult(p.send(p.begin));
  await memoryResult(
    p.agents({
      op: "agent",
      id: p.team.reviewer,
      version: 1,
      body: { ...p.body, codeReview: false },
    }),
  );
  assert.equal((await p.stage()).kind, "Stopped");
  await memoryResult(p.move("endLoop"));
  await memoryResult(p.send((await p.preview()).confirm));
  assert.equal(
    (
      await p.send({
        ...p.begin,
        checkpoint: (await p.history()).loopCheckpoint,
      })
    ).status,
    409,
  );
});
test("Feedback loop · persisted team and pause survive restart without replay and follow task deletion", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-guide-")),
    file = join(dir, "db");
  const p = await loopProject(t, file);
  await memoryResult(p.send(p.begin));
  await memoryResult(p.move("pauseLoop"));
  const before = (await p.history()).loop;
  p.a.stop();
  const a = await start(file, false, {}, recallModel(), undefined, p.runner);
  const db = new Database(file);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  const now = await memoryResult<WorkerActivity>(
    a.request(workerPath + "?taskId=2"),
  );
  assert.deepEqual(now.loop, before);
  assert.equal(now.attempts.length, 0);
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM activity WHERE taskId=2").run();
  db.prepare("DELETE FROM tasks WHERE id=2").run();
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_guides").pluck().get(),
    0,
  );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

test("CSV reliability · only failed cases guide both agents, even with conflicting advice", async (t) => {
  const p = await reviewProject(t, {
    outcomes: [{ outputs: [...correctCsv.slice(0, 3), "hidden raw output"] }],
  });
  p.respond({
    ...sampleAdvice,
    recommendation: "Change the line breaks instead.",
  });
  const { shown, confirm } = await p.ticket();
  const review = await memoryResult<{ id: number }>(p.send(confirm));
  const correction = await memoryResult<BriefPreview>(p.use(review.id));
  for (const prompt of [shown.content, correction.content]) {
    const system = prompt.split("<|im_end|>")[0];
    assert.match(system, /Doubled quotes — Trace a quote inside a header/);
    assert.doesNotMatch(
      system,
      /Line breaks —|Commas —|Empty export —|Change the line breaks instead/,
    );
    assert.doesNotMatch(prompt, /hidden raw output|Lee, Jo|Rome/);
  }
  assert.match(correction.content, /Ignore conflicting advice/);
  assert.match(correction.content, /Change the line breaks instead/);
  assert.equal(p.prompts.length, 2);
  assert.equal(p.files.length, 1);
});
test("CSV reliability · ungraded output prompts a shape check without invented verdicts", async (t) => {
  const p = await reviewProject(t, { outcomes: [{ error: "Invalid output" }] });
  const { shown, confirm } = await p.ticket();
  const review = await memoryResult<{ id: number }>(p.send(confirm));
  const correction = await memoryResult<BriefPreview>(p.use(review.id));
  for (const prompt of [shown.content, correction.content]) {
    assert.match(
      prompt,
      /No graded cases. Trace the return type and row construction/,
    );
    assert.doesNotMatch(prompt, /Doubled quotes —|"cases":/);
  }
});
test("CSV reliability · a correction cannot cycle to a prior failed file or resend that file", async (t) => {
  let count = 0;
  const p = await correctionProject(t, {
    control: {
      response: () =>
        [codeFile, correctedFile, { body: codeFile.body.trim() }][count++],
    },
  });
  await memoryResult(p.send((await p.fix()).confirm));
  const correction = await p.launch();
  const { shown, confirm } = await p.fix({ correction });
  assert.doesNotMatch(shown.content, /__relayFixtureRan/);
  const res = await p.send(confirm);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /repeated an earlier file/);
  const data = await p.history();
  assert.equal(data.history.length, 2);
  assert.equal(data.history[0].id, correction.sourceId);
  assert.equal(data.history[0].decision, null);
  assert.equal(data.history[0].correctionAttempts, 2);
  assert.equal(data.attempts[0].status, "Failed");
  assert.match(data.attempts[0].reason, /repeated an earlier file/);
  assert.equal(p.bodies.length, 2);
});

test("CSV reliability · the same row check reaches the exact review and correction previews", async (t) => {
  const file = {
    body: correctedFile.body.replace(
      "[headers, ...rows].map(row => row.map(field).join(','))",
      "[headers.join(','), ...rows.map(row => row.map(field).join(','))]",
    ),
  };
  const p = await correctionProject(t, {
    control: { response: () => file },
    outcomes: [{ outputs: [...correctCsv.slice(0, 3), "invalid"] }],
  });
  const reviewer = await memoryResult<{ id: string }>(
    p.agents({
      op: "agent",
      version: 0,
      body: { ...fromTemplate(4), codeReview: true },
    }),
  );
  const shown = await memoryResult<BriefPreview>(
    p.send({
      ...p.input({ agentId: reviewer.id, reviewTarget: p.correction }),
      op: "previewReview",
    }),
  );
  const payload = (view: BriefPreview) =>
    JSON.parse(
      view.content.split("<|im_start|>user\n")[1].split("<|im_end|>")[0],
    );
  const check = payload(shown).inspection.rowCheck;
  assert.match(check, /headers.join bypasses/);
  assert.equal(payload((await p.fix()).shown).exercise.rowCheck, check);
  assert.equal(p.bodies.length, 1);
});

const jobsPath = workerPath + "/jobs";
function projectQueue(
  call: (path: string, body?: object) => Promise<Response>,
) {
  const send = (body: object) => call(jobsPath, body);
  const list = () => memoryResult<QueuePage>(call(jobsPath));
  const add = async (input: object) => {
    const { id } = await memoryResult<{ id: number }>(
      send({ op: "enqueue", input }),
    );
    return { id, revision: 1 };
  };
  async function prepare(
    ref: { id: number; revision: number },
    criterion = "",
  ) {
    const shown = await memoryResult<BriefPreview | TestPreview>(
      send({ ...ref, op: "preview", criterion }),
    );
    return {
      shown,
      confirm: { ...ref, op: "confirm", criterion, ticket: shown.ticket },
    };
  }
  return { send, list, add, prepare };
}
test("Worker queue · enqueue is idempotent and a fresh confirmed preview runs exactly once", async (t) => {
  let calls = 0;
  const p = await briefFixture(t, {
    respond: async () => {
      calls++;
    },
  });
  const q = projectQueue(p.call);
  const input = { op: "previewBrief", ...p.input() };
  const initial = await memoryResult<BriefPreview>(p.send(input));
  const [ref, again] = await Promise.all([q.add(input), q.add(input)]);
  assert.deepEqual(ref, again);
  assert.equal(
    (
      await q.send({
        op: "enqueue",
        input: { ...input, criterion: "Another request" },
      })
    ).status,
    409,
  );
  assert.equal(
    (await p.send({ ...input, op: "confirmBrief", ticket: initial.ticket }))
      .status,
    409,
  );
  const { jobs } = await q.list();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].state, "Queued");
  assert.equal(jobs[0].canPreview, true);
  assert.equal((await q.send({ ...ref, op: "preview" })).status, 400);
  assert.equal((await p.read()).ai.used, 0);
  const { shown, confirm } = await q.prepare(ref, "Research commas");
  assert.ok("content" in shown && shown.content.includes("Research commas"));
  assert.equal(calls, 0);
  assert.equal(
    (await q.send({ ...confirm, criterion: "changed" })).status,
    409,
  );
  const receipt = await memoryResult(q.send(confirm));
  assert.deepEqual(await memoryResult(q.send(confirm)), receipt);
  assert.equal(calls, 1);
  assert.equal((await p.read()).ai.used, 1);
  const [job] = (await q.list()).jobs;
  assert.deepEqual(
    job.events.map((e) => e.state),
    ["Queued", "Running", "Completed"],
  );
  assert.equal(job.attemptId, (await p.history()).attempts[0].id);
  assert.equal((await p.history()).history[0].decision, null);
});
test("Worker queue · queued VM work is free, cancellable and references the exact file", async (t) => {
  let releases = 0;
  const p = await fixtureProject(
    t,
    testMachine(async (_, release) => {
      await release();
      releases++;
      return { outputs: ["", "secret guest text", "", ""] };
    }),
  );
  const q = projectQueue(p.call);
  const ref = await q.add(p.testInput());
  const { shown, confirm } = await q.prepare(ref);
  assert.ok("body" in shown && shown.body === codeFile.body);
  assert.equal(releases, 0);
  await memoryResult(q.send({ ...ref, op: "cancel" }));
  assert.equal((await q.send(confirm)).status, 409);
  assert.equal(releases, 0);
  const second = await q.add(p.testInput());
  await memoryResult(q.send((await q.prepare(second)).confirm));
  const page = await q.list();
  assert.deepEqual(
    page.jobs.map((j) => [j.state, j.outcome]),
    [
      ["Completed", "Failed"],
      ["Cancelled", ""],
    ],
  );
  assert.equal(releases, 1);
  assert.equal(page.jobs[0].attemptId, (await p.latest()).tests![0].id);
  assert.doesNotMatch(
    JSON.stringify(page),
    /secret guest text|__relayFixtureRan|ticket|requestId/,
  );
});
test("Worker queue · active cancellation drains the single slot and late VM output stays cancelled", async (t) => {
  const held = holdFixture();
  const p = await fixtureProject(t, held.runner);
  const q = projectQueue(p.call);
  const ref = await q.add(p.testInput());
  const sending = q.send((await q.prepare(ref)).confirm);
  await held.started;
  try {
    const page = await q.list();
    assert.equal(page.busy, true);
    assert.equal(page.jobs[0].state, "Running");
    assert.equal((await q.send({ ...ref, op: "cancel" })).status, 409);
    await memoryResult(q.send({ ...ref, op: "cancel", revision: 2 }));
    const stopping = await q.list();
    assert.equal(stopping.jobs[0].state, "Stopping");
    assert.equal(stopping.busy, true);
  } finally {
    held.finish();
  }
  await memoryResult(sending);
  assert.deepEqual(
    (await q.list()).jobs[0].events.map((e) => e.state),
    ["Queued", "Running", "Stopping", "Cancelled"],
  );
  assert.equal((await p.latest()).tests![0].cases, undefined);
});
test("Worker queue · stale grants and newer VM reports block queued work before disclosure", async (t) => {
  const p = await reviewProject(t);
  const q = projectQueue(p.call);
  const review = await q.add({ ...p.input(), op: "previewReview" });
  const fix = await q.add({
    ...p.draftInput({ correction: { ...p.target, testId: p.report!.id } }),
    op: "previewDraft",
  });
  const { confirm } = await q.prepare(review, "Check header");
  await p.revoke();
  assert.equal((await q.send(confirm)).status, 409);
  assert.equal(
    (await q.list()).jobs.find((j) => j.id === review.id)?.state,
    "Queued",
  );
  assert.equal(p.prompts.length, 1);
  await p.runTest();
  assert.equal(
    (await q.send({ ...fix, op: "preview", criterion: "Preserve commas" }))
      .status,
    409,
  );
  assert.equal(p.prompts.length, 1);
});
test("Worker queue · restart preserves waiting references and drops old tickets", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-jobs-")),
    file = join(dir, "db");
  const p = await draftFixture(t, {}, file);
  const q = projectQueue(p.call);
  const original = {
    op: "previewDraft",
    ...p.draftInput({ criterion: "DO_NOT_STORE_THIS", notes: [p.shared] }),
  };
  const first = await q.add(original);
  const { confirm } = await q.prepare(first, "A fresh request");
  p.a.stop();
  const db = new Database(file);
  const rows = JSON.stringify(db.prepare("SELECT * FROM worker_jobs").all());
  assert.ok(
    !rows.includes("DO_NOT_STORE_THIS") &&
      !rows.includes(confirm.ticket) &&
      !rows.includes("A fresh request"),
  );
  const a = await start(
    file,
    false,
    {},
    recallModel({ response: () => codeFile }),
  );
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  const now = projectQueue(a.request);
  const { jobs } = await now.list();
  assert.deepEqual(
    jobs.map((j) => j.state),
    ["Queued"],
  );
  assert.equal((await now.send(confirm)).status, 409);
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_briefs").pluck().get(),
    0,
  );
  await memoryResult(
    now.send((await now.prepare(first, "A fresh request")).confirm),
  );
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_briefs").pluck().get(),
    1,
  );
  db.pragma("foreign_keys=ON");
  db.exec("DELETE FROM activity;DELETE FROM tasks WHERE id>=2");
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_job_events").pluck().get(),
    0,
  );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

test("Worker queue · a busy confirmation consumes the ticket without reserving an attempt", async (t) => {
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (started = r)),
    gate = new Promise<void>((r) => (release = r));
  const p = await briefFixture(t, {
    warm: async () => {
      started();
      await gate;
    },
  });
  const q = projectQueue(p.call);
  const ref = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  const { confirm } = await q.prepare(ref);
  const warming = p.agents({ op: "warmup", settingsRevision: 1 });
  try {
    await entered;
    assert.equal((await q.send(confirm)).status, 429);
  } finally {
    release();
  }
  await memoryResult(warming);
  assert.equal((await q.send(confirm)).status, 409);
  assert.equal((await q.list()).jobs[0].state, "Queued");
  assert.equal((await p.read()).ai.used, 0);
  await memoryResult(q.send((await q.prepare(ref)).confirm));
  assert.equal((await p.read()).ai.used, 1);
});

test("Worker queue · a snapshot taken during generation stays locked across restarts until acknowledged", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-job-crash-"));
  const file = join(dir, "db"),
    snapshot = join(dir, "snapshot");
  let calls = 0;
  const p = await briefFixture(
    t,
    {
      respond: async () => {
        calls++;
        const live = new Database(file, { readonly: true });
        try {
          await live.backup(snapshot);
        } finally {
          live.close();
        }
      },
    },
    undefined,
    file,
  );
  const q = projectQueue(p.call);
  const ref = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  const { confirm } = await q.prepare(ref);
  await memoryResult(q.send(confirm));
  p.a.stop();
  const provider = recallModel({
    respond: async () => {
      calls++;
    },
  });
  const original = process.env.RELAY_MODEL_RECOVERED_AT;
  const warm = { op: "warmup", settingsRevision: 1 };
  try {
    process.env.RELAY_MODEL_RECOVERED_AT = "1";
    const a = await start(snapshot, false, {}, provider);
    try {
      const now = projectQueue(a.request);
      const page = await now.list();
      const [job] = page.jobs;
      assert.deepEqual(
        job.events.map((e) => e.state),
        ["Queued", "Running", "Interrupted"],
      );
      const data = await memoryResult<WorkerActivity>(
        a.request(workerPath + "?taskId=2"),
      );
      assert.equal(job.attemptId, data.attempts[0].id);
      assert.equal(data.attempts[0].status, "Failed");
      assert.equal((await now.send(confirm)).status, 409);
      assert.equal(page.busy, true);
      assert.match(page.recovery!, /model call/);
      assert.equal((await a.request("projects/1/agents", warm)).status, 409);
      assert.equal(calls, 1);
    } finally {
      a.stop();
    }
    // Inspect subsequent slot initialization without creating extra sign-in sessions.
    const db = new Database(snapshot);
    try {
      process.env.RELAY_MODEL_RECOVERED_AT = String(Date.now() + 3600000);
      assert.throws(() => workerSlot(db).checkIdle(), /model call/);
      process.env.RELAY_MODEL_RECOVERED_AT = String(Date.now());
      workerSlot(db).checkIdle();
    } finally {
      db.close();
    }
  } finally {
    if (original === undefined) delete process.env.RELAY_MODEL_RECOVERED_AT;
    else process.env.RELAY_MODEL_RECOVERED_AT = original;
    rmSync(dir, { recursive: true });
  }
});

test("Worker queue · unverified guest cleanup also blocks new model calls", async (t) => {
  const p = await fixtureProject(
    t,
    testMachine(async () => ({ error: "Cleanup unconfirmed" })),
  );
  const q = projectQueue(p.call);
  const ref = await q.add(p.testInput());
  await memoryResult(q.send((await q.prepare(ref)).confirm));
  const page = await q.list();
  assert.equal(page.jobs[0].state, "Failed");
  assert.equal(page.busy, true);
  assert.match(page.recovery!, /VM cleanup/);
  assert.equal(
    (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
    409,
  );
});

test("Worker queue · an Ollama timeout blocks a second confirmation until the operator verifies shutdown", async (t) => {
  const abort = new AbortController();
  let calls = 0;
  const p = await briefFixture(t, {
    respond: async (_, signal) => {
      calls++;
      assert.equal(signal, abort.signal);
      abort.abort();
      throw Error("connection terminated");
    },
  });
  const q = projectQueue(p.call);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  const { confirm } = await q.prepare(ref);
  const timeout = t.mock.method(AbortSignal, "timeout", (ms: number) =>
    ms === 180000 ? abort.signal : new AbortController().signal,
  );
  try {
    assert.equal((await q.send(confirm)).status, 502);
  } finally {
    timeout.mock.restore();
  }
  const page = await q.list();
  assert.equal(page.jobs[0].state, "Failed");
  assert.match(page.jobs[0].outcome, /timed out/);
  const status = await diagnosis(p.call, ref.id);
  assert.equal(status.job.diagnostic, "model_timeout");
  assert.deepEqual(status.recoveryResources, ["model"]);
  assert.equal(page.jobs[0].canRetry, false);
  assert.match(page.recovery!, /model call/);
  assert.equal(page.busy, true);
  assert.equal((await p.history()).attempts[0].canRetry, false);
  const linked = {
    ...p.input({ criterion: "", retryOf: page.jobs[0].attemptId! }),
    op: "previewBrief",
  };
  assert.equal((await q.send({ op: "enqueue", input: linked })).status, 409);
  assert.equal((await p.send(linked)).status, 409);
  assert.equal((await q.list()).jobs.length, 1);
  const independent = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  assert.equal(
    (await q.send((await q.prepare(independent)).confirm)).status,
    409,
  );
  assert.equal((await q.list()).jobs[0].state, "Queued");
  assert.equal((await p.read()).ai.used, 1);
  assert.equal(calls, 1);
});

test("Worker queue · a reset during generation holds the slot but a refused connection does not", async (t) => {
  for (const code of ["ECONNREFUSED", "UND_ERR_SOCKET"]) {
    let calls = 0;
    const p = await briefFixture(t, {
      respond: async (_, signal) => {
        assert.equal(signal?.aborted, false);
        calls++;
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("transport"), { code }),
        });
      },
    });
    const q = projectQueue(p.call);
    const ref = await q.add({
      ...p.input({ criterion: "" }),
      op: "previewBrief",
    });
    assert.equal((await q.send((await q.prepare(ref)).confirm)).status, 502);
    const page = await q.list();
    const uncertain = code === "UND_ERR_SOCKET";
    assert.equal(page.jobs[0].state, "Failed");
    assert.equal(page.busy, uncertain);
    assert.equal(!!page.recovery, uncertain);
    assert.equal(
      (await diagnosis(p.call, ref.id)).job.diagnostic,
      uncertain ? "model_connection_lost" : "model_unavailable",
    );
    const input = {
      ...p.input({ criterion: "", retryOf: page.jobs[0].attemptId! }),
      op: "previewBrief",
    };
    assert.equal((await p.history()).attempts[0].canRetry, !uncertain);
    if (uncertain) {
      assert.equal((await q.send({ op: "enqueue", input })).status, 409);
      assert.equal((await q.list()).jobs.length, 1);
    } else {
      const retry = await q.add(input);
      assert.equal(
        (await q.send((await q.prepare(retry)).confirm)).status,
        502,
      );
    }
    assert.equal(calls, uncertain ? 1 : 2);
    assert.equal((await p.read()).ai.used, calls);
  }
});

const utcReminder = (at: number) => ({
  local: new Date(at).toISOString().slice(0, 16),
  repeat: "once" as const,
  zone: "UTC",
});
test("Worker scheduling · calendar gaps, repeated times, weekly wall time and missed reminders", () => {
  const zone = "America/New_York";
  const spring = { local: "2027-03-14T02:30", zone, repeat: "daily" as const };
  const gap = Date.parse("2027-03-14T07:00Z");
  assert.equal(firstReminder(spring, 0), gap);
  assert.deepEqual(advanceReminder(spring, gap), {
    lastDue: gap,
    nextDue: Date.parse("2027-03-15T06:30Z"),
  });
  const fall = { local: "2027-11-07T01:30", zone, repeat: "weekly" as const };
  const first = Date.parse("2027-11-07T05:30Z");
  assert.equal(firstReminder(fall, 0), first);
  for (const now of [first, first + 45 * 60000, first + 60 * 60000])
    assert.deepEqual(advanceReminder(fall, now), {
      lastDue: first,
      nextDue: Date.parse("2027-11-14T06:30Z"),
    });
  assert.deepEqual(advanceReminder(spring, Date.parse("2027-03-25T23:00Z")), {
    lastDue: Date.parse("2027-03-25T06:30Z"),
    nextDue: Date.parse("2027-03-26T06:30Z"),
  });
  assert.throws(
    () => firstReminder({ ...spring, zone: "Unknown/Zone" }, 0),
    /time zone/,
  );
  assert.throws(
    () => firstReminder({ ...spring, local: "2027-02-30T12:30" }, 0),
    /calendar/,
  );
  assert.throws(() => firstReminder(spring, gap), /future/);
});

test("Worker scheduling · due reminders coalesce without execution and invalidate old approvals", async (t) => {
  let calls = 0;
  const p = await briefFixture(t, {
    respond: async () => {
      calls++;
    },
  });
  const q = projectQueue(p.call);
  const ref = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  const old = await q.prepare(ref);
  let now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const reminder = { ...utcReminder(now + 120000), repeat: "daily" };
  const schedule = { ...ref, op: "schedule", reminder };
  await memoryResult(q.send(schedule));
  assert.equal((await q.send(schedule)).status, 409);
  assert.equal((await q.send(old.confirm)).status, 409);
  assert.equal(
    (await q.send({ ...ref, revision: 2, op: "preview" })).status,
    409,
  );
  assert.equal((await q.list()).jobs[0].canPreview, false);
  now += 2 * 86400000 + 180000;
  p.a.tickAgents();
  p.a.tickAgents();
  const due = await memoryResult<QueuePage>(p.call(jobsPath + "?due=1"));
  assert.equal(due.due, 1);
  const [job] = due.jobs;
  assert.equal(job.canPreview, true);
  assert.equal(
    job.reminder?.lastDue,
    Date.parse(reminder.local + "Z") + 2 * 86400000,
  );
  assert.deepEqual(
    job.events.map((e) => e.state),
    ["Queued", "Scheduled", "Reminder due"],
  );
  assert.equal(calls, 0);
  assert.equal((await p.read()).ai.used, 0);
  const { confirm } = await q.prepare({ id: job.id, revision: job.revision });
  await memoryResult(q.send(confirm));
  await memoryResult(q.send(confirm));
  assert.equal(calls, 1);
  assert.equal((await q.list()).due, 0);
  clock.mock.restore();
});

test("Worker scheduling · pause, project suspension and resuming require new confirmation", async (t) => {
  const p = await briefFixture(t);
  const q = projectQueue(p.call);
  const ref = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  const { confirm } = await q.prepare(ref);
  const send = (op: string, revision: number) =>
    q.send({ ...ref, op, revision });
  await memoryResult(send("pause", 1));
  assert.equal((await send("preview", 2)).status, 409);
  assert.equal((await q.send(confirm)).status, 409);
  await memoryResult(send("resume", 2));
  assert.equal((await q.send(confirm)).status, 409);
  await memoryResult(
    q.send({
      ...ref,
      revision: 3,
      op: "schedule",
      reminder: utcReminder(Date.now() + 120000),
    }),
  );
  await memoryResult(q.send({ op: "reminders", enabled: false, revision: 0 }));
  assert.equal(
    (await q.send({ op: "reminders", enabled: true, revision: 0 })).status,
    409,
  );
  const time = Date.now() + 180000;
  const clock = t.mock.method(Date, "now", () => time);
  p.a.tickAgents();
  const off = await q.list();
  assert.equal(off.due, 0);
  assert.equal(off.settings.enabled, false);
  assert.match(off.jobs[0].blocked, /suspended/);
  assert.equal((await send("preview", 5)).status, 409);
  await memoryResult(q.send({ op: "reminders", enabled: true, revision: 1 }));
  const on = await q.list();
  assert.equal(on.due, 1);
  assert.equal(on.jobs[0].reminder?.nextDue, null);
  const fresh = await q.prepare({ id: ref.id, revision: on.jobs[0].revision });
  await memoryResult(
    q.send({
      ...ref,
      op: "schedule",
      revision: on.jobs[0].revision,
      reminder: null,
    }),
  );
  assert.equal((await q.send(fresh.confirm)).status, 409);
  assert.equal((await p.read()).ai.used, 0);
  clock.mock.restore();
});

test("Worker scheduling · a dependent brief wakes on completion, reblocks on reopen and needs a fresh preview", async (t) => {
  const p = await briefFixture(t);
  const q = projectQueue(p.call);
  const input = {
    op: "previewBrief",
    ...p.input({ taskId: 3, criterion: "" }),
  };
  assert.equal((await p.send(input)).status, 409);
  const ref = await q.add(input);
  assert.match((await q.list()).jobs[0].blocked, /prerequisites/);
  assert.equal((await q.send({ ...ref, op: "preview" })).status, 409);
  const set = (stage: string, revision: number) =>
    memoryResult(p.call("tasks/2", { revision, stage }, "PATCH"));
  await set("Done", 1);
  assert.equal((await q.list()).jobs[0].canPreview, true);
  const { confirm } = await q.prepare(ref);
  await set("To Do", 2);
  assert.equal((await q.send(confirm)).status, 409);
  await set("Done", 3);
  assert.equal((await q.send(confirm)).status, 409);
  assert.equal((await p.read()).ai.used, 0);
  await memoryResult(q.send((await q.prepare(ref)).confirm));
  assert.equal((await q.list()).jobs[0].state, "Completed");
});

test("Worker scheduling · linked model retries preserve the attempt limit and use one new receipt", async (t) => {
  let calls = 0;
  const p = await briefFixture(t, {
    response: () => {
      calls++;
      return { bad: true };
    },
  });
  const q = projectQueue(p.call);
  let ref = await q.add({ op: "previewBrief", ...p.input({ criterion: "" }) });
  assert.equal((await q.list()).jobs[0].needsText, false);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { shown, confirm } = await q.prepare(
      ref,
      "Preview-only private instructions",
    );
    assert.ok("attempt" in shown && shown.attempt === attempt);
    assert.equal((await q.send(confirm)).status, 502);
    const [job] = (await q.list()).jobs;
    assert.equal(job.state, "Failed");
    const retry = {
      op: "retry",
      id: job.id,
      revision: job.revision,
      requestId: randomUUID(),
    };
    assert.equal(job.canRetry, attempt < 3);
    if (attempt === 3) {
      assert.equal((await q.send(retry)).status, 409);
      break;
    }
    const next = await memoryResult<{ id: number }>(q.send(retry));
    assert.deepEqual(await memoryResult(q.send(retry)), next);
    assert.equal(
      (await q.send({ ...retry, requestId: randomUUID() })).status,
      409,
    );
    const [newJob, prior] = (await q.list()).jobs;
    assert.equal(newJob.retryOf, job.id);
    assert.equal(prior.retryId, newJob.id);
    assert.equal(newJob.needsText, true);
    assert.doesNotMatch(
      JSON.stringify([newJob, prior]),
      /Preview-only private instructions/,
    );
    assert.equal(
      (
        await q.send({
          op: "preview",
          id: newJob.id,
          revision: newJob.revision,
        })
      ).status,
      400,
    );
    assert.equal(newJob.state, "Queued");
    ref = { id: newJob.id, revision: newJob.revision };
    assert.equal(calls, attempt);
  }
  assert.equal(calls, 3);
  assert.equal((await p.read()).ai.used, 3);
});
test("Worker scheduling · delayed VM test stays offline while paused and can retry a failing verdict", async (t) => {
  let calls = 0;
  const p = await fixtureProject(
    t,
    testMachine(async (_, release) => {
      await release();
      calls++;
      return { outputs: calls === 1 ? ["", "", "", ""] : correctCsv };
    }),
  );
  const q = projectQueue(p.call);
  const ref = await q.add(p.testInput());
  const future = Date.now() + 180000;
  await memoryResult(
    q.send({ ...ref, op: "schedule", reminder: utcReminder(future) }),
  );
  await memoryResult(q.send({ ...ref, op: "pause", revision: 2 }));
  const clock = t.mock.method(Date, "now", () => future);
  p.a.tickAgents();
  assert.equal((await q.list()).due, 0);
  assert.equal(calls, 0);
  await memoryResult(q.send({ ...ref, op: "resume", revision: 3 }));
  const due = await q.list();
  assert.equal(due.due, 1);
  const launch = await q.prepare({ ...ref, revision: due.jobs[0].revision });
  assert.equal(calls, 0);
  await memoryResult(q.send(launch.confirm));
  const [job] = (await q.list()).jobs;
  assert.equal(job.outcome, "Failed");
  const retry = await memoryResult<{ id: number }>(
    q.send({
      ...ref,
      op: "retry",
      revision: job.revision,
      requestId: randomUUID(),
    }),
  );
  assert.equal(calls, 1);
  assert.equal((await q.list()).jobs[0].reminder, undefined);
  await memoryResult(
    q.send((await q.prepare({ ...retry, revision: 1 })).confirm),
  );
  assert.equal((await q.list()).jobs[0].outcome, "Passed");
  assert.equal(calls, 2);
  clock.mock.restore();
});

test("Worker scheduling · restart preserves paused reminders, UTC quota rollover and ticket expiry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-schedule-")),
    file = join(dir, "db");
  const p = await briefFixture(t, {}, undefined, file);
  const q = projectQueue(p.call);
  const ref = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  const startTime = Date.now();
  await memoryResult(
    q.send({
      ...ref,
      op: "schedule",
      reminder: utcReminder(startTime + 120000),
    }),
  );
  await memoryResult(q.send({ ...ref, op: "pause", revision: 2 }));
  p.a.stop();
  const db = new Database(file);
  db.prepare(
    "UPDATE agent_ai SET day=date(?,'unixepoch'),used=dailyLimit WHERE projectId=1",
  ).run(Math.floor(startTime / 1000));
  const a = await start(
    file,
    false,
    {},
    recallModel({ response: () => briefExample }),
  );
  t.after(() => {
    a.stop();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const now = projectQueue(a.request);
  let current = startTime + 180000;
  const clock = t.mock.method(Date, "now", () => current);
  const page = await now.list();
  assert.equal(page.jobs[0].paused, true);
  assert.equal(page.due, 0);
  await memoryResult(now.send({ ...ref, revision: 3, op: "resume" }));
  const [job] = (await now.list()).jobs;
  const currentRef = { id: job.id, revision: job.revision };
  // Set the exhausted allowance to the fake clock's UTC day even near midnight.
  db.prepare("UPDATE agent_ai SET day=date(?,'unixepoch')").run(
    Math.floor(current / 1000),
  );
  assert.equal((await now.send({ ...currentRef, op: "preview" })).status, 429);
  current += 86400000;
  const preview = await now.prepare(currentRef);
  current += 120001;
  assert.equal((await now.send(preview.confirm)).status, 409);
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_briefs").pluck().get(),
    0,
  );
  await memoryResult(now.send((await now.prepare(currentRef)).confirm));
  assert.equal(db.prepare("SELECT used FROM agent_ai").pluck().get(), 1);
  assert.equal((await now.list()).jobs[0].state, "Completed");
  db.exec("DELETE FROM activity;DELETE FROM tasks WHERE id>=2");
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_schedules").pluck().get(),
    0,
  );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  clock.mock.restore();
});

test("Worker scheduling · manual reviews and corrections consume the same draft retry allowance", async (t) => {
  const reviewer = await reviewProject(t);
  reviewer.respond({ bad: true });
  const developer = await correctionProject(t, {
    control: { response: () => codeFile },
  });
  const offered: boolean[] = [];
  for (const [p, input, manual] of [
    [
      reviewer,
      { ...reviewer.input(), op: "previewReview" },
      () => reviewer.ticket(),
    ],
    [
      developer,
      {
        ...developer.draftInput({ correction: developer.correction }),
        op: "previewDraft",
      },
      () => developer.fix(),
    ],
  ] as const) {
    const q = projectQueue(p.call);
    const ref = await q.add(input);
    assert.equal(
      (await q.send((await q.prepare(ref, "Check header")).confirm)).status,
      502,
    );
    assert.equal((await q.list()).jobs[0].canRetry, true);
    assert.equal(
      (await diagnosis(p.call, ref.id)).job.diagnostic,
      p === developer ? "model_repeated_correction" : "model_invalid_response",
    );
    for (let i = 2; i <= 3; i++) {
      const next = await manual();
      assert.equal(next.shown.attempt, i);
      assert.equal((await p.send(next.confirm)).status, 502);
    }
    const [job] = (await q.list()).jobs;
    offered.push(job.canRetry);
    assert.equal(
      (
        await q.send({
          op: "retry",
          id: job.id,
          revision: job.revision,
          requestId: randomUUID(),
        })
      ).status,
      409,
    );
  }
  if (offered.some(Boolean))
    assert.fail(
      "Queue offered a retry after the shared draft allowance was exhausted",
    );
});
async function independentStep(p: Awaited<ReturnType<typeof draftFixture>>) {
  const response = await p.create("Independent export");
  assert.equal(response.status, 201);
  const parent = await response.json();
  const plan = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, taskId: parent.id, version: 2 }),
  );
  const decision = await memoryResult<{ created: number[] }>(
    p.agents({ op: "decide", runId: plan.id, approve: true }),
  );
  return decision.created[0];
}
const overlap = (enabled = true, revision = 0) => ({
  op: "parallel",
  enabled,
  revision,
});

test("Worker parallel · opt-in, stale previews and a queued model completing while the guest is held", async (t) => {
  const held = holdFixture(),
    p = await fixtureProject(t, held.runner);
  const q = projectQueue(p.call);
  const taskId = await independentStep(p);
  const model = await q.add({
    ...p.draftInput({ taskId }),
    op: "previewDraft",
  });
  const old = await q.prepare(model, "Check headers");
  assert.equal((await q.list()).capacity.enabled, false);
  await memoryResult(q.send(overlap()));
  assert.equal((await q.send(overlap())).status, 409);
  assert.equal((await q.send(old.confirm)).status, 409);
  const vm = await q.add(p.testInput());
  const launch = (await q.prepare(vm)).confirm;
  const waiting = q.send(launch);
  try {
    await Promise.race([
      held.started,
      waiting.then(() => {
        throw Error("VM never started");
      }),
    ]);
    const page = await q.list();
    assert.equal(page.capacity.vm, true);
    assert.equal(page.capacity.exclusive, false);
    assert.equal(page.capacity.model, false);
    const project = await p.call("projects", {
      name: "Other workspace project",
    });
    assert.equal(project.status, 201);
    const other = "projects/" + (await project.json()).id + "/agents";
    await memoryResult(p.call(other, aiSettings));
    await memoryResult(p.call(other + "/work/jobs", overlap()));
    // Task 2 belongs to the first project. The other project must validate
    // ownership before looking up resource availability or charging a call.
    const invalid = await p.call(other, {
      ...p.run,
      op: "generate",
      settingsRevision: 1,
      taskId: 2,
    });
    assert.equal(invalid.status, 409);
    assert.equal((await memoryResult<AgentPanel>(p.call(other))).ai.used, 0);
    const draft = page.jobs.find((j) => j.id === model.id)!;
    assert.equal(draft.waitReason, "");
    const ticket = await q.prepare(
      { id: draft.id, revision: draft.revision },
      "Check headers",
    );
    await memoryResult(q.send(ticket.confirm));
    assert.equal(
      (await q.list()).jobs.find((j) => j.id === model.id)?.state,
      "Completed",
    );
    assert.equal((await q.list()).capacity.vm, true);
    await memoryResult(q.send(overlap(false, 1)));
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
    assert.equal((await p.read()).ai.used, 2);
  } finally {
    held.finish();
  }
  await memoryResult(waiting);
  const page = await q.list();
  assert.equal(page.busy, false);
  assert.equal(page.capacity.enabled, false);
  assert.equal(page.jobs.find((j) => j.id === vm.id)?.outcome, "Passed");
});

test("Worker parallel · direct and queued paths share capacity, serial by default, with no charge on contention", async (t) => {
  const held = holdFixture(),
    p = await fixtureProject(t, held.runner);
  const q = projectQueue(p.call);
  const taskId = await independentStep(p);
  const draft = await q.add({
    ...p.draftInput({ taskId }),
    op: "previewDraft",
  });
  const { launch } = await p.ticket();
  const running = p.send(launch);
  try {
    await Promise.race([
      held.started,
      running.then(() => {
        throw Error("VM never started");
      }),
    ]);
    assert.match((await q.list()).jobs[0].waitReason, /shared/);
    const ticket = await q.prepare(draft, "Check header");
    assert.equal((await q.send(ticket.confirm)).status, 429);
    assert.equal((await p.read()).ai.used, 1);
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
    await memoryResult(q.send(overlap()));
    assert.equal((await q.list()).capacity.exclusive, true);
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
  } finally {
    held.finish();
  }
  await memoryResult(running);
  assert.equal((await q.list()).busy, false);
});

function slotFixture(t: TestContext) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY);INSERT INTO projects VALUES(1),(2),(3);
 CREATE TABLE fixture_lock(id INTEGER PRIMARY KEY,reason TEXT,since INTEGER);`);
  const tasks = [1, 2, 3, 4, 5].map(
    (id) =>
      ({
        id,
        parentId: id === 5 ? 1 : null,
        dependencies: id === 2 ? [1] : id === 3 ? [2] : [],
      }) as Task,
  );
  const slot = workerSlot(db, () => tasks);
  return { db, slot, tasks };
}

test("Worker parallel · task ancestry, transitive dependencies, project consent and both resource ceilings", (t) => {
  const { slot, tasks } = slotFixture(t);
  slot.setPolicy(1, 0, true);
  const vm = slot.claim("vm", 1, 1);
  // Listing uses the page's task map. A new dependency must still block the actual claim.
  const snapshot = new Map(
    tasks.map((task) => [task.id, { ...task, dependencies: [] }]),
  );
  const page = slot.availability(1, snapshot);
  assert.equal(page.wait("model", 2), "");
  assert.equal(page.wait("model", 3), "");
  assert.match(page.wait("vm", 4), /VM slot/);
  assert.throws(() => slot.claim("vm", 1, 4), /VM slot/);
  for (const id of [1, 2, 3, 5])
    assert.throws(() => slot.claim("model", 1, id), /related/);
  assert.throws(() => slot.claim("model", 2, 6), /shared/);
  slot.setPolicy(2, 0, true);
  const model = slot.claim("model", 2, 6);
  assert.throws(() => slot.claim("model", 1, 4), /model slot/);
  vm.release();
  model.verify();
  assert.throws(() => slot.claim("vm", 2, 6), /related/);
  model.release();
  const first = slot.claim("model", 1, 4);
  const second = slot.claim("vm", 1, 3);
  first.verify();
  second.verify();
  first.release();
  second.release();
});

test("Worker parallel · renewals, token fencing and stale releases cannot displace a newer reservation", (t) => {
  const { slot, db } = slotFixture(t);
  const old = slot.claim("model", 1, 1, 12);
  const now = Date.now();
  let time = now + 60000;
  const clock = t.mock.method(Date, "now", () => time);
  slot.heartbeat();
  assert.equal(
    db.prepare("SELECT heartbeat FROM worker_slot").pluck().get(),
    time,
  );
  old.release();
  const newer = slot.claim("model", 1, 1, 13);
  assert.throws(() => old.verify(), /lease/);
  old.release();
  newer.verify();
  time += 301000;
  slot.heartbeat();
  assert.throws(() => newer.verify(), /lease/);
  newer.release();
  assert.throws(() => slot.claim("vm", 1, 4), /model call/);
  clock.mock.restore();
});

test("Worker parallel · confirmations rotate by project, honor the oldest eligible job and never wait on work", async (t) => {
  const { slot } = slotFixture(t);
  const compete = async () => {
    const order: number[] = [];
    const claims: ReturnType<typeof slot.claim>[] = [];
    const contender = (project: number, id: number) =>
      slot.submit("model", project, id, async () => {
        order.push(id);
        if (id === 1) throw Error("Stale approval");
        claims.push(slot.claim("model", project, undefined, id));
        return project;
      });
    const result = await Promise.allSettled([
      contender(1, 6),
      contender(2, 7),
      contender(1, 3),
      contender(1, 1),
    ]);
    assert.equal(claims.length, 1);
    claims[0].release();
    const winner = result.find((r) => r.status === "fulfilled");
    assert.ok(winner && winner.status === "fulfilled");
    return { order, project: winner.value };
  };
  assert.deepEqual(await compete(), { order: [1, 3, 6, 7], project: 1 });
  assert.equal((await compete()).project, 2);
  assert.equal((await compete()).project, 1);
});

test("Worker parallel · cancelling one resource holds its lease while the other drains independently", async (t) => {
  const held = holdFixture();
  const dir = mkdtempSync(join(tmpdir(), "relay-overlap-")),
    file = join(dir, "jobs"),
    copy = join(dir, "interrupted");
  let release!: () => void,
    started!: () => void,
    calls = 0;
  const pending = new Promise<void>((r) => (release = r)),
    entered = new Promise<void>((r) => (started = r));
  const p = await draftFixture(
    t,
    {
      respond: async () => {
        if (++calls === 2) {
          started();
          await pending;
        }
      },
    },
    file,
    undefined,
    held.runner,
  );
  t.after(() => rmSync(dir, { recursive: true }));
  await memoryResult(p.send((await p.previewDraft()).confirm));
  const draft = (await p.history()).history[0];
  const q = projectQueue(p.call);
  await memoryResult(q.send(overlap()));
  const taskId = await independentStep(p);
  const model = await q.add({
    op: "previewDraft",
    ...p.draftInput({ taskId }),
  });
  const vm = await q.add({
    op: "previewTest",
    taskId: 2,
    id: draft.id,
    revision: 1,
    fixture: "csv-v1",
    harness,
    requestId: randomUUID(),
  });
  const generating = q.send((await q.prepare(model, "Keep header")).confirm);
  try {
    await Promise.race([
      entered,
      generating.then(() => {
        throw Error("Generation never started");
      }),
    ]);
    const running = q.send((await q.prepare(vm)).confirm);
    await Promise.race([
      held.started,
      running.then(() => {
        throw Error("Guest never started");
      }),
    ]);
    const both = await q.list();
    assert.ok(both.capacity.vm && both.capacity.model);
    // Reopen a consistent snapshot with both external operations in flight.
    const live = new Database(file, { readonly: true });
    try {
      await live.backup(copy);
    } finally {
      live.close();
    }
    const restarted = await start(copy, false, {}, recallModel());
    try {
      const recovered = await projectQueue(restarted.request).list();
      assert.deepEqual(
        recovered.jobs.map((j) => j.state),
        ["Interrupted", "Interrupted"],
      );
      assert.equal(recovered.capacity.enabled, true);
      for (const job of recovered.jobs) {
        const snapshot = await diagnosis(restarted.request, job.id);
        assert.equal(snapshot.job.diagnostic, "interrupted");
        assert.equal(snapshot.lastKnown?.state, "Running");
        assert.deepEqual(snapshot.recoveryResources.sort(), ["model", "vm"]);
        assert.equal(job.canRetry, false);
      }
      assert.match(recovered.recovery!, /model call/);
      const history = await memoryResult<WorkerActivity>(
        restarted.request(workerPath + "?taskId=2"),
      );
      assert.match(history.testing.reason!, /cleanup/);
      assert.equal(
        (
          await restarted.request("projects/1/agents", {
            op: "warmup",
            settingsRevision: 1,
          })
        ).status,
        409,
      );
      assert.equal(calls, 2);
    } finally {
      restarted.stop();
    }
    await memoryResult(q.send({ ...model, op: "cancel", revision: 2 }));
    await memoryResult(q.send({ ...vm, op: "cancel", revision: 2 }));
    assert.equal(
      (await p.agents({ op: "warmup", settingsRevision: 1 })).status,
      429,
    );
    assert.equal((await q.list()).jobs[0].state, "Stopping");
    held.finish();
    await memoryResult(running);
    const one = await q.list();
    assert.equal(one.capacity.vm, false);
    assert.equal(one.capacity.model, true);
    const cancelled = await diagnosis(p.call, model.id);
    assert.equal(cancelled.draining, true);
    assert.equal(cancelled.job.diagnostic, "cancelled");
    assert.equal(one.jobs.find((j) => j.id === model.id)?.canRetry, false);
  } finally {
    held.finish();
    release();
  }
  await memoryResult(generating);
  assert.equal((await diagnosis(p.call, model.id)).draining, false);
  assert.deepEqual(
    (await q.list()).jobs.map((j) => j.state),
    ["Cancelled", "Cancelled"],
  );
  assert.equal((await q.list()).busy, false);
});

test("Worker parallel · upgrades preserve the previous single-slot recovery lock", (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY);CREATE TABLE fixture_lock(id INTEGER PRIMARY KEY,reason TEXT,since INTEGER);
 CREATE TABLE worker_slot(id INTEGER PRIMARY KEY CHECK(id=1),resource TEXT NOT NULL,since INTEGER NOT NULL);
 INSERT INTO worker_slot VALUES(1,'model',9999999999999)`);
  const slot = workerSlot(db);
  assert.throws(() => slot.checkIdle(), /model call/);
  assert.equal(
    db.prepare("SELECT resource FROM worker_slot").pluck().get(),
    "model",
  );
});

test("Worker parallel · a stale model response cannot publish evidence or clear a replacement lease", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-late-")),
    file = join(dir, "jobs");
  const p = await briefFixture(
    t,
    {
      respond: async () => {
        const other = new Database(file);
        try {
          assert.equal(
            other
              .prepare(
                "UPDATE worker_slot SET owner='other',token='replacement' WHERE resource='model'",
              )
              .run().changes,
            1,
          );
        } finally {
          other.close();
        }
      },
    },
    undefined,
    file,
  );
  const db = new Database(file, { readonly: true });
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const q = projectQueue(p.call);
  await memoryResult(q.send(overlap()));
  const job = await q.add({ ...p.input(), op: "previewBrief" });
  const { confirm } = await q.prepare(job, "Collect evidence");
  assert.equal((await q.send(confirm)).status, 409);
  assert.equal(
    db.prepare("SELECT token FROM worker_slot").pluck().get(),
    "replacement",
  );
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_checklists").pluck().get(),
    0,
  );
  assert.equal((await q.list()).jobs[0].state, "Running");
  assert.match((await q.list()).recovery!, /model call/);
});

type LiveTrace = {
  rows: import("../src/work").WorkerTrace[];
  jobs: import("../src/jobs").GraphJob[];
};
async function executionPlan(
  p: Awaited<ReturnType<typeof draftFixture>>,
  parallel = true,
) {
  const parent = await p.create("CSV delivery", {
    description: "- [ ] Serialize CSV rows\n- [ ] Research import rules",
  });
  assert.equal(parent.status, 201);
  const { id: runId } = await memoryResult<{ id: number }>(
    p.agents({ ...p.run, taskId: (await parent.json()).id, version: 2 }),
  );
  const {
    created: [setup, draft, research, dependent],
  } = await memoryResult<{ created: number[] }>(
    p.agents({ op: "decide", runId, approve: true }),
  );
  const finish = (id: number) =>
    memoryResult(
      p.call("tasks/" + id, { revision: 1, stage: "Done" }, "PATCH"),
    );
  await finish(setup);
  const q = projectQueue(p.call);
  if (parallel) await memoryResult(q.send(overlap()));
  const activity = (id: number) =>
    memoryResult<WorkerActivity>(p.call(workerPath + "?taskId=" + id));
  const tracePath = workerPath + "/trace?runId=" + runId + "&view=live";
  const graph = () => memoryResult<LiveTrace>(p.call(tracePath));
  const request = await p.previewDraft({
    taskId: draft,
    criterion:
      "Use a pure helper named encode inside serializeCsv. Use field.includes to check each delimiter and double embedded quotes with replaceAll. Use row.map(encode) for both headers and rows. Return one string.",
  });
  await memoryResult(p.send(request.confirm));
  const source = (await activity(draft)).history[0];
  const blocked = await q.add({
    op: "previewBrief",
    ...p.input({ taskId: dependent, criterion: "" }),
  });
  const vm = await q.add({
    op: "previewTest",
    taskId: draft,
    id: source.id,
    revision: 1,
    fixture: "csv-v1",
    harness,
    requestId: randomUUID(),
  });
  const model = await q.add({
    op: "previewBrief",
    ...p.input({ taskId: research }),
  });
  const check = await q.prepare(vm);
  assert.ok("body" in check.shown && check.shown.body === source.draft!.body);
  const ask = async () => {
    const preview = await q.prepare(
      model,
      "Explain how to parse quoted CSV fields and empty fields.",
    );
    assert.ok("content" in preview.shown);
    return preview.confirm;
  };
  assert.match(
    (await graph()).jobs.find((j) => j.id === blocked.id)!.reason,
    /prerequisites/,
  );
  assert.equal((await q.send({ ...blocked, op: "preview" })).status, 409);
  return {
    q,
    finish,
    draft,
    research,
    dependent,
    graph,
    tracePath,
    activity,
    blocked,
    model,
    vm,
    ask,
    check,
  };
}

test("Worker overlay · independent steps, cancellation, restart and separate decisions before dependent work", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-overlay-")),
    file = join(dir, "relay"),
    copy = join(dir, "snapshot");
  const held = holdFixture();
  let calls = 0;
  const p = await draftFixture(
    t,
    { response: () => (++calls === 1 ? codeFile : briefExample) },
    file,
    undefined,
    held.runner,
  );
  t.after(() => rmSync(dir, { recursive: true }));
  const {
    q,
    draft,
    research,
    graph,
    activity,
    blocked,
    vm,
    model,
    ask,
    check,
    finish,
    tracePath,
  } = await executionPlan(p);
  const running = q.send(check.confirm);
  try {
    await Promise.race([
      held.started,
      running.then(() => {
        throw Error("Guest never started");
      }),
    ]);
    const started = (await graph()).jobs.find((j) => j.id === vm.id)!;
    assert.equal(started.state, "Running");
    assert.ok(started.attemptId);
    await memoryResult(q.send(await ask()));
    const page = await graph();
    assert.equal(page.jobs.find((j) => j.id === model.id)?.state, "Completed");
    assert.equal(page.jobs.find((j) => j.id === vm.id)?.state, "Running");
    assert.equal(calls, 2);
    await memoryResult(q.send({ ...vm, op: "cancel", revision: 2 }));
    assert.equal(
      (await graph()).jobs.find((j) => j.id === vm.id)?.state,
      "Stopping",
    );
  } finally {
    held.finish();
  }
  await memoryResult(running);
  const snapshot = await graph();
  assert.equal(snapshot.jobs.find((j) => j.id === vm.id)?.state, "Cancelled");
  assert.equal(
    (await activity(draft)).history[0].tests![0].status,
    "Cancelled",
  );
  const live = new Database(file, { readonly: true });
  try {
    await live.backup(copy);
  } finally {
    live.close();
  }
  const restarted = await start(
    copy,
    false,
    {},
    recallModel(),
    undefined,
    held.runner,
  );
  try {
    const restored = await memoryResult<LiveTrace>(
      restarted.request(tracePath),
    );
    assert.deepEqual(restored.jobs, snapshot.jobs);
    assert.equal((await projectQueue(restarted.request).list()).busy, false);
  } finally {
    restarted.stop();
  }
  const brief = (await activity(research)).history[0];
  assert.equal(brief.decision, null);
  await memoryResult(
    p.send({
      op: "decide",
      id: brief.id,
      taskId: research,
      revision: 1,
      accepted: true,
      reason: "",
    }),
  );
  assert.equal(
    (await graph()).rows.find((r) => r.taskId === research)?.decision?.accepted,
    true,
  );
  await finish(research);
  assert.match(
    (await graph()).jobs.find((j) => j.id === blocked.id)!.reason,
    /prerequisites/,
  );
  await finish(draft);
  assert.equal(
    (await graph()).jobs.find((j) => j.id === blocked.id)?.reason,
    "",
  );
  await q.prepare(blocked);
  assert.equal(calls, 2);
});

test("Worker overlay · scoped beyond the first page, no queued text or unrelated projects", async (t) => {
  const p = await briefFixture(t);
  const q = projectQueue(p.call);
  const add = () =>
    q.add({
      op: "previewBrief",
      ...p.input({ criterion: "Private instructions" }),
    });
  const first = await add();
  await memoryResult(q.send({ ...first, op: "pause" }));
  for (let i = 0; i < 30; i++) await add();
  const page = await q.list();
  assert.equal(page.jobs.length, 30);
  assert.ok(page.before);
  assert.equal(
    page.jobs.some((j) => j.id === first.id),
    false,
  );
  const path = "/agents/work/trace?view=live&runId=" + page.jobs[0].runId;
  const live = await memoryResult<LiveTrace>(p.call("projects/1" + path));
  assert.equal(live.jobs.length, 31);
  assert.match(live.jobs.find((j) => j.id === first.id)!.reason, /paused/);
  assert.doesNotMatch(
    JSON.stringify(live.jobs),
    /Private instructions|requestId|ticket|anchor|spec|receipt/,
  );
  const project = await p.call("projects", { name: "Other project" });
  assert.equal(project.status, 201);
  const foreign = await memoryResult<LiveTrace>(
    p.call("projects/" + (await project.json()).id + path),
  );
  assert.deepEqual(foreign, { rows: [], jobs: [] });
  await memoryResult(q.send({ ...first, revision: 2, op: "cancel" }));
  const filtered = (group: string) =>
    memoryResult<QueuePage>(p.call(jobsPath + "?group=" + group));
  assert.deepEqual(
    (await filtered("history")).jobs.map((j) => j.id),
    [first.id],
  );
  assert.equal((await filtered("running")).jobs.length, 0);
  assert.equal((await filtered("queued")).before, undefined);
  assert.equal((await p.call(jobsPath + "?group=unknown")).status, 400);
});

// Explicit local acceptance run only. CI always exercises the controlled providers.
if (!process.env.CI && process.env.RELAY_LIVE_OVERLAP === "1") {
  test("Live overlap · synthetic Ollama and verified offline CSV guest", async (t) => {
    const { localRunner } = await import("../server/runner");
    const machine = localRunner(
      process.env.RELAY_FIXTURE_IMAGE,
      process.env.RELAY_FIXTURE_PROFILE,
    );
    assert.ok(machine, "A verified fixture image is required");
    const { freemem, totalmem } = await import("node:os");
    const now = () => Math.round(performance.now());
    const epoch = Math.round(performance.timeOrigin);
    let vmStart = 0,
      vmEnd = 0,
      ready = 0,
      modelStart = 0,
      modelEnd = 0,
      generations = 0,
      boots = 0;
    let minFree = freemem();
    const sample = setInterval(() => {
      minFree = Math.min(minFree, freemem());
    }, 200);
    t.after(() => clearInterval(sample));
    let launch!: () => void;
    const launched = new Promise<void>((resolve) => {
      launch = resolve;
    });
    const runner: Runner = {
      ...machine,
      async run(signal, release) {
        vmStart = now();
        boots++;
        const guest = machine.run(signal, async () => {
          ready = now();
          return release();
        });
        launch();
        try {
          return await guest;
        } finally {
          vmEnd = now();
        }
      },
    };
    const model = ollama(async (url, init) => {
      assert.ok(String(url).startsWith("http://127.0.0.1:11434/api/"));
      if (!String(url).endsWith("/generate")) return fetch(url, init);
      generations++;
      modelStart = now();
      const result = await fetch(url, init);
      modelEnd = now();
      return result;
    });
    const p = await draftFixture(t, {}, undefined, model, runner);
    const {
      q,
      ask,
      check,
      vm,
      model: research,
      graph,
      blocked,
      draft,
      activity,
    } = await executionPlan(p);
    const guest = q.send(check.confirm);
    await Promise.race([
      launched,
      guest.then((r) => {
        throw Error("VM failed to launch: " + r.status);
      }),
    ]);
    const generating = ask().then((request) => q.send(request));
    // Wait for teardown even if the independent preview fails.
    const [testResult, modelResult] = await Promise.allSettled([
      guest,
      generating,
    ]);
    if (testResult.status === "rejected") throw testResult.reason;
    if (modelResult.status === "rejected") throw modelResult.reason;
    const tested = testResult.value,
      answered = modelResult.value;
    const page = await graph();
    const status = (id: number) => page.jobs.find((j) => j.id === id)!;
    const concurrentMs =
      Math.min(vmEnd, modelEnd) - Math.max(vmStart, modelStart);
    console.log(
      "Live overlap",
      JSON.stringify({
        generations,
        boots,
        concurrentMs,
        vmStartedAt: epoch + vmStart,
        generationStartedAt: epoch + modelStart,
        vmMs: vmEnd - vmStart,
        readyMs: ready - vmStart,
        modelMs: modelEnd - modelStart,
        totalMiB: Math.round(totalmem() / 1048576),
        minFreeMiB: Math.round(minFree / 1048576),
        verdict: status(vm.id).outcome,
        model: status(research.id).state,
      }),
    );
    assert.equal(tested.status, 200);
    assert.equal(answered.status, 200);
    assert.equal(generations, 2);
    assert.equal(boots, 1);
    assert.ok(ready >= vmStart && ready <= vmEnd && concurrentMs > 0);
    assert.equal(status(vm.id).state, "Completed");
    assert.equal(status(research.id).state, "Completed");
    assert.match(status(blocked.id).reason, /prerequisites/);
    const result = (await activity(draft)).history[0];
    assert.equal(result.tests![0].image, machine.image);
    assert.equal(result.tests![0].cases?.length, 4);
    assert.equal(result.decision, null);
    assert.equal((await q.list()).busy, false);
  });
}

const activityPath = workerPath + "/activity";
type ActivityJob = import("../server/activity-records").ActivityRow;
type ActivityData = {
  jobs: ActivityJob[];
  active: {
    items: (ActivityJob & { reason: string; status: string })[];
    counts: { Queued: number; Running: number; Stopping: number };
  };
  from: number;
  to: number;
  nextCursor: string | null;
  incomplete: number;
  metrics: ReturnType<typeof import("../server/activity-metrics").metrics>;
};
async function activityFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "relay-activity-"));
  const file = join(dir, "relay");
  const p = await briefFixture(t, {}, undefined, file);
  const db = new Database(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const q = projectQueue(p.call);
  const get = (query = "") =>
    memoryResult<ActivityData>(p.call(activityPath + query));
  return { p, q, db, get };
}

test("Worker queue · retry links stay on the same task and event histories stay on the page", async (t) => {
  const { p, q, db } = await activityFixture(t);
  const first = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  await memoryResult(q.send({ ...first, op: "cancel" }));
  assert.equal((await q.list()).jobs[0].canRetry, true);
  const other = await q.add({ ...p.input({ taskId: 3 }), op: "previewBrief" });
  db.prepare("UPDATE worker_jobs SET retryOf=? WHERE id=?").run(
    first.id,
    other.id,
  );
  const { jobs } = await q.list();
  assert.equal(jobs[1].canRetry, false);
  assert.deepEqual(
    jobs.map((j) => [j.id, j.retryId, j.retryOf]),
    [
      [other.id, undefined, undefined],
      [first.id, undefined, undefined],
    ],
  );
  assert.deepEqual(
    jobs.map((j) => j.events.map((e) => e.state)),
    [["Queued"], ["Queued", "Cancelled"]],
  );
  const filtered = await memoryResult<QueuePage>(
    p.call(jobsPath + "?before=" + other.id + "&taskId=2&group=history"),
  );
  assert.deepEqual(filtered.jobs, [jobs[1]]);
});

test("Worker activity · read-only current jobs leave an overdue reminder, quotas and audit unchanged", async (t) => {
  const { p, q, db, get } = await activityFixture(t);
  const ref = await q.add({ ...p.input(), op: "previewBrief" });
  await memoryResult(
    q.send({
      ...ref,
      op: "schedule",
      reminder: utcReminder(Date.now() + 180000),
    }),
  );
  const blocked = await q.add({
    ...p.input({ taskId: 3 }),
    op: "previewBrief",
  });
  await memoryResult(
    q.send({
      ...blocked,
      op: "schedule",
      reminder: utcReminder(Date.now() + 180000),
    }),
  );
  const now = Date.now() + 300000;
  const clock = t.mock.method(Date, "now", () => now);
  const runId = (await p.read()).runs[0].id;
  const snapshot = () =>
    [
      "worker_jobs",
      "worker_job_events",
      "worker_waits",
      "worker_schedules",
      "agent_ai",
      "worker_briefs",
      "audit",
      "worker_slot",
    ].map((table) => db.prepare("SELECT * FROM " + table).all());
  const before = snapshot();
  for (const days of [1, 7, 30]) {
    const range = await get("?days=" + days);
    assert.equal(range.to, now);
    assert.equal(range.from, now - days * 86400000);
  }
  const page = await get("?state=Failed");
  assert.equal(page.metrics.count, 0);
  assert.equal(page.active.counts.Queued, 2);
  assert.equal(
    page.active.items.find((j) => j.id === ref.id)?.status,
    "Reminder due",
  );
  assert.equal(
    page.active.items.find((j) => j.id === blocked.id)?.status,
    "Blocked",
  );
  assert.match(
    page.active.items.find((j) => j.id === blocked.id)!.reason,
    /prerequisites/,
  );
  for (const url of [
    activityPath,
    activityPath + "/jobs/" + ref.id,
    activityPath + "/runs/" + runId,
  ]) {
    const res = await p.call(url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(
      await res.text(),
      /Which CSV fields|requestId|ticket|receipt|anchor|snapshot|spec"|Sensitive parent|Inherited planner/,
    );
  }
  assert.deepEqual(snapshot(), before);
  assert.equal((await q.list()).due, 2);
  clock.mock.restore();
});

test("Worker activity · confirmed model job has private, scoped, paged history and one receipt", async (t) => {
  const { p, q, db, get } = await activityFixture(t);
  const job = await q.add({ ...p.input(), op: "previewBrief" });
  const { confirm } = await q.prepare(job, "private instructions");
  const receipt = await memoryResult(q.send(confirm));
  assert.deepEqual(await memoryResult(q.send(confirm)), receipt);
  const detail = activityPath + "/jobs/" + job.id;
  type Detail = {
    job: ActivityJob;
    events: { revision: number; state: string }[];
    nextCursor: string | null;
  };
  const first = await memoryResult<Detail>(p.call(detail + "?limit=2"));
  const evidence = workerPath + "/evidence/" + job.id;
  const evidenceData = await memoryResult<WorkerActivity>(p.call(evidence));
  assert.deepEqual(
    evidenceData.attempts.map((a) => a.id),
    [first.job.evidence?.id],
  );
  assert.deepEqual(
    evidenceData.history.map((h) => h.id),
    [first.job.evidence?.resultId],
  );
  assert.doesNotMatch(
    JSON.stringify(evidenceData),
    /requestId|private instructions/,
  );
  const detach = db.prepare(
    "UPDATE tasks SET fields=json_set(fields,'$.parentId',?) WHERE id=?",
  );
  detach.run(null, first.job.taskId);
  assert.equal((await p.call(evidence)).status, 404);
  detach.run(1, first.job.taskId);
  assert.deepEqual(
    first.events.map((e) => e.state),
    ["Queued", "Running"],
  );
  assert.equal(first.job.evidence?.type, "attempt");
  assert.equal(first.job.evidence?.resultId, (await p.history()).history[0].id);
  const next = await memoryResult<Detail>(
    p.call(detail + "?cursor=" + first.nextCursor),
  );
  assert.deepEqual(
    next.events.map((e) => e.revision),
    [3],
  );
  assert.equal(next.nextCursor, null);
  assert.equal(
    (await p.call(activityPath + "?cursor=" + first.nextCursor)).status,
    400,
  );
  const window = "?from=0&to=30000";
  db.exec(
    "UPDATE worker_jobs SET created=1000,outcome='raw-error-canary';UPDATE worker_job_events SET created=1000",
  );
  const page = await get(window);
  assert.equal(page.metrics.count, 1);
  assert.equal(page.jobs[0].executionMs, 0);
  assert.equal((await get("?from=1000&to=1001")).metrics.count, 1);
  assert.equal((await get("?from=0&to=1000")).metrics.count, 0);
  assert.doesNotMatch(
    JSON.stringify(page),
    /raw-error-canary|requestId|ticket|private instructions/,
  );
  db.exec("UPDATE worker_job_events SET created=2000 WHERE revision=2");
  const broken = await get(window);
  assert.equal(broken.metrics.states.Completed, 1);
  assert.equal(broken.metrics.resources.model.execution.Completed.excluded, 1);
  db.exec("DELETE FROM worker_job_events WHERE revision=3");
  const incomplete = await get(window);
  assert.equal(incomplete.incomplete, 1);
  assert.equal(incomplete.metrics.count, 0);
  db.exec("UPDATE worker_jobs SET requestId='other'");
  assert.equal((await p.call(evidence)).status, 404);
  assert.equal((await memoryResult<Detail>(p.call(detail))).job.evidence, null);
  const other = await p.call("projects", { name: "Other activity" });
  const foreign =
    "projects/" + (await other.json()).id + "/agents/work/activity";
  assert.equal(
    (await memoryResult<ActivityData>(p.call(foreign))).metrics.count,
    0,
  );
  assert.equal((await p.call(foreign + "/jobs/" + job.id)).status, 404);
  assert.equal(
    (await p.call(foreign + "/runs/" + first.job.runId)).status,
    404,
  );
  await memoryResult(
    p.call("tasks/batch", {
      projectId: 1,
      tasks: [{ id: 1, revision: 2 }],
      action: "archive",
    }),
  );
  assert.equal((await p.call(detail)).status, 404);
  assert.equal((await get(window)).incomplete, 0);
});

test("Worker activity · stable pagination after filtering, linked retries across windows and invalid cursors", async (t) => {
  const { p, q, get, db } = await activityFixture(t);
  const initial = await q.add({
    op: "previewBrief",
    ...p.input({ criterion: "" }),
  });
  await memoryResult(q.send({ ...initial, op: "cancel" }));
  const retry = await memoryResult<{ id: number }>(
    q.send({
      id: initial.id,
      revision: 2,
      op: "retry",
      requestId: randomUUID(),
    }),
  );
  await memoryResult(q.send({ ...retry, revision: 1, op: "cancel" }));
  for (let i = 0; i < 30; i++) {
    const ref = await q.add({
      op: "previewBrief",
      ...p.input({ criterion: "" }),
    });
    await memoryResult(q.send({ ...ref, op: "cancel" }));
  }
  db.exec(
    "UPDATE worker_jobs SET created=1000;UPDATE worker_job_events SET created=CASE WHEN revision=1 OR jobId=1 THEN 1000 ELSE 2000 END",
  );
  db.exec(
    "UPDATE worker_job_events SET created=2000.5 WHERE jobId=32 AND revision=2",
  );
  const malformed = await get("?from=2000&to=2001&limit=1");
  assert.equal(malformed.incomplete, 1);
  assert.equal(malformed.metrics.count, 30);
  assert.equal((await get("?cursor=" + malformed.nextCursor)).jobs.length, 29);
  db.exec(
    "UPDATE worker_job_events SET created=2000 WHERE jobId=32 AND revision=2",
  );
  const range = "?from=2000&to=2001&resource=model";
  const first = await get(range);
  assert.equal(first.metrics.count, 31);
  assert.equal(first.metrics.linkedRetries, 1);
  assert.equal(first.metrics.resources.model.beforeStart.count, 0);
  assert.equal(first.jobs.length, 30);
  assert.ok(first.nextCursor);
  const cursor = first.nextCursor;
  const tail = await get("?resource=model&cursor=" + cursor);
  assert.equal(tail.from, 2000);
  assert.equal(tail.to, 2001);
  assert.deepEqual(tail.metrics, first.metrics);
  assert.equal(tail.nextCursor, null);
  assert.deepEqual(
    tail.jobs.map((j) => j.id),
    [retry.id],
  );
  assert.equal(tail.jobs[0].retryOf, initial.id);
  assert.equal(
    new Set([...first.jobs, ...tail.jobs].map((j) => j.id)).size,
    31,
  );
  assert.equal((await get(range + "&worker=other")).metrics.count, 0);
  assert.equal(
    (await get(range + "&worker=" + encodeURIComponent(first.jobs[0].agent)))
      .metrics.count,
    31,
  );
  for (const query of [
    "?unknown=1",
    "?limit=101",
    "?days=31",
    "?days=7&from=1",
    "?days=1&to=1",
    "?days=1&cursor=" + cursor + "&resource=model",
    "?from=1&to=1",
    "?to=2592000001&from=0",
    "?runId=4.5",
    "?state=Queued",
    "?cursor=" + cursor,
    "?resource=vm&cursor=" + cursor,
    range + "&cursor=" + cursor + "x",
    range + "&cursor=",
    range + "&runId=1&cursor=" + cursor,
    "?from=1999&resource=model&cursor=" + cursor,
  ]) {
    assert.equal((await p.call(activityPath + query)).status, 400, query);
  }
});

test("Worker activity · run lanes include clipped overlap beyond the cohort and resolve VM evidence separately", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-activity-run-")),
    file = join(dir, "db");
  let calls = 0;
  const p = await draftFixture(
    t,
    { response: () => (++calls === 1 ? codeFile : briefExample) },
    file,
    undefined,
    testMachine(async (_, release) => {
      await release();
      return { outputs: ["", "", "", ""] };
    }),
  );
  const db = new Database(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const { q, check, ask, vm, model, blocked, draft } = await executionPlan(p);
  await memoryResult(q.send(check.confirm));
  await memoryResult(q.send(await ask()));
  const runId = (await q.list()).jobs[0].runId;
  for (const [id, created, start, end] of [
    [model.id, 0, 2000, 12000],
    [vm.id, 1000, 5000, 14000],
  ]) {
    db.prepare("UPDATE worker_jobs SET created=? WHERE id=?").run(created, id);
    db.prepare(
      "UPDATE worker_job_events SET created=CASE revision WHEN 1 THEN ? WHEN 2 THEN ? ELSE ? END WHERE jobId=?",
    ).run(created, start, end, id);
  }
  const path = activityPath + "/runs/" + runId + "?from=0&to=13000";
  const page = await memoryResult<
    ActivityData & {
      overlapMs: number;
      lanes: {
        model: ActivityJob[];
        vm: (ActivityJob & { inCohort: boolean })[];
      };
    }
  >(p.call(path));
  assert.equal(page.metrics.count, 1);
  assert.equal(page.overlapMs, 7000);
  assert.equal(page.lanes.vm[0].inCohort, false);
  assert.equal(page.lanes.vm[0].evidence?.type, "test");
  assert.equal(page.lanes.vm[0].verdict, "Failed");
  assert.equal(page.lanes.vm[0].diagnostic, "vm_cases_failed");
  assert.equal(page.lanes.model[0].evidence?.type, "attempt");
  assert.equal(page.active.items[0].id, blocked.id);
  const failed = await memoryResult<ActivityData>(
    p.call(activityPath + "?from=0&to=15000&verdict=Failed&taskId=" + draft),
  );
  assert.equal(failed.metrics.states.Completed, 1);
  assert.equal(failed.metrics.failures.numerator, 0);
  assert.equal(failed.metrics.vmReports.passed.ratio, 0);
  assert.equal(failed.active.items.length, 0);
  assert.equal(
    (
      await memoryResult<{ overlapMs: number | null }>(
        p.call(path + "&resource=model"),
      )
    ).overlapMs,
    null,
  );
});

test("Worker activity · permissions are rechecked for project, event and timeline requests", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await memoryResult<{ id: number }>(
    a.request("organizations", {
      name: "Activity",
      kind: "Standard",
      discoverable: true,
      confirm: true,
    }),
  );
  const owner = client(a, a.cookie, id);
  const cookie = await account(a, "activity-reader@example.org"),
    member = client(a, cookie, id);
  const person = (await (await client(a, cookie)("me")).json()).user;
  await memoryResult(client(a, cookie)("join", { id, request: true }));
  const manage = (body: object) => memoryResult(owner("manage", body));
  await manage({ op: "approve", id: person.id });
  await manage({ op: "membership", id: person.id, role: "Manager" });
  const project = await (
    await owner("projects", { name: "Activity project" })
  ).json();
  const path = "projects/" + project.id + "/agents/work/activity";
  assert.equal((await member(path)).status, 200);
  const access = (await (await owner("management")).json()).projects[
    project.id
  ];
  const locked = { ...access, restricted: true };
  const endpoints = [
    path,
    path + "/jobs/1?cursor=old",
    path + "/runs/1",
    path.replace("/activity", "/evidence/1"),
  ];
  await manage({
    op: "project",
    id: project.id,
    expected: access,
    access: locked,
  });
  for (const route of endpoints)
    assert.equal((await member(route)).status, 404);
  await manage({ op: "project", id: project.id, expected: locked, access });
  await manage({ op: "membership", id: person.id, state: "Suspended" });
  for (const url of endpoints) {
    assert.equal((await member(url)).status, 403);
  }
});

test("Directory · stale settings, role, team and access edits cannot replace newer decisions", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Concurrent", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const read = async () => (await owner("management")).json();
  const save = async (body: object, code = 200) => {
    const res = await owner("manage", body);
    assert.equal(res.status, code, await res.text());
  };
  const project = await (
    await owner("projects", { name: "Private work" })
  ).json();
  const team = {
    name: "Design",
    department: "",
    description: "",
    users: [],
    managers: [],
  };
  await save({ op: "team", team });
  await save({
    op: "section",
    section: { name: "Review", restricted: false, grants: [] },
  });
  await save({
    op: "role",
    role: { name: "Reader", rules: { view: "Allow" } },
  });
  const prior = await read();
  const access = prior.projects[project.id],
    section = prior.sections[0],
    role = prior.roles[0],
    settings = prior.settings;
  const grant = prior.teams[0].id;
  const changes = [
    {
      op: "project",
      id: project.id,
      expected: access,
      access: { ...access, restricted: true, grants: [grant] },
    },
    {
      op: "section",
      expected: section,
      section: { ...section, restricted: true },
    },
    {
      op: "settings",
      expected: settings,
      settings: { ...settings, description: "Updated" },
    },
    { op: "role", expected: role, role: { ...role, rules: { view: "Deny" } } },
    {
      op: "team",
      expected: prior.teams[0],
      team: { ...prior.teams[0], description: "Updated" },
    },
  ];
  for (const body of changes) {
    await save(body);
    await save(body, 409);
  }
  await save({ op: "project", id: project.id, access }, 409);
  assert.equal((await read()).projects[project.id].restricted, true);
  const current = (await read()).teams[0];
  const membership = {
    op: "team",
    expected: current,
    team: { ...current, users: [prior.me.id] },
  };
  const invite = {
    op: "invite",
    role: "Member",
    email: "fresh@example.org",
    team: grant,
  };
  const time = Date.now();
  const clock = t.mock.method(Date, "now", () => time + 601000);
  await save(membership, 403);
  await save(invite, 403);
  clock.mock.restore();
  await save(membership);
  const promotion = {
    op: "team",
    expected: membership.team,
    team: { ...membership.team, managers: [prior.me.id] },
  };
  const older = t.mock.method(Date, "now", () => time + 601000);
  await save(promotion, 403);
  older.mock.restore();
  await save(promotion);
  await save(invite);
});
test("Directory · team rename updates saved filters only in the matching workspace", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const make = async (name: string) => {
    const { id } = await (
      await a.request("organizations", { name, kind: "Standard" })
    ).json();
    const request = client(a, a.cookie, id);
    const project = await (await request("projects", { name })).json();
    assert.equal(
      (
        await request("manage", {
          op: "team",
          team: {
            name: "Design",
            department: "",
            description: "",
            users: [],
            managers: [],
          },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request("views", {
          projectId: project.id,
          mode: "List",
          name: "Team view",
          filters: { ...emptyFilters, team: "Design" },
        })
      ).status,
      200,
    );
    return request;
  };
  const first = await make("One"),
    second = await make("Two");
  const old = (await (await first("management")).json()).teams[0];
  assert.equal(
    (
      await first("manage", {
        op: "team",
        team: { ...old, name: "Studio" },
        expected: old,
      })
    ).status,
    200,
  );
  assert.equal(
    (await (await first("workspace")).json()).views[0].filters.team,
    "Studio",
  );
  assert.equal(
    (await (await second("workspace")).json()).views[0].filters.team,
    "Design",
  );
});
test("Directory · background agent reads cannot extend an unattended workspace session", async (t) => {
  const a = await start(":memory:");
  t.after(a.stop);
  const { id } = await (
    await a.request("organizations", { name: "Idle", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const prior = (await (await owner("management")).json()).settings;
  assert.equal(
    (
      await owner("manage", {
        op: "settings",
        expected: prior,
        settings: { ...prior, timeout: 1 },
      })
    ).status,
    200,
  );
  const project = await (await owner("projects", { name: "Queue" })).json();
  const now = Date.now();
  const path = "projects/" + project.id + "/agents/work/";
  const clock = t.mock.method(Date, "now", () => now + 45000);
  for (const route of ["jobs", "activity"])
    assert.equal((await owner(path + route)).status, 200);
  clock.mock.mockImplementation(() => now + 61000);
  for (const route of ["activity", "jobs"])
    assert.equal((await owner(path + route)).status, 403);
  clock.mock.restore();
});
test("Agents · oversized generated descriptions never become unapprovable pending plans", async (t) => {
  const { agents, create, run, read, tasks } = await agentProject(t);
  const description = "- [ ] " + "a".repeat(9994);
  assert.equal((await create("Long", { description })).status, 201);
  const rejected = await agents(run);
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /description limit/);
  assert.equal((await read()).runs.length, 0);
  assert.equal(
    (
      await agents({
        op: "agent",
        id: "planner",
        version: 1,
        body: { ...fromTemplate(0), onCreate: true },
      })
    ).status,
    200,
  );
  await create("Automatic", { description });
  const panel = await read();
  assert.match(panel.triggerErrors.planner, /description limit/);
  assert.equal(panel.runs.length, 0);
  assert.equal((await tasks()).length, 2);
  const step = {
    phase: "Verify" as const,
    title: "Test",
    description: "a".repeat(10000),
    needs: [],
  };
  assert.doesNotThrow(() => validateGraph([step]));
  assert.throws(
    () => validateGraph([{ ...step, description: step.description + "a" }]),
    /description limit/,
  );
});
test("Providers · reject partial SMTP configuration and release rejected AI response streams", async () => {
  assert.throws(
    () => smtpSettings({ MAIL_FROM: "relay@example.org" }),
    /SMTP_URL/,
  );
  assert.throws(
    () => smtpSettings({ SMTP_URL: "smtp://localhost" }),
    /MAIL_FROM/,
  );
  assert.equal(
    smtpSettings({
      SMTP_URL: "smtp://localhost",
      MAIL_FROM: "relay@example.org",
    }).from,
    "relay@example.org",
  );
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
    { status: 503 },
  );
  await assert.rejects(readJSON(response));
  assert.ok(cancelled);
});

test("Directory · an hourly cleanup failure is isolated and a later sweep can recover", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-maintenance-"));
  const file = join(dir, "db");
  const timers = t.mock.method(globalThis, "setInterval");
  const a = await start(file);
  const callbacks = timers.mock.calls
    .filter(({ arguments: args }) => args[1] === 3600000)
    .map(({ arguments: args }) => args[0] as () => void);
  timers.mock.restore();
  const db = new Database(file);
  t.after(() => {
    db.close();
    a.stop();
    rmSync(dir, { recursive: true });
  });
  await a.request("me");
  db.exec(
    "UPDATE audit SET time=0;CREATE TRIGGER pause_prune BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'sensitive cleanup detail'); END",
  );
  const errors = t.mock.method(console, "error", () => {});
  for (const sweep of callbacks) sweep();
  const logs = errors.mock.calls.map((c) => c.arguments.join(" ")).join(" ");
  assert.match(logs, /directory cleanup failed/);
  assert.doesNotMatch(logs, /sensitive cleanup detail/);
  db.exec("DROP TRIGGER pause_prune");
  for (const sweep of callbacks) sweep();
  assert.equal(
    db.prepare("SELECT count(*) FROM audit WHERE time=0").pluck().get(),
    0,
  );
  assert.equal((await a.request("workspace")).status, 200);
});

function diagnosis(call: (path: string) => Promise<Response>, id: number) {
  return memoryResult<import("../src/activity").Detail>(
    call(activityPath + "/jobs/" + id),
  );
}

test("Activity diagnostics · upgrades populated history without inferring from legacy text", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-diagnostic-"));
  const file = join(dir, "db");
  const p = await briefFixture(
    t,
    { response: () => ({ invalid: "provider-private-canary" }) },
    undefined,
    file,
  );
  const q = projectQueue(p.call);
  const job = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  const { confirm } = await q.prepare(job);
  assert.equal((await q.send(confirm)).status, 502);
  const detail = await diagnosis(p.call, job.id);
  assert.equal(detail.job.diagnostic, "model_invalid_response");
  assert.doesNotMatch(
    JSON.stringify(detail),
    /provider-private-canary|requestId|ticket/,
  );
  p.a.stop();
  const db = new Database(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  assert.equal(
    db
      .prepare("SELECT diagnostic FROM worker_jobs WHERE id=?")
      .pluck()
      .get(job.id),
    "model_invalid_response",
  );
  assert.throws(
    () => db.exec("UPDATE worker_jobs SET diagnostic='unknown-secret'"),
    /constraint/i,
  );
  db.exec(
    "ALTER TABLE worker_jobs DROP COLUMN diagnostic; UPDATE worker_jobs SET outcome='timeout legacy-private-canary'; UPDATE worker_briefs SET reason='Lost connection legacy-private-canary'",
  );
  const a = await start(file, false, {}, recallModel());
  try {
    const legacy = await diagnosis(a.request, job.id);
    const queue = await projectQueue(a.request).list();
    const history = await memoryResult<WorkerActivity>(
      a.request(workerPath + "?taskId=2"),
    );
    const trace = await memoryResult<LiveTrace>(
      a.request(
        workerPath + "/trace?runId=" + queue.jobs[0].runId + "&view=live",
      ),
    );
    assert.equal(queue.jobs[0].outcome, "Details unavailable.");
    assert.equal(history.attempts[0].reason, "Details unavailable.");
    assert.equal(trace.jobs[0].outcome, "Details unavailable.");
    assert.doesNotMatch(
      JSON.stringify([queue, history, trace]),
      /legacy-private-canary/,
    );
    assert.equal(legacy.job.state, "Failed");
    assert.equal(legacy.job.diagnostic, null);
    assert.deepEqual(legacy.events, detail.events);
    assert.doesNotMatch(
      JSON.stringify(legacy),
      /legacy-private-canary|timeout|requestId|ticket/,
    );
    assert.equal(
      db
        .prepare("SELECT diagnostic FROM worker_jobs WHERE id=?")
        .pluck()
        .get(job.id),
      null,
    );
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    a.stop();
  }
});

test("Activity diagnostics · VM outcomes distinguish execution failures from graded and invalid reports", async (t) => {
  for (const [outcome, verdict, state, diagnostic] of [
    [{ outputs: correctCsv }, "Passed", "Completed", null],
    [
      { outputs: ["", "private guest canary", "", ""] },
      "Failed",
      "Completed",
      "vm_cases_failed",
    ],
    [
      { outputs: ["private guest canary"] },
      "Invalid output",
      "Completed",
      "vm_invalid_output",
    ],
    [{ error: "Timeout" }, "Timeout", "Failed", "vm_timeout"],
    [
      { error: "Resource limit" },
      "Resource limit",
      "Failed",
      "vm_resource_limit",
    ],
    [
      { error: "Isolation unavailable" },
      "Isolation unavailable",
      "Failed",
      "vm_isolation_unavailable",
    ],
    [
      { error: "Cleanup unconfirmed" },
      "Cleanup unconfirmed",
      "Failed",
      "vm_cleanup_unconfirmed",
    ],
  ] as const) {
    const p = await fixtureProject(
      t,
      testMachine(async (_, release) => {
        await release();
        return outcome;
      }),
    );
    const q = projectQueue(p.call);
    const ref = await q.add(p.testInput());
    await memoryResult(q.send((await q.prepare(ref)).confirm));
    const detail = await diagnosis(p.call, ref.id);
    assert.equal(detail.job.state, state);
    assert.equal(detail.job.verdict, verdict);
    assert.equal(detail.job.diagnostic, diagnostic);
    assert.equal(detail.events.at(-1)?.state, state);
    assert.doesNotMatch(
      JSON.stringify(detail),
      /private guest canary|serializeCsv|__relayFixtureRan|requestId|receipt|ticket|token|digest/,
    );
    const unsafe =
      verdict === "Cleanup unconfirmed" || verdict === "Isolation unavailable";
    assert.deepEqual(detail.recoveryResources, unsafe ? ["vm"] : []);
    if (unsafe) {
      assert.equal((await q.list()).jobs[0].canRetry, false);
      assert.equal(
        (
          await q.send({
            id: ref.id,
            revision: detail.job.revision,
            op: "retry",
            requestId: randomUUID(),
          })
        ).status,
        409,
      );
      assert.equal((await q.list()).jobs.length, 1);
    }
  }
});

test("Activity diagnostics · a changed binding hides the job and evidence on each read", async (t) => {
  const { p, q, db } = await activityFixture(t);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  await memoryResult(q.send((await q.prepare(ref)).confirm));
  const { job } = await diagnosis(p.call, ref.id);
  const restricted = async () => {
    for (const path of [
      activityPath + "/jobs/" + job.id,
      workerPath + "/evidence/" + job.id,
    ])
      assert.equal((await p.call(path)).status, 404);
    assert.equal(
      (
        await memoryResult<ActivityData>(
          p.call(activityPath + "?taskId=" + job.taskId),
        )
      ).metrics.count,
      0,
    );
  };
  db.prepare("UPDATE tasks SET state='Archived' WHERE id=?").run(job.taskId);
  await restricted();
  db.prepare("UPDATE tasks SET state='Active' WHERE id=?").run(job.taskId);
  assert.equal((await diagnosis(p.call, ref.id)).job.state, "Completed");
  db.prepare("DELETE FROM activity WHERE taskId=?").run(job.taskId);
  db.prepare("DELETE FROM tasks WHERE id=?").run(job.taskId);
  await restricted();
});

test("Activity diagnostics · changes during VM execution discard the output without a failing verdict", async (t) => {
  const held = holdFixture();
  const p = await fixtureProject(t, held.runner);
  const queue = projectQueue(p.call);
  const ref = await queue.add(p.testInput());
  const pending = queue.send((await queue.prepare(ref)).confirm);
  try {
    await Promise.race([
      held.started,
      pending.then(() => {
        throw Error("VM did not start");
      }),
    ]);
    await memoryResult(
      p.call("tasks/2", { revision: 1, title: "Revised" }, "PATCH"),
    );
  } finally {
    held.finish();
  }
  await memoryResult(pending);
  const detail = await diagnosis(p.call, ref.id);
  assert.equal(detail.job.state, "Discarded");
  assert.equal(detail.job.diagnostic, "discarded");
  assert.equal(detail.job.verdict, "Discarded");
  assert.equal(detail.lastKnown?.state, "Running");
  assert.equal(detail.draining, false);
  assert.equal(detail.recovery, null);
  assert.equal((await queue.list()).jobs[0].canRetry, false);
  assert.equal((await p.latest()).tests?.[0].cases, undefined);
});

test("Activity diagnostics · missing and oversized draft bodies are invalid responses", async (t) => {
  for (const envelope of [
    () => new Response(null, { status: 204 }),
    () => new Response("x".repeat(1024 * 1024 + 1)),
  ]) {
    const p = await briefFixture(t, { envelope });
    const q = projectQueue(p.call);
    const ref = await q.add({
      ...p.input({ criterion: "" }),
      op: "previewBrief",
    });
    assert.equal((await q.send((await q.prepare(ref)).confirm)).status, 502);
    const detail = await diagnosis(p.call, ref.id);
    assert.equal(detail.job.diagnostic, "model_invalid_response");
    assert.deepEqual(detail.recoveryResources, []);
    assert.equal((await p.history()).attempts[0].canRetry, true);
  }
});

test("Activity diagnostics · model retry visibility follows the current task revision", async (t) => {
  const p = await briefFixture(t, { response: () => ({ bad: true }) });
  const q = projectQueue(p.call);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  assert.equal((await q.send((await q.prepare(ref)).confirm)).status, 502);
  const [before] = (await q.list()).jobs;
  assert.equal(before.canRetry, true);
  await memoryResult(
    p.call("tasks/2", { revision: 1, title: "Revised" }, "PATCH"),
  );
  assert.equal((await q.list()).jobs[0].canRetry, false);
  assert.equal(
    (
      await q.send({
        op: "retry",
        id: ref.id,
        revision: before.revision,
        requestId: randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal((await q.list()).jobs.length, 1);
  assert.equal((await p.read()).ai.used, 1);
});

test("Activity diagnostics · a newer running brief temporarily blocks earlier retries on the same task", async (t) => {
  let start!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));
  const wait = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const p = await briefFixture(t, {
    respond: async () => {
      if (++calls === 2) {
        start();
        await wait;
      }
    },
    response: () => ({ bad: true }),
  });
  const q = projectQueue(p.call);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  assert.equal((await q.send((await q.prepare(ref)).confirm)).status, 502);
  assert.equal((await q.list()).jobs[0].canRetry, true);
  const pending = p.send((await p.preview()).confirm);
  try {
    await Promise.race([
      started,
      pending.then(() => {
        throw Error("Brief ended before generation");
      }),
    ]);
    assert.equal((await q.list()).jobs[0].canRetry, false);
    assert.equal((await p.history()).attempts[1].canRetry, false);
  } finally {
    release();
  }
  assert.equal((await pending).status, 502);
  assert.equal((await q.list()).jobs[0].canRetry, true);
  assert.equal((await p.history()).attempts[1].canRetry, true);
});

test("Activity waits · matched preview, replacement, expiry, replay and legacy coverage", async (t) => {
  const { p, q, db, get } = await activityFixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  now += 100;
  const old = await q.prepare(ref);
  now += 120001;
  assert.equal((await q.send(old.confirm)).status, 409);
  const first = await q.prepare(ref);
  now += 400;
  const second = await q.prepare(ref);
  assert.equal((await q.send(first.confirm)).status, 409);
  now += 2400;
  await memoryResult(q.send(second.confirm));
  now += 50;
  await memoryResult(q.send(second.confirm));
  const detail = await diagnosis(p.call, ref.id);
  assert.equal(detail.job.beforeStartMs, 122901);
  assert.equal(detail.waits.total, 122901);
  assert.equal(detail.waits.unknown, 120501);
  assert.equal(detail.waits.times.confirmation, 2400);
  assert.equal(detail.waits.coverage, 2400 / 122901);
  const history = db
    .prepare("SELECT * FROM worker_waits WHERE jobId=? ORDER BY seq")
    .all(ref.id) as { kind: string }[];
  assert.equal(history.filter((x) => x.kind === "reserved").length, 1);
  assert.equal(history.filter((x) => x.kind === "confirmed").length, 1);
  assert.ok(!JSON.stringify(history).includes(second.shown.ticket));
  assert.deepEqual(
    ((await get()) as ActivityData & { waits: unknown }).waits,
    detail.waits,
  );
  assert.equal((await p.read()).ai.used, 1);
  db.prepare("DELETE FROM worker_waits WHERE jobId=?").run(ref.id);
  const oldJob = await diagnosis(p.call, ref.id);
  assert.equal(oldJob.waits.unknown, 122901);
  assert.equal(oldJob.waits.coverage, 0);
  assert.deepEqual(oldJob.job, detail.job);
});

test("Activity waits · queued cancellation partitions dependency, schedule and pause without changing revisions", async (t) => {
  const { p, q, db } = await activityFixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({ ...p.input({ taskId: 3 }), op: "previewBrief" });
  now += 1200;
  await memoryResult(
    q.send({ ...ref, op: "schedule", reminder: utcReminder(now + 240000) }),
  );
  now += 3400;
  await memoryResult(q.send({ ...ref, revision: 2, op: "pause" }));
  now += 900;
  await memoryResult(q.send({ ...ref, revision: 3, op: "resume" }));
  now += 1200;
  p.a.tickAgents();
  p.a.tickAgents();
  await memoryResult(q.send({ ...ref, op: "cancel", revision: 4 }));
  const detail = await diagnosis(p.call, ref.id);
  assert.equal(detail.job.beforeStartMs, null);
  assert.equal(detail.job.revision, 5);
  assert.deepEqual(detail.waits.times, {
    blocked: 1200,
    paused: 900,
    scheduled: 4600,
    confirmation: 0,
    capacity: 0,
  });
  assert.equal(detail.waits.total, 6700);
  assert.equal(detail.waits.coverage, 1);
  db.pragma("foreign_keys=ON");
  db.prepare("DELETE FROM worker_jobs WHERE id=?").run(ref.id);
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_waits").pluck().get(),
    0,
  );
});

test("Activity waits · restart leaves an open pause unknown and invalidates the old preview", async (t) => {
  const { p, q, db } = await activityFixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  const { confirm } = await q.prepare(ref);
  const held = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  await memoryResult(q.send({ ...held, op: "pause" }));
  now += 6000;
  const other = await start(db.name, false, {}, recallModel());
  try {
    const after = projectQueue(other.request);
    assert.equal((await after.send(confirm)).status, 409);
    other.tickAgents();
    now += 1200;
    await memoryResult(after.send({ ...held, revision: 2, op: "cancel" }));
    const detail = await diagnosis(other.request, held.id);
    assert.equal(detail.waits.unknown, 6000);
    assert.equal(detail.waits.times.paused, 1200);
    assert.equal(
      (await diagnosis(other.request, ref.id)).waits.times.confirmation,
      0,
    );
  } finally {
    other.stop();
  }
});

test("Activity waits · a rejected claim rolls back, then records contention until observed availability", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-busy-"));
  const file = join(dir, "relay");
  const held = holdFixture();
  const p = await fixtureProject(t, held.runner, file);
  const db = new Database(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const q = projectQueue(p.call);
  const taskId = await independentStep(p);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({ ...p.draftInput({ taskId }), op: "previewDraft" });
  const { launch } = await p.ticket();
  const running = p.send(launch);
  const notes = () =>
    db
      .prepare("SELECT kind FROM worker_waits WHERE jobId=? ORDER BY seq")
      .pluck()
      .all(ref.id);
  let log = "";
  const warn = t.mock.method(console, "warn", (...args: unknown[]) => {
    log += args.join(" ");
  });
  try {
    await Promise.race([
      held.started,
      running.then(() => {
        throw Error("Expected running VM");
      }),
    ]);
    const { confirm } = await q.prepare(ref, "private instruction");
    now += 200;
    assert.equal((await q.send(confirm)).status, 429);
    assert.equal((await q.send(confirm)).status, 409);
    assert.deepEqual(notes(), ["ready", "preview", "busy"]);
    now += 300;
    const retry = await q.prepare(ref, "private instruction");
    db.exec(
      "CREATE TRIGGER reject_wait BEFORE INSERT ON worker_waits WHEN NEW.kind='busy' BEGIN SELECT RAISE(ABORT,'private internal text'); END",
    );
    assert.equal((await q.send(retry.confirm)).status, 429);
    assert.match(log, /could not record a queue wait/);
    assert.doesNotMatch(log, /private/);
    db.exec("DROP TRIGGER reject_wait");
    assert.equal((await p.read()).ai.used, 1);
    assert.equal((await q.list()).jobs[0].revision, 1);
    assert.equal(notes().includes("confirmed"), false);
  } finally {
    warn.mock.restore();
    held.finish();
  }
  await memoryResult(running);
  now += 800;
  const before = notes();
  await diagnosis(p.call, ref.id);
  assert.deepEqual(notes(), before);
  p.a.tickAgents();
  assert.equal(notes().at(-1), "available");
  now += 100;
  await memoryResult(q.send({ ...ref, op: "cancel" }));
  const { waits } = await diagnosis(p.call, ref.id);
  assert.equal(waits.times.confirmation, 200);
  assert.equal(waits.times.capacity, 1100);
  assert.equal(waits.unknown, 100);
  assert.equal((await p.read()).ai.used, 1);
});

test("Activity waits · a superseding cancellation wins over late contention recording", async (t) => {
  const { p, q, db } = await activityFixture(t);
  const input = { ...p.input({ criterion: "" }), op: "previewBrief" };
  const job = await q.add(input);
  const waits = waitRecorder(db);
  const row = db
    .prepare("SELECT projectId,requester FROM worker_jobs WHERE id=?")
    .get(job.id) as { projectId: number; requester: string };
  const prior = waits.position(job.id);
  const token = { issued: Date.now(), expires: Date.now() + 120000 };
  const late = () =>
    waits.rejected(
      job,
      row.projectId,
      row.requester,
      input.requestId,
      token,
      Date.now(),
      prior,
    );
  const rollback = db.transaction(() => {
    waits.note(job.id, "confirmed");
    throw Error("forced rollback");
  });
  assert.throws(() => rollback.immediate(), /forced rollback/);
  assert.equal(waits.position(job.id), prior);
  await memoryResult(q.send({ ...job, op: "cancel" }));
  db.transaction(late).immediate();
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM worker_waits WHERE kind IN ('confirmed','busy')",
      )
      .pluck()
      .get(),
    0,
  );
  assert.equal((await p.read()).ai.used, 0);
});

test("Activity waits · controlled serial and parallel plans preserve attempts and pending decisions", async (t) => {
  for (const parallel of [false, true]) {
    let calls = 0,
      now = Date.now();
    const held = holdFixture();
    const p = await draftFixture(
      t,
      {
        respond: async () => {
          if (++calls === 2) now += 400;
        },
        response: () => (calls === 1 ? codeFile : briefExample),
      },
      undefined,
      undefined,
      held.runner,
    );
    const {
      q,
      activity,
      vm,
      model,
      blocked,
      draft,
      research,
      ask,
      check,
      graph,
    } = await executionPlan(p, parallel);
    const start = (now = Date.now());
    const clock = t.mock.method(Date, "now", () => now);
    const pending = q.send(check.confirm);
    try {
      await Promise.race([
        held.started,
        pending.then(() => {
          throw Error("Expected running VM");
        }),
      ]);
      if (parallel) await memoryResult(q.send(await ask()));
      now = start + 800;
    } finally {
      held.finish();
    }
    await memoryResult(pending);
    if (!parallel) await memoryResult(q.send(await ask()));
    const finished = now;
    const a = await diagnosis(p.call, vm.id),
      b = await diagnosis(p.call, model.id);
    assert.equal(a.job.executionMs, 800);
    assert.equal(b.job.executionMs, 400);
    assert.equal(finished - start, parallel ? 800 : 1200);
    assert.equal(
      Math.max(
        0,
        Math.min(a.job.ended!, b.job.ended!) -
          Math.max(a.job.started!, b.job.started!),
      ),
      parallel ? 400 : 0,
    );
    assert.equal(calls, 2);
    const result = (await activity(draft)).history[0];
    assert.equal(result.tests?.length, 1);
    assert.equal(result.tests?.[0].cases?.length, 4);
    assert.equal(result.decision, null);
    const second = await activity(research);
    assert.equal(second.attempts.length, 1);
    assert.equal(second.history[0].decision, null);
    assert.match(
      (await graph()).jobs.find((j) => j.id === blocked.id)!.reason,
      /prerequisites/,
    );
    const page = await q.list();
    assert.equal(page.jobs.length, 3);
    assert.equal(page.busy, false);
    assert.ok(page.jobs.every((j) => !j.retryOf));
    clock.mock.restore();
  }
});

test("Activity waits · rescheduling changes the observed deadline without stretching time past it", async (t) => {
  const { p, q } = await activityFixture(t);
  const start = Math.ceil(Date.now() / 60000) * 60000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  const job = await q.add({ ...p.input(), op: "previewBrief" });
  await memoryResult(
    q.send({ ...job, op: "schedule", reminder: utcReminder(start + 120000) }),
  );
  now += 60000;
  await memoryResult(
    q.send({
      ...job,
      revision: 2,
      op: "schedule",
      reminder: utcReminder(start + 240000),
    }),
  );
  now = start + 270000;
  p.a.tickAgents();
  const { waits } = await diagnosis(p.call, job.id);
  assert.equal(waits.total, 270000);
  assert.equal(waits.times.scheduled, 240000);
  assert.equal(waits.unknown, 30000);
});

test("Activity waits · a full SQLite rollback cannot orphan the slot or commit a model attempt", async (t) => {
  const { p, q, db } = await activityFixture(t);
  const ref = await q.add({
    ...p.input({ criterion: "" }),
    op: "previewBrief",
  });
  const preview = await q.prepare(ref);
  const logs: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    logs.push(args.join(" "));
  });
  t.mock.method(console, "error", (...args: unknown[]) => {
    logs.push(args.join(" "));
  });
  db.exec(
    "CREATE TRIGGER rollback_wait BEFORE INSERT ON worker_waits WHEN NEW.kind='confirmed' BEGIN SELECT RAISE(ROLLBACK,'private rollback'); END",
  );
  const failure = await q.send(preview.confirm);
  assert.equal(failure.status, 500);
  assert.doesNotMatch(
    (await failure.text()) + logs.join(" "),
    /private rollback/,
  );
  assert.equal(db.prepare("SELECT count(*) FROM worker_slot").pluck().get(), 0);
  assert.equal(
    db.prepare("SELECT count(*) FROM worker_briefs").pluck().get(),
    0,
  );
  assert.equal((await p.read()).ai.used, 0);
  assert.equal((await q.list()).jobs[0].state, "Queued");
  db.exec("DROP TRIGGER rollback_wait");
  await memoryResult(q.send((await q.prepare(ref)).confirm));
  assert.equal((await p.read()).ai.used, 1);
});
test("Activity waits · a missing resume marker cannot turn later time into a pause", async (t) => {
  const { p, q, db } = await activityFixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({ ...p.input(), op: "previewBrief" });
  await memoryResult(q.send({ ...ref, op: "pause" }));
  const logs: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    logs.push(args.join(" "));
  });
  db.exec(
    "CREATE TRIGGER failed_resume BEFORE INSERT ON worker_waits BEGIN SELECT RAISE(ABORT,'private gap'); END",
  );
  now += 100;
  await memoryResult(q.send({ ...ref, op: "resume", revision: 2 }));
  db.exec("DROP TRIGGER failed_resume");
  now += 1100;
  await memoryResult(q.send({ ...ref, op: "cancel", revision: 3 }));
  const detail = await diagnosis(p.call, ref.id);
  assert.equal(detail.waits.times.paused, 0);
  assert.equal(detail.waits.unknown, 1200);
  assert.match(logs.join(" "), /could not record/);
  assert.doesNotMatch(logs.join(" "), /private gap/);
});

test("Activity waits · a rejected preview observes a reopened prerequisite before any queue refresh", async (t) => {
  const { p, q } = await activityFixture(t);
  const set = (stage: string, revision: number) =>
    memoryResult(p.call("tasks/2", { stage, revision }, "PATCH"));
  await set("Done", 1);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ref = await q.add({
    ...p.input({ taskId: 3, criterion: "" }),
    op: "previewBrief",
  });
  now += 100;
  await set("To Do", 2);
  assert.equal((await q.send({ ...ref, op: "preview" })).status, 409);
  now += 600;
  await memoryResult(q.send({ ...ref, op: "cancel" }));
  const { waits } = await diagnosis(p.call, ref.id);
  assert.equal(waits.times.blocked, 600);
  assert.equal(waits.unknown, 100);
});
async function repositoryFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "relay-repos-")),
    file = join(dir, "db");
  const repos = [
    { installation: 421, github: 18, name: "demo/private-app" },
    { installation: 421, github: 19, name: "demo/ui" },
  ];
  const fake = {
    admin: true,
    sha: "a".repeat(40),
    reachable: true,
    files: 0,
    syncs: 0,
    fail: false,
    onRead: () => {},
    permissions: "read",
  };
  const github: import("../server/github").GitHub = {
    installUrl: "https://github.com/apps/test",
    interval: 300000,
    authorize: (_, state) =>
      "https://github.com/login/oauth/authorize?state=" + state,
    exchange: async (_, code) => ({
      account: code,
      token: "session-secret-" + code,
      expires: Date.now() + 60000,
    }),
    list: async () => (fake.reachable ? repos : []),
    admin: async () => fake.admin,
    sync: async (r) => {
      fake.syncs++;
      if (fake.fail) throw Error("private-failure");
      return {
        name: r.name,
        private: true,
        branch: "main",
        sha: fake.sha,
        permissions: fake.permissions,
      };
    },
    file: async () => {
      fake.files++;
      fake.onRead();
      return "private-text-needle";
    },
    validateHook: (_, sig) => sig === "verified",
  };
  const a = await start(
    file,
    false,
    {},
    undefined,
    undefined,
    undefined,
    github,
  );
  const db = new Database(file);
  t.after(() => {
    a.stop();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const { id } = await (
    await a.request("organizations", { name: "Studio", kind: "Standard" })
  ).json();
  const owner = client(a, a.cookie, id);
  const { id: project } = await (
    await owner("projects", { name: "Desk" })
  ).json();
  const call = (cmd: object) => owner("repositories", cmd);
  const read = async (user = owner, pid = project) =>
    memoryResult<import("../src/repositories").Library>(
      user("repositories" + (pid ? "?project=" + pid : "")),
    );
  function link(email: string, githubId: string) {
    db.prepare(
      "INSERT INTO account(id,providerId,accountId,userId,createdAt,updatedAt) SELECT ?,'github',?,id,createdAt,updatedAt FROM user WHERE email=?",
    ).run(randomUUID(), githubId, email);
  }
  async function begin(who = owner) {
    const { url } = await memoryResult<{ url: string }>(
      who("repositories", { op: "authorize" }),
    );
    const state = new URL(url).searchParams.get("state");
    return (code: string, cookie = a.cookie) =>
      fetch(
        a.origin + "/github/relay/callback?state=" + state + "&code=" + code,
        { headers: { cookie }, redirect: "manual" },
      ).then((r) => r.headers.get("location"));
  }
  async function authorize() {
    link(a.credentials.email, "101");
    assert.equal(await (await begin())("101"), "/#repositories");
  }
  const connect = (n = 0) =>
    call({ op: "connect", github: repos[n].github, installation: 421 });
  async function ready() {
    await authorize();
    assert.equal((await connect()).status, 200);
    const r = (await read()).items[0];
    assert.equal(
      (
        await call({
          id: r.id,
          revision: r.revision,
          op: "link",
          project,
          role: "Primary",
        })
      ).status,
      200,
    );
    const repo = (await read()).items[0];
    return { id: repo.id, revision: repo.revision, project, sha: repo.sha };
  }
  return {
    a,
    fake,
    db,
    id,
    project,
    read,
    owner,
    call,
    link,
    begin,
    authorize,
    ready,
    connect,
  };
}

test("Repositories · linked identity, one-use consent and session isolation", async (t) => {
  const { a, call, begin, link, read, owner } = await repositoryFixture(t);
  assert.equal((await call({ op: "authorize" })).status, 403);
  link(a.credentials.email, "101");
  const start = await begin();
  assert.equal(await start("102"), "/#repositories-error");
  assert.equal(await start("101"), "/#repositories-error");
  assert.equal((await read()).authorized, false);
  assert.equal(await (await begin())("101"), "/#repositories");
  assert.equal((await read()).authorized, true);
  assert.equal((await read(client(a, a.cookie), 0)).authorized, false);
  const view = await (await owner("repositories")).text();
  assert.doesNotMatch(view, /session-secret/);
  assert.equal((await call({ op: "forget" })).status, 200);
  assert.equal((await read()).authorized, false);
});
test("Repositories · admin enrollment, scoped links, primary replacement, stale revisions and disconnect", async (t) => {
  const { authorize, call, connect, project, fake, read, db, a } =
    await repositoryFixture(t);
  await authorize();
  fake.admin = false;
  assert.equal((await connect()).status, 403);
  fake.admin = true;
  assert.equal(
    (await call({ op: "connect", installation: 999, github: 18 })).status,
    403,
  );
  assert.equal((await connect()).status, 200);
  assert.equal((await connect()).status, 409);
  assert.equal((await connect(1)).status, 200);
  const rel = (id: number, revision: number, role: string) =>
    call({ op: "link", id, revision, role, project });
  assert.equal((await rel(1, 1, "Additional")).status, 400);
  assert.equal((await rel(1, 1, "Primary")).status, 200);
  assert.equal((await rel(1, 1, "Unlinked")).status, 409);
  assert.equal((await rel(2, 1, "Additional")).status, 200);
  assert.equal(
    (await call({ op: "disconnect", id: 1, revision: 2 })).status,
    409,
  );
  assert.equal((await rel(2, 2, "Primary")).status, 200);
  const items = (await read()).items;
  assert.deepEqual(
    items.map((r) => r.role),
    ["Additional", "Primary"],
  );
  for (const key of [
    "approveChanges",
    "createBranches",
    "createPullRequests",
  ] as const)
    assert.equal(items[0].rights[key].allow, false);
  assert.equal(
    (await a.request("repositories", { op: "disconnect", id: 1, revision: 3 }))
      .status,
    403,
  );
  assert.equal(
    (await call({ op: "disconnect", id: 1, revision: 3 })).status,
    200,
  );
  assert.equal((await read()).items.length, 1);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});
test("Repositories · signed wake-ups, polling, stale agent approvals and failed sync", async (t) => {
  const { ready, call, read, fake, a, db } = await repositoryFixture(t);
  const target = await ready();
  assert.equal(
    (await call({ ...target, op: "agent", enabled: true })).status,
    200,
  );
  fake.sha = "b".repeat(40);
  const deliver = (signature: string) =>
    fetch(a.origin + "/github/relay/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
      },
      body: JSON.stringify({
        installation: { id: 421 },
        repository: { id: 18 },
      }),
    });
  assert.equal((await deliver("bad")).status, 403);
  await a.tickRepositories();
  assert.equal(fake.syncs, 1);
  assert.equal((await deliver("verified")).status, 202);
  await a.tickRepositories();
  assert.equal(fake.syncs, 2);
  const r = (await read()).items[0];
  assert.equal(r.approved, target.sha);
  assert.equal(r.sha, fake.sha);
  assert.equal(
    (
      await call({
        ...target,
        op: "file",
        revision: r.revision,
        path: "README.md",
      })
    ).status,
    409,
  );
  assert.equal(fake.files, 0);
  db.exec("UPDATE repositories SET due=1");
  fake.fail = true;
  await a.tickRepositories();
  const state = (await read()).items[0];
  assert.equal(state.approved, "");
  assert.match(state.error, /unavailable/);
  assert.doesNotMatch(state.error, /private-failure/);
  fake.fail = false;
  fake.permissions = "updated";
  assert.equal(
    (await call({ id: state.id, revision: state.revision, op: "refresh" }))
      .status,
    200,
  );
  assert.equal((await read()).items[0].changed, true);
});
test("Repositories · code remains transient and authorization is rechecked after a file read", async (t) => {
  const { ready, call, fake, db, read } = await repositoryFixture(t);
  const target = await ready();
  const cmd = { ...target, op: "file", path: "src/view.ts" };
  assert.equal((await call({ ...cmd, path: "../.env" })).status, 400);
  assert.equal((await call({ ...cmd, path: "raw.ts?ref=main" })).status, 400);
  assert.equal((await (await call(cmd)).json()).content, "private-text-needle");
  assert.doesNotMatch(
    JSON.stringify(db.prepare("SELECT * FROM repositories").all()) +
      JSON.stringify(db.prepare("SELECT * FROM audit").all()),
    /private-text-needle|session-secret|src\/view/,
  );
  fake.onRead = () => {
    fake.reachable = false;
  };
  assert.equal((await call(cmd)).status, 403);
  assert.doesNotMatch(
    JSON.stringify(await read()),
    /demo\/private-app|private-text-needle/,
  );
  assert.equal((await call(cmd)).status, 403);
  assert.equal(fake.files, 2);
});
test("Repositories · owners can restrict administrators and grant access back to a member", async (t) => {
  const { a, ready, call, id, owner, link, begin, read, project } =
    await repositoryFixture(t);
  const target = await ready();
  const email = "admin@example.org",
    cookie = await account(a, email),
    other = client(a, cookie, id);
  assert.equal(
    (await owner("manage", { op: "invite", email, role: "Administrator" }))
      .status,
    200,
  );
  const me = await (await other("me")).json();
  assert.equal(
    (await other("join", { id, invite: me.invitations[0].invite })).status,
    200,
  );
  link(email, "102");
  assert.equal(await (await begin(other))("102", cookie), "/#repositories");
  assert.equal((await read(other)).items.length, 1);
  const access = {
    op: "access",
    id: target.id,
    revision: target.revision,
    restricted: true,
    grants: [],
  };
  assert.equal((await other("repositories", access)).status, 403);
  assert.equal((await call(access)).status, 200);
  assert.equal((await read(other)).items.length, 0);
  assert.doesNotMatch(JSON.stringify(await read(other)), /demo\/private-app/);
  assert.equal(
    (
      await other("repositories", {
        op: "link",
        id: target.id,
        revision: 3,
        project,
        role: "Unlinked",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call({ ...access, revision: 3, grants: ["member:" + me.user.id] }))
      .status,
    200,
  );
  assert.equal((await read(other)).items.length, 1);
});

test("Agent focus · a research request produces evidence work and stops at generated children", async (t) => {
  const { create, agents, read, tasks, run } = await agentProject(t);
  await create("Create plan for offline sync", {
    description:
      "Research the requirements for zero downtime.\nQuestions:\n- Which edits survive a reconnect?\n- How do we resolve conflicts?",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  const plan = (await read()).runs[0];
  assert.deepEqual(
    plan.steps.map((s) => s.title),
    [
      "Clarify the intended use of offline sync",
      "Which edits survive a reconnect?",
      "How do we resolve conflicts?",
      "Identify unresolved decisions for offline sync",
    ],
  );
  assert.deepEqual(plan.steps[3].needs, [1, 2]);
  assert.match(plan.summary.join(" "), /unverified claims.*zero downtime/);
  await memoryResult(agents({ op: "decide", runId: id, approve: true }));
  for (const taskId of [5, 1]) {
    await memoryResult(agents({ ...run, taskId }));
    const advice = (await read()).runs[0];
    assert.equal(advice.state, "Suggested");
    assert.deepEqual(advice.steps, []);
    assert.match(advice.summary[0], /already part of a plan/);
  }
  assert.equal((await tasks()).length, 5);
});
test("Agent focus · reports, deliverables and acceptance checks produce different graphs", async (t) => {
  const { create, agents, read, run, call } = await agentProject(t);
  await create("Fix saved filters", {
    description:
      "Actual: Filters vanish on reload\nExpected: Filters survive a reload",
  });
  await memoryResult(agents(run));
  assert.deepEqual(
    (await read()).runs[0].steps.map((s) => s.title),
    [
      "Reproduce “Filters vanish on reload”",
      "Fix saved filters",
      "Check that Filters survive a reload",
    ],
  );
  const description =
    "Requirements:\n- Export rows\n- Export headers\nAcceptance criteria:\n- [ ] Empty exports contain headers\n- [x] UTF-8 verified";
  await create("Export", { description });
  const { id } = await memoryResult<{ id: number }>(
    agents({ ...run, taskId: 2 }),
  );
  const steps = (await read()).runs[0].steps;
  assert.deepEqual(
    steps.map((s) => s.title),
    [
      "Export rows",
      "Export headers",
      "Check that Empty exports contain headers",
    ],
  );
  assert.deepEqual(
    steps.map((s) => s.needs),
    [[], [], [0, 1]],
  );
  await memoryResult(agents({ op: "decide", runId: id, approve: true }));
  await memoryResult(
    call(
      "tasks/2",
      {
        revision: 1,
        description: description.replace(
          "Export rows",
          "Export rows\n- Export totals",
        ),
      },
      "PATCH",
    ),
  );
  await memoryResult(agents({ ...run, taskId: 2, revision: 2 }));
  assert.deepEqual(
    (await read()).runs[0].steps.map((s) => s.title),
    ["Export totals"],
  );
});
test("Agent focus · specialists give different read-only answers alongside a pending proposal", async (t) => {
  const { create, agents, read, run, tasks } = await agentProject(t);
  await create("Research portable storage", {
    description:
      "Questions: Which formats can we read?\nExpected: Open a 2GB file",
  });
  await memoryResult(agents(run));
  for (const [index, pattern] of [
    [2, /Which formats can we read/],
    [4, /Acceptance check · Open a 2GB file/],
    [7, /Target · Open a 2GB file/],
  ] as const) {
    const body = fromTemplate(index);
    const { id } = await memoryResult<{ id: string }>(
      agents({
        op: "agent",
        version: 0,
        body: { ...body, name: "Specialist " + index },
      }),
    );
    await memoryResult(agents({ ...run, agentId: id, analyze: true }));
    const answer = (await read()).runs[0];
    assert.equal(answer.analysis?.specialty, body.specialty);
    assert.match(answer.summary.join(" "), pattern);
    assert.equal(answer.state, "Suggested");
    assert.equal(
      (await agents({ op: "decide", runId: answer.id, approve: true })).status,
      409,
    );
  }
  await memoryResult(agents({ ...run, analyze: true }));
  assert.equal(
    (await read()).runs.filter((r) => r.state === "Pending").length,
    1,
  );
  assert.equal((await tasks()).length, 1);
});
test("Agent focus · local model questions honor scope, privacy, usage and advice-only output", async (t) => {
  const seen: string[] = [];
  const provider = fixtureModel((request) => {
    seen.push(JSON.stringify(request));
    return {
      summary: ["Check a disconnected client."],
      ...(seen.length > 1
        ? {
            steps: [
              { phase: "Work", title: "Unexpected", description: "Do this" },
            ],
          }
        : {}),
    };
  });
  const { agents, run, create, tasks, read } = await agentProject(t, provider);
  await create("Offline sync", { owner: "Private name" });
  await create("Unrelated task");
  await memoryResult(agents(aiSettings));
  await memoryResult(agents(run));
  const ask = {
    ...run,
    op: "generate",
    settingsRevision: 1,
    ask: "Which case is missing?",
    direction: "Offline use only",
  };
  assert.equal((await agents({ ...ask, ask: "  " })).status, 400);
  assert.equal(
    (await agents({ ...ask, direction: "a".repeat(601) })).status,
    400,
  );
  await memoryResult(agents(ask));
  assert.match(seen[0], /My question about the task:.*Which case is missing/);
  assert.match(seen[0], /Offline use only/);
  assert.match(seen[0], /Delivery plan/);
  assert.doesNotMatch(seen[0], /Private name|Unrelated task|\{task\}/);
  const answer = (await read()).runs[0];
  assert.equal(answer.state, "Suggested");
  assert.deepEqual(answer.analysis, {
    specialty: "Planner",
    question: ask.ask,
  });
  assert.deepEqual(answer.steps, []);
  assert.equal((await agents(ask)).status, 502);
  assert.equal((await agents(ask)).status, 429);
  assert.equal((await read()).runs.length, 2);
  assert.equal((await tasks()).length, 2);
});

test("Agent focus · model plans reject generic wrappers and existing children", async (t) => {
  const titles = ["Implement Billing", "Email receipts"];
  const { agents, create, run, read } = await agentProject(
    t,
    fixtureModel(() => ({
      summary: ["Proposed steps"],
      steps: [
        {
          title: titles.shift(),
          phase: "Work",
          description: "Document the billing field.",
          example: "Invoice total = 10",
          doneWhen: "Invoice matches the receipt.",
        },
      ],
    })),
  );
  await create("Billing");
  await create("Email receipts", { parentId: 1 });
  await memoryResult(agents(aiSettings));
  for (let i = 0; i < 2; i++) {
    const response = await agents({
      ...run,
      op: "generate",
      settingsRevision: 1,
    });
    assert.equal(response.status, 502);
    assert.match(await response.text(), /repeated/);
  }
  assert.equal((await read()).runs.length, 0);
});
test("Agent focus · a broad claim in a concept needs evidence before implementation", async (t) => {
  const { agents, create, run, read } = await agentProject(t);
  await create("Portable archive", {
    description: "Save a copy on a removable drive with zero downtime.",
  });
  await memoryResult(agents(run));
  const plan = (await read()).runs[0];
  assert.match(plan.steps[0].title, /zero downtime.*Portable archive/);
  assert.match(plan.steps.at(-1)!.title, /evidence.*zero downtime/);
  assert.ok(plan.steps.every((s) => !s.title.startsWith("Implement ")));
});

test("Agent detail · parent-aware planning preserves pending alternatives, checks the relationship and revalidates approval", async (t) => {
  const { agents, create, run, read, call, tasks } = await agentProject(t);
  await create("Travel library", {
    description:
      "People can read and search with zero downtime and no tracking.",
  });
  await create("Research offline access", {
    parentId: 1,
    description: "Explore a library we can design.",
  });
  const child = { ...run, taskId: 2 };
  await memoryResult(agents(child));
  const scoped = { ...child, parentRevision: 1 };
  assert.equal((await agents({ ...run, parentRevision: 1 })).status, 409);
  assert.equal((await agents({ ...scoped, parentRevision: 2 })).status, 409);
  await memoryResult(agents(scoped));
  const [plan, original] = (await read()).runs;
  assert.equal(original.state, "Pending");
  assert.equal(original.parentContext, undefined);
  assert.equal(plan.parentContext?.id, 1);
  assert.equal(plan.steps.length, 3);
  assert.match(plan.steps[0].title, /read and search/);
  assert.match(plan.steps[1].title, /no tracking/);
  assert.match(plan.steps[2].title, /zero downtime/);
  assert.ok(
    plan.steps.every(
      (s) =>
        s.description.includes("Draft · ") &&
        s.description.includes("Done when · "),
    ),
  );
  assert.equal((await agents(scoped)).status, 409);
  await memoryResult(
    call(
      "tasks/1",
      {
        revision: 1,
        description: "People can read while offline without an account.",
      },
      "PATCH",
    ),
  );
  assert.deepEqual(
    (await read()).runs.map((r) => r.stale),
    [true, false],
  );
  assert.equal(
    (await agents({ op: "decide", runId: plan.id, approve: true })).status,
    409,
  );
  await memoryResult(agents({ ...scoped, parentRevision: 2 }));
  const fresh = (await read()).runs[0];
  assert.equal(fresh.steps.length, 2);
  await memoryResult(agents({ op: "decide", runId: fresh.id, approve: true }));
  assert.deepEqual(
    (await tasks()).slice(2).map((t) => t.description),
    fresh.steps.map((s) => s.description),
  );
});
test("Agent detail · local questions use the active parent only when selected and keep unrelated fields private", async (t) => {
  const seen: string[] = [];
  const { agents, create, run, read, tasks } = await agentProject(
    t,
    fixtureModel((request) => {
      seen.push(JSON.stringify(request));
      if (seen.length === 1) return { summary: ["Choose a storage limit."] };
      return {
        summary: ["Scope and constraints"],
        steps: [
          "Which files can users download locally?",
          "What must work without a network?",
        ].map((description, i) => ({
          phase: "Work",
          title: "Record offline decision " + i,
          description,
          example: "Sample offline file " + i,
          doneWhen: "Record the selected behavior " + i,
        })),
      };
    }),
  );
  await create("Trip documents", {
    description: "Users can download locally without a network.",
    owner: "Hidden owner",
  });
  await create("Research storage", { parentId: 1 });
  await create("Unrelated archive", { parentId: 1 });
  await memoryResult(agents(aiSettings));
  const args = { ...run, taskId: 2, op: "generate", settingsRevision: 1 };
  await memoryResult(agents({ ...args, ask: "Which decision is next?" }));
  assert.doesNotMatch(seen[0], /Trip documents/);
  await memoryResult(agents({ ...args, parentRevision: 1 }));
  assert.match(seen[1], /Trip documents/);
  assert.doesNotMatch(seen[1], /Unrelated archive|Hidden owner/);
  const proposal = (await read()).runs[0];
  assert.equal(proposal.steps.length, 2);
  assert.match(
    proposal.steps[1].description,
    /What must work without a network\?/,
  );
  assert.equal((await tasks()).length, 3);
});
test("Agent detail · direct model drafts require a usable example and distinct completion criteria", async (t) => {
  const step = {
    phase: "Work",
    title: "Preserve currency",
    description: "Export a decimal currency amount.",
    example: "A charge of $3.25 exports as 3.25.",
    doneWhen: "The amount survives a CSV round trip.",
  };
  let n = 0;
  const { agents, create, run, read } = await agentProject(
    t,
    fixtureModel(() => ({
      summary: ["Currency check"],
      steps:
        ++n === 1
          ? [{ ...step, example: undefined }]
          : n === 2
            ? [step, { ...step, title: "Other title" }]
            : [step],
    })),
  );
  await create("Export currency");
  await memoryResult(agents({ ...aiSettings, dailyLimit: 3 }));
  const args = { ...run, op: "generate", settingsRevision: 1 };
  for (let i = 0; i < 2; i++) assert.equal((await agents(args)).status, 502);
  await memoryResult(agents(args));
  const plans = (await read()).runs;
  assert.equal(plans.length, 1);
  assert.ok(plans[0].steps[0].description.includes(step.example));
  assert.ok(plans[0].steps[0].description.includes(step.doneWhen));
});

test("Agent revisions · rewrite previews use unsaved text, selected parent and active children without saving", async (t) => {
  let seen = "";
  const { agents, create, run, read, tasks, call } = await agentProject(
    t,
    fixtureModel((request) => {
      seen = JSON.stringify(request);
      return {
        title: "Restore filters",
        description: "Keep the region filter across a reload.",
        example: "Choose West, then reload.",
        doneWhen: "West remains selected.",
      };
    }),
  );
  await create("Reports", {
    description: "Keep state",
    owner: "Private admin",
  });
  await create("Broken list", { description: "Old text", parentId: 1 });
  await create("Remember columns", {
    description: "Restore hidden rows",
    parentId: 2,
  });
  await create("Unrelated data", { parentId: 1 });
  await memoryResult(agents(aiSettings));
  const initial = await tasks();
  const args = {
    ...run,
    taskId: 2,
    op: "generate",
    settingsRevision: 1,
    parentRevision: 1,
    children: [{ id: 3, revision: 1 }],
    rewrite: { title: "Restore view", description: "Region not saved" },
    direction: "Check West",
  };
  for (const id of [1, 2, 4, 100]) {
    assert.equal(
      (await agents({ ...args, children: [{ id, revision: 1 }] })).status,
      409,
    );
  }
  assert.equal((await agents({ ...args, ask: "Anything?" })).status, 400);
  assert.equal(
    (await agents({ ...args, children: [...args.children, ...args.children] }))
      .status,
    409,
  );
  assert.equal((await read()).ai.used, 0);
  const { preview } = await memoryResult<{
    preview: { title: string; description: string };
  }>(agents(args));
  assert.match(seen, /Keep state/);
  assert.match(seen, /Restore hidden rows/);
  assert.match(seen, /Region not saved/);
  assert.match(seen, /Check West/);
  assert.doesNotMatch(seen, /Private admin|Unrelated data|Old text/);
  assert.equal(preview.title, "Restore filters");
  assert.match(preview.description, /West remains selected/);
  assert.deepEqual(await tasks(), initial);
  assert.equal((await read()).runs.length, 0);
  assert.equal((await read()).ai.used, 1);
  await memoryResult(
    call("tasks/3", { revision: 1, title: "Changed" }, "PATCH"),
  );
  assert.equal((await agents(args)).status, 409);
  await memoryResult(
    agents({ ...args, parentRevision: undefined, children: undefined }),
  );
  assert.doesNotMatch(seen, /Keep state|Restore hidden rows/);
});
test("Agent revisions · retry a pending proposal with feedback, preserve it and invalidate competing approvals", async (t) => {
  let seen = "";
  const { agents, create, run, read, tasks } = await agentProject(
    t,
    fixtureModel((request) => {
      seen = JSON.stringify(request);
      return {
        summary: ["Preserve settings"],
        steps: [
          {
            phase: "Work",
            title: "Restore region",
            description: "Keep the region filter across a reload.",
            example: "Choose West, then reload.",
            doneWhen: "West remains selected.",
          },
        ],
      };
    }),
  );
  await create("Reports");
  await create("Fix filters", { parentId: 1 });
  await create("Fix sorting", { parentId: 2 });
  await memoryResult(agents(aiSettings));
  const old = await memoryResult<{ id: number }>(
    agents({ ...run, taskId: 2, parentRevision: 1 }),
  );
  const args = {
    ...run,
    taskId: 2,
    op: "generate",
    settingsRevision: 1,
    retryOf: old.id,
    direction: "Focus on region",
    parentRevision: 1,
    children: [{ id: 3, revision: 1 }],
  };
  assert.equal((await agents({ ...args, direction: undefined })).status, 400);
  assert.equal((await agents({ ...args, retryOf: 2000 })).status, 409);
  assert.equal(
    (await agents({ ...args, parentRevision: undefined })).status,
    409,
  );
  assert.equal(
    (await agents({ ...args, taskId: 3, children: undefined })).status,
    409,
  );
  const next = await memoryResult<{ id: number }>(agents(args));
  assert.match(seen, /Focus on region/);
  assert.match(seen, /Define success for Fix filters/);
  assert.match(seen, /Fix sorting/);
  const versions = (await read()).runs;
  assert.equal(versions[0].revisedFrom, old.id);
  assert.equal(versions[0].subtaskCount, 1);
  assert.deepEqual(
    versions.map((v) => v.state),
    ["Pending", "Superseded"],
  );
  assert.equal(versions[1].supersededBy, next.id);
  assert.deepEqual(versions[0].supersedes, [old.id]);
  assert.equal(
    (await agents({ op: "decide", runId: old.id, approve: true })).status,
    409,
  );
  assert.equal((await tasks()).length, 3);
  await memoryResult(agents({ op: "decide", runId: next.id, approve: true }));
  assert.equal(
    (await agents({ op: "decide", runId: old.id, approve: true })).status,
    409,
  );
  assert.equal((await tasks()).length, 4);
});

const releaseStages = [
  "1. Write inventory specification. Record expected file names. Deliverable: manifest.",
  "2. Design importer. Map identifiers to columns. Depends on stage 1.",
  "3. Draft migration checklist. In parallel with stage 2. Include backups.",
  "4. Import staging data. Depends on stages 2 and 3. Record mismatches.",
  "5. Review permissions. Record a decision before publication.",
  "6. Release inventory. Done when: exports match the reviewed manifest.",
];
const releaseDescription = [
  "Research inventory access. Users can import records with no downtime and no tracking.",
  ...releaseStages,
].join("\n\n");

test("Stage planning · preserve six stages, link branches, reconcile children and retain worker identity", async (t) => {
  const { agents, run, create, tasks, read } = await agentProject(t);
  await create("Research importer", { description: releaseDescription });
  await create("1. Write inventory specification and list expectations", {
    parentId: 1,
    description: "Retain this note",
    priority: "High",
  });
  await create("2. Design importer", { parentId: 1 });
  await create("3. Draft migration checklist", { parentId: 1 });
  await create("4. Import staging data", { parentId: 1 });
  await create("5. Review permissions", { parentId: 1 });
  await create("6. Release inventory", { parentId: 1 });
  const original = await tasks();
  const { id } = await memoryResult<{ id: number }>(agents(run));
  const plan = (await read()).runs[0];
  assert.equal(plan.steps.length, 6);
  assert.deepEqual(
    plan.steps.map((s) => s.needs),
    [[], [0], [0], [1, 2], [3], [4]],
  );
  assert.equal(plan.selfReview?.reviewer, "Reviewer");
  assert.match(plan.selfReview!.coverage, /6 stages/);
  assert.equal(plan.selfReview?.links, 6);
  assert.deepEqual(
    plan.steps.map((s) => s.target?.id),
    [2, 3, 4, 5, 6, 7],
  );
  assert.ok(
    plan.steps.every(
      (s) =>
        s.description.includes("Deliverable · ") &&
        s.description.includes("Done when · "),
    ),
  );
  assert.deepEqual(await tasks(), original);
  const applied = await memoryResult<{ created: number[]; updated: number[] }>(
    agents({ op: "decide", runId: id, approve: true }),
  );
  assert.deepEqual(applied.created, []);
  assert.deepEqual(applied.updated, [2, 3, 4, 5, 6, 7]);
  const after = await tasks();
  assert.equal(after.length, 7);
  assert.match(after[1].description, /Retain this note/);
  assert.equal(after[1].priority, "High");
  assert.equal(after[1].stage, original[1].stage);
  assert.deepEqual(after[4].dependencies, [3, 4]);
  assert.equal(
    (await agents({ op: "decide", runId: id, approve: true })).status,
    409,
  );
  assert.deepEqual(
    (await read()).runs[0].decision?.targets,
    [2, 3, 4, 5, 6, 7],
  );
  await memoryResult(agents(run));
  assert.equal((await read()).runs[0].state, "Suggested");
  assert.deepEqual(await tasks(), after);
});
test("Stage planning · mixed plans reuse completed work, add missing steps and keep the correct approved step links", async (t) => {
  const { agents, run, create, tasks, read } = await agentProject(t);
  await create("Inventory", { description: releaseDescription });
  await create("1. Write inventory specification", {
    parentId: 1,
    stage: "Done",
    description: "Signed off.",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  assert.equal((await read()).runs[0].steps[0].target?.action, "Keep");
  const applied = await memoryResult<{ created: number[] }>(
    agents({ op: "decide", runId: id, approve: true }),
  );
  assert.deepEqual(applied.created, [3, 4, 5, 6, 7]);
  const current = await tasks();
  assert.equal(current[1].revision, 1);
  assert.deepEqual(current[2].dependencies, [2]);
  assert.deepEqual(current[4].dependencies, [3, 4]);
  const approved = (await read()).runs[0];
  assert.deepEqual(approved.decision?.targets, [2, 3, 4, 5, 6, 7]);
  assert.equal(
    workerGraph(approved, [], []).nodes.find((n) => n.id === "step-1")?.taskId,
    3,
  );
});
test("Stage planning · conflicts, cycles, duplicate ordinals and stale edits never partly update a project", async (t) => {
  const { agents, run, create, tasks, read, call } = await agentProject(t);
  await create("Inventory", { description: releaseDescription });
  await create("1. Write inventory specification", { parentId: 1 });
  await create("2. Design importer", { parentId: 1 });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  await memoryResult(
    call("tasks/2", { revision: 1, dependencies: [3] }, "PATCH"),
  );
  assert.equal(
    (await agents({ op: "decide", runId: id, approve: true })).status,
    409,
  );
  const original = await tasks();
  const conflict = await agents(run);
  assert.equal(conflict.status, 409);
  assert.match(await conflict.text(), /cycle/i);
  assert.equal((await read()).runs[0].state, "Superseded");
  assert.deepEqual(await tasks(), original);
  await create("2. Design importer for duplicate", { parentId: 1 });
  assert.equal((await agents(run)).status, 409);
  assert.equal((await tasks()).length, 4);
  await create("Bad refs", {
    description: "1. Start. Depends on stage 2.\n2. Stop.",
  });
  assert.equal((await agents({ ...run, taskId: 5 })).status, 400);
});
test("Stage planning · model enriches each source stage, preserves corrections and blocks missing stages", async (t) => {
  let seen = "",
    n = 0;
  const provider = fixtureModel((req) => {
    seen = JSON.stringify(req);
    return {
      stages: releaseStages.slice(0, ++n === 1 ? 5 : 6).map((_, i) => ({
        number: i + 1,
        deliverable: "Inventory artifact " + (i + 1),
        doneWhen:
          "Confirm the inventory record " + (i + 1) + " matches the sample.",
      })),
    };
  });
  const { create, agents, run, read, tasks } = await agentProject(t, provider);
  await create("Research inventory", { description: releaseDescription });
  await memoryResult(agents(aiSettings));
  const input = {
    ...run,
    op: "generate",
    settingsRevision: 1,
    direction: "1. Preserve the numbered stages\n2. Give testable results.",
  };
  assert.equal((await agents(input)).status, 502);
  assert.equal((await read()).runs.length, 0);
  await memoryResult(agents(input));
  const plan = (await read()).runs[0];
  assert.match(seen, /Preserve the numbered stages/);
  assert.doesNotMatch(seen, /exactly one short question|Give 1.5 steps/);
  assert.equal(plan.steps.length, 6);
  assert.match(plan.steps[3].description, /Record mismatches/);
  assert.match(plan.steps[3].description, /Inventory artifact 4/);
  assert.deepEqual(plan.steps[3].needs, [1, 2]);
  assert.equal((await tasks()).length, 1);
});
test("Stage planning · directed model plans use explicit dependencies instead of phase-wide barriers", async (t) => {
  const provider = fixtureModel(() => ({
    summary: ["Import plan"],
    steps: [[], [], [1], [2, 3]].map((after, i) => ({
      phase: "Work",
      title: "Import " + i,
      description: "Import region " + i,
      example: "Sample office " + i,
      doneWhen: "Confirmed record " + i,
      after,
    })),
  }));
  const { create, agents, run, read } = await agentProject(t, provider);
  await create("Load offices", {
    description: "Research tools. Users can import offices without tracking.",
  });
  await memoryResult(agents(aiSettings));
  await memoryResult(
    agents({
      ...run,
      op: "generate",
      settingsRevision: 1,
      direction: "Create actionable assignments, not questions.",
    }),
  );
  assert.deepEqual(
    (await read()).runs[0].steps.map((s) => s.needs),
    [[], [], [0], [1, 2]],
  );
});

test("Stage planning · replace approved details while preserving manual notes", async (t) => {
  const { create, agents, run, call, tasks, read } = await agentProject(t);
  await create("Importer", { description: releaseDescription });
  await create("1. Write inventory specification", {
    parentId: 1,
    description: "Private manual note.",
  });
  const first = await memoryResult<{ id: number }>(agents(run));
  await memoryResult(agents({ op: "decide", runId: first.id, approve: true }));
  await memoryResult(
    call(
      "tasks/1",
      {
        revision: 1,
        description: releaseDescription.replace("manifest.", "file register."),
      },
      "PATCH",
    ),
  );
  const next = await memoryResult<{ id: number }>(
    agents({ ...run, revision: 2 }),
  );
  const [pending, original] = (await read()).runs;
  assert.equal(original.state, "Approved");
  assert.equal(pending.steps[0].target?.action, "Update");
  assert.doesNotMatch(JSON.stringify(pending.steps), /Private manual/);
  assert.equal(pending.steps[1].target?.action, "Keep");
  await memoryResult(agents({ op: "decide", runId: next.id, approve: true }));
  const children = await tasks();
  assert.equal(children.length, 7);
  assert.match(
    children[1].description,
    /^Private manual note\.[\s\S]*file register/,
  );
  assert.doesNotMatch(children[1].description, /manifest/);
});
test("Stage planning · draft from a manual answer once and retain the answer as advice", async (t) => {
  let seen = "";
  const provider = fixtureModel((request) => {
    seen = JSON.stringify(request);
    return seen.includes("Check a disconnected client.")
      ? {
          summary: ["Offline"],
          steps: [
            {
              title: "Replay offline queue on reconnect",
              phase: "Verify",
              description: "Check the offline queue.",
              example: "Save a record while offline.",
              doneWhen: "The queue empties on reconnect.",
            },
          ],
        }
      : { summary: ["Check a disconnected client."] };
  });
  const { agents, run, create, read, tasks } = await agentProject(t, provider);
  await create("Offline sync");
  await memoryResult(agents(aiSettings));
  const request = { ...run, op: "generate", settingsRevision: 1 };
  const answer = await memoryResult<{ id: number }>(
    agents({ ...request, ask: "Which case is missing?" }),
  );
  const draft = {
    ...request,
    retryOf: answer.id,
    direction: "Use this answer for a test plan.",
  };
  await memoryResult(agents(draft));
  assert.match(seen, /Which case is missing/);
  assert.match(seen, /Check a disconnected client/);
  assert.match(seen, /Use answer as the starting point/);
  const [pending, advice] = (await read()).runs;
  assert.equal(pending.answerFrom, answer.id);
  assert.equal(pending.state, "Pending");
  assert.equal(advice.state, "Suggested");
  assert.equal((await agents(draft)).status, 409);
  assert.equal((await tasks()).length, 1);
});
test("Stage planning · reject unsafe matches and completed gates with unfinished prerequisites", async (t) => {
  const { create, agents, run } = await agentProject(t);
  await create("Settings", {
    description: "1. Review payment settings\n2. Release",
  });
  await create("1. Review privacy settings", { parentId: 1 });
  assert.equal((await agents(run)).status, 409);
  await create("Release", { description: releaseDescription });
  await create("5. Review permissions", { parentId: 3, stage: "Done" });
  assert.equal((await agents({ ...run, taskId: 3 })).status, 409);
});
test("Stage planning · an edited scheduled task receives a replacement and nested lists stay in their stage", async (t) => {
  const { a, create, agents, read, call } = await agentProject(t);
  const body = {
    ...fromTemplate(0),
    onCreate: true,
    everyHours: 1,
    cooldown: 5,
    dailyLimit: 2,
  };
  const clock = Date.now();
  await memoryResult(agents({ op: "agent", id: "planner", version: 1, body }));
  await create("Import", {
    description:
      "1. Create CSV. Deliverable: items.csv.\nAcceptance criteria:\n  1. Valid header\n  2. No empty rows\n2. Verify import",
  });
  const [plan] = (await read()).runs;
  assert.equal(plan.steps.length, 2);
  assert.match(plan.steps[0].description, /Deliverable · items\.csv/);
  await memoryResult(
    call("tasks/1", { revision: 1, title: "Revised import" }, "PATCH"),
  );
  const advance = t.mock.method(Date, "now", () => clock + 3700000);
  try {
    a.tickAgents();
  } finally {
    advance.mock.restore();
  }
  const [replacement, old] = (await read()).runs;
  assert.equal(replacement.state, "Pending");
  assert.equal(old.state, "Superseded");
  assert.equal(old.supersededBy, replacement.id);
});

test("Stage planning · retry preserves pending work on failure and supersedes it on a successful no-change result", async (t) => {
  let attempt = 0;
  const provider = fixtureModel(() => {
    attempt++;
    return {
      stages: [1, 2].slice(0, attempt === 3 ? 1 : 2).map((number) => ({
        number,
        deliverable:
          (attempt === 2 ? "Revised" : "Original") + " record " + number,
        doneWhen: "The sample matches column " + number + ".",
      })),
    };
  });
  const { create, agents, run, tasks, read } = await agentProject(t, provider);
  await create("Columns", {
    description: "1. Document amount\n2. Validate total",
  });
  await memoryResult(agents({ ...aiSettings, dailyLimit: 4 }));
  const request = { ...run, op: "generate", settingsRevision: 1 };
  const first = await memoryResult<{ id: number }>(agents(request));
  await memoryResult(agents({ op: "decide", runId: first.id, approve: true }));
  const before = await tasks();
  const second = await memoryResult<{ id: number }>(agents(request));
  const retry = {
    ...request,
    retryOf: second.id,
    direction: "Use the original records.",
  };
  assert.equal((await agents(retry)).status, 502);
  assert.equal((await read()).runs[0].state, "Pending");
  const last = await memoryResult<{ id: number }>(agents(retry));
  const [advice, old] = (await read()).runs;
  assert.equal(advice.state, "Suggested");
  assert.equal(old.state, "Superseded");
  assert.equal(old.supersededBy, last.id);
  assert.equal(
    (await agents({ op: "decide", runId: second.id, approve: true })).status,
    409,
  );
  assert.deepEqual(await tasks(), before);
});

test("Plan workflow · parent bulk changes reject unrelated or stale selections and restore only selected children", async (t) => {
  const { create, call, tasks } = await agentProject(t);
  await create("Root");
  await create("Child A", { parentId: 1 });
  await create("Child B", { parentId: 1 });
  await create("Nested", { parentId: 2 });
  const before = await tasks();
  const bulk = (ids: number[], action: string, revision = 1) =>
    call("tasks/batch", {
      projectId: 1,
      parentId: 1,
      action,
      tasks: ids.map((id) => ({ id, revision })),
    });
  for (const wrong of [1, 4])
    assert.equal((await bulk([2, wrong], "trash")).status, 409);
  assert.deepEqual(await tasks(), before);
  await memoryResult(bulk([2, 3], "archive"));
  assert.deepEqual(
    (await tasks()).map((t) => t.id),
    [1, 4],
  );
  await memoryResult(bulk([2, 3], "restore", 2));
  assert.equal((await bulk([2, 3], "trash")).status, 409);
  await memoryResult(bulk([2, 3], "trash", 3));
  assert.deepEqual(
    (await tasks()).map((t) => t.id),
    [1, 4],
  );
  await memoryResult(bulk([2, 3], "restore", 4));
  assert.deepEqual(
    (await tasks()).map((t) => t.id),
    [1, 2, 3, 4],
  );
});
test("Plan workflow · Board destination applies only to newly created tasks", async (t) => {
  const { agents, create, read, run, tasks } = await agentProject(t);
  await create("Inventory", { description: releaseDescription });
  await create("1. Write inventory specification", {
    parentId: 1,
    stage: "In Progress",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  const approval = { op: "decide", runId: id, approve: true };
  assert.equal(
    (await agents({ ...approval, destination: "Done" })).status,
    400,
  );
  await memoryResult(agents({ ...approval, destination: "To Do" }));
  const [approved] = (await read()).runs;
  assert.equal(approved.decision?.destination, "To Do");
  assert.equal(approved.decision?.created.length, 5);
  const applied = await tasks();
  assert.equal(applied[1].stage, "In Progress");
  assert.ok(applied.slice(2).every((x) => x.stage === "To Do"));
});

test("Plan workflow · source deliverables are canonical, decisions allow no-go and revisions confirm changed assumptions", async (t) => {
  let seen = "";
  const provider = fixtureModel((request) => {
    seen = JSON.stringify(request);
    return {
      stages: [
        {
          number: 1,
          deliverable: "Another report",
          doneWhen: "Signed off by the project lead.",
        },
        {
          number: 2,
          deliverable: "Decision register",
          doneWhen: "Formal clearance is granted.",
        },
      ],
    };
  });
  const { agents, run, create, read, tasks } = await agentProject(t, provider);
  await create("Library", { description: "Assumption: English only." });
  await create("Transfer", {
    parentId: 1,
    description:
      "Baseline: export only.\n1. List reports. Deliverable: items.csv. Open question: Include dates?\n2. Readiness gate. Make a go/no-go decision.",
  });
  await memoryResult(agents(aiSettings));
  const start = { ...run, taskId: 2, parentRevision: 1 };
  const before = await tasks();
  const old = await memoryResult<{ id: number }>(agents(start));
  const first = (await read()).runs[0];
  assert.deepEqual(
    first.assumptions?.map((a) => a.source),
    ["Task", "Parent"],
  );
  const request = {
    ...start,
    op: "generate",
    retryOf: old.id,
    direction: "Use the updated scope.",
    settingsRevision: 1,
  };
  assert.equal(
    (await agents({ ...request, scopeEdits: [{ index: 5, text: "bad" }] }))
      .status,
    409,
  );
  const next = await memoryResult<{ id: number }>(
    agents({
      ...request,
      scopeEdits: [{ index: 0, text: "Include import and export." }],
    }),
  );
  const [plan] = (await read()).runs;
  assert.match(seen, /Include import and export/);
  assert.equal(plan.assumptions?.at(-1)?.source, "User");
  assert.equal(plan.assumptions?.at(-1)?.replaces, "Baseline: export only.");
  const [list, gate] = plan.steps;
  assert.equal(list.description.match(/items\.csv/g)?.length, 1);
  assert.equal(list.content?.deliverable, "items.csv");
  assert.deepEqual(list.content?.questions, ["Include dates?"]);
  assert.doesNotMatch(list.description, /project lead|Another report/);
  assert.doesNotMatch(gate.description, /granted/);
  assert.match(gate.content!.acceptance, /revise, defer or stop/);
  const decide = { op: "decide", runId: next.id, approve: true };
  assert.equal((await agents(decide)).status, 409);
  assert.deepEqual(await tasks(), before);
  await memoryResult(agents({ ...decide, confirmed: true }));
  assert.equal((await read()).runs[0].decision?.assumptionsConfirmed, true);
  assert.deepEqual((await tasks()).slice(0, 2), before);
});

test("Plan workflow · optional independent critique uses a separate limited local attempt and never changes a pending proposal", async (t) => {
  let sent = "";
  const provider = fixtureModel((request) => {
    sent = JSON.stringify(request);
    return {
      summary: [
        "Step 2 requires an undocumented signature. Record the decision instead.",
      ],
    };
  });
  const { agents, create, run, tasks, read, call } = await agentProject(
    t,
    provider,
  );
  await create("Parent", { description: "Retain the original archive" });
  await create("Import", { parentId: 1, description: releaseDescription });
  await create("Unrelated project information");
  await memoryResult(agents({ ...aiSettings, dailyLimit: 1 }));
  const { id } = await memoryResult<{ id: number }>(
    agents({ ...run, taskId: 2, parentRevision: 1 }),
  );
  const request = {
    ...run,
    taskId: 2,
    op: "generate",
    settingsRevision: 1,
    critiqueOf: id,
    parentRevision: 1,
  };
  const original = await read(),
    before = await tasks();
  assert.equal((await agents({ ...request, ask: "Skip review" })).status, 400);
  assert.equal(
    (await agents({ ...request, parentRevision: undefined })).status,
    409,
  );
  assert.equal((await agents({ ...request, taskId: 3 })).status, 409);
  assert.equal((await read()).ai.used, 0);
  const result = await memoryResult<{ findings: string[] }>(agents(request));
  assert.match(result.findings[0], /signature/);
  assert.match(sent, /Independently review/);
  assert.match(sent, /Never certify safety/);
  assert.match(sent, /Retain the original archive/);
  assert.doesNotMatch(sent, /Unrelated project information/);
  assert.deepEqual((await read()).runs, original.runs);
  assert.equal((await read()).ai.used, 1);
  assert.equal((await agents(request)).status, 429);
  assert.deepEqual(await tasks(), before);
  await memoryResult(
    call("tasks/2", { revision: 1, title: "Edited import" }, "PATCH"),
  );
  assert.equal((await agents({ ...request, revision: 2 })).status, 409);
});

test("Plan workflow · selective approval requires prerequisite closure and preserves graph indices across gaps", async (t) => {
  const { agents, run, tasks, read, create } = await agentProject(t);
  await create("Transfer", {
    description:
      "1. Inventory records.\n2. Check access.\n3. Map columns. In parallel with stage 2.\n4. Review both branches.",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  const approval = { op: "decide", runId: id, approve: true };
  for (const include of [[], [1], [0, 2, 3], [0, 0], [8]]) {
    assert.ok(
      [400, 409].includes((await agents({ ...approval, include })).status),
    );
    assert.equal((await tasks()).length, 1);
  }
  await memoryResult(agents({ ...approval, include: [0, 2] }));
  const [record] = (await read()).runs;
  assert.deepEqual(record.decision?.targets, [2, null, 3, null]);
  assert.deepEqual(record.decision?.skipped, [1, 3]);
  const graph = workerGraph(record, [], []);
  assert.equal(graph.nodes.find((n) => n.id === "step-2")?.taskId, 3);
  assert.equal(graph.nodes.find((n) => n.id === "step-1")?.taskId, undefined);
  assert.deepEqual((await tasks())[2].dependencies, [2]);
  assert.equal((await agents(approval)).status, 409);
});
test("Plan workflow · revise an approved plan and preserve completed work and skipped updates", async (t) => {
  const provider = fixtureModel(() => ({
    stages: [1, 2, 3].map((number) => ({
      number,
      deliverable: "New sample " + number,
      doneWhen: "Check sample " + number + " against source.",
    })),
  }));
  const { agents, run, tasks, read, create, call } = await agentProject(
    t,
    provider,
  );
  await create("Inventories", {
    description:
      "1. Export records.\n2. Import records.\n3. Validate importer.",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  await memoryResult(agents({ op: "decide", runId: id, approve: true }));
  await memoryResult(call("tasks/2", { revision: 1, stage: "Done" }, "PATCH"));
  const before = await tasks();
  await memoryResult(agents(aiSettings));
  const args = {
    ...run,
    op: "generate",
    retryOf: id,
    settingsRevision: 1,
    direction: "Use concrete examples",
  };
  const next = await memoryResult<{ id: number }>(agents(args));
  const [plan, original] = (await read()).runs;
  assert.equal(original.state, "Approved");
  assert.equal(plan.revisedFrom, id);
  assert.equal(plan.steps[0].target?.action, "Keep");
  assert.equal((await agents(args)).status, 409);
  const approve = { op: "decide", runId: next.id, approve: true };
  assert.equal((await agents({ ...approve, include: [0] })).status, 409);
  assert.equal((await agents({ ...approve, include: [2] })).status, 409);
  await memoryResult(agents({ ...approve, include: [1] }));
  const after = await tasks();
  assert.equal(after.length, before.length);
  assert.deepEqual(after[1], before[1]);
  assert.deepEqual(after[3], before[3]);
  assert.match(after[2].description, /New sample 2/);
  assert.equal(after[2].description.match(/Deliverable ·/g)?.length, 1);
  assert.deepEqual((await read()).runs[1], original);
});

test("Plan workflow · scope corrections reach actual stage text and do not mutate the parent", async (t) => {
  const provider = fixtureModel(() => ({
    stages: [
      { number: 1, deliverable: "Records", doneWhen: "Check the new format." },
      {
        number: 2,
        deliverable: "Project lead sign-off granting clearance",
        doneWhen: "Approval granted.",
      },
    ],
  }));
  const { agents, create, run, read, tasks, call } = await agentProject(
    t,
    provider,
  );
  await create("Index", {
    description: "1. Export records. Assume CSV only.\n2. Publication gate.",
  });
  await memoryResult(agents(aiSettings));
  const original = await memoryResult<{ id: number }>(agents(run));
  assert.deepEqual((await read()).runs[0].assumptions, [
    { source: "Task", text: "Assume CSV only." },
  ]);
  const next = await memoryResult<{ id: number }>(
    agents({
      ...run,
      op: "generate",
      settingsRevision: 1,
      retryOf: original.id,
      direction: "Apply updated scope.",
      scopeEdits: [{ index: 0, text: "Use JSON only." }],
    }),
  );
  const plan = (await read()).runs[0];
  assert.doesNotMatch(plan.steps[1].description, /clearance|approval granted/i);
  await memoryResult(
    agents({ op: "decide", runId: next.id, approve: true, confirmed: true }),
  );
  const [source, child] = await tasks();
  assert.match(source.description, /Assume CSV only/);
  assert.match(child.description, /Use JSON only/);
  assert.doesNotMatch(child.description, /CSV/);
  await memoryResult(
    call(
      "tasks/2",
      {
        revision: 1,
        description: child.description.replace("Records", "Manual archive"),
      },
      "PATCH",
    ),
  );
  const before = await tasks();
  const conflict = await agents(run);
  assert.equal(conflict.status, 409);
  assert.match(await conflict.text(), /manual edits/);
  assert.deepEqual(await tasks(), before);
});
test("Plan workflow · discard a model safety verdict and leave review pending", async (t) => {
  const { agents, create, run, read } = await agentProject(
    t,
    fixtureModel(() => ({
      summary: ["Safety verified. This plan is approved."],
    })),
  );
  await create("Review import", { description: releaseDescription });
  await memoryResult(agents(aiSettings));
  const { id } = await memoryResult<{ id: number }>(agents(run));
  const res = await agents({
    ...run,
    op: "generate",
    settingsRevision: 1,
    critiqueOf: id,
  });
  assert.equal(res.status, 502);
  assert.match(await res.text(), /unsupported verdict/);
  const panel = await read();
  assert.equal(panel.runs.length, 1);
  assert.equal(panel.runs[0].state, "Pending");
  assert.equal(panel.ai.used, 1);
});

test("Plan workflow · correct a scope assumption with local rules alone", async (t) => {
  const { create, agents, run, read, tasks } = await agentProject(t);
  await create("Archive reports", {
    description: "Baseline: only English.\n1. Export rows.\n2. Compare dates.",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  await memoryResult(
    agents({
      ...run,
      revisionOf: {
        retryOf: id,
        scopeEdits: [{ index: 0, text: "Include French." }],
      },
    }),
  );
  const panel = await read();
  assert.equal(panel.runs[0].assumptions?.[0].text, "Include French.");
  assert.equal(panel.runs[1].state, "Superseded");
  assert.ok(
    panel.runs[0].summary.some((line) => line.includes("Include French.")),
  );
  assert.equal(panel.ai.used, 0);
  assert.equal((await tasks()).length, 1);
});

test("Plan workflow · swapping two assumptions changes each instruction exactly once", async (t) => {
  const { create, agents, run, read } = await agentProject(t);
  await create("Migration", {
    description:
      "1. Export records. Assume CSV.\n2. Check results. Assume JSON.",
  });
  const { id } = await memoryResult<{ id: number }>(agents(run));
  await memoryResult(
    agents({
      ...run,
      revisionOf: {
        retryOf: id,
        scopeEdits: [
          { index: 0, text: "Assume JSON." },
          { index: 1, text: "Assume CSV." },
        ],
      },
    }),
  );
  const [revised] = (await read()).runs;
  assert.equal(
    revised.steps[0].content?.instructions,
    "Export records. Assume JSON.",
  );
  assert.equal(
    revised.steps[1].content?.instructions,
    "Check results. Assume CSV.",
  );
  assert.equal(revised.assumptions?.length, 2);
});
