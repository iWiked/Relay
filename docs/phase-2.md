# Phase 2 · Accounts and organizations

## Outcome
A verified account owns a private personal workspace and can belong to multiple isolated organizations. A workspace contains projects. Optional sections group projects. Teams group people, and company-only departments group teams. Existing work stays together and claiming it requires access to the original machine.

## Delivery sequence
These are vertical slices of one access-control migration. Ship the protected API together with its client. A view cannot safely go live until its data and download paths use the same checks.

1. **Identity** starts from the Phase 1 database. Register, verify mail, sign in, link Google and GitHub, recover a password, manage sessions and enroll an authenticator with recovery codes. Check both successful and denied sign-ins. Live mail and provider tests require operator configuration.
2. **Workspace isolation** depends on identity. Switch between personal, standard and company workspaces. Verify that another account cannot read project data, comments or files by guessing an ID. Existing data needs a one-time local claim, never a first-registrant grant.
3. **Membership** depends on isolation. Invites by email are enabled by default, links disabled. Support expiry, caps, initial roles and teams. Only a public profile can accept discovery requests. Require confirmation to publish. Test suspension, removal, invitation replay and primary ownership handoff.
4. **Access rules** depend on membership. Six built-in roles plus custom roles with allow, deny and inherit. Department, team, section and project assignments narrow the scope. Within a scope deny wins, then a more specific scope replaces inherited values. Apply mandatory gates first. The inspector and HTTP handlers must share a decision function.
5. **Organization management** depends on access rules. Team dashboards include workload and projects. Administrators normally see all projects. Owner-only restrictions on sections and projects require independent explicit grants for others, with no administrator self-grant. Check all task, file, history and team views.
6. **Oversight** spans every slice. Keep project activity separate from filtered audit history. Capture changes with actor, target, previous and new state, time and result. Retain one year and support search and CSV. Check that sensitive details never cross access boundaries.

## Policy commitments
Personal workspaces cannot be shared. Standard projects default to organization visibility, company projects to team visibility. Guests need project invitations. Organizations are private by default and company verification is deferred. An organization can have multiple owners and exactly one primary owner. Only the primary transfers primary status, changes ownership or deletes the organization. Owners manage administrators and policy. Administrators manage regular members. Suspension preserves assignments. Removal revokes membership and preserves history.

Email verification is required. Company owners and administrators require two factors. Organizations can require two factors, restrict email domains, prevent guest invitations and set inactivity limits. Ownership, deletion, restrictions and security policy changes require recent authentication. Account notifications, individual and global sign-out and recovery are part of the identity boundary.

## Test strategy
Exercise public HTTP and browser interfaces against temporary databases. Reuse the existing regression suite with real signed sessions. Compare separate users, role changes and access to guessed identifiers. Keep third-party sign-in, email delivery and production deployment separate from the local test environment. Later AI actors must retain the authorizing user's identity in the audit trail. Agent execution, verified companies, enterprise SSO and passkeys are outside this phase.
