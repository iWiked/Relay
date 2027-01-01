import { useEffect, useState } from "react";
import { message, request } from "./session";
import type { WaitTotals } from "../server/waits";
import type { ActivityRow } from "../server/activity-records";
import type { metrics } from "../server/activity-metrics";
import type { JobEvent, QueuePage } from "./jobs";

export type Row = ActivityRow & {
  status?: string;
  reason?: string;
  inCohort?: boolean;
};
type Current = Pick<QueuePage, "capacity"> & {
  recovery: string | null;
  recoveryResources: ("model" | "vm")[];
};
export type ActivityPage = {
  waits: WaitTotals;
  now: number;
  from: number;
  to: number;
  active: Current & {
    items: Row[];
    counts: { Queued: number; Running: number; Stopping: number };
  };
  incomplete: number;
  metrics: ReturnType<typeof metrics>;
  overlapMs: number | null;
  nextCursor: string | null;
  jobs?: Row[];
  lanes?: Record<Row["resource"], Row[]>;
};
export type Detail = Current & {
  waits: WaitTotals;
  job: Row;
  draining: boolean;
  lastKnown: { revision: number; created: number; state: JobEvent } | null;
  now: number;
  events: { revision: number; created: number; by: string; state: JobEvent }[];
  nextCursor: string | null;
};
export type Target = { path: string; space: number };
export type Links = {
  queue?: (task?: number) => void;
  plan?: (run: number, task: number) => void;
};
export const resources = {
  model: "Model",
  vm: "VM",
  unclassified: "Unclassified",
};
const dates = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});
export function stamp(ms: number | null) {
  return ms === null || !Number.isFinite(new Date(ms).getTime())
    ? "Unknown"
    : dates.format(ms);
}
export function elapsed(ms: number | null) {
  if (ms === null || ms < 0) return "Unknown";
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return Number((ms / 1000).toFixed(2)) + " s";
  return (
    Math.floor(ms / 60000) + " min " + Math.floor((ms % 60000) / 1000) + " s"
  );
}
export function capacityText({ capacity: c, recovery }: Current) {
  if (recovery) return recovery;
  if (c.exclusive) return "Exclusive job in progress";
  return (
    "Model " + (c.model ? "busy" : "free") + " · VM " + (c.vm ? "busy" : "free")
  );
}

// Each effect owns a single read at a time. A changed scope hides old data
// immediately, even before React has cleaned up the previous effect.
export function useActivity<T>(
  { path, space }: Target,
  interval?: (value: T) => number,
  paused = false,
) {
  const key = JSON.stringify([path, space]);
  const [result, set] = useState<{ key: string; data?: T; error?: string }>();
  const [revision, bump] = useState(0);
  const current = result?.key === key ? result : undefined;
  const error = current?.error;
  useEffect(() => {
    if (paused || error) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    function stop() {
      clearTimeout(timer);
      controller?.abort();
    }
    async function read() {
      stop();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await request<T>(path, undefined, space, signal);
        if (signal.aborted) return;
        set({ key, data });
        if (interval) timer = setTimeout(read, interval(data));
      } catch (err) {
        if (!signal.aborted)
          set({ key, error: message(err) || "Activity unavailable." });
      }
    }
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", read);
    };
  }, [key, path, space, revision, interval, paused, error]);
  function refresh() {
    set(undefined);
    bump((n) => n + 1);
  }
  return { data: current?.data, error, refresh };
}
