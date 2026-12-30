import { useState, useEffect } from "react";
import {
  CalendarDays,
  Plus,
  Paperclip,
  MessageSquare,
  ListChecks,
  Link2,
  Inbox,
  CornerDownRight,
  ChevronDown,
} from "lucide-react";
import {
  priorities,
  type Project,
  type Stage,
  type Task,
  type Workspace,
} from "./model";
import type { Change } from "./editor";
import { Bulk } from "./task-actions";
import { useFilters } from "./filters";
import { Schedule } from "./schedule";
import { stageColor, Avatar, Status, Priority, Tag, shortDate } from "./ui";

type ViewProps = { data: Workspace; tasks: Task[]; open: (t: Task) => void };
type BoardProps = ViewProps & {
  canCreate: boolean;
  mode: string;
  change: Change;
  busy: boolean;
  project: Project;
  create: (stage: Stage) => void;
  move: (t: Task, s: Stage) => Promise<void>;
};

function Card({
  task: t,
  data,
  open,
}: { task: Task } & Pick<ViewProps, "data" | "open">) {
  const comments = data.comments.filter((c) => c.taskId === t.id).length;
  const files = data.files.filter((f) => f.taskId === t.id).length;
  const [expanded, expand] = useState(false);
  const parent = t.parentId
    ? data.tasks.find((p) => p.id === t.parentId)
    : undefined;
  const children = data.tasks.filter((c) => c.parentId === t.id);
  const done = children.filter((c) => c.stage === "Done").length;
  const movable = data.permissions[t.projectId].includes("editTasks");
  const blocked = data.tasks.some(
    (c) => t.dependencies.includes(c.id) && c.stage !== "Done",
  );
  return (
    <div className="card">
      {parent && (
        <button
          type="button"
          className="parentLink"
          aria-label={"Open parent " + parent.key + " " + parent.title}
          title={
            "Parent · " +
            parent.key +
            " · " +
            parent.title +
            " · " +
            parent.stage
          }
          onClick={() => open(parent)}
        >
          <CornerDownRight />
          <b>{parent.key}</b>
          <span>{parent.title}</span>
        </button>
      )}
      <button
        type="button"
        className="cardOpen"
        onClick={() => open(t)}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.setData("application/x-relay", String(t.id));
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <span className="between">
          <span className="key">{t.key}</span>
          <Priority value={t.priority} compact />
        </span>
        <strong>{t.title}</strong>
        <span className="labels">
          {blocked && (
            <span className="tag warning">
              <Link2 />
              Blocked
            </span>
          )}
          {t.labels.map((l) => (
            <Tag key={l} text={l} />
          ))}
        </span>
        <span className="cardFoot">
          {t.due && (
            <span>
              <CalendarDays />
              {shortDate(t.due)}
            </span>
          )}
          {comments > 0 && (
            <span>
              <MessageSquare />
              {comments}
            </span>
          )}
          {files > 0 && (
            <span>
              <Paperclip />
              {files}
            </span>
          )}
          <Avatar name={t.owner} />
        </span>
      </button>
      {children.length > 0 && (
        <>
          <button
            type="button"
            className="subtaskProgress"
            aria-expanded={expanded}
            aria-label={
              "Subtasks of " +
              t.key +
              ", " +
              done +
              " of " +
              children.length +
              " done"
            }
            onClick={() => expand(!expanded)}
          >
            <ListChecks />
            Subtasks
            <span className="track">
              <span style={{ width: (100 * done) / children.length + "%" }} />
            </span>
            {done}/{children.length}
            <ChevronDown />
          </button>
          {expanded && (
            <div className="childList">
              {children.map((child) => (
                <button
                  key={child.id}
                  type="button"
                  onClick={() => open(child)}
                  aria-label={
                    "Open subtask " +
                    child.key +
                    " " +
                    child.title +
                    ", " +
                    child.stage
                  }
                  title={child.title + " · " + child.stage}
                >
                  <span className="between">
                    <b>{child.key}</b>
                    <Status stage={child.stage} />
                  </span>
                  <span>{child.title}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Tasks({
  data,
  tasks,
  mode,
  open,
  create,
  move,
  canCreate,
  project,
  change,
  busy,
}: BoardProps) {
  const columns = project?.columns ?? [];
  const inactive = mode === "Archive" || mode === "Trash";
  const selectable =
    (mode === "List" || mode === "Backlog" || inactive) &&
    data.permissions[project.id].includes("editTasks");
  const [selection, select] = useState<number[]>([]);
  // A refresh may replace task revisions or permissions. Require a fresh selection.
  useEffect(() => select([]), [data]);
  const [over, setOver] = useState<Stage>();
  const board = mode === "Board";
  const backlog = mode === "Backlog";
  const source = tasks.filter((t) =>
    board ? t.stage !== "Backlog" : backlog ? t.stage === "Backlog" : true,
  );
  const { filtered, active, tools } = useFilters(
    source,
    data,
    project,
    mode,
    change,
    busy,
    () => select([]),
  );
  const selected = filtered.filter((t) => selection.includes(t.id));
  const all = selected.length > 0 && selected.length === filtered.length;
  return (
    <>
      {tools}
      {selectable && selected.length > 0 && (
        <Bulk
          project={project}
          assign={data.permissions[project.id].includes("assignTasks")}
          {...{ selected, change, busy }}
          finish={() => select([])}
        />
      )}
      {active && !filtered.length ? (
        <div className="empty">No matching tasks</div>
      ) : mode === "Calendar" || mode === "Timeline" ? (
        <Schedule tasks={filtered} mode={mode} open={open} />
      ) : board ? (
        <div
          className="board"
          style={{
            gridTemplateColumns:
              "repeat(" + columns.length + ", var(--lane-width))",
          }}
        >
          {columns.map((stage) => {
            const items = filtered.filter((t) => t.stage === stage);
            return (
              <section
                key={stage}
                aria-label={stage}
                className={"lane " + (over === stage ? "over" : "")}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes("application/x-relay")) {
                    e.preventDefault();
                    setOver(stage);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setOver(undefined);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(undefined);
                  const t = filtered.find(
                    (t) =>
                      t.id ===
                      Number(e.dataTransfer.getData("application/x-relay")),
                  );
                  if (t && t.stage !== stage) void move(t, stage);
                }}
              >
                <header>
                  <Status stage={stage} />
                  <span className="count">{items.length}</span>
                  <button
                    aria-label={"Add task to " + stage}
                    className="icon"
                    disabled={!canCreate}
                    onClick={() => create(stage)}
                  >
                    <Plus />
                  </button>
                </header>
                {items.map((t) => (
                  <Card key={t.id} task={t} data={data} open={open} />
                ))}
                <button
                  className="add"
                  disabled={!canCreate}
                  onClick={() => create(stage)}
                >
                  <Plus />
                  Add task
                </button>
              </section>
            );
          })}
        </div>
      ) : filtered.length ? (
        <div className="tableWrap">
          <table>
            <thead>
              <tr>
                {selectable && (
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select all visible tasks"
                      checked={all}
                      disabled={busy}
                      onChange={() =>
                        select(all ? [] : filtered.map((t) => t.id))
                      }
                    />
                  </th>
                )}
                {[
                  "Task",
                  "Status",
                  "Priority",
                  "Owner",
                  "Due date",
                  backlog ? "Plan" : "Labels",
                ].map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => (
                <tr key={t.id} onClick={() => open(t)}>
                  {selectable && (
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={"Select " + t.key}
                        checked={selection.includes(t.id)}
                        disabled={busy}
                        onChange={(e) =>
                          select(
                            e.target.checked
                              ? [...selection, t.id]
                              : selection.filter((id) => id !== t.id),
                          )
                        }
                      />
                    </td>
                  )}
                  <td>
                    <button className="taskName">
                      <small>{t.key}</small>
                      {t.title}
                    </button>
                  </td>
                  <td>
                    <Status stage={t.stage} />
                  </td>
                  <td>
                    <Priority value={t.priority} />
                  </td>
                  <td>
                    <span className="inline">
                      <Avatar name={t.owner} />
                      {t.owner || "Unassigned"}
                    </span>
                  </td>
                  <td>{shortDate(t.due)}</td>
                  <td>
                    {backlog ? (
                      <button
                        disabled={
                          !data.permissions[t.projectId].includes("editTasks")
                        }
                        className="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          void move(t, "To Do");
                        }}
                      >
                        Move to board
                      </button>
                    ) : (
                      <div className="labels">
                        {t.labels.map((l) => (
                          <Tag key={l} text={l} />
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">
          <Inbox />{" "}
          {inactive
            ? mode + " is empty"
            : backlog
              ? "Your backlog is empty"
              : "No tasks yet"}{" "}
          {!inactive && (
            <button
              className="outline"
              disabled={!canCreate}
              onClick={() => create(backlog ? "Backlog" : "To Do")}
            >
              <Plus />
              Add task
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function Summary({
  data,
  tasks,
  open,
  projectId,
}: { projectId: number } & ViewProps) {
  const done = tasks.filter((t) => t.stage === "Done").length;
  const percent = tasks.length ? Math.round((100 * done) / tasks.length) : 0;
  let edge = 0;
  const stages = [
    "Backlog",
    ...data.projects.find((p) => p.id === projectId)!.columns,
  ];
  const groups = stages.map((s) => {
    const count = tasks.filter((t) => t.stage === s).length;
    const start = edge;
    edge += (count * 100) / (tasks.length || 1);
    return {
      s,
      count,
      slice: "var(--s" + stageColor(s) + ") " + start + "% " + edge + "%",
    };
  });
  const history = data.activity
    .filter((a) => a.projectId === projectId)
    .slice(0, 8);
  return (
    <div className="summary">
      <section>
        <h2>Status overview</h2>
        <p>
          {done} of {tasks.length} completed
        </p>
        <div className="chart">
          <div
            className="ring"
            style={{
              background: tasks.length
                ? "conic-gradient(" + groups.map((g) => g.slice).join(",") + ")"
                : "#eee",
            }}
          >
            <strong>{percent}%</strong>
          </div>
          <div>
            {groups.map((g) => (
              <div className="between" key={g.s}>
                <Status stage={g.s} />
                {g.count}
              </div>
            ))}
          </div>
        </div>
      </section>
      <section>
        <h2>Priority breakdown</h2>
        {priorities.map((p, i) => {
          const count = tasks.filter((t) => t.priority === p).length;
          return (
            <div key={p} className="bar">
              <Priority value={p} />
              <div>
                <div
                  className={"pr" + i}
                  style={{ width: (100 * count) / (tasks.length || 1) + "%" }}
                />
              </div>
              {count}
            </div>
          );
        })}
      </section>
      <section>
        <h2>Recent activity</h2>
        {history.map((a, i) => {
          const t = tasks.find((t) => t.id === a.taskId);
          return (
            <button
              key={i}
              disabled={!t}
              className="event"
              onClick={() => t && open(t)}
            >
              <Avatar name={a.actor} />
              <span>
                {a.actor} {a.message}
                {t && " · " + t.title}
              </span>
              <small>{new Date(a.time).toLocaleString()}</small>
            </button>
          );
        })}
      </section>
    </div>
  );
}
