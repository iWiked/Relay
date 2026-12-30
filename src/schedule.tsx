import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Task } from "./model";

const day = 86400000;
export function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
export function offset(date: string, days: number) {
  return new Date(Date.parse(date) + days * day).toISOString().split("T")[0];
}
const monthTitle = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const short = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
type Props = {
  tasks: Task[];
  mode: "Calendar" | "Timeline";
  open: (task: Task) => void;
};
export function Schedule({ tasks, mode, open }: Props) {
  const now = today();
  const [month, selectMonth] = useState(() => now.slice(0, 7) + "-01");
  const [draft, edit] = useState(month.slice(0, 7));
  const validMonth = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
  function setMonth(first: string) {
    selectMonth(first);
    edit(first.slice(0, 7));
  }
  const start = new Date(month);
  const adjacent = (n: number) => {
    const d = new Date(month);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().split("T")[0];
  };
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const days = end.getUTCDate();
  const last = end.toISOString().slice(0, 10);
  const events = tasks
    .map((t) => ({ t, from: t.start || t.due, to: t.due || t.start }))
    .filter((x) => x.from && x.from <= last && x.to >= month);
  const undated = tasks.filter((t) => !t.start && !t.due);
  const calendar = mode === "Calendar";
  const item = (t: Task) => (
    <button
      key={t.id}
      onClick={() => open(t)}
      title={t.title}
      className={t.stage === "Done" ? "complete" : ""}
    >
      <b>{t.key}</b> {t.title}
    </button>
  );
  return (
    <section className="schedule">
      <div className="actionRow">
        <button
          className="icon"
          disabled={month === "0001-01-01"}
          aria-label="Previous month"
          onClick={() => setMonth(adjacent(-1))}
        >
          <ChevronLeft />
        </button>
        <h2>{monthTitle.format(start)}</h2>
        <button
          className="icon"
          disabled={month === "9999-12-01"}
          aria-label="Next month"
          onClick={() => setMonth(adjacent(1))}
        >
          <ChevronRight />
        </button>
        <button
          className="outline"
          onClick={() => setMonth(now.slice(0, 7) + "-01")}
        >
          Today
        </button>
        <input
          type="month"
          aria-label="Jump to month"
          min="0001-01"
          max="9999-12"
          placeholder="YYYY-MM"
          aria-invalid={!validMonth.test(draft)}
          value={draft}
          onChange={(e) => {
            const value = e.target.value;
            edit(value);
            if (validMonth.test(value)) selectMonth(value + "-01");
          }}
          onBlur={() => edit(month.slice(0, 7))}
        />
      </div>
      {!events.length && <p>No tasks scheduled this month</p>}
      <div className="scheduleScroll">
        {calendar ? (
          <div className="calendar">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <b key={d}>{d}</b>
            ))}
            {Array.from({ length: days }, (_, i) => {
              const date = offset(month, i);
              return (
                <div
                  key={date}
                  style={
                    i === 0
                      ? { gridColumnStart: start.getUTCDay() + 1 }
                      : undefined
                  }
                >
                  <time dateTime={date} className={date === now ? "today" : ""}>
                    {i + 1}
                  </time>
                  {events
                    .filter((x) => x.from <= date && x.to >= date)
                    .map((x) => item(x.t))}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="timeline">
            <div className="timeScale">
              <b>Task</b>
              <div>
                {Array.from({ length: days }, (_, i) => (
                  <small key={i}>{i + 1}</small>
                ))}
              </div>
            </div>
            {events
              .sort((a, b) => a.from.localeCompare(b.from))
              .map(({ t, from, to }) => {
                const left = Math.max(
                  0,
                  (Date.parse(from) - start.getTime()) / day,
                );
                const right = Math.min(
                  days,
                  (Date.parse(to) - start.getTime()) / day + 1,
                );
                return (
                  <div key={t.id}>
                    <div>
                      {item(t)}
                      <small>
                        {short.format(new Date(from))} –{" "}
                        {short.format(new Date(to))}
                      </small>
                    </div>
                    <div
                      className="barTrack"
                      style={{ backgroundSize: 100 / days + "% 100%" }}
                    >
                      <button
                        aria-label={"Open " + t.key}
                        onClick={() => open(t)}
                        className={t.stage === "Done" ? "complete" : ""}
                        title={t.title + " · " + from + " – " + to}
                        style={{
                          marginLeft: (left * 100) / days + "%",
                          width: ((right - left) * 100) / days + "%",
                        }}
                      />
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>
      {!!undated.length && (
        <details>
          <summary>Unscheduled ({undated.length})</summary>
          {undated.map(item)}
        </details>
      )}
    </section>
  );
}
