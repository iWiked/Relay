import { Gate, Account, type Panel } from "./account";
import { type Session, type Management, request } from "./session";
import { Building2, ChevronsUpDown, BookMarked } from "lucide-react";
import "./access.css";
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  PanelLeft,
  ChevronRight,
  Plus,
  House,
  SquareCheckBig,
  Settings2,
  Star,
  FolderKanban,
  ArrowUpRight,
} from "lucide-react";
import "@fontsource-variable/inter/index.css";
import "./style.css";
import "./dialog.css";
import "./planning.css";
import "./agents.css";
import { WorkspaceTools } from "./workspace-tools";
import { snapshot, type Project, type Task, type Workspace } from "./model";
import { Avatar, Modal, ProjectIcon } from "./ui";
import { Tasks, Summary } from "./views";
import type { Change, Edit } from "./editor";

import { ProjectEntry, tabs } from "./project-menu";

const Repositories = lazy(() => import("./repository-library"));
const Agents = lazy(() =>
  import("./agent-panel").then((m) => ({ default: m.Agents })),
);
const Administration = lazy(() =>
  import("./administration").then((m) => ({ default: m.Administration })),
);
const Editor = lazy(() =>
  import("./editor").then((m) => ({ default: m.Editor })),
);
const ProjectEditor = lazy(() =>
  import("./editor").then((m) => ({ default: m.ProjectEditor })),
);

class Feature extends Component<{ children: ReactNode; close?: () => void }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    const { close, children } = this.props;
    const message = this.state.failed ? (
      <p className="stack" role="alert">
        Relay couldn't open this view. Check your connection and reload the
        page.
      </p>
    ) : (
      <p className="stack" role="status">
        Loading…
      </p>
    );
    const fallback = close ? (
      <Modal title="Relay" close={close}>
        {message}
      </Modal>
    ) : (
      message
    );
    return this.state.failed ? (
      fallback
    ) : (
      <Suspense fallback={fallback}>{children}</Suspense>
    );
  }
}

type Page = (typeof tabs)[number][0] | "Home" | "My tasks";
type Dialog =
  { type: "project"; project?: Project } | { type: "task"; edit: Edit };
async function load(space: number) {
  const response = await fetch("/api/workspace", {
    headers: { "x-workspace": String(space) },
  });
  if (response.status === 401 || response.status === 428) {
    location.reload();
    throw Error("Session expired");
  }
  if (!response.ok) throw Error("Cannot load workspace");
  return snapshot.parse(await response.json());
}
function App({ s }: { s: Session }) {
  const { space, profile } = s;
  const [repositoryProject, librarian] = useState<number | undefined>(() =>
    location.hash.startsWith("#repositories") ? 0 : undefined,
  );
  const [org, setOrg] = useState(s.org);
  const personal = org.kind === "Personal";
  const [panel, show] = useState<Panel | "Organization" | undefined>(() =>
    location.hash.startsWith("#join=") || location.hash === "#workspaces"
      ? "Workspaces"
      : location.hash === "#security"
        ? "Account security"
        : location.hash.startsWith("#admin") && !personal
          ? "Organization"
          : undefined,
  );
  const closePanel = () => {
    show(undefined);
    history.replaceState(null, "", "/");
  };
  const preferences = "relay." + profile.user.id + "." + space;
  const [data, setData] = useState<Workspace>();
  const [requestedPage, setPage] = useState<Page>("Board");
  const [runFilter, filterRun] = useState<{ id: number; ids: number[] }>();
  const [agentTask, targetTask] = useState<number>();
  const [workerTrace, traceWorker] = useState<number>();
  const [projectId, setProjectId] = useState(1);
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  async function refreshAfterWrite() {
    try {
      setData(await load(space));
      setNeedsRefresh(false);
    } catch {
      // Acknowledge the committed write, but only allow reads until we recover.
      setNeedsRefresh(true);
    }
  }
  const [dialog, setDialog] = useState<Dialog>();
  const [side, toggle] = useState(() => window.innerWidth > 800);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 800px)");
    const resize = () => toggle(!narrow.matches);
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, []);
  const [favorites, favorite] = useState(
    () =>
      new Set(
        (localStorage.getItem(preferences + ".stars") || "")
          .split(",")
          .map(Number),
      ),
  );
  useEffect(() => {
    load(space)
      .then((d) => {
        setData(d);
        if (d.projects[0])
          setProjectId(
            d.projects.find(
              (p) =>
                p.id === Number(localStorage.getItem(preferences + ".project")),
            )?.id ?? d.projects[0].id,
          );
        else setPage("Home");
      })
      .catch((e) => report(e.message));
  }, []);
  const change: Change = async (route, body, method = "POST") => {
    if (busy || needsRefresh) {
      report("Wait for the current update to finish, then try again.");
      return;
    }
    setBusy(true);
    report("");
    try {
      const file = body instanceof File;
      if (file && body.size > 10 * 1024 * 1024)
        throw Error("Attachments must be 10 MB or smaller.");
      const response = await fetch("/api/" + route, {
        method,
        headers: {
          "x-workspace": String(space),
          "Content-Type": file
            ? "application/octet-stream"
            : "application/json",
        },
        body: file ? body : JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Save failed");
      await refreshAfterWrite();
      return result;
    } catch (e) {
      report(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };
  if (!data)
    return (
      <div className="empty">
        {error || "Loading Relay…"}
        {error && (
          <button className="outline" onClick={() => location.reload()}>
            Retry
          </button>
        )}
      </div>
    );
  const project =
    data.projects.find((p) => p.id === projectId) ?? data.projects[0];
  const page =
    requestedPage !== "My tasks" &&
    !data.projects.some((p) => p.id === projectId)
      ? "Home"
      : requestedPage;
  const inProject = page !== "Home" && page !== "My tasks";
  const source =
    page === "Archive" || page === "Trash"
      ? data.inactive.filter(
          (t) => t.state === (page === "Archive" ? "Archived" : "Trash"),
        )
      : data.tasks;
  const tasks = source.filter((t) =>
    page === "My tasks"
      ? t.owner === (personal ? "You" : profile.user.email)
      : t.projectId === project?.id,
  );
  const editing = dialog?.type === "task" ? dialog.edit.task : undefined;
  const editProject = editing
    ? data.projects.find((p) => p.id === editing.projectId)
    : project;
  const starred = favorites.has(projectId);
  const canCreate = org.allowed.includes("createProjects");
  const canTask =
    !!project && data.permissions[project.id]?.includes("createTasks");
  const close = () => {
    setDialog(undefined);
    report("");
  };
  function go(target: Page, id = projectId) {
    close();
    filterRun(undefined);
    targetTask(undefined);
    traceWorker(undefined);
    setPage(target);
    setProjectId(id);
    localStorage.setItem(preferences + ".project", String(id));
    if (window.innerWidth <= 800) toggle(false);
  }
  function open(task: Task) {
    setDialog({ type: "task", edit: { task } });
    report("");
  }
  function create(stage: Task["stage"]) {
    setDialog({
      type: "task",
      edit: {
        initial: {
          stage,
          owner:
            page === "My tasks" &&
            data?.permissions[project.id]?.includes("assignTasks")
              ? personal
                ? "You"
                : profile.user.email
              : "",
        },
      },
    });
    report("");
  }
  function newProject() {
    setDialog({ type: "project" });
    report("");
  }
  function toggleStar(id: number) {
    const next = new Set(favorites);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    localStorage.setItem(preferences + ".stars", [...next].join(","));
    favorite(next);
  }
  const item = (p: Project, home = false) => {
    const all = home ? data.tasks.filter((t) => t.projectId === p.id) : [];
    const done = all.filter((t) => t.stage === "Done").length;
    return (
      <ProjectEntry
        key={p.id}
        project={p}
        home={home}
        current={inProject && p.id === projectId}
        go={(tab) => go(tab, p.id)}
        starred={favorites.has(p.id)}
        star={() => toggleStar(p.id)}
        settings={
          data.permissions[p.id].includes("editProjects")
            ? () => {
                report("");
                setDialog({ type: "project", project: p });
              }
            : undefined
        }
      >
        {home ? (
          <>
            <span className="inline">
              <ProjectIcon id={p.id} />
              {p.name}
              <ArrowUpRight />
            </span>
            <p>{p.goal || "No goal set"}</p>
            <small>
              {done} of {all.length} completed
            </small>
            <progress max={all.length || 1} value={done} />
          </>
        ) : (
          <>
            <ProjectIcon id={p.id} />
            <span>{p.name}</span>
          </>
        )}
      </ProjectEntry>
    );
  };
  return (
    <div className={"shell " + (side ? "expanded" : "")}>
      {side && (
        <>
          <button
            className="scrim"
            aria-label="Close sidebar"
            onClick={() => toggle(false)}
          />
          <aside>
            <button className="brand" onClick={() => go("Home")}>
              <svg viewBox="0 0 32 32" fill="currentColor">
                <path d="M3 15 11 3h10l-8 12zM3 29l16-24h10L13 29zm14 0 7-11 6 11z" />
              </svg>
              Relay
            </button>
            <button
              className="workspaceButton"
              title="Workspaces"
              aria-label="Workspaces"
              onClick={() => show("Workspaces")}
            >
              <Building2 />
              <span>{org.name}</span>
              <ChevronsUpDown />
            </button>
            <nav>
              {!personal && (
                <button onClick={() => show("Organization")}>
                  <Settings2 />
                  Organization
                </button>
              )}
              <button
                className={page === "Home" ? "current" : ""}
                onClick={() => go("Home")}
              >
                <House />
                Home
              </button>
              <button
                className={page === "My tasks" ? "current" : ""}
                onClick={() => go("My tasks")}
              >
                <SquareCheckBig />
                My tasks
              </button>
              <button onClick={() => librarian(0)}>
                <BookMarked />
                Repositories
              </button>
              {!!data.projects.some((p) => favorites.has(p.id)) && (
                <>
                  <h4>Starred</h4>
                  {data.projects
                    .filter((p) => favorites.has(p.id))
                    .map((p) => item(p))}
                </>
              )}
              <h4>
                Projects
                <button
                  className="icon"
                  disabled={!canCreate}
                  title="New project"
                  aria-label="New project"
                  onClick={newProject}
                >
                  <Plus />
                </button>
              </h4>
              {data.projects
                .filter((p) => !org.projects[p.id]?.section)
                .map((p) => item(p))}
              {org.sections.map((group) => (
                <div key={group.id}>
                  <h4>
                    {group.restricted ? "🔒 " : ""}
                    {group.name}
                  </h4>
                  {data.projects
                    .filter((p) => org.projects[p.id]?.section === group.id)
                    .map((p) => item(p))}
                </div>
              ))}
            </nav>
            <button
              className="profile"
              aria-label="Account security"
              onClick={() => show("Account security")}
            >
              <Avatar name={profile.user.name} />
              <span>
                {profile.user.name}
                <small title="Account security">@{profile.user.username}</small>
              </span>
            </button>
          </aside>
        </>
      )}
      <main>
        <header className="top">
          <button
            className="icon"
            aria-label="Toggle sidebar"
            onClick={() => toggle(!side)}
          >
            <PanelLeft />
          </button>
          <i />
          <button className="crumb" onClick={() => go("Home")}>
            Projects
          </button>
          <ChevronRight />
          <strong>{inProject ? project.name : page}</strong>
          <WorkspaceTools
            data={data}
            busy={busy || needsRefresh}
            change={change}
            open={open}
            space={space}
            refresh={setData}
            load={load}
            canCreate={canTask}
            create={() => create(page === "Backlog" ? "Backlog" : "To Do")}
          />
          {page === "Home" || !project ? (
            <button
              disabled={!canCreate}
              className="primary"
              onClick={newProject}
            >
              <Plus />
              New project
            </button>
          ) : (
            <button
              className="primary"
              disabled={!canTask}
              onClick={() => create(page === "Backlog" ? "Backlog" : "To Do")}
            >
              <Plus />
              New task
            </button>
          )}
        </header>
        <div className="content">
          {inProject ? (
            <>
              <div className="heading">
                <ProjectIcon id={project.id} />
                <h1>{project.name}</h1>
                <button
                  className="icon"
                  title="Star project"
                  aria-label="Star project"
                  aria-pressed={starred}
                  onClick={() => toggleStar(projectId)}
                >
                  <Star
                    fill={starred ? "#f8ba37" : "none"}
                    color={starred ? "#e49b11" : undefined}
                  />
                </button>
                <button
                  className="icon"
                  title="Project repositories"
                  aria-label="Project repositories"
                  onClick={() => librarian(project.id)}
                >
                  <BookMarked />
                </button>
                <button
                  className="icon settings"
                  disabled={
                    !data.permissions[project.id].includes("editProjects")
                  }
                  title="Project settings"
                  aria-label="Project settings"
                  onClick={() => setDialog({ type: "project", project })}
                >
                  <Settings2 />
                </button>
              </div>
              <div className="tabs" role="tablist">
                {tabs.map(([name, Icon]) => (
                  <button
                    key={name}
                    role="tab"
                    aria-selected={page === name}
                    onClick={() => go(name)}
                  >
                    <Icon />
                    {name}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <h1>{page}</h1>
          )}
          {error && !dialog && <div role="alert">{error}</div>}
          {page === "Home" ? (
            <>
              {personal && profile.claim && (
                <button
                  className="notice import"
                  onClick={() => show("Workspaces")}
                >
                  Your original projects are available. Import into Personal{" "}
                  <ArrowUpRight />
                </button>
              )}
              <h2 className="inline">
                <FolderKanban />
                Projects
              </h2>
              <div className="projects">
                {data.projects.map((p) => item(p, true))}
              </div>
            </>
          ) : page === "Agents" ? (
            <Feature>
              <Agents
                showCreated={(id, ids) => {
                  go("List", project.id);
                  filterRun({ id, ids });
                }}
                key={
                  project.id +
                  ":" +
                  (agentTask ?? "") +
                  ":" +
                  (workerTrace ?? "")
                }
                traceId={workerTrace}
                refreshWorkspace={async () => {
                  setBusy(true);
                  try {
                    setData(await load(space));
                  } catch (e) {
                    report(
                      e instanceof Error
                        ? e.message
                        : "Unable to refresh Relay.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
                {...{ space, org, data, project, change, error, open }}
                taskId={agentTask}
                clear={() => report("")}
                busy={busy || needsRefresh}
              />
            </Feature>
          ) : page === "Summary" ? (
            <>
              <p className="objective">{project.goal}</p>
              <Summary
                data={data}
                tasks={tasks}
                projectId={project.id}
                open={open}
              />
            </>
          ) : (
            <>
              {runFilter && page === "List" && (
                <div className="agentRow">
                  <strong>Active tasks created by run #{runFilter.id}</strong>
                  <button className="text" onClick={() => filterRun(undefined)}>
                    Show all tasks
                  </button>
                </div>
              )}
              <Tasks
                key={
                  projectId +
                  page +
                  JSON.stringify(project?.columns) +
                  (runFilter?.id ?? "")
                }
                data={data}
                tasks={
                  runFilter && page === "List"
                    ? tasks.filter((t) => runFilter.ids.includes(t.id))
                    : tasks
                }
                canCreate={canTask}
                open={open}
                mode={page}
                change={change}
                busy={busy}
                project={project}
                create={create}
                move={async (t, stage) => {
                  await change(
                    "tasks/" + t.id,
                    { revision: t.revision, stage },
                    "PATCH",
                  );
                }}
              />
            </>
          )}
        </div>
      </main>
      {repositoryProject !== undefined && (
        <Feature close={() => librarian(undefined)}>
          <Repositories
            s={{ ...s, org }}
            data={data}
            initial={repositoryProject}
            close={() => {
              librarian(undefined);
              history.replaceState(null, "", "/");
            }}
          />
        </Feature>
      )}
      {panel &&
        (panel === "Organization" ? (
          <Feature close={closePanel}>
            <Administration s={{ ...s, org }} data={data} close={closePanel} />
          </Feature>
        ) : (
          <Account s={s} mode={panel} close={closePanel} />
        ))}
      {dialog?.type === "project" && (
        <Feature close={close}>
          <ProjectEditor
            org={org}
            project={dialog.project}
            busy={busy}
            error={error}
            close={close}
            save={async (name, goal, access, columns) => {
              const p = dialog.project;
              const result = await change(
                p ? "projects/" + p.id : "projects",
                p
                  ? { name, goal, columns, revision: p.revision }
                  : { name, goal, ...access },
                p ? "PATCH" : "POST",
              );
              if (
                result &&
                typeof result === "object" &&
                "id" in result &&
                typeof result.id === "number"
              ) {
                if (p) close();
                else go("Board", result.id);
                if (!p)
                  try {
                    setOrg(
                      await request<Management>("management", undefined, space),
                    );
                  } catch (e) {
                    report("Project saved. Reload to refresh access settings.");
                  }
              }
            }}
          />
        </Feature>
      )}
      {dialog?.type === "task" &&
        (!editProject ? (
          <Modal title="Task unavailable" close={close}>
            <p className="stack" role="alert">
              You no longer have access to this project.
            </p>
          </Modal>
        ) : (
          <Feature close={close}>
            <Editor
              key={dialog.edit.task?.id ?? "new"}
              project={editProject}
              data={data}
              s={s}
              edit={dialog.edit}
              plan={(task, traceId) => {
                go("Agents", task.projectId);
                targetTask(task.id);
                traceWorker(traceId);
              }}
              open={open}
              close={close}
              change={change}
              busy={busy}
              error={error}
            />
          </Feature>
        ))}
      {needsRefresh && (
        <Modal title="Changes saved">
          <div className="stack">
            <p role="alert">
              Relay saved your changes but couldn't refresh the workspace. Retry
              to load the latest data.
            </p>
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await refreshAfterWrite();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Refreshing…" : "Retry refresh"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <Gate>{(s) => <App s={s} />}</Gate>,
);
