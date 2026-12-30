import { randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";

const challenge = "relay.google.challenge";
const signedOut = "relay.google.signed_out";
const lifetime = 5 * 60;

// The browser receives only the public client ID and a one-use nonce.
// Better Auth verifies the signed Google ID token, including that nonce.
export function googlePrompt(clientId: string | undefined, origin: string) {
  const cookie = {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https:"),
  } as const;
  const pending = new Map<string, number>();
  return {
    id: "relay-google",
    endpoints: {
      googlePrompt: createAuthEndpoint(
        "/google/prompt",
        { method: "POST" },
        async (ctx) => {
          if (
            !clientId ||
            ctx.getCookie(signedOut) ||
            (await getSessionFromCtx(ctx))
          )
            return ctx.json({ enabled: false });
          if (ctx.headers?.get("origin") !== origin)
            throw new APIError("FORBIDDEN");
          const now = Date.now();
          for (const [key, expires] of pending)
            if (expires <= now) pending.delete(key);
          const previous = ctx.getCookie(challenge);
          if (previous) pending.delete(previous);
          const nonce = randomBytes(32).toString("base64url");
          pending.set(nonce, now + lifetime * 1000);
          ctx.setCookie(challenge, nonce, { ...cookie, maxAge: lifetime });
          return ctx.json({ enabled: true, clientId, nonce });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            ctx.path === "/sign-in/social" || ctx.path === "/link-social",
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body;
            if (!body?.idToken) return;
            // Linking uses only the explicit redirect from Account security.
            const nonce = ctx.getCookie(challenge);
            if (
              ctx.path !== "/sign-in/social" ||
              body.provider !== "google" ||
              !clientId ||
              ctx.headers?.get("origin") !== origin ||
              ctx.getCookie(signedOut) ||
              !nonce ||
              body.idToken.nonce !== nonce ||
              (pending.get(nonce) ?? 0) <= Date.now() ||
              body.idToken.accessToken ||
              body.idToken.refreshToken ||
              body.idToken.user
            )
              throw new APIError("UNAUTHORIZED", {
                message: "Google sign-in expired. Use Continue with Google.",
              });
            pending.delete(nonce);
            ctx.setCookie(challenge, "", { ...cookie, maxAge: 0 });
            if (await getSessionFromCtx(ctx))
              throw new APIError("CONFLICT", {
                message: "Already signed in. Refresh Relay.",
              });
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            if (!clientId) return;
            const nonce = ctx.getCookie(challenge);
            if (nonce) pending.delete(nonce);
            ctx.setCookie(challenge, "", { ...cookie, maxAge: 0 });
            // Also covers other tabs and sign-outs where GIS was never loaded.
            ctx.setCookie(signedOut, "1", { ...cookie, maxAge: 600 });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
