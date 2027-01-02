import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  actions,
  levels,
  roles,
  isAdmin,
  isOwner,
  invitationRoleAllowed,
  type Action,
  type Decision,
} from "./access";
import { message, request, selectSpace, type Session } from "./session";
import type { Workspace } from "./model";
import { Modal } from "./ui";

type Option = { id: string; name: string };
type Save = (body: Record<string, unknown>) => Promise<void>;
type Props = { s: Session; data: Workspace; close: () => void };
function options(list: Option[]) {
  return list.map((x) => (
    <option key={x.id} value={x.id}>
      {x.name}
    </option>
  ));
}
function checkboxes(key: string, list: Option[], selected: string[] = []) {
  return (
    <div className="checks">
      {list.map((x) => (
        <label className="tick" key={x.id}>
          <input
            type="checkbox"
            name={key}
            value={x.id}
            defaultChecked={selected.includes(x.id)}
          />
          {x.name}
        </label>
      ))}
    </div>
  );
}
function value(f: FormData, key: string) {
  return String(f.get(key) ?? "");
}
function ids(f: FormData, key: string) {
  return f.getAll(key).map(String);
}
function submit(send: (f: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    send(new FormData(e.currentTarget));
  };
}
function EditList({
  items,
  render,
  title,
}: {
  items: Option[];
  render: (id: string) => ReactNode;
  title: string;
}) {
  const [id, choose] = useState("");
  return (
    <>
      <select
        value={id}
        aria-label={"Select " + title}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">New {title}</option>
        {options(items)}
      </select>
      <div key={id}>{render(id)}</div>
    </>
  );
}
export function Administration({ s, data, close }: Props) {
  const { org: o, space } = s,
    me = o.me,
    owner = isOwner(me),
    admin = isAdmin(me),
    primary = o.primary === me.id;
  const can = (a: Action) => o.allowed.includes(a);
  const tabs = [
    "People",
    "Teams",
    ...(can("invite") ? ["Invitations"] : []),
    ...(owner ? ["Access", "Roles", "Policies"] : []),
    "Inspector",
    ...(can("audit") ||
    Object.values(data.permissions).some((p) => p.includes("audit"))
      ? ["Audit"]
      : []),
  ];
  const start = location.hash.split("/")[1];
  const [tab, choose] = useState(tabs.includes(start) ? start : "People");
  const [error, report] = useState(""),
    [busy, pending] = useState(false),
    [link, share] = useState("");
  const people = o.members
    .filter((m) => m.state === "Active")
    .map((m) => ({
      id: m.id,
      name: m.name + " @" + m.username + (m.email ? " · " + m.email : ""),
    }));
  const projects = data.projects.map((p) => ({
    id: String(p.id),
    name: p.name,
  }));
  const teams = o.teams.map((t) => ({ id: t.id, name: "Team · " + t.name }));
  const all = [...people, ...teams];
  const allRoles = [...roles, ...o.roles.map((r) => r.name)];
  const save: Save = async (body) => {
    if (busy) return;
    pending(true);
    report("");
    share("");
    try {
      const result = await request<{
        link: string;
        exit: boolean;
        warning?: string;
      }>("manage", body, space);
      if (result.exit) {
        selectSpace(s.profile.personal);
        return;
      }
      if (result.link) {
        share(result.link);
        if (result.warning) report(result.warning);
      } else selectSpace(space, "#admin/" + tab);
    } catch (e) {
      report(message(e));
    } finally {
      pending(false);
    }
  };
  const [pid, setProject] = useState(projects[0]?.id ?? "");
  const [level, scope] = useState<(typeof levels)[number]>("Project");
  const targets = {
    Organization: [],
    Team: teams,
    Department: o.departments,
    Section: o.sections,
    Project: projects,
  };
  const [inspectWho, who] = useState(me.id),
    [inspectProject, where] = useState("");
  const [decisions, show] = useState<(Decision & { action: string })[]>([]);
  const [audit, setAudit] = useState<Audit[]>();
  const [search, find] = useState("");
  const [invitation, setInvite] = useState(
    o.settings.invites ? "Email" : "Link",
  );
  const [teamId, selectTeam] = useState(o.teams[0]?.id ?? "");
  const selected = o.teams.find((t) => t.id === teamId);
  useEffect(() => {
    let active = true;
    function failed(e: unknown) {
      if (active) report(message(e));
    }
    if (tab === "Inspector") {
      report("");
      show([]);
      request<(Decision & { action: string })[]>(
        "inspect?member=" +
          encodeURIComponent(inspectWho) +
          "&project=" +
          inspectProject,
        undefined,
        space,
      )
        .then((rows) => {
          if (active) show(rows);
        })
        .catch(failed);
    }
    if (tab === "Audit")
      request<Audit[]>("audit", undefined, space)
        .then((rows) => {
          if (active) setAudit(rows);
        })
        .catch(failed);
    return () => {
      active = false;
    };
  }, [tab, inspectWho, inspectProject, space]);
  const results = (audit ?? []).filter((r) =>
    JSON.stringify(r).toLowerCase().includes(search.toLowerCase()),
  );
  const assigned = selected
    ? data.tasks.filter((t) => t.team === selected.name)
    : [];
  const project = o.projects[pid];
  const settings = o.settings;
  const flags = {
    discoverable: "Publicly discoverable",
    invites: "Direct invitations",
    links: "Invitation links",
    guests: "Guest invitations",
    requireMfa: "Require two-factor authentication for everyone",
    forcePrivate: "Require private projects",
  };
  return (
    <Modal wide title={o.name + " / Organization"} close={close}>
      <div className="orgLayout">
        <div className="orgNav">
          {tabs.map((t) => (
            <button
              className={tab === t ? "chosen" : ""}
              key={t}
              onClick={() => {
                if (t === tab) return;
                setAudit(undefined);
                show([]);
                choose(t);
                report("");
              }}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="orgBody">
          {error && <div role="alert">{error}</div>}
          <div className="stack adminStack" key={tab} inert={busy}>
            <h2>{tab}</h2>
            {tab === "People" && (
              <>
                {admin &&
                  o.requests.map((r) => (
                    <div key={r.id} className="between">
                      <span>{r.email} requested access</span>
                      <button
                        className="outline"
                        onClick={() => save({ op: "approve", id: r.id })}
                      >
                        Approve
                      </button>
                      <button
                        className="text"
                        onClick={() => save({ op: "reject", id: r.id })}
                      >
                        Reject
                      </button>
                    </div>
                  ))}
                {o.members.map((u) => {
                  const self = u.id === me.id;
                  const edit =
                    admin &&
                    !self &&
                    u.state !== "Removed" &&
                    u.id !== o.primary &&
                    (primary || (owner && !isOwner(u)) || !isAdmin(u));
                  return (
                    <section key={u.id}>
                      <div className="between">
                        <b>
                          {u.name}
                          {self ? " (you)" : ""}
                        </b>
                        <small>
                          {u.id === o.primary ? "Primary owner" : u.role} ·{" "}
                          {u.state}
                        </small>
                      </div>
                      <p>
                        @{u.username} · {u.email}
                      </p>
                      {edit && (
                        <details>
                          <summary>Manage membership</summary>
                          <form
                            onSubmit={submit((f) => {
                              if (
                                value(f, "state") === "Removed" &&
                                !confirm(
                                  "Remove this member and immediately revoke access?",
                                )
                              )
                                return;
                              void save({
                                op: "membership",
                                id: u.id,
                                expected: { role: u.role, state: u.state },
                                role: value(f, "role"),
                                state: value(f, "state"),
                                reassign: value(f, "reassign"),
                              });
                            })}
                          >
                            <label>
                              Role
                              <select name="role" defaultValue={u.role}>
                                {allRoles
                                  .filter(
                                    (r) =>
                                      r === u.role ||
                                      primary ||
                                      (r !== "Owner" &&
                                        (owner ||
                                          (roles.some((k) => k === r) &&
                                            r !== "Administrator"))),
                                  )
                                  .map((r) => (
                                    <option key={r}>{r}</option>
                                  ))}
                              </select>
                            </label>
                            <label>
                              Membership
                              <select name="state" defaultValue={u.state}>
                                <option>Active</option>
                                <option>Suspended</option>
                                <option>Removed</option>
                              </select>
                            </label>
                            <label>
                              Reassign tasks on removal
                              <select name="reassign">
                                <option value="">Unassign</option>
                                {options(people.filter((p) => p.id !== u.id))}
                              </select>
                            </label>
                            <button className="primary">Update member</button>
                          </form>
                          {primary && isOwner(u) && u.state === "Active" && (
                            <button
                              className="outline"
                              onClick={() =>
                                confirm(
                                  "Transfer primary ownership to " +
                                    u.email +
                                    "?",
                                ) && save({ op: "transfer", id: u.id })
                              }
                            >
                              Transfer primary ownership
                            </button>
                          )}
                        </details>
                      )}
                      {self && !primary && owner && (
                        <p>
                          Ask the primary owner to change your role before
                          leaving.
                        </p>
                      )}
                      {self && !primary && !owner && (
                        <button
                          className="text"
                          onClick={() =>
                            confirm("Leave this organization?") &&
                            save({
                              op: "membership",
                              id: u.id,
                              state: "Removed",
                            })
                          }
                        >
                          Leave organization
                        </button>
                      )}
                    </section>
                  );
                })}
              </>
            )}
            {tab === "Invitations" && (
              <>
                {link && (
                  <div className="notice">
                    <b>Invitation created</b>
                    <input
                      aria-label="Invitation link"
                      readOnly
                      value={link}
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      className="text"
                      onClick={() => selectSpace(space, "#admin/Invitations")}
                    >
                      Refresh invitations
                    </button>
                  </div>
                )}
                {!settings.invites && !settings.links ? (
                  <p>Invitations are disabled by workspace policy.</p>
                ) : (
                  <form
                    onSubmit={submit((f) =>
                      save({
                        op: "invite",
                        email: value(f, "email"),
                        role: value(f, "role"),
                        team: value(f, "team"),
                        uses: Number(f.get("uses") || 1),
                        days: Number(f.get("days")),
                      }),
                    )}
                  >
                    <label>
                      Method
                      <select
                        value={invitation}
                        onChange={(e) => setInvite(e.target.value)}
                      >
                        <option disabled={!settings.invites}>Email</option>
                        <option disabled={!settings.links}>Link</option>
                      </select>
                    </label>
                    {invitation === "Email" ? (
                      <label>
                        Email address
                        <input name="email" type="email" required />
                      </label>
                    ) : (
                      <label>
                        Usage limit
                        <input
                          name="uses"
                          type="number"
                          min={1}
                          max={100}
                          defaultValue={1}
                        />
                      </label>
                    )}
                    <label>
                      Initial role
                      <select
                        key={invitation}
                        name="role"
                        defaultValue="Member"
                      >
                        {allRoles
                          .filter((r) =>
                            invitationRoleAllowed(
                              me,
                              r,
                              invitation === "Email",
                              settings.guests,
                            ),
                          )
                          .map((r) => (
                            <option key={r}>{r}</option>
                          ))}
                      </select>
                    </label>
                    {owner && (
                      <label>
                        Team
                        <select name="team">
                          <option value="">None</option>
                          {options(teams)}
                        </select>
                      </label>
                    )}
                    <label>
                      Expires in days
                      <input
                        name="days"
                        type="number"
                        min={1}
                        max={30}
                        defaultValue={7}
                      />
                    </label>
                    <button className="primary">Create invitation</button>
                  </form>
                )}
                {o.invites.map((i) => (
                  <div key={i.id} className="between">
                    <span>
                      {i.email || "Link"} · {i.role} · {i.remaining} left
                    </span>
                    {admin && (
                      <button
                        className="text"
                        onClick={() => save({ op: "revoke", id: i.id })}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
            {tab === "Teams" && (
              <>
                <select
                  aria-label="Team dashboard"
                  value={teamId}
                  onChange={(e) => selectTeam(e.target.value)}
                >
                  <option value="">New team</option>
                  {options(teams)}
                </select>
                {selected && (
                  <section>
                    <h3>{selected.name}</h3>
                    <p>{selected.description}</p>
                    <p>
                      {assigned.filter((t) => t.stage === "Done").length} of{" "}
                      {assigned.length} tasks completed
                    </p>
                    <h4>Workload</h4>
                    {people
                      .filter((p) => selected.users.includes(p.id))
                      .map((p) => (
                        <div key={p.id} className="between">
                          <span>
                            {p.name}
                            {selected.managers.includes(p.id)
                              ? " · Manager"
                              : ""}
                          </span>
                          <b>
                            {
                              assigned.filter(
                                (t) =>
                                  t.owner ===
                                    o.members.find((u) => u.id === p.id)
                                      ?.email && t.stage !== "Done",
                              ).length
                            }{" "}
                            open
                          </b>
                        </div>
                      ))}
                    <h4>Projects</h4>
                    {projects
                      .filter((p) => o.projects[p.id]?.teams.includes(teamId))
                      .map((p) => (
                        <p key={p.id}>{p.name}</p>
                      ))}
                    <h4>Tasks</h4>
                    {assigned.map((t) => (
                      <div className="between" key={t.id}>
                        <span>
                          {t.key} · {t.title}
                        </span>
                        <small>{t.stage}</small>
                      </div>
                    ))}
                  </section>
                )}
                {(can("manageTeams") || selected?.managers.includes(me.id)) && (
                  <form
                    key={teamId}
                    onSubmit={submit((f) =>
                      save({
                        op: "team",
                        expected: selected,
                        team: {
                          id: teamId,
                          name: value(f, "name"),
                          description: value(f, "description"),
                          department: value(f, "department"),
                          users: ids(f, "users"),
                          managers: ids(f, "managers"),
                        },
                      }),
                    )}
                  >
                    <h3>{selected ? "Team settings" : "Create team"}</h3>
                    <label>
                      Team name
                      <input
                        name="name"
                        required
                        maxLength={80}
                        defaultValue={selected?.name}
                      />
                    </label>
                    <label>
                      Description
                      <input
                        name="description"
                        defaultValue={selected?.description}
                      />
                    </label>
                    {o.kind === "Company" && (
                      <label>
                        Department
                        <select
                          name="department"
                          defaultValue={selected?.department}
                        >
                          <option value="">None</option>
                          {options(o.departments)}
                        </select>
                      </label>
                    )}
                    <b>Members</b>
                    {checkboxes("users", people, selected?.users)}
                    <b>Managers</b>
                    {checkboxes("managers", people, selected?.managers)}
                    <button className="primary">Save team</button>
                  </form>
                )}
                {owner && o.kind === "Company" && (
                  <form
                    className="pair"
                    onSubmit={submit((f) =>
                      save({ op: "department", name: value(f, "name") }),
                    )}
                  >
                    <input name="name" placeholder="Department name" required />
                    <button className="outline">Add department</button>
                  </form>
                )}
              </>
            )}
            {tab === "Access" && (
              <>
                <h3>Project visibility</h3>
                <select
                  aria-label="Project"
                  value={pid}
                  onChange={(e) => setProject(e.target.value)}
                >
                  {options(projects)}
                </select>
                {project ? (
                  <form
                    key={pid}
                    onSubmit={submit((f) =>
                      save({
                        op: "project",
                        expected: project,
                        id: Number(pid),
                        access: {
                          visibility: value(f, "visibility"),
                          section: value(f, "section"),
                          restricted: f.has("restricted"),
                          grants: ids(f, "grants"),
                          teams: ids(f, "teams"),
                        },
                      }),
                    )}
                  >
                    <label>
                      Visibility
                      <select
                        name="visibility"
                        defaultValue={project.visibility}
                      >
                        <option>Private</option>
                        <option>Team</option>
                        <option>Organization</option>
                      </select>
                    </label>
                    <label>
                      Section
                      <select name="section" defaultValue={project.section}>
                        <option value="">No section</option>
                        {options(o.sections)}
                      </select>
                    </label>
                    <b>Assigned teams</b>
                    {checkboxes("teams", teams, project.teams)}
                    <label className="tick">
                      <input
                        type="checkbox"
                        name="restricted"
                        defaultChecked={project.restricted}
                      />
                      Restrict administrator access
                    </label>
                    <b>Explicit access</b>
                    {checkboxes("grants", all, project.grants)}
                    <button className="primary">Save project access</button>
                  </form>
                ) : (
                  <p>Create a project first.</p>
                )}
                <section>
                  <h3>Sections</h3>
                  <p>
                    Projects inherit section restrictions. A restricted project
                    can narrow access further.
                  </p>
                </section>
                <EditList
                  title="section"
                  items={o.sections}
                  render={(id) => {
                    const section = o.sections.find((t) => t.id === id);
                    return (
                      <form
                        onSubmit={submit((f) =>
                          save({
                            op: "section",
                            expected: section,
                            section: {
                              id,
                              name: value(f, "name"),
                              restricted: f.has("restricted"),
                              grants: ids(f, "grants"),
                            },
                          }),
                        )}
                      >
                        <input
                          name="name"
                          placeholder="Section name"
                          required
                          maxLength={80}
                          defaultValue={section?.name}
                        />
                        <label className="tick">
                          <input
                            type="checkbox"
                            name="restricted"
                            defaultChecked={section?.restricted}
                          />
                          Restrict section
                        </label>
                        {checkboxes("grants", all, section?.grants)}
                        <button className="outline">Save section</button>
                      </form>
                    );
                  }}
                />
              </>
            )}
            {tab === "Roles" && (
              <>
                <p>Built-in roles · {roles.join(", ")}</p>
                <EditList
                  title="custom role"
                  items={o.roles.map((r) => ({ id: r.name, name: r.name }))}
                  render={(id) => {
                    const role = o.roles.find((r) => r.name === id);
                    return (
                      <form
                        onSubmit={submit((f) =>
                          save({
                            op: "role",
                            expected: role,
                            role: {
                              name: value(f, "name"),
                              rules: Object.fromEntries(
                                actions.map((a) => [a, value(f, a)]),
                              ),
                            },
                          }),
                        )}
                      >
                        <input
                          required
                          name="name"
                          placeholder="Role name"
                          readOnly={!!id}
                          defaultValue={id}
                        />
                        {actions.map((a) => (
                          <div key={a} className="between">
                            <span>{human(a)}</span>
                            <select
                              name={a}
                              aria-label={a}
                              defaultValue={role?.rules[a] ?? "Inherit"}
                            >
                              <option>Inherit</option>
                              <option>Allow</option>
                              <option>Deny</option>
                            </select>
                          </div>
                        ))}
                        <button className="primary">Save role</button>
                      </form>
                    );
                  }}
                />
                <section>
                  <h3>Scoped roles</h3>
                  {o.assignments.map((r, i) => (
                    <div className="between" key={i}>
                      <span>
                        {all.find((x) => x.id === r.subject)?.name} · {r.level}{" "}
                        {targets[r.level].find((x) => x.id === r.target)?.name}{" "}
                        · {r.role}
                      </span>
                      <button
                        className="text"
                        onClick={() =>
                          save({ op: "assign", assignment: r, remove: true })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <form
                    onSubmit={submit((f) =>
                      save({
                        op: "assign",
                        assignment: {
                          subject: value(f, "subject"),
                          role: value(f, "role"),
                          level,
                          target: value(f, "target"),
                        },
                      }),
                    )}
                  >
                    <label>
                      Member or team
                      <select name="subject">{options(all)}</select>
                    </label>
                    <select
                      aria-label="Scope"
                      value={level}
                      onChange={(e) =>
                        scope(
                          levels.filter(
                            (l) => l !== "Department" || o.kind === "Company",
                          )[e.target.selectedIndex],
                        )
                      }
                    >
                      {levels
                        .filter(
                          (l) => l !== "Department" || o.kind === "Company",
                        )
                        .map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                    </select>
                    {level !== "Organization" && (
                      <select name="target" aria-label="Scope target" required>
                        {options(targets[level])}
                      </select>
                    )}
                    <select name="role" aria-label="Role">
                      {allRoles.slice(2).map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                    <button className="outline">Assign role</button>
                  </form>
                </section>
              </>
            )}
            {tab === "Policies" && (
              <>
                <form
                  onSubmit={submit((f) => {
                    const confirmPublic =
                      !settings.discoverable && f.has("discoverable");
                    if (
                      confirmPublic &&
                      !confirm(
                        "Publish your name, icon and description and allow join requests?",
                      )
                    )
                      return;
                    void save({
                      op: "settings",
                      expected: settings,
                      confirm: confirmPublic,
                      settings: {
                        ...Object.fromEntries(
                          Object.keys(flags).map((k) => [k, f.has(k)]),
                        ),
                        logo: value(f, "logo"),
                        description: value(f, "description"),
                        timeout: Number(f.get("timeout")),
                        domains: value(f, "domains")
                          .split(",")
                          .map((x) => x.trim())
                          .filter(Boolean),
                      },
                    });
                  })}
                >
                  <label>
                    Organization icon
                    <input
                      name="logo"
                      maxLength={12}
                      defaultValue={settings.logo}
                      placeholder="Emoji or initials"
                    />
                  </label>
                  <label>
                    Public description
                    <textarea
                      name="description"
                      defaultValue={settings.description}
                      maxLength={500}
                    />
                  </label>
                  {Object.entries(flags).map(([k, title]) => (
                    <label className="tick" key={k}>
                      <input
                        type="checkbox"
                        name={k}
                        defaultChecked={Boolean(
                          settings[k as keyof typeof flags],
                        )}
                      />
                      {title}
                    </label>
                  ))}
                  <label>
                    Approved email domains
                    <input
                      name="domains"
                      defaultValue={settings.domains.join(", ")}
                      placeholder="Comma-separated, blank for all"
                    />
                  </label>
                  <label>
                    Inactivity timeout in minutes
                    <input
                      name="timeout"
                      type="number"
                      min={1}
                      max={43200}
                      defaultValue={settings.timeout}
                    />
                  </label>
                  <button className="primary">Save policies</button>
                </form>
                {primary && (
                  <details>
                    <summary>Delete organization</summary>
                    <p>
                      This permanently deletes organization projects, tasks and
                      files.
                    </p>
                    <button
                      className="text"
                      onClick={() => {
                        const input = prompt(
                          "Enter " +
                            o.name +
                            " to permanently delete the organization",
                        );
                        if (input) void save({ op: "delete", confirm: input });
                      }}
                    >
                      Delete permanently
                    </button>
                  </details>
                )}
              </>
            )}
            {tab === "Inspector" && (
              <>
                <label>
                  Member
                  <select
                    disabled={!admin}
                    value={inspectWho}
                    onChange={(e) => who(e.target.value)}
                  >
                    {options(people)}
                  </select>
                </label>
                <label>
                  Project
                  <select
                    value={inspectProject}
                    onChange={(e) => where(e.target.value)}
                  >
                    <option value="">Organization</option>
                    {options(projects)}
                  </select>
                </label>
                <p>
                  Repository decisions here show inherited permissions. Open the
                  repository library to check your repository restrictions and
                  GitHub access.
                </p>
                {decisions.map((d) => (
                  <details key={d.action}>
                    <summary>
                      {human(d.action)} · {d.allow ? "Allowed" : "Denied"}
                    </summary>
                    {d.steps.map((text, i) => (
                      <p key={i}>{text}</p>
                    ))}
                    <b>{d.reason}</b>
                  </details>
                ))}
              </>
            )}
            {tab === "Audit" && (
              <>
                <div className="pair">
                  <input
                    type="search"
                    placeholder="Filter by actor, action or result"
                    value={search}
                    onChange={(e) => find(e.target.value)}
                  />
                  <button
                    className="outline"
                    disabled={!audit}
                    onClick={() => exportCSV(results)}
                  >
                    Export CSV
                  </button>
                </div>
                {audit ? (
                  <small>One year of history · {results.length} events</small>
                ) : (
                  !error && <small>Loading history…</small>
                )}
                {results.map((r) => (
                  <details key={r.id}>
                    <summary>
                      {r.event} · {r.result}
                    </summary>
                    <p>
                      {r.actor} · {new Date(r.time).toLocaleString()}
                    </p>
                    <p>{r.target}</p>
                    {r.previous && <p>Before · {r.previous}</p>}
                    {r.next && <p>After · {r.next}</p>}
                  </details>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
function human(name: string) {
  return (
    name[0].toUpperCase() +
    name.slice(1).replace(/[A-Z]/g, (c) => " " + c.toLowerCase())
  );
}
type Audit = {
  id: number;
  actor: string;
  event: string;
  target: string;
  previous: string;
  next: string;
  result: string;
  time: number;
};
function exportCSV(rows: Audit[]) {
  const keys = [
    "actor",
    "event",
    "target",
    "previous",
    "next",
    "result",
    "time",
  ] as const;
  const csv = [
    keys.join(","),
    ...rows.map((row) =>
      keys
        .map((k) => {
          const text =
            k === "time" ? new Date(row.time).toISOString() : String(row[k]);
          return (
            '"' +
            (/^\s*[=+@-]/.test(text) ? "'" : "") +
            text.replaceAll('"', '""') +
            '"'
          );
        })
        .join(","),
    ),
  ].join("\r\n");
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.download = "relay-audit.csv";
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
