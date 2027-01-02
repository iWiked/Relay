import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { githubApp } from "../server/github";
import { Invalid } from "../server/identity";

test("GitHub App · opt-in configuration, user authorization, scoped installation token and plain text", async (t) => {
  assert.equal(githubApp({}), undefined);
  assert.throws(
    () => githubApp({ RELAY_GITHUB_APP_CLIENT_ID: "only" }),
    /Check Relay/,
  );
  const dir = mkdtempSync(join(tmpdir(), "relay-gh-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const key = join(dir, "test.pem");
  writeFileSync(
    key,
    generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
      type: "pkcs8",
      format: "pem",
    }),
  );
  const fixture = { id: 77, full_name: "example/ui" };
  const sha = "a".repeat(40),
    hook = "example-test-hook-".repeat(3);
  const replies: unknown[] = [
    { access_token: "personal", expires_in: 3600 },
    { id: 15 },
    { total_count: 1, installations: [{ id: 22 }] },
    { total_count: 1, repositories: [fixture] },
    { token: "app", permissions: { contents: "read", metadata: "read" } },
    { total_count: 1, repositories: [fixture] },
    { ...fixture, default_branch: "stable/test", private: true },
    { object: { type: "commit", sha } },
    { ...fixture, default_branch: "stable/test", private: true },
    {
      type: "file",
      path: "src/home page.md",
      encoding: "base64",
      size: 5,
      content: "aGVsbG8=",
    },
    { ...fixture, default_branch: "stable/test", private: true },
    {
      type: "file",
      path: "binary",
      encoding: "base64",
      size: 2,
      content: "AAA=",
    },
  ];
  const calls: { url: string; opts: RequestInit }[] = [];
  const gh = githubApp(
    {
      RELAY_GITHUB_APP_CLIENT_ID: "app-id",
      RELAY_GITHUB_APP_CLIENT_SECRET: "secret",
      RELAY_GITHUB_APP_SLUG: "example",
      RELAY_GITHUB_APP_KEY_FILE: key,
      RELAY_GITHUB_WEBHOOK_SECRET: hook,
    },
    async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      return Response.json(replies.shift(), {
        headers: {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4990",
          "x-ratelimit-reset": "1000",
        },
      });
    },
  )!;
  const callback = "http://127.0.0.1:4321/github/relay/callback";
  const url = new URL(gh.authorize(callback, "state", "verifier"));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("state"), "state");
  assert.equal(url.searchParams.get("redirect_uri"), callback);
  assert.doesNotMatch(url.href, /secret|verifier/);
  const grant = await gh.exchange(callback, "code", "verifier");
  assert.equal(grant.account, "15");
  assert.equal(
    JSON.parse(String(calls[0].opts.body)).code_verifier,
    "verifier",
  );
  const [repo] = await gh.list(grant.token);
  assert.deepEqual(repo, { installation: 22, github: 77, name: "example/ui" });
  const info = await gh.sync(repo);
  assert.equal(info.sha, sha);
  assert.equal(info.rate?.remaining, 4990);
  assert.deepEqual(JSON.parse(String(calls[4].opts.body)), {
    repository_ids: [77],
    permissions: { contents: "read" },
  });
  assert.equal(
    new Headers(calls[5].opts.headers).get("Authorization"),
    "Bearer app",
  );
  assert.match(calls[7].url, /git\/ref\/heads\/stable\/test$/);
  assert.equal(
    await gh.file(grant.token, repo, sha, "src/home page.md"),
    "hello",
  );
  assert.equal(
    new Headers(calls[9].opts.headers).get("Authorization"),
    "Bearer personal",
  );
  assert.ok(calls[9].url.endsWith("/contents/src/home%20page.md?ref=" + sha));
  await assert.rejects(gh.file(grant.token, repo, sha, "binary"), Invalid);
  assert.ok(calls.every((c) => c.opts.redirect === "error"));
  assert.equal(calls.filter((c) => c.opts.method !== "GET").length, 2);
  const payload = Buffer.from('{"id":22}');
  const signature =
    "sha256=" + createHmac("sha256", hook).update(payload).digest("hex");
  assert.equal(gh.validateHook!(payload, signature), true);
  assert.equal(gh.validateHook!(Buffer.from("changed"), signature), false);
  assert.equal(gh.validateHook!(payload, "bad"), false);
});
