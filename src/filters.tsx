import { useState } from "react";
import {
  Search,
  SlidersHorizontal,
  ArrowUpDown,
  Bookmark,
  X,
} from "lucide-react";
import { Avatar } from "./ui";
import {
  emptyFilters,
  filters as filterSchema,
  priorities,
  savedView,
  type Filters,
  type Task,
  type Workspace,
  type Project,
} from "./model";
import type { Change } from "./editor";
import { today, offset } from "./schedule";

function choices(items: string[], value: string) {
  return [...new Set([...items, value].filter(Boolean))].sort();
}
export function useFilters(
  source: Task[],
  data: Workspace,
  project: Project,
  mode: string,
  change: Change,
  busy: boolean,
  reset: () => void,
) {
  const [current, set] = useState(emptyFilters);
  const [filters, setFilters] = useState(false);
  const [name, setName] = useState("");
  const { search, owner, priority, status, team, due, label, blocked, sort } =
    current;
  const update = (values: Partial<Filters>) => {
    reset();
    set({ ...current, ...values });
  };
  const names = choices(
    source.map((t) => t.owner),
    owner,
  );
  const open = new Set(
    data.tasks.filter((t) => t.stage !== "Done").map((t) => t.id),
  );
  const date = today(),
    week = offset(date, 6);
  const filtered = source.filter(
    (t) =>
      (!priority || t.priority === priority) &&
      (!owner || t.owner === owner) &&
      (!team || t.team === team) &&
      (!status || t.stage === status) &&
      (!label || t.labels.includes(label)) &&
      (!blocked || t.dependencies.some((id) => open.has(id))) &&
      (!due ||
        (due === "No due date"
          ? !t.due
          : due === "Overdue"
            ? t.due && t.due < date && t.stage !== "Done"
            : t.due >= date && t.due <= week)) &&
      [t.title, t.key, t.team, t.owner, ...t.labels, t.description]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  if (sort === "Priority")
    filtered.sort(
      (a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority),
    );
  if (sort === "Due date")
    filtered.sort((a, b) => (a.due || "z").localeCompare(b.due || "z"));
  if (sort === "Newest") filtered.sort((a, b) => b.id - a.id);
  const active = Boolean(
    owner || priority || search || status || team || due || label || blocked,
  );
  const canSave = savedView.shape.mode.safeParse(mode).success;
  const views = data.views.filter(
    (v) => v.projectId === project?.id && v.mode === mode,
  );
  function pick(key: "status" | "label" | "team", items: string[]) {
    return (
      <select
        aria-label={key + " filter"}
        value={current[key]}
        onChange={(e) => update({ [key]: e.target.value })}
      >
        <option value="">
          All {key === "status" ? "statuses" : key + "s"}
        </option>
        {choices(items, current[key]).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    );
  }
  const tools = (
    <>
      <div className="tools">
        <label className="search">
          <Search />
          <input
            placeholder="Search tasks"
            aria-label="Search tasks"
            value={search}
            maxLength={250}
            onChange={(e) => update({ search: e.target.value })}
          />
        </label>
        {names.length > 0 && (
          <div className="people">
            {names.slice(0, 5).map((n) => (
              <button
                key={n}
                aria-pressed={owner === n}
                aria-label={"Filter by " + n}
                onClick={() => update({ owner: n === owner ? "" : n })}
              >
                <Avatar name={n} />
              </button>
            ))}
          </div>
        )}
        <button
          className={"outline " + (filters || active ? "selected" : "")}
          onClick={() => setFilters(!filters)}
          aria-expanded={filters}
        >
          <SlidersHorizontal />
          Filters{active && " •"}
        </button>
        {active && (
          <button
            className="text"
            onClick={() => {
              update(emptyFilters);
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
            onChange={(e) =>
              update({ sort: filterSchema.shape.sort.parse(e.target.value) })
            }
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
            onChange={(e) =>
              update({
                priority: filterSchema.shape.priority.parse(e.target.value),
              })
            }
          >
            <option value="">All priorities</option>
            {priorities.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <select
            aria-label="Owner filter"
            value={owner}
            onChange={(e) => update({ owner: e.target.value })}
          >
            <option value="">All owners</option>
            {names.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          {pick(
            "status",
            mode === "My tasks"
              ? source.map((t) => t.stage)
              : ["Backlog", ...project.columns],
          )}
          {pick(
            "team",
            source.map((t) => t.team),
          )}
          {pick(
            "label",
            source.flatMap((t) => t.labels),
          )}
          <select
            aria-label="Due filter"
            value={due}
            onChange={(e) =>
              update({ due: filterSchema.shape.due.parse(e.target.value) })
            }
          >
            {filterSchema.shape.due.options.map((n) => (
              <option key={n} value={n}>
                {n || "Any due date"}
              </option>
            ))}
          </select>
          <label className="inline">
            <input
              type="checkbox"
              checked={blocked}
              onChange={(e) => update({ blocked: e.target.checked })}
            />
            Blocked only
          </label>
          {canSave && (
            <form
              className="saveView inline"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!name.trim() || busy) return;
                if (
                  await change("views", {
                    projectId: project.id,
                    mode,
                    name,
                    filters: current,
                  })
                )
                  setName("");
              }}
            >
              <input
                aria-label="View name"
                placeholder="Private view name"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="outline" disabled={busy || !name.trim()}>
                <Bookmark />
                {views.some((v) => v.name === name.trim())
                  ? "Update view"
                  : "Save view"}
              </button>
            </form>
          )}
        </div>
      )}
      {!!views.length && (
        <div className="saved actionRow">
          {views.map((v) => (
            <span className="inline" key={v.name}>
              <button onClick={() => update(v.filters)}>
                <Bookmark />
                {v.name}
              </button>
              <button
                aria-label={"Remove view " + v.name}
                disabled={busy}
                onClick={() => change("views", { ...v, remove: true })}
              >
                <X />
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );
  return { filtered, tools, active };
}
