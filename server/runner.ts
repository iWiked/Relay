import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { z } from "zod";
import type { Verdict } from "../src/fixture";
export type Job = {
  job: string;
  body: string;
  inputs: [string[], string[][]][];
};
export type Outcome =
  | { outputs: unknown }
  | {
      error: Extract<
        Verdict,
        | "Timeout"
        | "Cancelled"
        | "Resource limit"
        | "Invalid output"
        | "Isolation unavailable"
        | "Cleanup unconfirmed"
      >;
    };
export type Runner = {
  image: string;
  verifiedAt?: number;
  run: (signal: AbortSignal, release: () => Promise<Job>) => Promise<Outcome>;
};

const unsafe: Outcome = { error: "Cleanup unconfirmed" };
const reply = z.union([
  z.strictObject({ outputs: z.array(z.string()) }),
  z.strictObject({
    error: z.enum([
      "Isolation",
      "Output",
      "Timeout",
      "Cancelled",
      "Cleanup",
      "Resource",
    ]),
  }),
]);
export function localRunner(
  pin: string | undefined,
  profile = "pc",
): Runner | undefined {
  if (!pin || !/^[a-f0-9]{64}$/.test(pin)) return;
  if (profile !== "pc" && profile !== "serial") {
    console.warn("Unknown fixture profile. Testing remains disabled.");
    return;
  }
  const script =
    profile === "serial"
      ? "scripts/fixture/serial.py"
      : "scripts/fixture/runner.py";
  const args = ["-I", "-B", script, pin];
  const windows = process.platform === "win32";
  const executable = windows
    ? resolve(process.env.SystemRoot ?? "C:/Windows", "System32", "wsl.exe")
    : "/usr/bin/python3";
  const argv = windows
    ? ["-d", "Ubuntu", "--exec", "/usr/bin/python3", ...args]
    : args;
  const options = {
    windowsHide: true,
    shell: false,
    env: windows ? { SystemRoot: process.env.SystemRoot } : {},
  };
  // Run this preflight only on operator opt-in during server startup.
  const probe = spawnSync(executable, [...argv, "--check"], {
    ...options,
    timeout: 20000,
    encoding: "utf8",
    maxBuffer: 2048,
  });
  if (probe.status !== 0 || !/^\d{10}$/.test(probe.stdout.trim())) {
    console.warn(
      "Fixture image verification failed. Testing remains disabled.",
    );
    return;
  }
  const verifiedAt = Number(probe.stdout.trim()) * 1000;
  if (verifiedAt > Date.now() + 1000) return;
  return {
    image: pin,
    verifiedAt,
    run(signal, release) {
      return new Promise<Outcome>((resolveJob) => {
        const child = spawn(executable, argv, {
          ...options,
          stdio: ["pipe", "pipe", "ignore"],
        });
        let buffer = "",
          started = false,
          disclosed = false,
          answer: Outcome | undefined;
        const stop = () => child.stdin.end();
        const timer = setTimeout(() => child.kill(), 89000);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        child.stdin.on("error", () => {
          child.stdin.destroy();
        });
        child.on("error", () => {
          answer = unsafe;
        });
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          buffer += chunk;
          if (Buffer.byteLength(buffer) > 8192) {
            answer = unsafe;
            child.kill();
            return;
          }
          while (buffer.includes("\n")) {
            const end = buffer.indexOf("\n");
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            try {
              const value: unknown = JSON.parse(line);
              if (answer) throw Error();
              if (!started && line === '{"ready":true}') {
                started = true;
                void release()
                  .then((job) => {
                    if (
                      !signal.aborted &&
                      !child.stdin.destroyed &&
                      !child.stdin.writableEnded
                    ) {
                      disclosed = true;
                      child.stdin.write(JSON.stringify(job) + "\n");
                    }
                  })
                  .catch(stop);
              } else {
                const result = reply.parse(value);
                if ("outputs" in result) {
                  if (!disclosed) throw Error();
                  answer = result;
                } else {
                  const labels = {
                    Isolation: "Isolation unavailable",
                    Cleanup: "Cleanup unconfirmed",
                    Resource: "Resource limit",
                    Timeout: "Timeout",
                    Cancelled: "Cancelled",
                    Output: "Invalid output",
                  } as const;
                  answer = { error: labels[result.error] };
                }
              }
            } catch {
              answer = unsafe;
              child.kill();
            }
          }
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          resolveJob(code === 0 && !buffer && answer ? answer : unsafe);
        });
      });
    },
  };
}
