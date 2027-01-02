import {
  createHash,
  createHmac,
  createPrivateKey,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { readJSON } from "./ai";
import { Invalid } from "./identity";
import type { Candidate, Library } from "../src/repositories";

export type SessionGrant = { token: string; account: string; expires: number };
export type Metadata = {
  name: string;
  branch: string;
  sha: string;
  private: boolean;
  permissions: string;
  rate?: Library["rate"];
};
export type GitHub = {
  installUrl: string;
  interval: number;
  authorize: (callback: string, state: string, verifier: string) => string;
  exchange: (
    callback: string,
    code: string,
    verifier: string,
  ) => Promise<SessionGrant>;
  list: (token: string) => Promise<Candidate[]>;
  admin: (token: string, repo: Candidate) => Promise<boolean>;
  sync: (repo: Candidate) => Promise<Metadata>;
  file: (
    token: string,
    repo: Candidate,
    sha: string,
    path: string,
  ) => Promise<string>;
  validateHook?: (raw: Buffer, signature: string) => boolean;
};

const id = z.number().int().positive();
const repoSchema = z.object({
  id,
  full_name: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .refine((name) => name.split("/").every((s) => s !== "." && s !== "..")),
});
const api = "https://api.github.com";
const login = "https://github.com/login/oauth";
const base64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
export class GitHubError extends Invalid {
  constructor(
    message = "GitHub is unavailable. Retry or authorize the app again.",
    public rate?: Library["rate"],
  ) {
    super(message, 502);
  }
}
export function githubApp(
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
): GitHub | undefined {
  const client = env.RELAY_GITHUB_APP_CLIENT_ID,
    secret = env.RELAY_GITHUB_APP_CLIENT_SECRET,
    keyPath = env.RELAY_GITHUB_APP_KEY_FILE,
    slug = env.RELAY_GITHUB_APP_SLUG,
    hook = env.RELAY_GITHUB_WEBHOOK_SECRET;
  if (!client && !secret && !keyPath && !slug && !hook) return;
  const minutes = Number(env.RELAY_GITHUB_SYNC_MINUTES ?? 15);
  if (
    !client ||
    !secret ||
    !keyPath ||
    !slug ||
    !/^[-a-zA-Z0-9]+$/.test(slug) ||
    !Number.isInteger(minutes) ||
    minutes < 5 ||
    minutes > 1440 ||
    (hook !== undefined && hook.length < 32)
  )
    throw Error("Check Relay GitHub App settings and sync interval.");
  const key = createPrivateKey(readFileSync(keyPath));
  if (key.asymmetricKeyType !== "rsa")
    throw Error("Use a GitHub App RSA private key.");
  function jwt() {
    const now = Math.floor(Date.now() / 1000);
    const data =
      base64({ alg: "RS256", typ: "JWT" }) +
      "." +
      base64({ iat: now - 60, exp: now + 480, iss: client });
    return (
      data +
      "." +
      sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")
    );
  }
  async function call(
    path: string,
    token?: string,
    body?: unknown,
    accept = "application/vnd.github+json",
  ) {
    try {
      const response = await send(
        token ? api + path : login + "/access_token",
        {
          method: body ? "POST" : "GET",
          headers: {
            Accept: token ? accept : "application/json",
            "User-Agent": "Relay-Workspace",
            ...(token
              ? {
                  Authorization: "Bearer " + token,
                  "X-GitHub-Api-Version": "2022-11-28",
                }
              : {}),
            ...(body ? { "content-type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(12000),
        },
      );
      const h = response.headers;
      const rate = h.has("x-ratelimit-limit")
        ? {
            limit: Number(h.get("x-ratelimit-limit")),
            remaining: Number(h.get("x-ratelimit-remaining")),
            reset: Number(h.get("x-ratelimit-reset")) * 1000,
          }
        : undefined;
      if (!response.ok) {
        await response.body?.cancel();
        if (rate?.remaining === 0 || response.status === 429)
          throw new GitHubError(
            "GitHub rate limit reached. Wait for reset.",
            rate,
          );
        if (
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404
        )
          throw new GitHubError(
            "GitHub access unavailable. Check installation, permissions or file path.",
            rate,
          );
        if (response.status === 409)
          throw new GitHubError(
            "No readable default branch. Check for an empty repository.",
            rate,
          );
        throw new GitHubError(undefined, rate);
      }
      return { data: await readJSON(response), rate };
    } catch (e) {
      if (e instanceof GitHubError) throw e;
      throw new GitHubError();
    }
  }
  async function pages<T>(
    path: string,
    field: string,
    schema: z.ZodType<T>,
    token: string,
  ) {
    const result: T[] = [];
    for (let page = 1; page <= 10; page++) {
      const { data } = await call(path + "?per_page=100&page=" + page, token);
      const res = z
        .object({ total_count: z.number().int().nonnegative() })
        .catchall(z.unknown())
        .parse(data);
      const rows = z.array(schema).parse(res[field]);
      result.push(...rows);
      if (result.length >= res.total_count) return result;
    }
    throw new GitHubError(
      "Too many GitHub results. Limit the app to selected repositories.",
    );
  }
  async function identify(token: string, r: Candidate) {
    const { data } = await call("/repos/" + r.name, token);
    const info = repoSchema
      .extend({
        private: z.boolean(),
        default_branch: z.string().min(1),
        permissions: z.object({ admin: z.boolean() }).optional(),
      })
      .parse(data);
    if (info.id !== r.github)
      throw new GitHubError("Repository identity changed. Reconnect it.");
    return info;
  }
  return {
    interval: minutes * 60000,
    installUrl: "https://github.com/apps/" + slug + "/installations/new",
    authorize: (callback, state, verifier) =>
      login +
      "/authorize?" +
      new URLSearchParams({
        client_id: client,
        redirect_uri: callback,
        state,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      }),
    async exchange(callback, code, verifier) {
      const { data } = await call("", undefined, {
        client_id: client,
        client_secret: secret,
        code,
        redirect_uri: callback,
        code_verifier: verifier,
      });
      const auth = z
        .object({ access_token: z.string().min(1), expires_in: id.optional() })
        .parse(data);
      const profile = await call("/user", auth.access_token);
      return {
        token: auth.access_token,
        account: String(z.object({ id }).parse(profile.data).id),
        expires: Date.now() + Math.min(28800, auth.expires_in ?? 28800) * 1000,
      };
    },
    async list(token) {
      const installs = await pages(
        "/user/installations",
        "installations",
        z.object({ id, suspended_at: z.string().nullable().optional() }),
        token,
      );
      const result: Candidate[] = [];
      const active = installs.filter((i) => !i.suspended_at);
      if (active.length > 30)
        throw new GitHubError("Too many installations for this Relay server.");
      for (const i of active) {
        const repos = await pages(
          "/user/installations/" + i.id + "/repositories",
          "repositories",
          repoSchema,
          token,
        );
        for (const r of repos)
          result.push({ github: r.id, installation: i.id, name: r.full_name });
      }
      return result;
    },
    async admin(token, r) {
      return !!(await identify(token, r)).permissions?.admin;
    },
    async sync(r) {
      const { data } = await call(
        "/app/installations/" + r.installation + "/access_tokens",
        jwt(),
        { repository_ids: [r.github], permissions: { contents: "read" } },
      );
      const { token, permissions } = z
        .object({
          token: z.string().min(1),
          permissions: z.record(z.string(), z.string()),
        })
        .parse(data);
      if (
        permissions.contents !== "read" ||
        Object.values(permissions).some((v) => v !== "read")
      )
        throw new GitHubError("Check read-only installation permissions.");
      // Resolve the current name through the scoped token, including after renames.
      const scoped = await call("/installation/repositories?per_page=2", token);
      const [only] = z
        .object({
          total_count: z.literal(1),
          repositories: z.array(repoSchema).length(1),
        })
        .parse(scoped.data).repositories;
      if (only.id !== r.github) throw new GitHubError();
      const info = await identify(token, { ...r, name: only.full_name });
      const ref = await call(
        "/repos/" +
          info.full_name +
          "/git/ref/heads/" +
          info.default_branch.split("/").map(encodeURIComponent).join("/"),
        token,
      );
      const sha = z
        .object({
          object: z.object({
            type: z.literal("commit"),
            sha: z.string().regex(/^[0-9a-f]{40}$/),
          }),
        })
        .parse(ref.data).object.sha;
      return {
        name: info.full_name,
        branch: info.default_branch,
        sha,
        private: info.private,
        permissions: JSON.stringify(Object.entries(permissions).sort()),
        rate: ref.rate,
      };
    },
    async file(token, r, sha, path) {
      await identify(token, r);
      const { data } = await call(
        "/repos/" +
          r.name +
          "/contents/" +
          path.split("/").map(encodeURIComponent).join("/") +
          "?ref=" +
          sha,
        token,
      );
      const parsed = z
        .object({
          type: z.literal("file"),
          encoding: z.literal("base64"),
          size: z.number().int().min(0).max(65536),
          content: z.string(),
          path: z.literal(path),
        })
        .safeParse(data);
      if (!parsed.success)
        throw new Invalid("Choose a UTF-8 text file up to 64 KiB.");
      const bytes = Buffer.from(parsed.data.content, "base64");
      if (bytes.length !== parsed.data.size || bytes.includes(0))
        throw new Invalid("Choose a UTF-8 text file up to 64 KiB.");
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Invalid("This file is not UTF-8 text.");
      }
    },
    validateHook: hook
      ? (raw, signature) =>
          /^sha256=[0-9a-f]{64}$/.test(signature) &&
          timingSafeEqual(
            createHmac("sha256", hook).update(raw).digest(),
            Buffer.from(signature.slice(7), "hex"),
          )
      : undefined,
  };
}
