import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// Node 20 on Windows doesn't expand TypeScript test globs.
const files = readdirSync("tests", { recursive: true })
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join("tests", name));
if (!files.length) throw new Error("No API tests found under tests/");

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", ...files],
  {
    stdio: "inherit",
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
