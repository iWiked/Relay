import type { ReminderInput } from "../src/jobs";
import { Invalid } from "./identity";
import { z } from "zod";

export const reminderInput = z.strictObject({
  local: z.string().regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/),
  zone: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z][\w+./-]*$/),
  repeat: z.enum(["once", "daily", "weekly"]),
});

const day = 86400000;
function calendar({ zone, local, repeat }: ReminderInput) {
  const start = Date.parse(local + ":00Z");
  if (
    !Number.isFinite(start) ||
    new Date(start).toISOString().slice(0, 16) !== local
  )
    throw new Invalid("Choose a valid calendar date and time.");
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new Invalid(
      "Choose a valid IANA time zone, such as America/New_York.",
    );
  }
  // Represent wall-clock fields on a UTC axis so calendar days are exactly 24h.
  function wall(utc: number) {
    const parts = Object.fromEntries(
      fmt.formatToParts(utc).map((p) => [p.type, Number(p.value)]),
    );
    return Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
    );
  }
  const interval = repeat === "weekly" ? 7 * day : day;
  function instant(index: number) {
    const target = start + index * interval;
    // Probe both sides of a transition. An overlap has two answers, a gap none.
    const offsets = [target - day * 2, target, target + day * 2].map(
      (t) => wall(t) - t,
    );
    const candidates = [...new Set(offsets)].sort((a, b) => b - a);
    for (let minute = 0; minute <= 1440; minute++) {
      const requested = target + minute * 60000;
      for (const offset of candidates) {
        const utc = requested - offset;
        if (wall(utc) === requested) return utc;
      }
    }
    throw new Invalid("This time cannot be resolved in the chosen zone.");
  }
  return { wall, start, interval, instant };
}
export function firstReminder(input: ReminderInput, now: number) {
  const first = calendar(input).instant(0);
  if (first <= now) throw new Invalid("Choose a reminder in the future.");
  return first;
}

// Jump directly to the latest missed occurrence, even after a long outage.
export function advanceReminder(input: ReminderInput, now: number) {
  const { wall, start, interval, instant } = calendar(input);
  if (input.repeat === "once") return { lastDue: instant(0), nextDue: null };
  let index = Math.max(0, Math.floor((wall(now) - start) / interval));
  if (index && instant(index) > now) index--;
  // A repeated hour can put the wall clock before an occurrence already fired.
  while (instant(index + 1) <= now) index++;
  return { lastDue: instant(index), nextDue: instant(index + 1) };
}
