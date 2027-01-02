import { githubApp } from "./github";
import { localRunner } from "./runner";
import express from "express";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { openAIConfig } from "./openai";
import { workspace } from "./api";
import { localConfig, type Config } from "./identity";
import { randomBytes } from "node:crypto";
import { seed, fixtureModel } from "./sample";

const dev = process.argv.includes("--dev");
const testing = process.argv.includes("--test-workspace");
const pfx = testing ? undefined : process.env.RELAY_TLS_PFX;
if (
  !testing &&
  (pfx !== undefined || process.env.RELAY_TLS_PASSPHRASE !== undefined) &&
  (!pfx || !process.env.RELAY_TLS_PASSPHRASE)
)
  throw Error(
    "Set both RELAY_TLS_PFX and RELAY_TLS_PASSPHRASE for local HTTPS.",
  );
if (dev && pfx) throw Error("Use npm run build and npm start for local HTTPS.");
const port = testing ? 4389 : Number(process.env.PORT || (pfx ? 4322 : 4321));
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("PORT must be an integer between 1 and 65535.");
const baseURL = new URL(
  (pfx ? "https://localhost:" : "http://127.0.0.1:") + port,
).origin;
const https = pfx
  ? createHttpsServer({
      pfx: readFileSync(pfx),
      passphrase: process.env.RELAY_TLS_PASSPHRASE,
    })
  : undefined;
if (!dev && !existsSync("dist/index.html"))
  throw Error("Run npm run build before starting Relay.");
if (!testing) mkdirSync(".data", { recursive: true });
let verification = "";
const cfg: Config = testing
  ? {
      baseURL,
      secret: randomBytes(32).toString("hex"),
      deliver: async (m) => {
        verification = m.url;
      },
    }
  : localConfig(baseURL);
const store = await workspace(
  testing ? ":memory:" : ".data/relay.sqlite",
  cfg,
  testing ? fixtureModel : undefined,
  testing ? undefined : openAIConfig(process.env),
  testing
    ? {
        image: "Browser simulation",
        async run(_signal, release) {
          await release();
          return { outputs: ["Name,City", "invalid", "invalid", "invalid"] };
        },
      }
    : localRunner(
        process.env.RELAY_FIXTURE_IMAGE,
        process.env.RELAY_FIXTURE_PROFILE,
      ),
  testing ? undefined : githubApp(process.env),
);
if (testing) {
  seed(store);
  const email = "tester@example.org";
  const { user } = await store.auth.api.signUpEmail({
    body: { email, name: "You", password: "test-only-784512" },
  });
  await store.auth.api.verifyEmail({
    query: { token: new URL(verification).searchParams.get("token")! },
  });
  await store.auth.api.signUpEmail({
    body: {
      email: "colleague@example.org",
      name: "Colleague",
      password: "test-only-947231",
    },
  });
  await store.auth.api.verifyEmail({
    query: { token: new URL(verification).searchParams.get("token")! },
  });
  const actor = {
    email,
    name: user.name,
    id: user.id,
    created: Date.now(),
    mfa: false,
    session: "test-setup",
  };
  store.spaces.claim(store.spaces.current(actor, store.spaces.personal(actor)));
}
if (dev) {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: {
      middlewareMode: true,
      hmr: false,
      cors: false,
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem,pfx,p12,key}",
          "**/.git/**",
          "**/.data/**",
        ],
      },
    },
  });
  store.app.use(vite.middlewares);
} else store.app.use(express.static("dist"));
const ready = () => console.info("Relay at " + baseURL);
if (https) https.on("request", store.app).listen(port, "127.0.0.1", ready);
else store.app.listen(port, "127.0.0.1", ready);
