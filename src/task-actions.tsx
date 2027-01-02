import { useState } from "react";
import {
  Archive,
  Trash2,
  Undo2,
  Copy,
  ArrowUp,
  ArrowDown,
  Plus,
  X,
} from "lucide-react";
import {
  priorities,
  type Task,
  type Project,
  type Workspace,
  type WorkflowInput,
} from "./model";
import type { Change } from "./editor";

export function Workflow({
  rows,
  set,
}: {
  rows: WorkflowInput;
  set: (input: WorkflowInput) => void;
}) {
  function move(i: number, step: number) {
    const next = [...rows];
    next.splice(i + step, 0, ...next.splice(i, 1));
    set(next);
  }
  return (
    <details className="workflow">
      <summary>Board columns</summary>
      <p>
        To Do and Done stay fixed. Renaming a column updates its tasks. Only
        empty columns can be removed.
      </p>
      {rows.map((row, i) => (
        <div className="pair" key={i}>
          <input
            aria-label={"Column " + (i + 1)}
            maxLength={32}
            value={row.name}
            onChange={(e) =>
              set(
                rows.map((r, j) =>
                  i === j ? { ...row, name: e.target.value } : r,
                ),
              )
            }
          />
          <button
            className="icon"
            type="button"
            aria-label={"Move column " + (i + 1) + " up"}
            disabled={!i}
            onClick={() => move(i, -1)}
          >
            <ArrowUp />
          </button>
          <button
            className="icon"
            type="button"
            aria-label={"Move column " + (i + 1) + " down"}
            disabled={i === rows.length - 1}
            onClick={() => move(i, 1)}
          >
            <ArrowDown />
          </button>
          <button
            className="icon"
            type="button"
            aria-label={"Remove column " + (i + 1)}
            onClick={() => set(rows.filter((_, j) => i !== j))}
          >
            <X />
          </button>
        </div>
      ))}
      <button
        className="outline"
        type="button"
        disabled={rows.length >= 10}
        onClick={() => set([...rows, { from: null, name: "" }])}
      >
        <Plus /> Add column
      </button>
    </details>
  );
}

function batch(
  change: Change,
  selected: Task[],
  action: string,
  changes?: object,
) {
  return change("tasks/batch", {
    projectId: selected[0].projectId,
    tasks: selected.map(({ id, revision }) => ({ id, revision })),
    action,
    changes,
  });
}
type ActionsProps = {
  selected: Task[];
  change: Change;
  busy: boolean;
  finish: () => void;
};
export function Lifecycle({ selected, change, busy, finish }: ActionsProps) {
  const state = selected[0].state;
  async function apply(action: string) {
    if (
      action === "trash" &&
      !confirm(
        "Move " +
          selected.length +
          " selected task(s) to Trash? Unselected subtasks stay where they are. You can restore these tasks later.",
      )
    )
      return;
    if (await batch(change, selected, action)) finish();
  }
  return (
    <>
      {state === "Active" ? (
        <button
          type="button"
          disabled={busy}
          className="outline"
          onClick={() => apply("archive")}
        >
          <Archive /> Archive
        </button>
      ) : (
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() => apply("restore")}
        >
          <Undo2 /> Restore
        </button>
      )}
      {state !== "Trash" && (
        <button
          type="button"
          className="outline trash"
          disabled={busy}
          onClick={() => apply("trash")}
        >
          <Trash2 /> Move to trash
        </button>
      )}
    </>
  );
}

export function TaskActions({
  task,
  data,
  change,
  busy,
  close,
  dirty,
}: {
  task: Task;
  data: Workspace;
  change: Change;
  busy: boolean;
  close: () => void;
  dirty: boolean;
}) {
  const [subtasks, include] = useState(true);
  const access = data.permissions[task.projectId] ?? [];
  const children = data.tasks.some((t) => t.parentId === task.id);
  const duplicate = task.state === "Active" && access.includes("createTasks");
  const edit = access.includes("editTasks");
  if (!duplicate && !edit) return null;
  return (
    <section>
      <h3>Task actions</h3>
      {dirty && <p>Save or discard your edits before using task actions.</p>}
      <div className="actionRow">
        {duplicate && (
          <button
            type="button"
            className="outline"
            disabled={busy || dirty}
            onClick={async () => {
              if (
                await change("tasks/" + task.id + "/duplicate", {
                  revision: task.revision,
                  subtasks: children && subtasks,
                })
              )
                close();
            }}
          >
            <Copy />
            Duplicate
          </button>
        )}
        {edit && (
          <Lifecycle
            selected={[task]}
            busy={busy || dirty}
            finish={close}
            change={change}
          />
        )}
      </div>
      {duplicate && children && (
        <label className="tick">
          <input
            type="checkbox"
            checked={subtasks}
            onChange={(e) => include(e.target.checked)}
          />{" "}
          Include active subtasks
        </label>
      )}
      {duplicate && (
        <small>
          Copies use saved fields. Comments, history and files stay with the
          original.
        </small>
      )}
    </section>
  );
}

export function Bulk({
  project,
  assign,
  selected,
  change,
  busy,
  finish,
}: ActionsProps & { project: Project; assign: boolean }) {
  const [stage, status] = useState("");
  const [priority, rank] = useState("");
  const [due, date] = useState("");
  const [owner, person] = useState("");
  const changes = {
    ...(stage && { stage }),
    ...(priority && { priority }),
    ...(due && { due }),
    ...(owner.trim() && { owner: owner.trim() }),
  };
  return (
    <div className="bulk actionRow">
      <b>{selected.length} selected</b>
      {selected.length > 200 ? (
        <span role="alert">Select up to 200 tasks.</span>
      ) : (
        <>
          {selected[0].state === "Active" && (
            <>
              <select
                aria-label="Bulk status"
                value={stage}
                onChange={(e) => status(e.target.value)}
              >
                <option value="">Keep status</option>
                {["Backlog", ...project.columns].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                aria-label="Bulk priority"
                value={priority}
                onChange={(e) => rank(e.target.value)}
              >
                <option value="">Keep priority</option>
                {priorities.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {assign && (
                <input
                  aria-label="Bulk owner"
                  placeholder="Keep owner"
                  value={owner}
                  maxLength={254}
                  onChange={(e) => person(e.target.value)}
                />
              )}
              <input
                type="date"
                aria-label="Bulk due date"
                value={due}
                onChange={(e) => date(e.target.value)}
              />
              <button
                className="primary"
                disabled={busy || !Object.keys(changes).length}
                onClick={async () => {
                  if (await batch(change, selected, "edit", changes)) finish();
                }}
              >
                Apply changes
              </button>
            </>
          )}
          <Lifecycle {...{ selected, change, busy, finish }} />
        </>
      )}
      <button disabled={busy} className="text" onClick={finish}>
        Clear selection
      </button>
    </div>
  );
}

export function History({ data, task }: { data: Workspace; task: Task }) {
  const events = data.activity.filter((a) => a.taskId === task.id);
  return (
    <section>
      <details>
        <summary>Activity and history ({events.length})</summary>
        {events.map((a, i) => (
          <div key={i} className="comment">
            <b>{a.actor}</b> {a.message}{" "}
            <small>{new Date(a.time).toLocaleString()}</small>
            {a.details && <p>{a.details}</p>}
          </div>
        ))}
      </details>
    </section>
  );
}

export function ManageChildren({
  parent,
  project,
  data,
  change,
  busy,
}: {
  parent: Task;
  project: Project;
  data: Workspace;
  change: Change;
  busy: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [state, filter] = useState<Task["state"]>("Active");
  const [selection, select] = useState<{ data: Workspace; ids: number[] }>();
  const [action, choose] = useState("trash");
  const all = [...data.tasks, ...data.inactive].filter(
    (t) => t.projectId === parent.projectId,
  );
  const children = all.filter((t) => t.parentId === parent.id);
  if (!children.length) return null;
  const items = children.filter((t) => t.state === state);
  const ids = selection?.data === data ? selection.ids : [];
  const selected = items.filter((t) => ids.includes(t.id));
  const nested = all.filter((t) => t.parentId && ids.includes(t.parentId));
  const linked = all.filter(
    (t) =>
      t.state === "Active" &&
      !ids.includes(t.id) &&
      (t.dependencies.some((id) => ids.includes(id)) ||
        selected.some((s) => s.dependencies.includes(t.id))),
  );
  const status = action.startsWith("stage:");
  const label = status
    ? "Change status to " + action.slice(6)
    : action === "trash"
      ? "Move to Trash"
      : action === "restore"
        ? "Restore"
        : "Archive";
  const names = (rows: Task[]) => rows.map((t) => t.key).join(", ");
  const warnings = [
    nested.length ? "Nested subtasks stay unchanged · " + names(nested) : "",
    linked.length ? "Dependency links stay in place · " + names(linked) : "",
    selected.some((s) => s.stage === "Done") ? "Includes completed work." : "",
  ].filter(Boolean);
  async function apply() {
    if (
      !confirm(
        [
          label +
            " for " +
            selected.length +
            " direct subtasks of " +
            parent.key +
            "?",
          ...selected.map((t) => t.key + " · " + t.title),
          ...warnings,
        ].join("\n"),
      )
    )
      return;
    if (
      await change("tasks/batch", {
        projectId: project.id,
        parentId: parent.id,
        tasks: selected.map(({ id, revision }) => ({ id, revision })),
        action: status ? "edit" : action,
        changes: status ? { stage: action.slice(6) } : undefined,
      })
    )
      select(undefined);
  }
  return (
    <details
      className="childManager"
      onToggle={(event) => {
        const open = event.currentTarget.open;
        expand(open);
        if (!open) select(undefined);
      }}
    >
      <summary>Manage subtasks</summary>
      {expanded && (
        <fieldset disabled={busy}>
          <label>
            Subtask group
            <select
              value={state}
              onChange={(e) => {
                const next = e.target.value as Task["state"];
                filter(next);
                choose(next === "Active" ? "trash" : "restore");
                select(undefined);
              }}
            >
              {(["Active", "Archived", "Trash"] as const).map((value) => (
                <option key={value} value={value}>
                  {value} ({children.filter((t) => t.state === value).length})
                </option>
              ))}
            </select>
          </label>
          {!!items.length && (
            <label>
              <input
                type="checkbox"
                checked={selected.length === items.length}
                onChange={(e) =>
                  select({
                    data,
                    ids: e.target.checked ? items.map((t) => t.id) : [],
                  })
                }
              />{" "}
              Select all direct subtasks
            </label>
          )}
          {items.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                checked={ids.includes(t.id)}
                onChange={(e) =>
                  select({
                    data,
                    ids: e.target.checked
                      ? [...ids, t.id]
                      : ids.filter((id) => id !== t.id),
                  })
                }
              />
              {t.key} · {t.title} · {t.stage}
            </label>
          ))}
          {!!selected.length && (
            <>
              <label>
                Subtask action
                <select value={action} onChange={(e) => choose(e.target.value)}>
                  {state === "Active" ? (
                    <>
                      <option value="trash">Move to Trash</option>
                      <option value="archive">Archive</option>
                      {["Backlog", ...project.columns].map((s) => (
                        <option key={s} value={"stage:" + s}>
                          Change status to {s}
                        </option>
                      ))}
                    </>
                  ) : (
                    <option value="restore">Restore</option>
                  )}
                </select>
              </label>
              {warnings.map((w) => (
                <small key={w}>{w}</small>
              ))}
              {selected.length > 200 && (
                <small>Choose up to 200 tasks at once.</small>
              )}
              <button
                className="outline"
                type="button"
                disabled={selected.length > 200}
                onClick={apply}
              >
                Review {selected.length} selected
              </button>
            </>
          )}
        </fieldset>
      )}
    </details>
  );
}
