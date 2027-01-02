import { useEffect, useState } from "react";
import { BookMarked, GitBranch, RefreshCw, ShieldCheck } from "lucide-react";
import type { Workspace } from "./model";
import { message, request, type Session } from "./session";
import type { Library, Repository, RepositoryCommand } from "./repositories";
import { Modal } from "./ui";
import "./repositories.css";

const stamp = (t: number) => new Date(t).toLocaleString();
type Send = (action: RepositoryCommand) => Promise<void>;
export default function RepositoryLibrary({
  s,
  data,
  initial,
  close,
}: {
  s: Session;
  data: Workspace;
  initial: number;
  close: () => void;
}) {
  const [project, select] = useState(initial),
    [version, reload] = useState(0);
  const [library, set] = useState<Library>();
  const [busy, working] = useState(true),
    [error, report] = useState("");
  const [file, preview] = useState<{
    content: string;
    sha: string;
    path: string;
  }>();
  const [notice, inform] = useState(
    location.hash === "#repositories-error"
      ? "Authorization failed. Choose the same GitHub account linked to Relay."
      : "",
  );
  useEffect(() => {
    const controller = new AbortController();
    set(undefined);
    working(true);
    report("");
    preview(undefined);
    request<Library>(
      "repositories" + (project ? "?project=" + project : ""),
      undefined,
      s.space,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) set(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(message(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) working(false);
      });
    return () => controller.abort();
  }, [s.space, project, version]);
  async function send(action: RepositoryCommand) {
    if (busy) return;
    working(true);
    report("");
    inform("");
    preview(undefined);
    try {
      const result = await request<{
        url: string;
        content: string;
        sha: string;
      }>("repositories", action, s.space);
      if (action.op === "authorize") {
        location.assign(result.url);
        return;
      }
      if (action.op === "file") {
        preview({ ...result, path: action.path });
        return;
      }
      inform(
        action.op === "refresh" ? "Metadata refreshed." : "Library updated.",
      );
      reload((n) => n + 1);
    } catch (e) {
      report(message(e));
      // Clear stale metadata when a request loses access.
      set(undefined);
    } finally {
      working(false);
    }
  }
  const live = library?.authorized;
  return (
    <Modal title="Repository library" wide close={close}>
      <div className="stack repositoryPanel">
        <div className="repoRow">
          <label>
            Workspace or project
            <select
              value={project}
              disabled={busy}
              onChange={(e) => {
                inform("");
                set(undefined);
                select(Number(e.target.value));
              }}
            >
              <option value={0}>{s.org.name} · Workspace library</option>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="outline"
            disabled={busy}
            onClick={() => {
              inform("");
              reload((n) => n + 1);
            }}
          >
            <RefreshCw size={15} />
            Reload library
          </button>
        </div>
        {busy && <div role="status">Checking repository access…</div>}
        {notice && <div role="status">{notice}</div>}
        {error && <div role="alert">{error}</div>}
        {library && (
          <div className="repoBody" inert={busy}>
            <section className="repoHealth">
              <h3>
                <ShieldCheck size={18} />
                Repository health
              </h3>
              {!library.configured ? (
                <>
                  <strong>GitHub App setup required</strong>
                  <p>
                    Ask the Relay operator to configure a read-only GitHub App.
                    GitHub sign-in alone does not grant repository access.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    {live
                      ? "GitHub authorized for this session"
                      : "Authorization required"}{" "}
                    · Read-only ·{" "}
                    {library.webhook
                      ? "Signed webhooks and polling"
                      : "Polling"}{" "}
                    every {library.interval / 60000} min
                  </p>
                  {library.rate && (
                    <p>
                      Last sync · {library.rate.remaining} of{" "}
                      {library.rate.limit} API requests remaining · Resets{" "}
                      {stamp(library.rate.reset)}
                    </p>
                  )}
                  {library.error && <p role="alert">{library.error}</p>}
                  {!library.linked ? (
                    <p>
                      Link your GitHub account under Account security → Sign-in
                      methods, then return here.
                    </p>
                  ) : (
                    <div className="repoActions">
                      {library.canConnect && (
                        <a
                          className="outline"
                          href={library.installUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Install GitHub App ↗
                        </a>
                      )}
                      <button
                        className="primary"
                        onClick={() => send({ op: "authorize" })}
                      >
                        {live ? "Reauthorize" : "Authorize GitHub App"}
                      </button>
                      {live && (
                        <button
                          className="outline"
                          onClick={() => send({ op: "forget" })}
                        >
                          Clear session access
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
            {library.canConnect && live && (
              <form
                className="repoRow"
                onSubmit={(e) => {
                  e.preventDefault();
                  const r =
                    library.choices[
                      Number(new FormData(e.currentTarget).get("choice"))
                    ];
                  if (r)
                    void send({
                      op: "connect",
                      github: r.github,
                      installation: r.installation,
                    });
                }}
              >
                <label>
                  Add to workspace
                  <select name="choice" disabled={!library.choices.length}>
                    {!library.choices.length && (
                      <option>No more repositories available</option>
                    )}
                    {library.choices.map((r, i) => (
                      <option key={r.installation + "-" + r.github} value={i}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="outline" disabled={!library.choices.length}>
                  Connect repository
                </button>
              </form>
            )}
            {project ? (
              <p>
                Choose one primary repository. Additional repositories can
                support this project.
              </p>
            ) : (
              <p>
                Choose a project above to assign repositories and manage agent
                access.
              </p>
            )}
            {!library.items.length && <p>No repositories visible here.</p>}
            {library.items.map((r) => (
              <Card
                key={r.id + "-" + r.revision}
                {...{ r, project, s, send }}
                owner={library.owner}
              />
            ))}
          </div>
        )}
      </div>
      {file && (
        <Modal title={file.path} wide close={() => preview(undefined)}>
          <div className="stack repoFile">
            <code>Commit {file.sha}</code>
            <pre>{file.content}</pre>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function Card({
  r,
  project,
  s,
  send,
  owner,
}: {
  r: Repository;
  project: number;
  s: Session;
  send: Send;
  owner: boolean;
}) {
  const ref = { id: r.id, revision: r.revision };
  const subjects = [
    ...s.org.members
      .filter((m) => m.state === "Active")
      .map((m) => ["member:" + m.id, m.name + " · " + m.email]),
    ...s.org.teams.map((t) => ["team:" + t.id, "Team · " + t.name]),
    ...s.org.departments.map((d) => [
      "department:" + d.id,
      "Department · " + d.name,
    ]),
  ];
  const manage = r.rights.manageRepository.allow;
  const stale = r.approved && r.sha !== r.approved;
  const [restricted, restrict] = useState(r.restricted);
  return (
    <article>
      <h3>
        <BookMarked size={17} />
        {r.name}
      </h3>
      <p>
        {project ? r.role : "Workspace"}
        {r.restricted ? " · Restricted" : ""}
        {r.accessible ? (r.private ? " · Private" : " · Public") : ""}
      </p>
      {r.error && <p role="alert">{r.error}</p>}
      {r.changed && (
        <p>
          GitHub permissions, visibility or repository name changed. Review
          access.
        </p>
      )}
      {r.accessible && (
        <>
          <p className="repoCommit">
            <GitBranch size={14} />
            {r.branch} · <code title={r.sha}>{r.sha.slice(0, 12)}</code> · Last
            synced {stamp(r.synced)}
          </p>
          <div className="repoActions">
            {!project && manage && (
              <button
                className="outline"
                onClick={() => send({ ...ref, op: "refresh" })}
              >
                Sync now
              </button>
            )}
            {!!project &&
              manage &&
              (["Primary", "Additional", "Unlinked"] as const)
                .filter(
                  (role) =>
                    role !== r.role &&
                    !(role === "Additional" && r.role === "Primary"),
                )
                .map((role) => (
                  <button
                    key={role}
                    className="outline"
                    onClick={() => send({ ...ref, op: "link", project, role })}
                  >
                    {role === "Primary"
                      ? "Make primary"
                      : role === "Additional"
                        ? "Make additional"
                        : "Unlink"}
                  </button>
                ))}
          </div>
          {r.rights.readCode.allow && !r.error && (
            <form
              className="repoRow"
              onSubmit={(e) => {
                e.preventDefault();
                void send({
                  ...ref,
                  project,
                  op: "file",
                  sha: r.sha,
                  path: String(new FormData(e.currentTarget).get("path")),
                });
              }}
            >
              <label>
                File at this commit
                <input
                  name="path"
                  required
                  placeholder="README.md"
                  maxLength={400}
                />
              </label>
              <button className="outline">View file</button>
            </form>
          )}
          {!!project && r.role !== "Unlinked" && (
            <section>
              <p>
                {stale
                  ? "New commit available. Previous approval is out of date."
                  : r.approved
                    ? "Approved for this commit."
                    : "Agent access is off."}{" "}
                No code is sent to a model in this phase.
              </p>
              {r.rights.grantAgentAccess.allow && (
                <div className="repoActions">
                  {(!r.approved || stale) && !r.error && (
                    <button
                      className="outline"
                      onClick={() => {
                        if (
                          confirm(
                            "Approve agent access for this project at " +
                              r.sha +
                              "?",
                          )
                        )
                          void send({
                            ...ref,
                            project,
                            op: "agent",
                            enabled: true,
                            sha: r.sha,
                          });
                      }}
                    >
                      Approve this commit
                    </button>
                  )}
                  {r.approved && (
                    <button
                      className="outline"
                      onClick={() =>
                        send({
                          ...ref,
                          project,
                          op: "agent",
                          enabled: false,
                          sha: r.sha,
                        })
                      }
                    >
                      Revoke approval
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          <details>
            <summary>Permission inspector</summary>
            {Object.entries(r.rights).map(([key, d]) => (
              <p key={key}>
                <b>
                  {key.replace(/[A-Z]/g, (c) => " " + c.toLowerCase())} ·{" "}
                  {d.allow ? "Allowed" : "Denied"}
                </b>{" "}
                — {d.reason}
              </p>
            ))}
          </details>
          {!project && owner && (
            <details>
              <summary>Repository restrictions</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (
                    confirm(
                      "Change repository access and clear existing agent approvals?",
                    )
                  )
                    void send({
                      ...ref,
                      op: "access",
                      restricted,
                      grants: new FormData(e.currentTarget)
                        .getAll("grant")
                        .map(String),
                    });
                }}
              >
                <label className="outline">
                  <input
                    type="checkbox"
                    checked={restricted}
                    onChange={(e) => restrict(e.target.checked)}
                  />
                  Restrict access, including administrators
                </label>
                {restricted && (
                  <>
                    <p>
                      Owners retain control. Selected members and groups also
                      need project and GitHub access.
                    </p>
                    {subjects.map(([id, label]) => (
                      <label className="outline" key={id}>
                        <input
                          type="checkbox"
                          name="grant"
                          value={id}
                          defaultChecked={r.grants.includes(id)}
                        />
                        {label}
                      </label>
                    ))}
                  </>
                )}
                <button className="primary">Save restrictions</button>
              </form>
            </details>
          )}
        </>
      )}
      {!project && owner && (
        <button
          className="outline"
          onClick={() => {
            if (
              confirm(
                "Disconnect " +
                  r.name +
                  " from this workspace and remove its project links and approvals? GitHub files stay unchanged.",
              )
            )
              void send({ ...ref, op: "disconnect" });
          }}
        >
          Disconnect from workspace
        </button>
      )}
    </article>
  );
}
