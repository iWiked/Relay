import { TaskRevision } from "./agent-revision";
import { WorkerDialog, WorkerButton } from "./agent-work";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Paperclip,
  Plus,
  GitBranch,
  Copy,
  Check,
  ArrowUpRight,
} from "lucide-react";
import {
  defaults,
  priorities,
  type WorkflowInput,
  taskFields,
  type Task,
  type Workspace,
  type Project,
  type TaskFields,
} from "./model";
import { parseStage, renderStage } from "./plan-content";
import { Workflow, TaskActions, History, ManageChildren } from "./task-actions";
import { Modal, Status } from "./ui";

export type Change = (
  route: string,
  body: object,
  method?: "POST" | "PATCH",
) => Promise<unknown>;
export type Edit = { task?: Task; initial?: Partial<TaskFields> };
function saveOnEnter(e: KeyboardEvent<HTMLFormElement>) {
  if (
    e.key !== "Enter" ||
    e.defaultPrevented ||
    e.nativeEvent.isComposing ||
    e.shiftKey ||
    e.altKey
  )
    return;
  const field = e.target;
  // Leave native pickers, suggestions and focused buttons in control.
  if (!(
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && field.type === "text" && !field.list)
  ))
    return;
  e.preventDefault();
  if (!e.repeat) e.currentTarget.requestSubmit();
}

function QuickEntry({
  kind,
  value,
  setValue,
  disabled,
  busy,
  submit,
}: {
  kind: "subtask" | "comment";
  value: string;
  setValue: (text: string) => void;
  disabled: boolean;
  busy: boolean;
  submit: () => Promise<void>;
}) {
  const isTask = kind === "subtask";
  const unavailable = disabled || busy || !value.trim();
  return (
    <div className="pair">
      <input
        aria-label={isTask ? "Subtask title" : "Comment"}
        disabled={disabled}
        value={value}
        maxLength={isTask ? 180 : 5000}
        placeholder={isTask ? "New subtask" : "Write a comment"}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!e.repeat && !unavailable) void submit();
        }}
      />
      <button
        type="button"
        className="outline"
        disabled={unavailable}
        onClick={submit}
      >
        {isTask ? (
          <>
            <Plus />
            Add subtask
          </>
        ) : (
          "Post"
        )}
      </button>
    </div>
  );
}
export function ProjectEditor({
  org,
  project,
  close,
  save,
  error,
  busy,
}: {
  org: import("./session").Management;
  project?: Project;
  close: () => void;
  save: (
    name: string,
    goal: string,
    access: { visibility: string; restricted: boolean },
    columns: WorkflowInput,
  ) => void;
  error: string;
  busy: boolean;
}) {
  const [columns, setColumns] = useState<WorkflowInput>(
    () =>
      project?.columns.slice(1, -1).map((name) => ({ name, from: name })) ?? [],
  );
  const [visibility, setVisibility] = useState(
    org.kind === "Personal" || org.settings.forcePrivate
      ? "Private"
      : org.kind === "Company"
        ? "Team"
        : "Organization",
  );
  const [restricted, restrict] = useState(false);
  const [name, setName] = useState(project?.name ?? "");
  const [goal, setGoal] = useState(project?.goal ?? "");
  return (
    <Modal
      title={project ? "Project settings" : "New project"}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        inert={busy}
        onKeyDown={saveOnEnter}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          save(name, goal, { visibility, restricted }, columns);
        }}
      >
        <label>
          Project name
          <input
            autoFocus
            required
            pattern=".*\S.*"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Project goal
          <textarea
            aria-describedby="project-enter"
            maxLength={500}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="What do you want to accomplish?"
          />
        </label>
        <small id="project-enter" className="enterHint">
          Enter to save · Shift+Enter for a new line
        </small>
        {project && <Workflow rows={columns} set={setColumns} />}
        {!project && org.kind !== "Personal" && (
          <>
            <label>
              Visibility
              <select
                disabled={org.settings.forcePrivate}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
              >
                <option>Private</option>
                <option>Team</option>
                <option>Organization</option>
              </select>
            </label>
            {org.me.role === "Owner" && (
              <label className="tick">
                <input
                  type="checkbox"
                  checked={restricted}
                  onChange={(e) => restrict(e.target.checked)}
                />
                Restrict administrator access
              </label>
            )}
          </>
        )}
        <Actions
          close={close}
          error={error}
          busy={busy}
          label={project ? "Save changes" : "Create project"}
        />
      </form>
    </Modal>
  );
}
function Actions({
  close,
  error,
  busy,
  label,
  readOnly = false,
}: {
  readOnly?: boolean;
  close: () => void;
  error: string;
  busy: boolean;
  label: string;
}) {
  return (
    <footer>
      {error && <div role="alert">{error}</div>}
      <button type="button" className="outline" disabled={busy} onClick={close}>
        Cancel
      </button>
      <button className="primary" type="submit" disabled={busy || readOnly}>
        {label}
      </button>
    </footer>
  );
}
type Props = {
  s: import("./session").Session;
  project: Project;
  data: Workspace;
  edit: Edit;
  plan: (task: Task, traceId?: number) => void;
  open: (t: Task) => void;
  close: () => void;
  change: Change;
  busy: boolean;
  error: string;
};
export function Editor({
  s,
  project,
  data,
  edit,
  plan,
  open,
  close,
  change,
  busy,
  error,
}: Props) {
  const t = edit.task;
  const can = (action: string) =>
    data.permissions[project.id]?.includes(action);
  const active = !t || t.state === "Active";
  const stages = ["Backlog", ...project.columns];
  const editable = active && can(t ? "editTasks" : "createTasks");
  const assignable = editable && can("assignTasks");
  const [initial] = useState(() =>
    t ? taskFields.strip().parse(t) : { ...defaults, ...edit.initial },
  );
  const [draft, set] = useState(initial);
  const structured = parseStage(draft.title, draft.description);
  const [workerOpen, showWorker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [labels, setLabels] = useState(initial.labels.join(", "));
  const [comment, setComment] = useState("");
  const [subtask, setSubtask] = useState("");
  const [notice, notify] = useState("");
  const [copied, copy] = useState(false);
  const fields = {
    ...draft,
    labels:
      labels === initial.labels.join(", ")
        ? initial.labels
        : [
            ...new Set(
              labels
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ],
  };
  const linked = data.inactive.filter(
    (p) => p.id === initial.parentId || initial.dependencies.includes(p.id),
  );
  const peers = [...data.tasks, ...linked].filter(
    (p) => p.projectId === project.id && p.id !== t?.id,
  );
  const children = data.tasks.filter((p) => p.parentId === t?.id);
  const parent = peers.find((p) => p.id === draft.parentId);
  const owners =
    s.org.kind !== "Personal"
      ? s.org.members
          .filter((m) => m.state === "Active")
          .map((m) => ({ value: m.email, label: m.name + " @" + m.username }))
      : [
          ...new Set([
            "You",
            ...data.tasks.map((p) => p.owner).filter(Boolean),
          ]),
        ].map((value) => ({ value, label: value }));
  const dirty =
    JSON.stringify(fields) !== JSON.stringify(initial) ||
    !!comment ||
    !!subtask;
  function leave(action: () => void) {
    if (!busy && (!dirty || confirm("Discard your unsaved changes?"))) action();
  }
  function field(
    key: "title" | "owner" | "team" | "due" | "start" | "description",
  ) {
    return {
      value: draft[key],
      disabled: key === "owner" || key === "team" ? !assignable : !editable,
      onChange: (e: FormEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        set({ ...draft, [key]: e.currentTarget.value }),
    };
  }
  // Task actions close the editor on success. Lock drafts for their whole request,
  // while keeping quick-entry submissions independent.
  const taskAction: Change = async (...args) => {
    setSaving(true);
    try {
      return await change(...args);
    } finally {
      setSaving(false);
    }
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || saving) return;
    if (!editable) {
      notify("This role does not allow saving task fields.");
      return;
    }
    if (comment.trim() || subtask.trim()) {
      notify("Post or clear your pending comment or subtask before saving.");
      return;
    }
    notify("");
    setSaving(true);
    try {
      if (
        await change(
          t ? "tasks/" + t.id : "tasks",
          t
            ? { ...fields, revision: t.revision }
            : { ...fields, projectId: project.id },
          t ? "PATCH" : "POST",
        )
      )
        close();
    } finally {
      setSaving(false);
    }
  }
  const branch = t
    ? "task/" +
      t.key.toLowerCase() +
      "-" +
      t.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 48)
        .replace(/-+$/, "")
    : "";
  const editor = (
    <Modal
      wide
      title={project.name + " / " + (t?.key || "New task")}
      close={() => leave(close)}
    >
      <form
        inert={saving}
        onKeyDown={saveOnEnter}
        onSubmit={save}
        className="editor"
      >
        <div className="editBody">
          <div className="stack mainFields">
            {!active && (
              <p className="notice">{t?.state} · Restore to make changes</p>
            )}
            <label>
              Title
              <input
                autoFocus
                required
                maxLength={180}
                placeholder="What needs to be done?"
                {...field("title")}
              />
            </label>
            <label>
              Description
              <textarea
                rows={4}
                aria-describedby={editable ? "task-enter" : undefined}
                placeholder="Add context, requirements or notes…"
                maxLength={10000}
                {...field("description")}
              />
            </label>
            {structured && (
              <details className="childManager">
                <summary>Stage fields</summary>
                <small>
                  The title sets the objective. Edit dependencies in Details.
                  These fields update the description above.
                </small>
                {(
                  [
                    "instructions",
                    "deliverable",
                    "acceptance",
                    "questions",
                  ] as const
                ).map((key) => (
                  <label key={key}>
                    {
                      {
                        instructions: "Instructions",
                        deliverable: "Deliverable",
                        acceptance: "Acceptance criteria",
                        questions: "Open questions · one per line",
                      }[key]
                    }
                    <textarea
                      rows={3}
                      disabled={!editable}
                      value={
                        key === "questions"
                          ? structured.questions.join("\n")
                          : structured[key]
                      }
                      onChange={(e) =>
                        set({
                          ...draft,
                          description: renderStage({
                            ...structured,
                            [key]:
                              key === "questions"
                                ? e.target.value.split("\n")
                                : e.target.value,
                          }),
                        })
                      }
                    />
                  </label>
                ))}
              </details>
            )}
            {editable && (
              <small id="task-enter" className="enterHint">
                Enter to save · Shift+Enter for a new line
              </small>
            )}
            {t &&
              editable &&
              t.stage !== "Done" &&
              can("runAgents") &&
              (draft.parentId === t.parentId ? (
                <TaskRevision
                  task={t}
                  tasks={data.tasks}
                  org={s.org}
                  space={s.space}
                  draft={draft}
                  busy={busy}
                  apply={(result) =>
                    set({
                      ...draft,
                      title: result.title,
                      description: result.description,
                    })
                  }
                />
              ) : (
                <small>
                  Save the new parent before regenerating this task.
                </small>
              ))}
            {t && (
              <>
                <section>
                  <h3>
                    Subtasks{" "}
                    <small>
                      {children.filter((c) => c.stage === "Done").length} /{" "}
                      {children.length}
                    </small>
                  </h3>
                  {active && editable && (
                    <ManageChildren
                      parent={t}
                      project={project}
                      data={data}
                      change={change}
                      busy={busy}
                    />
                  )}
                  {children.map((c) => (
                    <button
                      className="linkRow"
                      key={c.id}
                      type="button"
                      onClick={() => leave(() => open(c))}
                    >
                      {c.title}
                      <Status stage={c.stage} />
                    </button>
                  ))}
                  <QuickEntry
                    kind="subtask"
                    value={subtask}
                    setValue={setSubtask}
                    disabled={!active || !can("createTasks")}
                    busy={busy}
                    submit={async () => {
                      notify("");
                      if (
                        await change("tasks", {
                          title: subtask,
                          projectId: project.id,
                          parentId: t.id,
                          stage: t.stage === "Backlog" ? "Backlog" : "To Do",
                        })
                      )
                        setSubtask((latest) =>
                          latest === subtask ? "" : latest,
                        );
                    }}
                  />
                </section>
                <section>
                  <h3>Attachments</h3>
                  {data.files
                    .filter((f) => f.taskId === t.id)
                    .map((f) => (
                      <a
                        className="linkRow"
                        key={f.id}
                        href={"/api/files/" + f.id + "?workspace=" + s.space}
                        download={f.name}
                      >
                        {f.name}
                        <small>{Math.ceil(f.size / 1024)} KB</small>
                      </a>
                    ))}
                  <label className="outline file">
                    <Paperclip />
                    Attach file <small>10 MB max</small>
                    <input
                      type="file"
                      aria-label="Attach file"
                      disabled={!active || busy || !can("attach")}
                      onChange={async (e) => {
                        const input = e.target;
                        const file = input.files?.[0];
                        if (file) {
                          await change(
                            "tasks/" +
                              t.id +
                              "/files?name=" +
                              encodeURIComponent(file.name),
                            file,
                          );
                          input.value = "";
                        }
                      }}
                    />
                  </label>
                </section>
                <section>
                  <h3>Comments</h3>
                  {active && can("comment") && s.org.kind !== "Personal" && (
                    <small>
                      Use @username to notify a member with project access.
                    </small>
                  )}
                  {data.comments
                    .filter((c) => c.taskId === t.id)
                    .map((c) => (
                      <div className="comment" key={c.id}>
                        <b>{c.author}</b>{" "}
                        <small>{new Date(c.time).toLocaleString()}</small>
                        <p>{c.body}</p>
                      </div>
                    ))}
                  <QuickEntry
                    kind="comment"
                    value={comment}
                    setValue={setComment}
                    disabled={!active || !can("comment")}
                    busy={busy}
                    submit={async () => {
                      notify("");
                      if (
                        await change("tasks/" + t.id + "/comments", {
                          body: comment,
                        })
                      )
                        setComment((latest) =>
                          latest === comment ? "" : latest,
                        );
                    }}
                  />
                </section>
                <History task={t} data={data} />
                <section>
                  <h3>
                    <GitBranch />
                    Development
                  </h3>
                  <button
                    type="button"
                    className="linkRow"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(branch);
                        copy(true);
                      } catch {
                        notify("Copy the branch name manually.");
                      }
                    }}
                  >
                    {branch}
                    {copied ? <Check /> : <Copy />}
                  </button>
                </section>
              </>
            )}
            {!t && <p>Save the task to add subtasks, files and comments.</p>}
          </div>
          <div className="stack details">
            {t && (
              <TaskActions
                task={t}
                change={taskAction}
                {...{ data, busy, close, dirty }}
              />
            )}
            {active && t && t.stage !== "Done" && can("runAgents") && (
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => leave(() => plan(t))}
              >
                Open in Agents
              </button>
            )}
            {active && t && (can("runAgents") || can("manageAgents")) && (
              <WorkerButton
                taskId={t.id}
                space={s.space}
                projectId={project.id}
                assign={
                  !!t.parentId &&
                  t.stage !== "Done" &&
                  !!can("runAgents") &&
                  !!editable
                }
                dirty={dirty}
                busy={busy}
                open={() => showWorker(true)}
              />
            )}
            <h3>Details</h3>
            <div>Creator · {t?.creator || s.profile.user.name}</div>
            {project.goal && (
              <div className="goal">
                <b>Project goal</b> {project.goal}
              </div>
            )}
            <label>
              Status
              <select
                value={draft.stage}
                disabled={!editable}
                onChange={(e) =>
                  set({ ...draft, stage: stages[e.target.selectedIndex] })
                }
              >
                {stages.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Owner
              <input
                placeholder="Unassigned"
                list="owners"
                maxLength={254}
                {...field("owner")}
              />
              <datalist id="owners">
                {owners.map((n) => (
                  <option key={n.value} value={n.value}>
                    {n.label}
                  </option>
                ))}
              </datalist>
            </label>
            <label>
              Priority
              <select
                value={draft.priority}
                disabled={!editable}
                onChange={(e) =>
                  set({
                    ...draft,
                    priority: priorities[e.target.selectedIndex],
                  })
                }
              >
                {priorities.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Parent
              <select
                value={draft.parentId ?? ""}
                disabled={!editable}
                onChange={(e) =>
                  set({ ...draft, parentId: Number(e.target.value) || null })
                }
              >
                <option value="">None</option>
                {peers
                  .filter(
                    (p) => p.state === "Active" || p.id === initial.parentId,
                  )
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.key} · {p.title}
                      {p.state !== "Active" && " · " + p.state}
                    </option>
                  ))}
              </select>
            </label>
            {parent && (
              <button
                className="text"
                type="button"
                onClick={() => leave(() => open(parent))}
              >
                Open {parent.key}
                <ArrowUpRight />
              </button>
            )}
            <label>
              Labels
              <input
                value={labels}
                disabled={!editable}
                onChange={(e) => setLabels(e.target.value)}
                placeholder="Separate with commas"
              />
            </label>
            <label>
              Team
              {s.org.kind === "Personal" ? (
                <input maxLength={80} {...field("team")} />
              ) : (
                <select
                  disabled={!assignable}
                  value={draft.team}
                  onChange={(e) => set({ ...draft, team: e.target.value })}
                >
                  <option value="">Unassigned</option>
                  {s.org.teams.map((t) => (
                    <option key={t.id} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
            </label>
            <label>
              Start date
              <input type="date" {...field("start")} />
            </label>
            <label>
              Due date
              <input type="date" {...field("due")} />
            </label>
            <details open={draft.dependencies.length > 0}>
              <summary>Depends on ({draft.dependencies.length})</summary>
              {!peers.length && <p>No other tasks yet.</p>}
              {peers
                .filter(
                  (p) =>
                    p.state === "Active" || initial.dependencies.includes(p.id),
                )
                .map((p) => {
                  const checked = draft.dependencies.includes(p.id);
                  return (
                    <div key={p.id} className="dep">
                      <label>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!editable}
                          onChange={() =>
                            set({
                              ...draft,
                              dependencies: checked
                                ? draft.dependencies.filter((id) => id !== p.id)
                                : [...draft.dependencies, p.id],
                            })
                          }
                        />
                        {p.key} · {p.title} ·{" "}
                        {p.state === "Active" ? p.stage : p.state}
                      </label>
                      {checked && (
                        <button
                          className="icon"
                          aria-label={"Open " + p.key}
                          type="button"
                          onClick={() => leave(() => open(p))}
                        >
                          <ArrowUpRight />
                        </button>
                      )}
                    </div>
                  );
                })}
            </details>
          </div>
        </div>
        <Actions
          close={() => leave(close)}
          error={error || notice}
          busy={busy}
          readOnly={!editable}
          label={t ? "Save changes" : "Create task"}
        />
      </form>
    </Modal>
  );
  // Keep the two dialogs as siblings so Escape only cancels the top one.
  return (
    <>
      {editor}
      {workerOpen && t && (
        <WorkerDialog
          key={t.id}
          projectId={project.id}
          taskId={t.id}
          space={s.space}
          trace={(id) => plan(t, id)}
          close={() => showWorker(false)}
        />
      )}
    </>
  );
}
