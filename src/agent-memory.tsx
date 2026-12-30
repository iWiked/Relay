import { useEffect, useState, useRef } from "react";
import { BookOpen, Plus, RefreshCw, Clock3 } from "lucide-react";
import { Fault, message, request } from "./session";
import { Modal } from "./ui";
import type { Run } from "./agents";
import {
  noteLength,
  noteLimit,
  retentionDays,
  type MemorySnapshot,
  type MemoryNote,
  type RetentionPreview,
} from "./memory";

type View =
  | { kind: "list" }
  | { kind: "edit"; note?: MemoryNote; run?: Run }
  | { kind: "forget"; note: MemoryNote }
  | { kind: "retention"; preview?: RetentionPreview };
type Props = {
  path: string;
  space: number;
  manage: boolean;
  owner: boolean;
  source?: Run;
  close: () => void;
};
const warning =
  "Forgetting a note cannot remove copies in tasks, earlier output or backups.";
function count(n: number) {
  return n === 1 ? "1 note" : n + " notes";
}
function period(days: number) {
  return days ? days + " days" : "Off";
}
function date(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
function origin(n: MemoryNote) {
  return n.sourceId
    ? "Run #" + n.sourceId + " · " + n.sourceKey
    : "Manual note";
}

export function AgentMemory({
  path,
  space,
  manage,
  owner,
  source,
  close,
}: Props) {
  const endpoint = path + "/memory";
  const [data, setData] = useState<MemorySnapshot>();
  const [view, show] = useState<View>(
    source ? { kind: "edit", run: source } : { kind: "list" },
  );
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [status, announce] = useState("");
  const [reload, refresh] = useState(0);
  const [query, search] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  function go(next: View = { kind: "list" }) {
    show(next);
    report("");
    announce("");
    search("");
  }
  function reloadList() {
    go();
    setData(undefined);
    refresh((n) => n + 1);
  }
  useEffect(() => {
    let active = true;
    request<MemorySnapshot>(endpoint, undefined, space)
      .then((d) => {
        if (!active) return;
        if (!d.days || d.notes.length >= noteLimit || !manage)
          show({ kind: "list" });
        setData(d);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
    };
  }, [endpoint, space, reload, manage]);

  // Use the server's clock for deadlines, including when a dialog stays open.
  useEffect(() => {
    if (!data?.notes.length) return;
    const earliest = Math.min(...data.notes.map((n) => n.expires));
    const elapsed = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      clearTimeout(timer);
      const now = data.now + Math.max(0, Date.now() - elapsed);
      if (now < earliest) {
        timer = setTimeout(expire, Math.min(earliest - now + 50, 2147483647));
        return;
      }
      setData((current) =>
        current === data
          ? { ...data, now, notes: data.notes.filter((n) => n.expires > now) }
          : current,
      );
      show((current) =>
        "note" in current && current.note && current.note.expires <= now
          ? { kind: "list" }
          : current,
      );
    };
    expire();
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [data]);
  useEffect(() => {
    heading.current?.focus();
  }, [view, !!data]);

  async function send(body: object, success: string) {
    if (!data || busy) return;
    report("");
    wait(true);
    try {
      const response = await request<MemorySnapshot | RetentionPreview>(
        endpoint,
        { projectId: data.projectId, revision: data.revision, ...body },
        space,
      );
      if ("ticket" in response) go({ kind: "retention", preview: response });
      else {
        setData(response);
        go();
        announce(success);
      }
    } catch (e) {
      if (e instanceof Fault && [401, 403, 404, 409].includes(e.status)) {
        setData(undefined);
        go();
      }
      report(message(e));
    } finally {
      wait(false);
    }
  }
  const scope = (id: string | null) =>
    id
      ? (data?.agents.find((a) => a.id === id)?.name ?? "Unavailable agent")
      : "Project";
  const matches = data?.notes.filter((n) =>
    [n.text, scope(n.agentId), n.author, origin(n)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const cancel = (
    <button
      type="button"
      className="outline"
      disabled={busy}
      onClick={() => go()}
    >
      Cancel
    </button>
  );
  const title =
    view.kind === "list"
      ? "Saved notes"
      : view.kind === "forget"
        ? "Forget this note?"
        : view.kind === "retention"
          ? view.preview
            ? "Confirm retention change"
            : "Memory retention"
          : view.note
            ? "Replace note"
            : view.run
              ? "Save from run"
              : "New note";
  return (
    <Modal
      title="Memory"
      wide={view.kind === "list"}
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="stack agentForm memoryBody" aria-busy={busy}>
        {error && <div role="alert">{error}</div>}
        {!data ? (
          error ? (
            <button className="outline" onClick={reloadList}>
              Refresh memory
            </button>
          ) : (
            <p role="status">Loading notes…</p>
          )
        ) : (
          <>
            <div className="agentRow memoryTop">
              <h2 tabIndex={-1} ref={heading}>
                {title}
              </h2>
              {view.kind === "list" && (
                <>
                  <span className="agentLocal">
                    {data.notes.length}/{noteLimit} notes
                  </span>
                  <button
                    className="icon"
                    aria-label="Refresh memory"
                    title="Refresh memory"
                    onClick={reloadList}
                  >
                    <RefreshCw />
                  </button>
                  {owner ? (
                    <button
                      className="outline"
                      onClick={() => go({ kind: "retention" })}
                    >
                      <Clock3 />
                      Retention · {period(data.days)}
                    </button>
                  ) : (
                    <span className="agentBadge">
                      Retention · {period(data.days)}
                    </span>
                  )}
                  {manage && !!data.days && (
                    <button
                      className="primary"
                      disabled={data.notes.length >= noteLimit}
                      onClick={() => go({ kind: "edit" })}
                    >
                      <Plus />
                      New note
                    </button>
                  )}
                </>
              )}
            </div>
            {status && (
              <div className="memoryStatus" role="status">
                {status}
              </div>
            )}
            {view.kind === "list" && (
              <>
                <p>
                  Anyone with agent access in this project can read these notes.
                  Use Context to select project notes or notes assigned to the
                  current agent for one manual run.
                </p>
                {data.notes.length >= noteLimit && (
                  <p>Memory is full. Forget a note to make room.</p>
                )}
                {!!data.notes.length && (
                  <input
                    type="search"
                    aria-label="Search memory"
                    placeholder="Search notes, authors or agents"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                )}
                {!matches?.length ? (
                  <section className="memoryEmpty">
                    <BookOpen />
                    <strong>
                      {!data.days
                        ? "Memory is off"
                        : data.notes.length
                          ? "No matching notes"
                          : "No saved notes"}
                    </strong>
                    <p>
                      {!data.days
                        ? "A workspace owner can enable memory in Retention."
                        : data.notes.length
                          ? "Try another search."
                          : manage
                            ? "Save a project decision or a checklist for a specific agent."
                            : "People with Manage agents can add notes here."}
                    </p>
                  </section>
                ) : (
                  <div className="memoryList">
                    {matches.map((n) => (
                      <article key={n.id}>
                        <div className="agentRow">
                          <span className="agentBadge">
                            {n.agentId
                              ? "Agent · " + scope(n.agentId)
                              : "Project"}
                          </span>
                          <small>{origin(n)}</small>
                        </div>
                        {n.text === null ? (
                          <small>
                            Source task inactive. Restore it to view this note.
                          </small>
                        ) : (
                          <div className="memoryText">{n.text}</div>
                        )}
                        <small>
                          Saved by {n.author} · {date(n.created)}
                          <br />
                          Expires {date(n.expires)}
                        </small>
                        {manage && (
                          <div className="agentRow">
                            {n.text !== null && (
                              <button
                                className="outline"
                                onClick={() => go({ kind: "edit", note: n })}
                              >
                                Replace
                              </button>
                            )}
                            <button
                              className="outline"
                              onClick={() => go({ kind: "forget", note: n })}
                            >
                              Forget
                            </button>
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}
            {view.kind === "edit" && manage && (
              <form
                className="memoryForm"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  void send(
                    {
                      op: "save",
                      text: form.get("text"),
                      agentId: form.get("scope") || null,
                      sourceId: view.note?.sourceId ?? view.run?.id ?? null,
                      replaceId: view.note?.id,
                    },
                    view.note ? "Note replaced." : "Note saved.",
                  );
                }}
              >
                {view.run && (
                  <p>
                    Review the excerpt from run #{view.run.id} ·{" "}
                    {view.run.source}.{" "}
                    {view.run.summary.join("\n").length > noteLength &&
                      "Only the first 500 characters are shown. "}
                    Only the text you save becomes a note.
                  </p>
                )}
                <label>
                  Scope
                  <select
                    name="scope"
                    defaultValue={view.note?.agentId ?? view.run?.agentId ?? ""}
                    disabled={busy}
                  >
                    <option value="">Project</option>
                    {data.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        Agent · {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Note text
                  <textarea
                    name="text"
                    rows={5}
                    required
                    maxLength={noteLength}
                    defaultValue={
                      view.note?.text ??
                      view.run?.summary.join("\n").slice(0, noteLength) ??
                      ""
                    }
                    disabled={busy}
                    placeholder="What should the team remember?"
                  />
                </label>
                <small>
                  Up to {noteLength} characters. Expires in {data.days} days.{" "}
                  {view.note
                    ? "This replaces the original and starts a new retention period."
                    : ""}
                </small>
                <p>
                  Everyone with agent access in this project can read this note,
                  even when scoped to one agent. Keep secrets out. {warning}
                </p>
                <div className="agentRow">
                  {cancel}
                  <button className="primary" disabled={busy}>
                    {view.note ? "Replace note" : "Save note"}
                  </button>
                </div>
              </form>
            )}
            {view.kind === "forget" && (
              <>
                <div className="memoryText">
                  {view.note.text ?? origin(view.note)}
                </div>
                <p>This permanently removes the note from memory. {warning}</p>
                <div className="agentRow">
                  {cancel}
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      send(
                        { op: "forget", id: view.note.id },
                        "Note forgotten.",
                      )
                    }
                  >
                    Forget note
                  </button>
                </div>
              </>
            )}
            {view.kind === "retention" &&
              owner &&
              (view.preview ? (
                <>
                  <strong>
                    {period(data.days)} → {period(view.preview.days)}
                  </strong>
                  <p>
                    {count(view.preview.remove)} will be permanently removed
                    now. {count(view.preview.shorten)} will expire sooner.{" "}
                    {view.preview.days === 0
                      ? "Saving notes will be disabled."
                      : "Existing notes never get extra time."}{" "}
                    {warning}
                  </p>
                  <div className="agentRow">
                    {cancel}
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        send(
                          {
                            op: "retention",
                            days: view.preview?.days,
                            ticket: view.preview?.ticket,
                          },
                          "Retention updated.",
                        )
                      }
                    >
                      Confirm change
                    </button>
                  </div>
                </>
              ) : (
                <form
                  className="memoryForm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send(
                      {
                        op: "preview",
                        days: Number(new FormData(e.currentTarget).get("days")),
                      },
                      "",
                    );
                  }}
                >
                  <label>
                    Keep notes for
                    <select
                      name="days"
                      required
                      defaultValue=""
                      disabled={busy}
                    >
                      <option value="" disabled>
                        Currently {period(data.days)}
                      </option>
                      {retentionDays.map((d) => (
                        <option key={d} value={d} disabled={d === data.days}>
                          {period(d)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    Shorter periods apply from the original save date. Longer
                    periods apply only to new notes. Turning memory off deletes
                    all notes in this project.
                  </p>
                  <div className="agentRow">
                    {cancel}
                    <button className="primary" disabled={busy}>
                      Preview change
                    </button>
                  </div>
                </form>
              ))}
          </>
        )}
      </div>
    </Modal>
  );
}
