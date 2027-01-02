# Phase 5.1 · GitHub repository library

Open **Repositories** in the sidebar to manage workspace connections. Use the book icon beside a project name to open that project's links. This feature is optional. Email, Google and GitHub sign-in continue to work without a repository app.

## Configure GitHub.com

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) separately from the OAuth app used for sign-in. For local HTTP, use `http://127.0.0.1:4321/github/relay/callback`. For a different Relay origin, append `/github/relay/callback` to that exact origin. Leave the existing sign-in callback alone.
2. Request **Contents — Read-only** and leave the required metadata access in place. Keep write permissions off. Leave the setup URL blank and use Relay's explicit user authorization step. Disable webhooks for local polling. Install on selected repositories, starting with a small nonempty test repository.
3. Generate a client secret and an RSA private key. Keep the key outside the checkout and outside any synced folder. Pass the settings below to the server process through your local secret management or launch environment. Do not put secrets in the browser, repository or chat. Restart Relay after changes.
4. In **Account security → Sign-in methods**, link your personal GitHub account if necessary. Open **Repositories → Authorize GitHub App** and choose that same identity. Authorization is scoped to this Relay session and workspace. Repeat for other workspaces.
5. Select a repository and choose **Connect repository**. You need both the Relay connection permission and GitHub administrator access to that repository. Choose a project, select **Make primary** and optionally link additional repositories. Promote another repository before removing a primary that has siblings.

| Server variable | Purpose |
| --- | --- |
| `RELAY_GITHUB_APP_CLIENT_ID` | GitHub App client ID, separate from the sign-in client ID |
| `RELAY_GITHUB_APP_CLIENT_SECRET` | GitHub App client secret |
| `RELAY_GITHUB_APP_KEY_FILE` | Absolute path to the private PEM key |
| `RELAY_GITHUB_APP_SLUG` | App slug from its GitHub installation URL |
| `RELAY_GITHUB_SYNC_MINUTES` | Optional metadata refresh interval, 5–1440 minutes, default 15 |
| `RELAY_GITHUB_WEBHOOK_SECRET` | Optional random webhook secret of at least 32 characters |

Leaving all App credentials and the webhook secret unset disables the integration. Incomplete configuration fails at startup. The server reads its environment directly. The sign-in setup tool does not provision a GitHub App.

## How access works

- The user authorization flow binds a one-time state and PKCE verifier to the initiating session, workspace and linked GitHub account ID. User grants stay in server memory for at most eight hours. Clearing session access drops the local grant. Restarting the server requires fresh authorization. [GitHub user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)
- GitHub must list the repository for the user's installation. Relay checks workspace membership, project visibility, inherited roles and any owner restrictions. **Organization → Inspector** shows inherited rules. The repository card's **Permission inspector** shows your effective actions in the selected context. Select a project to see project-only grants.
- The owner can restrict a repository to individual members, teams or departments, including restricting administrators. These lists narrow existing permissions. Owners retain control. Restriction changes and workspace disconnection require an owner who signed in within the last ten minutes.
- Managers can organize links and grant access by default. Members can view metadata and read linked files. Viewers can see metadata. Guests need explicit grants. Custom roles can adjust the five active repository permissions. The three future permissions for branches, pull requests and approvals remain disabled for everyone.
- **Approve this commit** records a project decision about a specific SHA. It requires read access and both agent-management and agent-grant permissions. A changed SHA is marked out of date. Restriction changes and sync failures clear approvals. No agent consumes files or runs repository code in this phase. The record is a prerequisite for future agent work and does not replace execution-time authorization.
- **View file** fetches a single relative path at the displayed commit with the user's token. Use small UTF-8 text files up to 64 KiB. Paths use letters, digits, spaces and `_.@ +()-` within each segment. The UI displays plain text. Relay rechecks access before returning the result. File contents, GitHub credentials and file paths are excluded from the repository database and audit events.

## Sync and recovery

Metadata uses a [short-lived installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) scoped to one repository. The library stores the stable repository and installation IDs, current name, visibility, default branch, commit, permission summary and sync health. The dashboard shows the most recent available rate-limit snapshot. A single server polls up to ten due repositories per minute. **Sync now** requests an immediate update. **Reload library** refreshes the displayed information and GitHub eligibility. Stale or failed syncs block new file previews and approvals.

The optional webhook route is `POST /github/relay/webhook`. Relay remains loopback-only. Use polling unless a trusted relay can forward only this endpoint, preserve the raw JSON body and signature, and set the expected local Host. Never expose the whole local application. Valid [signed deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) mark the installation or repository due for a fresh fetch. Payloads cannot supply code or grant access. The endpoint accepts uncompressed JSON up to 1 MiB. Periodic polling covers missed deliveries.

**Unlink** removes one project's association. **Disconnect from workspace** removes the workspace record, links and approvals and stops future syncs. These actions leave GitHub unchanged. Revoke the GitHub App authorization or installation on GitHub to remove upstream access. An owner can remove an unavailable connection using its local record number. If a repository changes installations, disconnect and reconnect it.

## Acceptance checks

Use a disposable repository with two commits. Confirm that a linked user can inspect a known text file, an unlinked user cannot, and a restricted administrator cannot see the connected repository. Approve the first commit, push the second on GitHub and sync. Confirm the approval shows as outdated. Remove the repository from the installation and verify that file access stops. Check audit entries and disconnect the test repository.

The automated suite uses synthetic GitHub responses, a temporary signing key and isolated databases. Live installation, OAuth consent, GitHub rate limits and public webhook delivery require a configured operator environment. The initial integration targets GitHub.com and limits discovery to 30 active installations and ten pages of 100 repositories per installation.
