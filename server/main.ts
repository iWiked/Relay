import express from "express";
import { existsSync, mkdirSync } from "node:fs";
import { workspace } from "./api";
import { localConfig, type Config } from "./identity";
import { randomBytes } from "node:crypto";
import { seed } from "./sample";

const dev = process.argv.includes("--dev");
const testing = process.argv.includes("--test-workspace");
const port = testing ? 4389 : Number(process.env.PORT || 4321);
if (!dev && !existsSync("dist/index.html"))
  throw Error("Run npm run build before starting Relay.");
if (!testing) mkdirSync(".data", { recursive: true });
let verification = "";
const cfg: Config = testing
  ? {
      baseURL: "http://127.0.0.1:" + port,
      secret: randomBytes(32).toString("hex"),
      deliver: async (m) => {
        verification = m.url;
      },
    }
  : localConfig(port);
const store = await workspace(testing ? ":memory:" : ".data/relay.sqlite", cfg);
if (testing) {
  seed(store);
  const email = "tester@example.org";
  const { user } = await store.auth.api.signUpEmail({
    body: { email, name: "You", password: "test-only-784512" },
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
        deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.data/**"],
      },
    },
  });
  store.app.use(vite.middlewares);
} else store.app.use(express.static("dist"));
store.app.listen(port, "127.0.0.1", () =>
  console.info("Relay at http://127.0.0.1:" + port),
);
