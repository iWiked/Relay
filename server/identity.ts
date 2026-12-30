import { betterAuth } from "better-auth";
import { googlePrompt } from "./google";
import { providerConfig, savedProviders } from "./providers";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { validUsername } from "../src/username";
import { twoFactor, username } from "better-auth/plugins";
import type Database from "better-sqlite3";
import type { Express, Request } from "express";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import nodemailer from "nodemailer";

export class Invalid extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export type Mail = { email: string; subject: string; url: string };
export type Config = {
  secret: string;
  baseURL: string;
  deliver: (msg: Mail) => Promise<void>;
  local?: boolean;
  inbox?: string;
  claim?: string;
  providers?: Record<string, { clientId: string; clientSecret: string }>;
};
export type Actor = {
  id: string;
  email: string;
  name: string;
  mfa: boolean;
  session: string;
  created: number;
};
function key(path: string) {
  if (!existsSync(path))
    writeFileSync(path, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  return readFileSync(path, "utf8").trim();
}
export function localConfig(port: number): Config {
  const baseURL = "http://127.0.0.1:" + port;
  const env = process.env;
  const { providers, inbox, deliver } = providerConfig({
    ...savedProviders(),
    ...env,
  });
  if (deliver && env.SMTP_URL)
    throw Error("Choose Resend or SMTP for email delivery.");
  const smtp = env.SMTP_URL && nodemailer.createTransport(env.SMTP_URL);
  return {
    baseURL,
    secret: key(".data/auth.key"),
    claim: key(".data/claim.txt"),
    providers,
    inbox,
    local: !smtp && !deliver,
    deliver:
      deliver ??
      (async ({ email, subject, url }) => {
        const text = subject + "\n\n" + url;
        if (smtp)
          await smtp.sendMail({
            from: env.MAIL_FROM,
            to: email,
            subject,
            text,
          });
        else {
          mkdirSync(".data/mail", { recursive: true });
          writeFileSync(
            ".data/mail/" +
              Date.now() +
              "-" +
              randomBytes(5).toString("hex") +
              ".txt",
            "To " + email + "\n" + text,
            { mode: 0o600 },
          );
        }
      }),
  };
}
export async function identity(
  app: Express,
  db: Database.Database,
  config: Config,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS proofs(sessionId TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS securityLog(id INTEGER PRIMARY KEY, actor TEXT, event TEXT, time INTEGER);`);
  function log(
    user: { id: string; email: string },
    event: string,
    result = "Success",
  ) {
    const time = Date.now();
    db.prepare("INSERT INTO securityLog(actor,event,time) VALUES(?,?,?)").run(
      user.id,
      event,
      time,
    );
    db.prepare(
      `INSERT INTO audit(space,actor,event,target,previous,next,time,result)
 SELECT w.id,?,?, '', '', '',?,? FROM workspaces w WHERE EXISTS
 (SELECT 1 FROM json_each(w.body,'$.members') m WHERE json_extract(m.value,'$.id')=? AND json_extract(m.value,'$.state')='Active')`,
    ).run(user.email, event, time, result, user.id);
  }
  const generatedName = () => "user_" + randomBytes(6).toString("hex");
  // SQLite cannot add a UNIQUE column to an existing table in one ALTER.
  if (
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user'")
      .get() &&
    !db
      .prepare("SELECT 1 FROM pragma_table_info('user') WHERE name='username'")
      .get()
  ) {
    db.transaction(() => {
      db.exec(
        "ALTER TABLE user ADD COLUMN username TEXT; CREATE UNIQUE INDEX user_username ON user(username COLLATE NOCASE)",
      );
    })();
  }
  const auth = betterAuth({
    databaseHooks: {
      user: {
        create: {
          async before(user) {
            if (!("username" in user) || !user.username)
              return { data: { ...user, username: generatedName() } };
            return undefined;
          },
        },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["x-real-ip"] } },
    appName: "Relay",
    baseURL: config.baseURL,
    secret: config.secret,
    database: db,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) =>
        config.deliver({
          email: user.email,
          subject: "Reset your Relay password",
          url,
        }),
      onPasswordReset: async ({ user }) => {
        log(user, "Password reset");
        try {
          await config.deliver({
            email: user.email,
            subject: "Your Relay password changed",
            url: config.baseURL,
          });
        } catch {
          log(user, "Security notification failed", "Failed");
        }
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) =>
        config.deliver({
          email: user.email,
          subject: "Verify your Relay email",
          url,
        }),
    },
    session: { expiresIn: 2592000, updateAge: 86400 },
    onAPIError: { errorURL: config.baseURL + "/" },
    socialProviders: config.providers ?? {},
    user: {
      validateUserInfo({ user, source }) {
        if (
          source.oauth?.providerId === "google" &&
          user.emailVerified !== true
        )
          return { error: "email_not_verified" };
        return undefined;
      },
    },
    account: {
      accountLinking: { enabled: true, disableImplicitLinking: true },
    },
    plugins: [
      googlePrompt(config.providers?.google?.clientId, config.baseURL),
      username({
        displayUsername: false,
        maxUsernameLength: 24,
        usernameValidator: validUsername,
      }),
      twoFactor({ issuer: "Relay", allowPasswordless: true }),
    ],
    rateLimit: { enabled: true, storage: "database", window: 60, max: 200 },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          config.inbox &&
          [
            "/sign-up/email",
            "/request-password-reset",
            "/send-verification-email",
          ].includes(ctx.path) &&
          typeof ctx.body?.email === "string" &&
          ctx.body.email.trim().toLowerCase() !== config.inbox
        )
          throw new APIError("BAD_REQUEST", {
            message: "Use the email address you registered with Resend.",
          });
      }),
      after: createAuthMiddleware(async (ctx) => {
        const result = ctx.context.returned;
        const account = ctx.context.newSession ?? ctx.context.session;
        if (
          result instanceof Error &&
          (ctx.path === "/sign-in/email" || ctx.path === "/sign-in/username")
        ) {
          const field = ctx.path === "/sign-in/email" ? "email" : "username";
          const identifier = ctx.body?.[field];
          if (typeof identifier !== "string") return;
          const known = db
            .prepare("SELECT id,email FROM user WHERE " + field + "=?")
            .get(identifier.toLowerCase()) as
            { id: string; email: string } | undefined;
          if (known) log(known, "Sign-in failed", "Failed");
        }
        if (!account || result instanceof Error) return;
        if (
          [
            "/two-factor/verify-totp",
            "/two-factor/verify-backup-code",
          ].includes(ctx.path) &&
          result &&
          typeof result === "object" &&
          "token" in result
        ) {
          db.prepare("INSERT OR IGNORE INTO proofs VALUES(?)").run(
            account.session.id,
          );
        }
        if (
          /^\/(sign-in|sign-out|callback|link-social|unlink-account|two-factor|revoke-session)/.test(
            ctx.path,
          )
        ) {
          log(account.user, ctx.path);
          if (
            [
              "/two-factor/enable",
              "/two-factor/disable",
              "/unlink-account",
              "/link-social",
            ].includes(ctx.path)
          ) {
            try {
              await config.deliver({
                email: account.user.email,
                subject: "Relay security activity " + ctx.path,
                url: config.baseURL,
              });
            } catch {
              log(account.user, "Security notification failed", "Failed");
            }
          }
        }
      }),
    },
  });
  const migration = await getMigrations(auth.options);
  await migration.runMigrations();
  db.transaction(() => {
    const assign = db.prepare("UPDATE user SET username=? WHERE id=?");
    for (const id of db
      .prepare("SELECT id FROM user WHERE username IS NULL OR username=''")
      .pluck()
      .all())
      assign.run(generatedName(), id);
  })();
  function proved(id: string) {
    return !!db.prepare("SELECT 1 FROM proofs WHERE sessionId=?").get(id);
  }
  async function session(req: Request) {
    return auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  }
  app.get("/api/setup", (_req, res) =>
    res.json({
      local: !!config.local,
      personalMail: !!config.inbox,
      providers: Object.keys(config.providers ?? {}),
    }),
  );
  // Also handle callbacks already in flight from older versions of Relay.
  app.get("/api/auth/error", (req, res) => {
    const error = req.query.error;
    const code =
      typeof error === "string" && /^[a-z_]{1,80}$/.test(error)
        ? error
        : "authentication_failed";
    res.redirect("/?error=" + code);
  });
  const allowed = new Set([
    "google/prompt",
    "sign-in/email",
    "sign-in/username",
    "sign-up/email",
    "sign-out",
    "get-session",
    "verify-email",
    "send-verification-email",
    "request-password-reset",
    "reset-password",
    "sign-in/social",
    "callback/google",
    "callback/github",
    "link-social",
    "unlink-account",
    "list-accounts",
    "list-sessions",
    "revoke-session",
    "revoke-sessions",
    "revoke-other-sessions",
    "two-factor/enable",
    "two-factor/disable",
    "two-factor/verify-totp",
    "two-factor/verify-backup-code",
    "two-factor/generate-backup-codes",
  ]);
  app.all("/api/auth/*splat", async (req, res) => {
    const path = req.path.slice("/api/auth/".length);
    if (!allowed.has(path) && !/^reset-password\/[\w-]+$/.test(path))
      throw new Invalid("Unknown account action", 404);
    if (
      ![
        "sign-out",
        "get-session",
        "two-factor/verify-totp",
        "two-factor/verify-backup-code",
      ].includes(path)
    ) {
      const s = await session(req);
      if (path === "link-social" && !s?.user.emailVerified)
        throw new Invalid(
          "Sign in with your verified Relay account before linking.",
          401,
        );
      if (s?.user.twoFactorEnabled && !proved(s.session.id))
        throw new Invalid("Complete two-factor verification first.", 403);
      if (
        s &&
        [
          "link-social",
          "unlink-account",
          "two-factor/enable",
          "two-factor/disable",
        ].includes(path) &&
        Date.now() - s.session.createdAt.getTime() > 600000
      )
        throw new Invalid("Sign in again to change account security.", 403);
    }
    req.headers["x-real-ip"] = req.socket.remoteAddress;
    await toNodeHandler(auth)(req, res);
  });
  async function actor(req: Request): Promise<Actor> {
    const data = await session(req);
    if (!data || !data.user.emailVerified)
      throw new Invalid("Sign in with a verified email.", 401);
    const { user, session: s } = data;
    if (user.twoFactorEnabled && !proved(s.id))
      throw new Invalid("Second factor required", 428);
    return {
      id: user.id,
      name: user.name.slice(0, 80).trim() || user.email.slice(0, 80),
      email: user.email,
      mfa: !!user.twoFactorEnabled,
      session: s.id,
      created: s.createdAt.getTime(),
    };
  }
  return { actor, auth };
}
