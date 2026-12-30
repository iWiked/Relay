import { useEffect, useLayoutEffect, useState } from "react";
import { Bell, Search, Keyboard } from "lucide-react";
import { Modal, Status } from "./ui";
import type { Change } from "./editor";
import type { Task, Workspace } from "./model";

type Tool = "Search workspace" | "Notifications" | "Keyboard shortcuts";
export function WorkspaceTools({
  data,
  change,
  busy,
  space,
  load,
  refresh,
  open,
  canCreate,
  create,
}: {
  data: Workspace;
  change: Change;
  busy: boolean;
  space: number;
  load: (id: number) => Promise<Workspace>;
  refresh: (w: Workspace) => void;
  open: (t: Task) => void;
  canCreate: boolean;
  create: () => void;
}) {
  const [tool, show] = useState<Tool>();
  const [search, query] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, report] = useState("");
  const [pendingTask, queueTask] = useState<number>();
  // Marking a notification read refreshes the workspace. Open the new revision,
  // including when a failed refresh has to be retried first.
  useLayoutEffect(() => {
    if (pendingTask === undefined || busy) return;
    queueTask(undefined);
    const task = data.tasks.find((t) => t.id === pendingTask);
    if (!task) {
      report("This task is no longer available in your active projects.");
      return;
    }
    show(undefined);
    open(task);
  }, [pendingTask, busy, data, open]);
  function launch(target: Tool) {
    query("");
    report("");
    setLoading(target !== "Keyboard shortcuts");
    show(target);
  }
  useEffect(() => {
    if (!tool || tool === "Keyboard shortcuts") return;
    let current = true;
    load(space)
      .then((w) => {
        if (current) refresh(w);
      })
      .catch(() => {
        if (current)
          report("Could not refresh this workspace. Close and retry.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [space, tool, load, refresh]);
  useLayoutEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        busy ||
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        document.querySelector("dialog[open], [role=menu]") ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable ||
            e.target.closest("input,select,textarea")))
      )
        return;
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== "k") return;
        e.preventDefault();
        launch("Search workspace");
      } else if (e.key === "/") {
        e.preventDefault();
        launch("Search workspace");
      } else if (e.key === "?") {
        e.preventDefault();
        launch("Keyboard shortcuts");
      } else if (e.key === "n" && canCreate) {
        e.preventDefault();
        create();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [busy, canCreate, create]);
  const names = new Map(data.projects.map((p) => [p.id, p.name]));
  const matches = data.tasks.filter((t) =>
    [
      names.get(t.projectId),
      t.key,
      t.title,
      t.description,
      t.owner,
      t.team,
      ...t.labels,
    ]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const unread = data.notifications.filter((n) => !n.seen).length;
  function view(t: Task) {
    show(undefined);
    open(t);
  }
  return (
    <>
      <div className="workspaceTools inline">
        <button
          className="icon"
          title="Search workspace (/)"
          aria-label="Search workspace"
          disabled={busy}
          onClick={() => launch("Search workspace")}
        >
          <Search />
        </button>
        <button
          className="icon shortcutHelp"
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          onClick={() => launch("Keyboard shortcuts")}
        >
          <Keyboard />
        </button>
        <button
          className="icon"
          title={"Notifications · " + unread + " unread"}
          aria-label="Notifications"
          disabled={busy}
          onClick={() => launch("Notifications")}
        >
          <Bell />
          {unread > 0 && <span className="unread">{unread}</span>}
        </button>
      </div>
      {tool && (
        <Modal
          title={tool}
          close={() => {
            if (!busy) show(undefined);
          }}
        >
          <div className="stack toolDialog">
            {tool === "Keyboard shortcuts" ? (
              <>
                <p>
                  <kbd>/</kbd> or <kbd>Ctrl / ⌘ K</kbd> Search workspace
                </p>
                <p>
                  <kbd>N</kbd> New task in the current project
                </p>
                <p>
                  <kbd>?</kbd> Keyboard shortcuts
                </p>
                <p>
                  <kbd>Shift F10</kbd> Project menu on a focused project
                </p>
                <p>
                  <kbd>Esc</kbd> Close dialog
                </p>
              </>
            ) : (
              <>
                {tool === "Search workspace" && (
                  <input
                    autoFocus
                    aria-label="Search all projects"
                    placeholder="Project, task, owner or label…"
                    value={search}
                    onChange={(e) => query(e.target.value)}
                  />
                )}
                {error ? (
                  <p role="alert">{error}</p>
                ) : loading ? (
                  <p>Refreshing workspace…</p>
                ) : tool === "Search workspace" ? (
                  <>
                    {!matches.length && <p>No matching tasks</p>}
                    {matches.map((t) => (
                      <button
                        key={t.id}
                        className="linkRow"
                        onClick={() => view(t)}
                      >
                        <span>
                          <small>
                            {names.get(t.projectId)} · {t.key}
                          </small>
                          <br />
                          {t.title}
                        </span>
                        <Status stage={t.stage} />
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {!data.notifications.length && (
                      <p>
                        No notifications yet. Assignments and comment mentions
                        appear here.
                      </p>
                    )}
                    {data.notifications.map((n) => {
                      const t = data.tasks.find((t) => t.id === n.taskId);
                      return (
                        t && (
                          <button
                            className="linkRow"
                            disabled={busy}
                            key={n.id}
                            onClick={async () => {
                              if (
                                !n.seen &&
                                !(await change("notifications/read", {
                                  id: n.id,
                                }))
                              ) {
                                report(
                                  "Could not mark this notification as read. Close and retry.",
                                );
                                return;
                              }
                              queueTask(n.taskId);
                            }}
                          >
                            <span>
                              {!n.seen && <b>New · </b>}
                              {n.message}
                              <br />
                              {t.title}
                              <br />
                              <small>
                                {names.get(t.projectId)} ·{" "}
                                {new Date(n.time).toLocaleString()}
                              </small>
                            </span>
                          </button>
                        )
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
