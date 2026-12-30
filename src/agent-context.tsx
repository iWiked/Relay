import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import type { Agent, AISettings, Run } from "./agents";
import {
  selectionLimit,
  type NoteSource,
  type MemoryNote,
  type MemorySnapshot,
  type NoteRef,
  type LocalPreview,
} from "./memory";
import type { Task } from "./model";
import { request, message } from "./session";
import { Modal } from "./ui";

type Location = { path: string; space: number };
type Props = Location & {
  agent: Agent;
  task: Task;
  ai: AISettings;
  close: () => void;
  complete: (id: number) => void;
};

// Only fetch bodies for the picker or a displayed run that references notes.
export function useNotes(
  { path, space }: Location,
  agentId: string,
  revision: Run | number | undefined,
  trace = false,
) {
  const [refresh, reload] = useState(0);
  const [snapshot, set] = useState<{
    revision: Run | number | undefined;
    trace: boolean;
    refresh: number;
    notes: MemoryNote[];
  }>();
  const [problem, report] = useState("");
  useEffect(() => {
    if (!agentId) return;
    function onVisible() {
      if (!document.hidden) reload((n) => n + 1);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [agentId]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    report("");
    set(undefined);
    if (!agentId) return;
    request<MemorySnapshot>(path + "/memory", undefined, space)
      .then((data) => {
        if (!active) return;
        const started = Date.now();
        const eligible = data.notes.filter(
          (n) => n.text !== null && (!n.agentId || n.agentId === agentId),
        );
        function update() {
          clearTimeout(timer);
          const now = data.now + Math.max(0, Date.now() - started);
          const notes = eligible.filter((n) => n.expires > now);
          set({ revision, trace, refresh, notes });
          if (notes.length)
            timer = setTimeout(
              update,
              Math.min(
                2147483647,
                Math.min(...notes.map((n) => n.expires)) - now + 1,
              ),
            );
        }
        update();
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, space, agentId, revision, trace, refresh]);
  return {
    notes:
      snapshot &&
      snapshot.revision === revision &&
      snapshot.trace === trace &&
      snapshot.refresh === refresh
        ? snapshot.notes
        : undefined,
    problem,
  };
}

function attribution(n: MemoryNote) {
  return [
    n.agentId ? "Agent" : "Project",
    n.author,
    n.sourceId ? "Run #" + n.sourceId + " · " + n.sourceKey : "Manual",
    "Expires " + new Date(n.expires).toLocaleString(),
  ].join(" · ");
}
export function useRunSources(
  location: Location,
  run: Run | undefined,
  trace: boolean,
): NoteSource[] {
  const { notes, problem } = useNotes(
    location,
    run?.notes?.length ? run.agentId : "",
    run,
    trace,
  );
  return (run?.notes ?? []).map((ref) => {
    const note = notes?.find(
      (n) => n.id === ref.id && n.revision === ref.revision,
    );
    return {
      id: ref.id,
      title: "Note #" + ref.id,
      available: !!note,
      detail: note
        ? [note.text!, attribution(note)]
        : [
            problem ||
              (!notes
                ? "Loading…"
                : "Unavailable · This note changed, expired or was removed."),
          ],
    };
  });
}

export function RunContext({
  sources,
  model,
}: {
  sources: NoteSource[];
  model: boolean;
}) {
  if (!sources.length) return null;
  return (
    <section className="runContext" aria-label="Run context">
      <strong>{model ? "Notes sent to Ollama" : "Review criteria"}</strong>
      {!model && (
        <p>
          Check these criteria yourself. Local rules do not evaluate note text.
        </p>
      )}
      {sources.map((s) => (
        <div key={s.id}>
          <b>{s.title}</b> <span className="memoryText">{s.detail[0]}</span>
          {s.detail[1] && <small>{s.detail[1]}</small>}
        </div>
      ))}
    </section>
  );
}

export function ContextPicker({
  path,
  space,
  agent,
  task,
  ai,
  close,
  complete,
}: Props) {
  const [revision, refresh] = useState(0);
  const { notes, problem } = useNotes({ path, space }, agent.id, revision);
  const [picked, select] = useState<NoteRef[]>([]);
  const [query, search] = useState("");
  const [preview, review] = useState<LocalPreview>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const stale =
    !!notes &&
    picked.some(
      (ref) =>
        !notes?.some((n) => n.id === ref.id && n.revision === ref.revision),
    );
  const disabled = busy || !notes || !picked.length || stale;
  function reload() {
    report("");
    review(undefined);
    select([]);
    search("");
    refresh((n) => n + 1);
  }
  async function submit(op: "run" | "localPreview" | "generate") {
    if (disabled) return;
    wait(true);
    report("");
    const input = {
      op,
      agentId: agent.id,
      version: agent.version,
      taskId: task.id,
      revision: task.revision,
      notes: picked,
    };
    try {
      if (op === "run") {
        const result = await request<{ id: number }>(path, input, space);
        complete(result.id);
      } else if (op === "localPreview") {
        review(
          await request<LocalPreview>(
            path,
            { ...input, settingsRevision: ai.revision },
            space,
          ),
        );
      } else if (preview) {
        const result = await request<{ id: number }>(
          path,
          { ...input, settingsRevision: ai.revision, ticket: preview.ticket },
          space,
        );
        complete(result.id);
      }
    } catch (e) {
      review(undefined);
      report(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title={preview ? "Review Ollama request" : "Context"}
      close={() => {
        if (!busy) close();
      }}
      wide
    >
      <div
        className="stack agentForm memoryBody contextPicker"
        aria-busy={busy}
      >
        <strong>
          {agent.name} · {task.key} · {task.title}
        </strong>
        {stale || problem || error ? (
          <div role="alert">
            {problem ||
              error ||
              "A selected note expired. Refresh and choose again."}{" "}
            <button className="text" disabled={busy} onClick={reload}>
              Refresh context
            </button>
          </div>
        ) : null}
        {preview && notes && !stale ? (
          <>
            <p>
              Review the entire prompt for {preview.model}. Sending uses one
              local attempt. Output can repeat note text and remain visible
              after a note expires.
            </p>
            <pre tabIndex={0} aria-label="Ollama prompt">
              {preview.content}
            </pre>
            <div className="agentRow">
              <button
                className="outline"
                disabled={busy}
                onClick={() => review(undefined)}
              >
                Back
              </button>
              <button
                className="primary"
                disabled={disabled}
                onClick={() => submit("generate")}
              >
                {busy ? "Running locally…" : "Send to Ollama"}
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              Select up to {selectionLimit} notes for this run only. Local rules
              attach them as review criteria. Only an explicitly confirmed
              Ollama request sends note text to a model.
            </p>
            <NoteChoices
              {...{ notes, problem, picked, select, query, search, busy }}
            />
            <div className="agentRow">
              <button className="outline" disabled={busy} onClick={close}>
                Cancel
              </button>
              {ai.model && (
                <button
                  className="outline"
                  disabled={disabled || ai.used >= ai.dailyLimit}
                  onClick={() => submit("localPreview")}
                >
                  Preview Ollama request
                </button>
              )}
              <button
                className="primary"
                disabled={disabled}
                onClick={() => submit("run")}
              >
                <BookOpen />
                Use local rules
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export function NoteChoices({
  notes,
  problem,
  picked,
  select,
  query,
  search,
  busy,
}: {
  notes?: MemoryNote[];
  problem: string;
  picked: NoteRef[];
  select: (next: NoteRef[]) => void;
  query: string;
  search: (value: string) => void;
  busy: boolean;
}) {
  const matching = notes?.filter((n) =>
    [n.text, attribution(n)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      {" "}
      <div className="agentRow">
        <input
          type="search"
          aria-label="Search context"
          placeholder="Search notes or authors"
          value={query}
          disabled={busy}
          onChange={(e) => search(e.target.value)}
        />
        <span className="agentBadge" role="status">
          {picked.length} of {selectionLimit} selected
        </span>
      </div>
      {!notes && !problem && <small>Loading notes…</small>}
      {matching?.length === 0 && (
        <p>
          {notes?.length
            ? "No matching notes."
            : "No eligible notes. You can add project or agent notes in Memory."}
        </p>
      )}
      <div className="contextNotes">
        {matching?.map((n) => {
          const checked = picked.some((ref) => ref.id === n.id);
          return (
            <label className="tick" key={n.id}>
              <input
                type="checkbox"
                disabled={
                  busy || (!checked && picked.length === selectionLimit)
                }
                checked={checked}
                onChange={() =>
                  select(
                    checked
                      ? picked.filter((ref) => ref.id !== n.id)
                      : [...picked, { id: n.id, revision: n.revision }],
                  )
                }
              />
              <span className="memoryText">
                {n.text}
                <small>{attribution(n)}</small>
              </span>
            </label>
          );
        })}
      </div>
    </>
  );
}
