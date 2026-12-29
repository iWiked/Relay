import { useState } from "react";
import {
  CalendarDays,
  Plus,
  Paperclip,
  MessageSquare,
  ListChecks,
  Link2,
  Search,
  SlidersHorizontal,
  ArrowUpDown,
  Check,
  Inbox,
  CornerDownRight,
  ChevronDown,
} from "lucide-react";
import {
  columns,
  priorities,
  stages,
  type Stage,
  type Task,
  type Workspace,
} from "./model";
import { Avatar, Status, Priority, Tag, shortDate } from "./ui";

type ViewProps = { data: Workspace; tasks: Task[]; open: (t: Task) => void };
type BoardProps = ViewProps & {
  canCreate: boolean;
  mode: string;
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
}: BoardProps) {
  const [search, setSearch] = useState("");
  const [priority, setPriority] = useState("");
  const [owner, setOwner] = useState("");
  const [filters, setFilters] = useState(false);
  const [sort, setSort] = useState("");
  const [over, setOver] = useState<Stage>();
  const board = mode === "Board";
  const backlog = mode === "Backlog";
  const source = tasks.filter((t) =>
    board ? t.stage !== "Backlog" : backlog ? t.stage === "Backlog" : true,
  );
  const names = [...new Set(source.map((t) => t.owner).filter(Boolean))];
  if (owner && !names.includes(owner)) names.push(owner);
  const filtered = source.filter(
    (t) =>
      (!priority || t.priority === priority) &&
      (!owner || t.owner === owner) &&
      [t.title, t.key, t.team, t.owner, ...t.labels, t.description]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  if (sort === "Priority")
    filtered.sort(
      (a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority),
    );
  if (sort === "Due date")
    filtered.sort((a, b) => (a.due || "z").localeCompare(b.due || "z"));
  if (sort === "Newest") filtered.sort((a, b) => b.id - a.id);
  const active = Boolean(owner || priority || search);
  return (
    <>
      <div className="tools">
        <label className="search">
          <Search />
          <input
            placeholder="Search tasks"
            aria-label="Search tasks"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {names.length > 0 && (
          <div className="people">
            {names.slice(0, 5).map((n) => (
              <button
                key={n}
                aria-pressed={owner === n}
                aria-label={"Filter by " + n}
                onClick={() => setOwner(n === owner ? "" : n)}
              >
                <Avatar name={n} />
              </button>
            ))}
          </div>
        )}
        <button
          className={
            "outline " + (filters || priority || owner ? "selected" : "")
          }
          onClick={() => setFilters(!filters)}
          aria-expanded={filters}
        >
          <SlidersHorizontal />
          Filters{(priority || owner) && " •"}
        </button>
        {active && (
          <button
            className="text"
            onClick={() => {
              setPriority("");
              setOwner("");
              setSearch("");
            }}
          >
            Clear
          </button>
        )}
        <label className="sort outline">
          <ArrowUpDown />
          {sort || "Sort"}
          <select
            aria-label="Sort tasks"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="">Default order</option>
            {["Priority", "Due date", "Newest"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {filters && (
        <div className="filters">
          <select
            aria-label="Priority filter"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="">All priorities</option>
            {priorities.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <select
            aria-label="Owner filter"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            <option value="">All owners</option>
            {names.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
      )}
      {active && !filtered.length ? (
        <div className="empty">No matching tasks</div>
      ) : board ? (
        <div className="board">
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
          <Inbox /> {backlog ? "Your backlog is empty" : "No tasks yet"}{" "}
          <button
            className="outline"
            disabled={!canCreate}
            onClick={() => create(backlog ? "Backlog" : "To Do")}
          >
            <Plus />
            Add task
          </button>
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
  const groups = stages.map((s, i) => {
    const count = tasks.filter((t) => t.stage === s).length;
    const start = edge;
    edge += (count * 100) / (tasks.length || 1);
    return {
      s,
      count,
      slice: "var(--s" + i + ") " + start + "% " + edge + "%",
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
