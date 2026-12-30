import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";
const installedEdge =
  process.platform === "win32" &&
  existsSync("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe");
const baseURL = "http://127.0.0.1:4389";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  forbidOnly: !!process.env.CI,
  workers: 1,
  use: {
    baseURL,
    actionTimeout: 5000,
    channel:
      process.env.RELAY_BROWSER || (installedEdge ? "msedge" : undefined),
  },
  webServer: {
    command: "node --import tsx server/main.ts --test-workspace",
    url: baseURL + "/api/setup",
  },
});
