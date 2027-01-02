import { z } from "zod";
export const repositoryActions = [
  "viewRepository",
  "readCode",
  "connectRepository",
  "manageRepository",
  "grantAgentAccess",
  "createBranches",
  "createPullRequests",
  "approveChanges",
] as const;
export type RepositoryAction = (typeof repositoryActions)[number];
export const actions = [
  ...repositoryActions,
  "view",
  "createProjects",
  "editProjects",
  "createTasks",
  "editTasks",
  "assignTasks",
  "comment",
  "attach",
  "invite",
  "manageTeams",
  "audit",
  "runAgents",
  "manageAgents",
] as const;
export type Action = (typeof actions)[number];
export const roles = [
  "Owner",
  "Administrator",
  "Manager",
  "Member",
  "Viewer",
  "Guest",
] as const;
export const levels = [
  "Organization",
  "Department",
  "Team",
  "Section",
  "Project",
] as const;
export const name = z.string().trim().min(1).max(80);
export const ref = z.string().min(1).max(100);
export const member = z.object({
  id: ref,
  email: z.string(),
  name,
  role: name,
  state: z.enum(["Active", "Suspended", "Removed"]),
});
export const team = z.object({
  id: ref,
  name,
  description: z.string().max(500),
  department: z.string(),
  users: z.array(ref),
  managers: z.array(ref),
});
export const section = z.object({
  id: ref,
  name,
  restricted: z.boolean(),
  grants: z.array(ref),
});
export const permission = z.object({
  name,
  rules: z.partialRecord(z.enum(actions), z.enum(["Allow", "Deny", "Inherit"])),
});
export const assignment = z.object({
  subject: ref,
  level: z.enum(levels),
  target: z.string(),
  role: name,
});
export const projectAccess = z.object({
  visibility: z.enum(["Private", "Team", "Organization"]),
  section: z.string(),
  restricted: z.boolean(),
  grants: z.array(ref),
  teams: z.array(ref),
  creator: ref,
});
export const settings = z.object({
  description: z.string().trim().max(500),
  logo: z.string().trim().max(12),
  discoverable: z.boolean(),
  invites: z.boolean(),
  links: z.boolean(),
  guests: z.boolean(),
  requireMfa: z.boolean(),
  domains: z.array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9.-]+$/),
  ),
  timeout: z.number().int().min(1).max(43200),
  forcePrivate: z.boolean(),
});
export const org = z.object({
  name,
  kind: z.enum(["Personal", "Standard", "Company"]),
  primary: ref,
  settings,
  members: z.array(member),
  teams: z.array(team),
  sections: z.array(section),
  departments: z.array(z.object({ id: ref, name })),
  roles: z.array(permission),
  assignments: z.array(assignment),
  projects: z.record(z.string(), projectAccess),
  invites: z.array(
    z.object({
      id: ref,
      hash: ref,
      email: z.string(),
      role: name,
      team: z.string(),
      expires: z.number(),
      remaining: z.number(),
    }),
  ),
  requests: z.array(member),
});
export type Org = z.infer<typeof org>;
export type Member = z.infer<typeof member>;
export type ProjectAccess = z.infer<typeof projectAccess>;
export type Assignment = z.infer<typeof assignment>;
export type Settings = z.infer<typeof settings>;
export type Team = z.infer<typeof team>;
export function isOwner(m: Member) {
  return m.role === "Owner";
}
export function isAdmin(m: Member) {
  return isOwner(m) || m.role === "Administrator";
}
// Caller checks invitation permission, method, and existence of custom roles.
export function invitationRoleAllowed(
  member: Member,
  role: string,
  direct: boolean,
  guests: boolean,
) {
  if (role === "Owner" || (role === "Guest" && !guests)) return false;
  if (!direct && ["Administrator", "Manager"].includes(role)) return false;
  return isOwner(member) || ["Member", "Viewer", "Guest"].includes(role);
}
export function requiresMfa(o: Org, m: Member) {
  return o.settings.requireMfa || (o.kind === "Company" && isAdmin(m));
}
export function domainAllowed(o: Org, email: string) {
  return (
    !o.settings.domains.length ||
    o.settings.domains.includes(email.split("@").pop()!.toLowerCase())
  );
}
const builtins: Record<string, readonly Action[]> = {
  Owner: actions,
  Administrator: actions,
  Manager: [
    "viewRepository",
    "readCode",
    "manageRepository",
    "grantAgentAccess",
    "view",
    "createProjects",
    "editProjects",
    "createTasks",
    "editTasks",
    "assignTasks",
    "comment",
    "attach",
    "manageTeams",
    "runAgents",
    "manageAgents",
  ],
  Member: [
    "viewRepository",
    "readCode",
    "view",
    "createTasks",
    "editTasks",
    "assignTasks",
    "comment",
    "attach",
    "runAgents",
  ],
  Viewer: ["view", "viewRepository"],
  Guest: ["view"],
};
function rule(o: Org, role: string, action: Action) {
  if (Object.hasOwn(builtins, role))
    return builtins[role].includes(action) ? "Allow" : "Deny";
  return o.roles.find((r) => r.name === role)?.rules[action] ?? "Inherit";
}
export type Decision = { allow: boolean; reason: string; steps: string[] };
export function inspect(
  o: Org,
  m: Member,
  action: Action,
  projectId?: string,
): Decision {
  // These actions operate on the organization even when inspecting a project.
  if (
    projectId &&
    ["createProjects", "invite", "manageTeams", "connectRepository"].includes(
      action,
    )
  )
    return inspect(o, m, action);
  const p = projectId ? o.projects[projectId] : undefined;
  const steps: string[] = [];
  const deny = (reason: string) => ({ allow: false, reason, steps });
  if (m.state !== "Active") return deny("Inactive membership");
  if (projectId && !p) return deny("Unknown project");
  if (
    ["createBranches", "createPullRequests", "approveChanges"].includes(action)
  )
    return deny("GitHub writes are disabled in Phase 5.1");
  if (isOwner(m)) return { allow: true, reason: "Organization owner", steps };
  const teams = o.teams.filter((t) => t.users.includes(m.id));
  const inGroup = (ids: string[]) =>
    ids.includes(m.id) || teams.some((t) => ids.includes(t.id));
  const projectTeams = o.teams.filter((t) => p?.teams.includes(t.id));
  const selected = projectTeams.filter((t) => t.users.includes(m.id));
  if (p) {
    const section = o.sections.find((s) => s.id === p.section);
    if (section?.restricted && !inGroup(section.grants))
      return deny("Restricted section");
    if (p.restricted && !inGroup(p.grants)) return deny("Restricted project");
    if (m.role === "Guest" && !p.grants.includes(m.id))
      return deny("Guests need a direct invitation");
    if (!isAdmin(m) && p.creator !== m.id && !inGroup(p.grants)) {
      if (
        o.settings.forcePrivate ||
        p.visibility === "Private" ||
        (p.visibility === "Team" && !selected.length)
      )
        return deny("Project visibility");
    }
    if (action !== "view" && !inspect(o, m, "view", projectId).allow)
      return deny("Project view is denied");
  }
  let allow = false,
    reason = "Denied by default";
  const applicable: Record<(typeof levels)[number], string[]> = {
    Organization: [""],
    Department: projectTeams.map((t) => t.department).filter(Boolean),
    Team: projectTeams.map((t) => t.id),
    Section: p?.section ? [p.section] : [],
    Project: projectId ? [projectId] : [],
  };
  for (const level of levels) {
    const matches = o.assignments
      .filter(
        (a) =>
          a.level === level &&
          applicable[level].includes(a.target) &&
          inGroup([a.subject]),
      )
      .map((a) => a.role);
    if (level === "Organization") matches.unshift(m.role);
    if (level === "Team" && selected.some((t) => t.managers.includes(m.id)))
      matches.push("Manager");
    const votes = matches.map((role) => rule(o, role, action));
    steps.push(...matches.map((r, i) => level + " · " + r + " · " + votes[i]));
    if (votes.includes("Deny") || votes.includes("Allow")) {
      allow = !votes.includes("Deny");
      reason = level + (allow ? " allows" : " denies") + " this action";
    }
  }
  return { allow, reason, steps };
}
