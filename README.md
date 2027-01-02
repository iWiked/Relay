# Relay

[![Relay CI](https://github.com/iWiked/Relay/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iWiked/Relay/actions/workflows/ci.yml)

A local project tracker for learning full-stack engineering, team permissions and agent coordination. Plan work in a backlog, drag tasks through the workflow and inspect the same records in a list and dashboard.

![Relay board with the subtasks of a sample task expanded](docs/board.png)

## Get started

The project uses React, TypeScript, Express, Better Auth and SQLite. The tested environment is Windows with Node 20.19.5 and npm.

```sh
npm ci
npm run dev
```

1. Open [Relay](http://127.0.0.1:4321) using this exact origin. Choose **Create account**, a username and a unique password of at least 12 characters. Sign in with either email or username. Password recovery always uses email.
2. Without Resend or SMTP, verification and reset mail is delivered to text files under `.data/mail`. Open the latest message addressed to you and visit its link. Then sign in. This is a private development mailbox for one trusted machine. It does not prove ownership of a real inbox.
3. If upgrading, open **Workspaces** and enter the code in `.data/claim.txt` to claim the original projects once. Confirm you are signed into the intended account. Each new account starts with a separate empty Personal workspace.
4. Use the workspace selector under Relay to create an organization, accept invitations or request access. Standard organizations start private. Before creating a company, select **Account security** at the bottom of the sidebar, enroll an authenticator and securely store the recovery codes.
5. Use **Organization** inside a shared workspace for people, teams, access, custom roles, policies, the permission inspector and the audit log. Log out and sign in again before a sensitive change if more than ten minutes have elapsed. Open another browser profile to test a different member.

The server binds to loopback. Use `npm run build` then `npm start` to serve compiled assets locally. Refresh after editing the client in development. Restart after server changes.

## Board shortcuts

- Right-click a project in the sidebar or on Home, press Shift+F10 with the project focused, or use its three-dot button. Jump between views, star the project or open its settings if your role permits editing.
- Open a subtask's parent from the strip above the card title. Expand **Subtasks** on a parent card to see progress and open children across stages, including the backlog. Filters affect which cards appear on the board. Completion counts include all direct children.
- Press Enter in task or project text fields to save. Shift+Enter adds a line to a description or goal. In **Comment** and **Subtask title**, Enter submits only that entry and keeps the editor open.

## Task management

- Open a task for **Task actions** and **Activity and history**. Archive completed work or move it to Trash. Both tabs let editors restore the original task with the same ID, status, comments and files. These changes affect only the selected tasks. Inactive tasks stay readable to project viewers and are excluded from active totals and blockers. Trash has no automatic purge.
- **Duplicate** copies saved fields and optionally the active subtask tree. Links within the copy point to the new tasks. Other active links stay connected to their originals. Inactive links, comments, files and history stay behind. Copies use the current creator and only keep assignments when permitted.
- Select rows in **List** or **Backlog** to change priority, owner, due date or status together. Bulk actions and copies support up to 200 tasks. Use a member email for a shared workspace owner. A conflict cancels the entire edit. Reload before retrying.
- **Project settings → Board columns** lets project editors create, rename and reorder up to ten intermediate stages. To Do and Done mark the start and finish. Backlog stays separate. To remove a column, move its tasks first, including any in Archive and Trash.
- **Filters** supports status, priority, owner, team, label, due dates and blockers. Save a private view by name for the current project tab. Reuse the name to update it. **Timeline** and **Calendar** show the selected month, including tasks spanning multiple days. A single date schedules one day.
- Press `/` or `Ctrl+K` / `⌘K` to search active tasks across accessible projects in this workspace. Press `N` for a task or `?` for shortcuts outside of forms and dialogs.
- Mention a teammate with `@username` in a comment. Mentions and assignments appear in the recipient's in-app bell when they have project access. Open the bell to refresh and select a notification to mark it read. Self-notifications are skipped. There is no push or email delivery for these alerts.

On startup, Relay updates older databases automatically. Existing tasks start active. Historical events are retained, with field changes recorded from this version onward. Back up the stopped server's `.data` directory before upgrading.

## Configuration and data

Usernames are unique across Relay, case-insensitive and stored in lowercase. Use 3–24 letters, digits or underscores and start with a letter. Existing and social accounts get a generated username. Change it under **Account security** in the sidebar. Memberships and existing assignments survive renames.

### Personal setup on Windows

Run `npm run setup` in the Relay folder. The Windows form accepts one or more credential pairs and shows the callback addresses for your local port. Press **Save settings**, restart Relay and refresh the page. The form stores settings in `%LOCALAPPDATA%\Relay\providers.dat` using [Windows user encryption](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata). Programs running as you can decrypt the file. Keep your Windows account private. Clear both fields to disable a service. Revoke obsolete keys in the provider dashboard.

1. For real mail to yourself, sign up with the inbox you want to use. Create a [Resend API key](https://resend.com/api-keys) with [Sending access](https://resend.com/docs/dashboard/api-keys/permissions). Enter that inbox and key. Relay sends from `onboarding@resend.dev` and only to the [address registered with Resend](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain). Mail for other users will fail. For multiple recipients use SMTP instead. New accounts can request a fresh verification link on the sign-in screen after registration. A locally verified account stays verified and can test inbox delivery using **Forgot password?**. Open local email links on the computer running Relay.
2. For [Google](https://console.cloud.google.com/auth/clients), select or create a project, configure Google Auth Platform branding and audience, and add your account as a test user if prompted. Use the existing **Web application** client or create one if needed. Register the Google callback shown in Relay and the JavaScript origin described below. Enter the client ID and secret.
3. For [GitHub](https://github.com/settings/applications/new), register an OAuth app named Relay with the local origin as its homepage and the GitHub callback shown in Relay. Generate a client secret and enter both values. No repository access is needed for login.

### Google One Tap and account linking

In [Google Cloud Clients](https://console.cloud.google.com/auth/clients), edit the same web client used for the Google button. Save these two separate entries for the default Relay port.

| Google setting | Value |
| --- | --- |
| Authorized JavaScript origins | `http://127.0.0.1:4321` |
| Authorized redirect URIs | `http://127.0.0.1:4321/api/auth/callback/google` |

Use the exact address printed at startup. The redirect button can work while One Tap returns an origin error. Allow time for Google settings to propagate, then reload Relay. No new Google secret or paid identity service is required. [Google’s setup guide](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) specifies HTTPS for One Tap. Relay keeps the manual redirect button available on both HTTP and HTTPS.

- A first successful Google sign-in with a verified email creates a Relay user with a generated username and personal workspace. Both sign-in paths use the same Google subject identifier. Relay still checks two-factor authentication when enabled.
- If an unlinked provider matches an existing email, sign in with the existing method and complete any second factor. Within ten minutes open **Account security → Sign-in methods → Link** and authorize the same verified address. This applies to Google and GitHub. Existing links need no changes.
- [Automatic sign-in](https://developers.google.com/identity/gsi/web/guides/automatic-sign-in-sign-out) depends on prior consent, a Google session, account selection, browser privacy settings and FedCM cooldowns. Clicking or typing in the login form cancels One Tap. Signing out pauses prompts in this browser for ten minutes. Manual sign-in still works.
- The sign-in screen loads Google's GIS script only when Google is configured and Relay offers a prompt. Relay sends the public client ID and a five-minute browser challenge. Better Auth verifies the Google ID token on the server. Restarting the server expires pending challenges. Refresh or use the button to try again.

### Local HTTPS for One Tap

HTTP remains the default. For a local HTTPS test, use the compiled app and a browser-trusted development certificate for `localhost` in a password-protected PFX file. Keep it outside the project. Relay does not install certificates or change the Windows trust store.

1. On the same Google web client, add `https://localhost:4322` to **Authorized JavaScript origins** and `https://localhost:4322/api/auth/callback/google` to **Authorized redirect URIs**. Keep the existing HTTP entries.
2. Run `npm run build`. In a dedicated shell, set `RELAY_TLS_PFX` to the certificate path and `RELAY_TLS_PASSPHRASE` to the password via a local secret manager or masked prompt. Leave `PORT` unset for the default HTTPS port.
3. Stop the HTTP process before using the same database. Run `npm start` and open [Relay over HTTPS](https://localhost:4322/). Stop if the browser displays a certificate warning. Both modes bind only to the local machine. The test server uses its own HTTP origin.
4. Use a browser signed into Google with Relay signed out. Check for a prompt or automatic login before interacting with the form. Success depends on Google consent, eligibility, browser policy and sign-out cooldowns.

HTTPS changes the callback origin for **all** providers. Keep using the default HTTP mode for a GitHub OAuth app registered only for HTTP. To switch back, stop the HTTPS process and start Relay from a shell with neither TLS variable set. The two addresses have separate browser sessions.

### Environment configuration

The server also reads environment variables at startup. They override saved fields. Keep secrets out of Git and Vite client variables. Set both values for each service and use only one mail transport.

| Integration | Variables | Local callback |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `http://127.0.0.1:4321/api/auth/callback/google` |
| GitHub | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | `http://127.0.0.1:4321/api/auth/callback/github` |
| Personal email | `RELAY_INBOX`, `RESEND_API_KEY` | Resend account inbox only |
| SMTP | `SMTP_URL`, `MAIL_FROM` | For other senders |

Register a separate OAuth app for each provider. Provider buttons appear when both values are set. To connect an existing account, sign in first, then link the provider under **Account security** with the same verified email. The password reset flow can also establish a password for social accounts. When changing `PORT`, update both provider callbacks and the Google JavaScript origin. External mail delivery and live provider exchanges need separate testing with real credentials.

SQLite stores users, sessions, workspaces, activity and attachments of up to 10 MB each under `.data/relay.sqlite`. Preserve the associated `.data/auth.key` when backing up. Stop Relay before a filesystem backup. The database, key, local mail and claim code are ignored by Git. Keep the entire folder private, including cloud-sync copies. Run this project on a trusted local computer. A production deployment would require a separate review, real email, HTTPS, managed secrets and a different host configuration.

## Study the code

- [The access model](src/access.ts) defines a workspace, its membership graph, and the permission evaluator. [The directory](server/directory.ts) enforces membership and policies and records administrative events. Project activity stays separate.
- [Identity](server/identity.ts) handles verified sessions and authenticator proofs. [The HTTP API](server/api.ts) resolves the caller's workspace and permissions before handling projects, tasks and files. The client never grants permission by hiding a button.
- [The board](src/views.tsx) sends a stage change with a revision number. The server commits the task and activity together. A stale edit returns HTTP 409. After a successful write the client reads the visible workspace again. Other tabs must refresh to see it.
- The [phase two plan](docs/phase-2.md) covers decisions and test boundaries. [The original brief](docs/foundation.md) documents the first milestone. [The glossary](GLOSSARY.md) defines the shared terms.

Organization task owners use member email addresses and team names. Personal projects retain the original free-text owners. Comments, attachments and subtask creation save immediately. The Development action copies a suggested Git branch name. Live GitHub changes remain future work.

## Try a local agent

Open an unfinished task and choose **Open in Agents → Propose plan**. Review the proposed steps and dependencies before approving them. Choose **Backlog** (default) or **Board · To Do** for new tasks. Deselect steps to skip changes. After approval, **View new tasks** opens a filtered List. **Move to Board** moves only the new tasks still in Backlog. Rejection leaves the task alone. Each unchecked Markdown item such as `- [ ] Check mobile` creates a separate work step with the default Planner.

Use **Analyze task** to get local feedback without creating subtasks. At Assistant level this is **Get suggestions**. Choose a specialty in **Edit agent** to change the feedback. For example, a Researcher identifies unanswered questions, a Reviewer checks pass conditions and a Supervisor checks ownership and blockers. Specialties grant no permissions. The local planner recognizes headings like `Requirements:`, `Questions:`, `Actual:`, `Expected:` and `Acceptance criteria:`. Existing work is matched by title. A generated step without new work normally returns advice.

To rewrite an existing unfinished task, open **Regenerate with context** under Description. The Planner uses the current title and description, including unsaved edits, and your optional correction. Review the selected parent and direct subtasks, then choose **Preview rewrite**. **Use draft** fills the editor. Only **Save changes** writes the new title and description. The preview does not change status, assignments or links.

To manage siblings without opening them individually, open their parent and choose **Manage subtasks**. Select active children to change status, archive or move to Trash. Choose the Archived or Trash group to restore them. The confirmation lists the selected tasks and warns about nested work and dependency links.

For a pending plan, **Regenerate plan** sends the prior steps and your correction to Ollama and creates a separate proposal. A successful replacement moves the old plan to **Superseded** and links both versions in history. For numbered plans the model gets only prior step titles. When the input is too long Relay also omits unchanged, previously approved blocks from selected descriptions. Plans with saved notes must use the original context preview path. Both actions require a configured local model and consume a local attempt. The selected context includes active direct subtasks with their title, description and workflow stage. Uncheck unrelated tasks before sending. No attachments, comment threads or account details are added automatically.

For a subtask, **Include parent task** starts checked when the parent is active and within the agent’s team scope. Inspect its title and description or uncheck it before a local run. Parent context stays out of OpenAI, saved-note requests and automatic triggers. Changing the included parent makes that proposal stale. You can compare a parent-aware proposal with a pending task-only proposal. Approving one changes the task graph and invalidates the other.

For a staged project, number the stages in the description and put the scope above the list. The default Planner keeps the original stage text, adds a **Deliverable** and **Done when** check, and shows prerequisite links. Local rules match all active direct subtasks even when you exclude them from model input. Inspect **Keep**, **Update** and new work before approval. The automatic Reviewer checks structure and flags possible omissions locally. See [numbered plans](docs/phase-3.md#numbered-plans) for examples and limits.

Use **Review with Ollama** on a current proposal to request an optional second pass. Choose **Revise with finding** to edit a correction before regenerating. Review and revision each consume one local attempt. After approval, **Draft new version** starts a separate proposal. Use **Compare with earlier plan** to inspect changes. The automatic checks and model findings cannot certify safety.

Other direct Ollama plans include an example and a **Done when** check for each step. For early research with an explicit user action, exclusion or broad claim, the Planner can instead prepare editable decision drafts around the exact phrases. These drafts describe requirements and gaps in evidence. They do not establish feasibility or safety.

With Ollama enabled, select a task and edit **Question for …**. **Ask agent** saves the question and answer in project history and uses one local attempt. Optional constraints apply to both **Ask agent** and **Run with Ollama**. On a Planner answer, **Draft plan from answer** sends the question and answer back to Ollama with your corrections for a separate proposal. It consumes another attempt and still requires approval. Keep secrets out of both fields. Treat model output as a draft and check any claims against independent evidence.

Choose **Agents → Graph** to explore the current supervisor hierarchy, or **Trace run** to follow a saved route from its trigger to the proposed tasks. Select a step to see its prerequisites and open an approved subtask.

The [agent architecture guide](docs/phase-3.md) explains project supervisors, reusable skills, events and dependency graphs. Local rules are the default, require no key and keep automatic triggers off. For optional local inference, a workspace owner can open **Agents → AI settings → Find local models** with Ollama running. Choose an installed local text model and daily attempt limit, then save. Relay warms the model automatically when needed. Reopen **AI settings** and choose **Warm up model** to load it in advance without using a daily attempt. Use **Run with Ollama** for the task alone. To include up to four saved notes, open **Context** and review the prompt before **Send to Ollama**. Local rules can also show notes as review criteria. See [context selection and model limits](docs/phase-3.md#phase-342--choose-context-for-a-run). OpenAI is optional for a designated personal workspace and has a **$0 monthly cap** until explicitly configured. See [local model setup](docs/phase-3.md#phase-33--local-models) and [OpenAI configuration](docs/phase-3.md#optional-openai).

[Assign an offline checklist](docs/phase-4.1-usage.md) to a worker on a subtask created by an approved plan. A workspace owner enables **Agents → Checklist workers** for the project. Managers grant Checklist in **Edit agent**. Results stay unverified until a person does the work. For an optional [Ollama research brief](docs/phase-4.1-usage.md#local-research-briefs), enable briefs and grant the capability separately. Inspect the exact local prompt before sending. [Hand off an excerpt](docs/phase-4.1-usage.md#hand-off-accepted-work) of an accepted result to one other worker. Follow the evidence in the communication graph. With a separate grant, [review a code draft](docs/phase-4.1-usage.md#review-a-code-draft) for a bundled CSV exercise. Relay shows the changes as text. Accepting a draft saves a decision without running or applying the file. Optionally [test a pending draft](docs/phase-4.1-usage.md#test-a-pending-draft) in a disposable offline VM. The [operator setup](docs/fixture-runner.md) and project switch are both off by default. After a failed test, [ask the Developer for a correction](docs/phase-4.2.md), compare versions and confirm a fresh VM run. A separate [Reviewer agent](docs/phase-4.3.md) can inspect the file and explain a failed test before you choose a correction.

[Start a guided feedback loop](docs/phase-4.4.md) to coordinate a Researcher, Developer and Reviewer around the offline VM. The guide remembers the team, follows the latest evidence and waits for your confirmation at each step.

Use the [worker queue](docs/phase-4.5.1.md) to save a model or VM step for fresh approval later. [Schedule reminders, pause work and retry jobs](docs/phase-4.5.2.md) in the project or task queue. An owner can [enable parallel execution](docs/phase-4.5.3.md) for independent local model and verified VM work. [Follow jobs in the plan graph](docs/phase-4.5.4.md) to see wait reasons, open evidence or filter the queue on mobile.

The [worker activity API](docs/phase-4.6.1.md) provides read-only execution history, plan overlap and performance metrics for queued jobs. Open [Agents → Activity](docs/phase-4.6.2.md) for timelines and job details. The [job inspector](docs/phase-4.6.3.md) explains failed executions, test verdicts and current recovery requirements. [Queue timing](docs/phase-4.6.4.md) separates pauses, schedules, prerequisites, matched previews, estimated contention and unknown time.

Open **Repositories** in the sidebar for the [Phase 5.1 GitHub repository library](docs/phase-5.1.md). Connect a read-only GitHub App, assign primary and additional repositories, inspect permissions and preview a file at a specific commit. Repository access is optional and separate from GitHub sign-in.

See the [Phase 4 audit and performance measurements](docs/phase-4-audit.md) for queue, client loading and optional VM profile changes.

## Verify locally

Every push runs [Relay CI](.github/workflows/ci.yml) on Ubuntu 24.04 with Node 24. After a successful build, both suites run even if the API tests fail. A failed step fails the job. Check the badge above for the latest result on `main`.

Place API tests under `tests/` with the suffix `.test.ts` and browser tests with `.spec.ts`. Both include subdirectories. CI rejects focused Playwright tests (`test.only`).

The workflow grants read-only repository contents access, disables saved checkout credentials and pins the two GitHub actions by commit. It installs the lockfile with lifecycle scripts disabled, then explicitly builds the SQLite binding. The runner downloads Chromium and its system dependencies. Tests use synthetic accounts and disposable databases. No Relay secrets, local data, dependency caches or test artifacts need to be shared. The suite does not check dependency advisories or live identity providers.

To run the same build and tests locally after `npm ci`, use

```sh
npx playwright install chromium
npm run check
```

This runs the TypeScript build, HTTP tests and browser tests. Windows uses Edge when installed. Set `RELAY_BROWSER=chromium` to select Playwright Chromium. The browser suite starts its own server on port 4389 with an in-memory database and a test-only verified identity. HTTP tests use isolated databases, including a legacy migration fixture. No external email or OAuth accounts are needed.

### Offline review

Use a disposable copy with matching dependencies and an installed browser. Exclude local data, environment files and saved credentials. Run only one browser suite at a time on port 4389. The [local review criteria](docs/phase-2.md#local-review-criteria) explain the expected behavior under storage failures, role changes and interrupted requests.

- From the project root, run `npm run check` with `CI=true` and npm offline. Check both test counts, failures and skips. The build also checks for unused declarations, missing return paths and switch fallthrough.
- On Windows, run `powershell.exe -NoProfile -NonInteractive -STA -File .\scripts\Setup-Relay.ps1 -SelfTest` to verify encrypted settings with synthetic values in a temporary directory.
- The local review used Node 20.19.5, npm 10.8.2, TypeScript 5.9.3, Playwright 1.66.1 and Prettier 3.10.3. Compare installed package versions and integrity metadata with `package-lock.json` after a dependency change. This comparison does not check advisory feeds or validate installed file contents.

## Current limits

Workspace policy and membership are stored as a validated SQLite JSON document, updated transactionally by a single server. The client loads all visible tasks together. Both choices favor a small local project. Audit history expires after one calendar year with hourly cleanup. Restricted reads are recorded when the server delivers a workspace snapshot, which can include several projects. There is no claim of tamper resistance against someone with direct database access. Companies are self-declared. Public discovery is available to signed-in Relay users.
