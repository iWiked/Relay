import { fromTemplate } from "../src/agents";
import { test, expect, type APIRequestContext } from "@playwright/test";
// Browser tests share the same loopback address. Respect Better Auth's
// sign-in cooldown when creating a fixture session, including after worker restarts.
async function fixtureSignIn(
  request: APIRequestContext,
  email: string,
  password: string,
) {
  const signIn = () =>
    request.post("/api/auth/sign-in/email", {
      headers: { origin: "http://127.0.0.1:4389" },
      data: { email, password },
    });
  const first = await signIn();
  if (first.status() !== 429) return first;
  const seconds = Number(first.headers()["x-retry-after"]);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 10) return first;
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 100));
  return signIn();
}
let login: Awaited<
  ReturnType<import("@playwright/test").BrowserContext["cookies"]>
>;
test.beforeAll(async ({ request }) => {
  const res = await fixtureSignIn(
    request,
    "tester@example.org",
    "test-only-784512",
  );
  expect(res.ok()).toBeTruthy();
  login = (await request.storageState()).cookies;
});
test.beforeEach(async ({ context }) => {
  await context.addCookies(login);
});
test("moving a card persists across views and changes dashboard totals", async ({
  page,
}) => {
  await page.goto("/");
  const card = page.getByRole("button", { name: /Design the onboarding flow/ });
  await card.dragTo(
    page
      .getByRole("region", { name: "Done", exact: true })
      .getByText("Done", { exact: true }),
  );
  await expect(
    page
      .getByRole("region", { name: "Done", exact: true })
      .getByText("Design the onboarding flow"),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: "Summary" }).click();
  await expect(page.getByText("4 of 12 completed")).toBeVisible();
  await page.getByRole("tab", { name: "List" }).click();
  await page.getByPlaceholder("Search tasks").fill("onboarding");
  await expect(page.getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("row").last()).toContainText("Done");
});
test("a new project goes from empty backlog to a linked task with context", async ({
  page,
}) => {
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const tab = (name: string) => page.getByRole("tab", { name });
  await button("New project").click();
  await field("Project name").fill("Pilot");
  await page
    .getByRole("textbox", { name: "Project goal" })
    .fill("Release a preview");
  await button("Create project").click();
  await expect(page.getByRole("heading", { name: "Pilot" })).toBeVisible();
  await button("Project settings").click();
  await page
    .getByRole("textbox", { name: "Project goal" })
    .fill("Invite 10 testers");
  await button("Save changes").click();
  await tab("Backlog").click();
  await expect(page.getByText("Your backlog is empty")).toBeVisible();
  await button("New task").click();
  await expect(page.getByText("Invite 10 testers")).toBeVisible();
  await field("Title").fill("First preview");
  await page.getByRole("combobox", { name: "Owner", exact: true }).fill("You");
  await page
    .getByRole("combobox", { name: "Priority", exact: true })
    .selectOption("High");
  await field("Labels").fill("Beta, Mobile");
  await field("Start date").fill("2027-02-01");
  await field("Due date").fill("2027-01-01");
  await button("Create task").click();
  await expect(page.getByRole("alert")).toContainText("Due date");
  await field("Due date").fill("2027-02-03");
  await button("Create task").click();
  await button("Move to board").click();
  await expect(page.getByText("Your backlog is empty")).toBeVisible();
  await tab("Board").click();
  await page.getByText("First preview").click();
  await field("Subtask title").fill("Collect feedback");
  await button("Add subtask").click();
  const child = page
    .getByRole("dialog")
    .getByRole("button", { name: /Collect feedback/ });
  await expect(child).toBeVisible();
  await field("Comment").fill("Send on Monday");
  await button("Post").click();
  await expect(page.getByText("Send on Monday")).toBeVisible();
  await field("Attach file").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("abc"),
  });
  await expect(page.getByRole("link", { name: /notes.txt/ })).toBeVisible();
  await child.click();
  await expect(field("Title")).toHaveValue("Collect feedback");
  await page.getByRole("button", { name: /Open PIL-/ }).click();
  await expect(field("Title")).toHaveValue("First preview");
  await expect(page.getByText("Send on Monday")).toBeVisible();
  await page.keyboard.press("Escape");
  await button("Filters").click();
  await field("Priority filter").selectOption("High");
  await expect(page.getByText("Collect feedback")).toHaveCount(0);
  await expect(page.getByText("First preview")).toBeVisible();
});
test("small screens support keyboard status changes and project navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("button", { name: "Website Redesign" }).click();
  const card = page.getByRole("button", { name: /Audit the landing page/ });
  await card.press("Enter");
  await page
    .getByRole("combobox", { name: "Status", exact: true })
    .selectOption("In Progress");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page
      .getByRole("region", { name: "In Progress" })
      .getByText("Audit the landing page"),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Summary" }).click();
  await expect(page.getByText("0 of 1 completed")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
test("dependencies show blockers, reject cycles and clear when the prerequisite is done", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Design System" }).click();
  await page.getByRole("button", { name: "New task" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Publish library");
  await page.getByText("Depends on (0)").click();
  await page.getByRole("checkbox", { name: /Document button states/ }).check();
  await page.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Blocked")).toBeVisible();
  await page.getByText("Document button states", { exact: true }).click();
  await page.getByText("Depends on (0)").click();
  const dependency = page.getByRole("checkbox", { name: /Publish library/ });
  await dependency.check();
  const save = page.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("cycle");
  await dependency.uncheck();
  await page.getByRole("combobox", { name: "Status" }).selectOption("Done");
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Blocked")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Publish library")).toBeVisible();
});
test("a failed refresh retries only the read after a confirmed save", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New task" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Only once");
  await page.route("**/api/workspace", (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Create task" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Retry refresh" }).click();
  await expect(page.getByText("Only once", { exact: true })).toHaveCount(1);
});
test("owner filter stays visible after reassigning the last matching task", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Filters" }).click();
  const owner = page.getByLabel("Owner filter");
  await owner.selectOption("Sofia Lopez");
  await page.getByText("Test offline sync").click();
  await page.getByRole("combobox", { name: "Owner", exact: true }).fill("You");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("No matching tasks")).toBeVisible();
  await expect(owner).toHaveValue("Sofia Lopez");
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Test offline sync")).toBeVisible();
});
test("pending submissions preserve the next comment and subtask drafts", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByText("Set up push notifications", { exact: true }).click();
  for (const [field, button, route] of [
    ["Comment", "Post", "**/comments"],
    ["Subtask title", "Add subtask", "**/api/tasks"],
  ]) {
    const input = page.getByLabel(field, { exact: true });
    const submit = page.getByRole("button", { name: button, exact: true });
    const original = "Submitted " + field;
    const next = "Next " + field;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      route,
      async (intercepted) => {
        await hold;
        await intercepted.continue();
      },
      { times: 1 },
    );
    await input.fill(original);
    const request = page.waitForRequest(route);
    await submit.click();
    await request;
    try {
      await input.fill(next);
    } finally {
      release();
    }
    await expect(
      page.getByRole("dialog").getByText(original, { exact: false }).first(),
    ).toBeVisible();
    await expect(input).toHaveValue(next, { timeout: 1000 });
    await input.clear();
  }
});
test("full saves lock fields until the submitted form closes", async ({
  page,
}) => {
  await page.goto("/");
  for (const [button, field, route] of [
    ["Project settings", "Project name", "**/api/projects/1"],
    ["New task", "Title", "**/api/tasks"],
  ]) {
    await page.getByRole("button", { name: button, exact: true }).click();
    const input = page.getByLabel(field, { exact: true });
    const text = field === "Title" ? "Lock while saving" : "Orbit Mobile";
    await input.fill(text);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      route,
      async (r) => {
        await hold;
        await r.continue();
      },
      { times: 1 },
    );
    const request = page.waitForRequest(route);
    await page
      .getByRole("button", {
        name: field === "Title" ? "Create task" : "Save changes",
      })
      .click();
    await request;
    try {
      await input.focus();
      await page.keyboard.insertText("late edit");
      expect(await input.inputValue()).toBe(text);
    } finally {
      release();
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});
test("organization dashboards and permission inspector reflect project changes", async ({
  page,
}) => {
  await page.goto("/");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Workspaces").click();
  await page.getByLabel("Organization name").fill("Paper Studio");
  await btn("Create organization").click();
  await expect(page.getByText("Paper Studio", { exact: true })).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: "New project" })
    .click();
  await page.getByLabel("Project name").fill("Outline");
  await btn("Create project").click();
  await expect(page.getByRole("heading", { name: "Outline" })).toBeVisible();
  await btn("Organization").click();
  await btn("Teams").click();
  await page.getByLabel("Team name").fill("Editors");
  await btn("Save team").click();
  await expect(page.getByText("0 of 0 tasks completed")).toBeVisible();
  await btn("Inspector").click();
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption({ label: "Outline" });
  await expect(page.getByText("Edit tasks · Allowed")).toBeVisible();
  await btn("Audit").click();
  await expect(page.getByText("team · Success")).toBeVisible();
  const download = page.waitForEvent("download");
  await btn("Export CSV").click();
  expect((await download).suggestedFilename()).toEqual("relay-audit.csv");
  await btn("People").click();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route("**/api/audit", async (route) => {
    if (first) {
      first = false;
      await held;
      await route.continue();
    } else {
      await route.fulfill({
        status: 403,
        json: { error: "History unavailable" },
      });
    }
  });
  const pending = page.waitForRequest("**/api/audit");
  const late = page.waitForResponse(
    (r) => r.url().endsWith("/api/audit") && r.ok(),
  );
  try {
    await btn("Audit").click();
    await pending;
    await expect(btn("Export CSV")).toBeDisabled();
    await btn("People").click();
    await btn("Audit").click();
    await expect(page.getByRole("alert")).toContainText("History unavailable");
  } finally {
    release();
  }
  await (await late).finished();
  await expect(page.getByText("team · Success")).toHaveCount(0);
  await expect(btn("Export CSV")).toBeDisabled();
  await page.keyboard.press("Escape");
  await btn("Workspaces").click();
  await page.getByRole("button", { name: /Personal.*Personal/ }).click();
  await expect(page.getByText("Design the onboarding flow")).toBeVisible();
  await expect(page.getByText("Outline", { exact: true })).toHaveCount(0);
});
test("a password reset link is cleared from the address bar and can retry in the same form", async ({
  page,
  context,
}) => {
  await context.clearCookies();
  const submitted: string[] = [];
  await page.route("**/api/auth/reset-password", (route) => {
    submitted.push(route.request().postDataJSON().token);
    return submitted.length === 1
      ? route.fulfill({ status: 400, json: { error: "Please retry" } })
      : route.fulfill({ json: { status: true } });
  });
  const response = await page.goto("/?token=sample-reset");
  expect(response?.headers()["referrer-policy"]).toBe("strict-origin");
  expect(response?.headers()["cache-control"]).toBe("no-store");
  await expect(
    page.getByRole("heading", { name: "Reset password" }),
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await page
    .getByLabel("Password", { exact: true })
    .fill("Example-only-452382");
  const reset = page.getByRole("button", { name: "Reset password" });
  await reset.click();
  await expect(page.getByRole("alert")).toContainText("Please retry");
  await reset.click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(submitted).toEqual(["sample-reset", "sample-reset"]);
});
test("a commenter can post without editing task fields or creating subtasks", async ({
  page,
}) => {
  let permissions = ["view", "comment"];
  await page.route("**/api/workspace", async (route) => {
    const json = await (await route.fetch()).json();
    for (const id of Object.keys(json.permissions))
      json.permissions[id] = permissions;
    await route.fulfill({ json });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: /Design the onboarding flow/ })
    .click();
  const dialog = page.getByRole("dialog");
  for (const label of [
    "Title",
    "Description",
    "Owner",
    "Team",
    "Labels",
    "Status",
    "Priority",
    "Parent",
    "Start date",
    "Due date",
    "Subtask title",
    "Attach file",
  ]) {
    await expect(dialog.getByLabel(new RegExp("^" + label))).toBeDisabled();
  }
  await expect(
    dialog.getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  const comment = dialog.getByLabel("Comment", { exact: true });
  await comment.fill("Reviewer note");
  await comment.press("Enter");
  await expect(dialog.getByText("Reviewer note")).toBeVisible();
  permissions = ["view"];
  await page.reload();
  await page
    .getByRole("button", { name: /Design the onboarding flow/ })
    .click();
  await expect(comment).toBeDisabled();
  await expect(dialog.getByLabel("Title", { exact: true })).toBeDisabled();
});
test("email sign-in screen opens a verified account and exposes account security", async ({
  page,
  context,
}) => {
  await context.clearCookies();
  await page.goto("/");
  await page.getByLabel("Email address").fill("tester@example.org");
  await page.getByLabel("Password", { exact: true }).fill("test-only-784512");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Account security" }).click();
  await expect(page.getByText("Email and password")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Set up authenticator" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Email address")).toBeVisible();
});
test("new accounts choose a username and can request a fresh verification link", async ({
  page,
  context,
}) => {
  await context.clearCookies();
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Full name").fill("User");
  await page.getByLabel(/^Username/).fill("new_user");
  await page.getByLabel("Email address").fill("new_user@example.org");
  await page.getByLabel("Password", { exact: true }).fill("test-only-784512");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Resend verification email" }).click();
  await expect(page.getByText(/latest verification link/)).toBeVisible();
});
test("an existing user can change their username and sign in with it", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const security = page.getByRole("button", { name: "Account security" });
  await security.click();
  await page.getByLabel(/^Username/).fill("Relay_Tester");
  await page.getByRole("button", { name: "Save username" }).click();
  await expect(security).toContainText("@relay_tester");
  await context.clearCookies();
  await page.reload();
  await page.getByLabel("Email address or username").fill("RELAY_TESTER");
  await page.getByLabel("Password", { exact: true }).fill("test-only-784512");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(security).toContainText("@relay_tester");
});
test("first project survives a failed refresh in an empty workspace", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Workspaces" }).click();
  await page.getByLabel("Organization name").fill("Empty");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("Empty", { exact: true })).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: "New project" })
    .click();
  await page.getByLabel("Project name").fill("First");
  await page.route("**/api/workspace", (r) => r.abort(), { times: 1 });
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name: "Retry refresh" }).click();
  await expect(
    page.getByRole("heading", { name: "First", exact: true }),
  ).toBeVisible();
});

test("context actions target the clicked project, respect permission and support keyboard and Home", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation");
  const web = nav.getByRole("button", {
    name: "Website Redesign",
    exact: true,
  });
  const menu = page.getByRole("menu", { name: "Website Redesign" });
  await web.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Project settings" }).click();
  const name = page.getByLabel("Project name", { exact: true });
  await expect(name).toHaveValue("Website Redesign");
  await name.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Orbit Mobile", exact: true }),
  ).toBeVisible();
  await web.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Summary" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "List" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(web).toBeFocused();
  await web.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Star project" }).click();
  await expect(web).toHaveCount(2);
  await page.reload();
  await expect(web).toHaveCount(2);
  await web.first().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Unstar project" }).click();
  await expect(web).toHaveCount(1);
  await nav.getByRole("button", { name: "Home" }).click();
  await page
    .getByRole("main")
    .getByRole("button", { name: /Website Redesign/ })
    .click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Backlog" }).click();
  await expect(page.getByRole("tab", { name: "Backlog" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "Website Redesign", exact: true }),
  ).toBeVisible();
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    for (const id of Object.keys(json.permissions))
      json.permissions[id] = ["view"];
    await route.fulfill({ response, json });
  });
  await page.reload();
  await web.click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Project settings" }),
  ).toHaveCount(0);
  await page
    .getByRole("heading", { name: "Website Redesign", exact: true })
    .click();
  await expect(menu).toHaveCount(0);
});

test("Enter saves the right editor, keeps line breaks and submits quick entries independently", async ({
  page,
}) => {
  await page.goto("/");
  const field = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await field("Project name").fill("Keyboard project");
  await field("Project goal").fill("First line");
  await field("Project goal").press("Shift+Enter");
  await field("Project goal").pressSequentially("Second line");
  await field("Project goal").press("Enter");
  await expect(
    page.getByRole("heading", { name: "Keyboard project" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await field("Title").press("Enter");
  await expect(field("Title")).toBeVisible();
  await field("Title").fill("Prepare report");
  await field("Title").press("Enter");
  await page.getByText("Prepare report", { exact: true }).click();
  await field("Title").fill("Finish report");
  await field("Comment").fill("Review draft");
  await field("Comment").press("Enter");
  await expect(page.getByText("Review draft", { exact: true })).toBeVisible();
  await field("Subtask title").fill("Check sources");
  await field("Title").press("Enter");
  await expect(page.getByRole("alert")).toContainText("Post or clear");
  await field("Subtask title").press("Enter");
  await expect(
    page.getByRole("dialog").getByRole("button", { name: /Check sources/ }),
  ).toBeVisible();
  await expect(field("Title")).toHaveValue("Finish report");
  await field("Description").fill("One");
  await field("Description").press("Shift+Enter");
  await field("Description").pressSequentially("Two");
  await field("Description").press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await page
    .getByRole("button", { name: /Open parent .*Finish report/ })
    .click();
  await expect(field("Description")).toHaveValue("One\nTwo");
  await expect(page.getByText("Review draft", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: /Check sources/ }),
  ).toHaveCount(1);
});

test("board links span columns, remain navigable when filtered and reflect completed subtasks", async ({
  page,
}) => {
  await page.goto("/");
  const progress = page.getByRole("button", {
    name: /Subtasks of .*1 of 2 done/,
  });
  await progress.click();
  await page
    .getByRole("button", {
      name: /Open subtask .*Handle expired sessions, To Do/,
    })
    .click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Handle expired sessions",
  );
  await page.keyboard.press("Escape");
  await progress.click();
  await page.getByPlaceholder("Search tasks").fill("Handle expired");
  await page
    .getByRole("button", { name: /Open parent .*Build sign-in/ })
    .click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Build sign-in and sign-up screens",
  );
  await page.keyboard.press("Escape");
  const done = page.getByRole("region", { name: "Done", exact: true });
  await page
    .getByRole("button", { name: /Handle expired sessions/ })
    .dragTo(done.getByText("Done", { exact: true }));
  await expect(done.getByText("Handle expired sessions")).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /Subtasks of .*2 of 2 done/ }),
  ).toBeVisible();
});

test("Phase 2.5 custom board, batch edits, history, recoverable trash and duplication", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await field("Project name").fill("Recovery");
  await btn("Create project").click();
  await expect(page.getByRole("heading", { name: "Recovery" })).toBeVisible();
  await btn("Project settings").click();
  await page.getByText("Board columns").click();
  await btn("Add column").click();
  await field("Column 3").fill("Ready  now");
  await btn("Move column 3 up").click();
  await btn("Save changes").click();
  await btn("Add task to Ready now").click();
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveValue("Ready  now");
  await field("Title").fill("Ship release");
  await btn("Create task").click();
  const title = page.getByText("Ship release", { exact: true });
  await title.click();
  await field("Subtask title").fill("Release notes");
  await btn("Add subtask").click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: /Release notes To Do/ }),
  ).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    "**/duplicate",
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const pending = page.waitForRequest("**/duplicate");
  await btn("Duplicate").click();
  await pending;
  try {
    await field("Title").focus();
    await page.keyboard.insertText("late edit");
    await expect(field("Title")).toHaveValue("Ship release");
  } finally {
    release();
  }
  await expect(
    page
      .getByRole("region", { name: "Ready" })
      .getByText("Copy of Ship release", { exact: true }),
  ).toBeVisible();
  await tab("List").click();
  await expect(page.getByRole("row")).toHaveCount(5);
  await btn("Filters").click();
  await field("status filter").selectOption({ value: "Ready  now" });
  await expect(page.getByRole("row")).toHaveCount(3);
  await btn("Clear").click();
  await field("Select all visible tasks").check();
  await field("Bulk status").selectOption({ value: "Ready  now" });
  await field("Bulk priority").selectOption("Urgent");
  await field("Bulk status").selectOption("Done");
  await btn("Apply changes").click();
  await expect(
    page.getByRole("table").getByText("Urgent", { exact: true }),
  ).toHaveCount(4);
  await page.getByRole("button", { name: /REC-\d+ Ship release/ }).click();
  await page.getByText(/Activity and history/).click();
  await expect(page.getByText(/Medium → Urgent/)).toBeVisible();
  await btn("Archive").click();
  await expect(page.getByRole("row")).toHaveCount(4);
  await tab("Archive").click();
  await page.getByRole("button", { name: /Ship release/ }).click();
  await expect(field("Title")).toBeDisabled();
  page.once("dialog", (d) => d.accept());
  await btn("Move to trash").click();
  await expect(page.getByText("Archive is empty")).toBeVisible();
  await tab("Trash").click();
  await field("Select all visible tasks").check();
  await btn("Restore").click();
  await expect(page.getByText("Trash is empty")).toBeVisible();
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: "Done" })
      .getByRole("button", { name: /^REC-\d+ Urgent priority Ship release/ }),
  ).toBeVisible();
  await tab("Summary").click();
  await expect(page.getByText("4 of 4 completed")).toBeVisible();
});
test("Phase 2.5 saved filters, workspace search, shortcuts and mobile schedule", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.goto("/");
  await expect(btn("New task")).toBeVisible();
  await page.keyboard.press("n");
  await field("Title").fill("Portfolio snapshot");
  await field("Labels").fill("Portfolio");
  await field("Start date").fill("2029-03-31");
  await field("Due date").fill("2029-04-02");
  await btn("Create task").click();
  await btn("Filters").click();
  await field("label filter").selectOption("Portfolio");
  await field("View name").fill("Portfolio work");
  await btn("Save view").click();
  await expect(btn("Portfolio work")).toBeVisible();
  await page.reload();
  await btn("Portfolio work").click();
  await expect(
    page.getByText("Portfolio snapshot", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Test offline sync")).toHaveCount(0);
  await btn("Remove view Portfolio work").click();
  await expect(btn("Portfolio work")).toHaveCount(0);
  await page.keyboard.press("/");
  await field("Search all projects").fill("Audit the landing page");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Audit the landing page/ })
    .click();
  await expect(field("Title")).toHaveValue("Audit the landing page");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("Calendar").click();
  const jump = field("Jump to month");
  // Simulate a browser that falls back to text for type=month.
  await jump.evaluate((input) => input.setAttribute("type", "text"));
  await jump.fill("2029-");
  await expect(jump).toHaveAttribute("value", "2029-");
  await expect(jump).toHaveAttribute("aria-invalid", "true");
  // React restores the native type after each render in Chromium.
  await jump.evaluate((input) => input.setAttribute("type", "text"));
  await jump.fill("2029-13");
  await expect(jump).toHaveAttribute("aria-invalid", "true");
  await jump.fill("2029-04");
  await expect(
    page.locator(".calendar button").filter({ hasText: "Portfolio snapshot" }),
  ).toHaveCount(2);
  await btn("Previous month").click();
  await expect(
    page.locator(".calendar button").filter({ hasText: "Portfolio snapshot" }),
  ).toHaveCount(1);
  await tab("Timeline").click();
  await field("Jump to month").fill("2029-04");
  await expect(
    page.locator(".timeline").getByText(/Portfolio snapshot/),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page
    .locator(".timeline button")
    .filter({ hasText: "Portfolio snapshot" })
    .click();
  await expect(field("Title")).toHaveValue("Portfolio snapshot");
});

test("Phase 2.5 mentions open the correct task and stay read after reload", async ({
  page,
  request,
}) => {
  const sender = await fixtureSignIn(
    request,
    "colleague@example.org",
    "test-only-947231",
  );
  if (sender.status() === 429)
    throw new Error("Mention fixture sign-in still rate limited after setup");
  expect(sender.status()).toBe(200);
  const org = await request.post("/api/organizations", {
    data: { name: "Planning group", kind: "Standard" },
  });
  expect(org.ok()).toBeTruthy();
  const { id } = await org.json();
  const headers = { "x-workspace": String(id) };
  const invite = await request.post("/api/manage", {
    headers,
    data: { op: "invite", role: "Member", email: "tester@example.org" },
  });
  expect(invite.ok()).toBeTruthy();
  const me = await (await page.request.get("/api/me")).json();
  const joined = await page.request.post("/api/join", {
    data: {
      id,
      invite: me.invitations.find((i: { id: number }) => i.id === id).invite,
    },
  });
  expect(joined.ok()).toBeTruthy();
  const project = await request.post("/api/projects", {
    headers,
    data: { name: "Planning" },
  });
  const task = await request.post("/api/tasks", {
    headers,
    data: {
      projectId: (await project.json()).id,
      title: "Review release plan",
    },
  });
  const original = await task.json();
  const comment = await request.post(
    "/api/tasks/" + original.id + "/comments",
    { headers, data: { body: "Please review @" + me.user.username } },
  );
  expect(comment.ok()).toBeTruthy();
  await page.goto("/");
  await page.getByRole("button", { name: "Workspaces", exact: true }).click();
  await page.getByRole("button", { name: /Planning group/ }).click();
  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  await expect(bell).toHaveText("1");
  await bell.click();
  const alert = page.getByRole("button", { name: /New .*mentioned you on/ });
  await expect(alert).toContainText("Review release plan");
  const updated = await request.patch("/api/tasks/" + original.id, {
    headers,
    data: { revision: original.revision, title: "Review revised plan" },
  });
  expect(updated.ok()).toBeTruthy();
  await alert.click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Review revised plan",
  );
  await page.reload();
  await expect(bell).toHaveText("");
  await bell.click();
  await expect(
    page.getByRole("button", { name: /mentioned you on/ }),
  ).not.toContainText("New ·");
});

test("Agent library · a human can review a parallel plan before creating real backlog tasks", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await field("Project name").fill("Agent workshop");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Agent workshop" }),
  ).toBeVisible();
  await btn("New task").click();
  await field("Title").fill("Deliver feature");
  await field("Description").fill("- [ ] Check desktop\n- [ ] Check mobile");
  await btn("Create task").click();
  await page.getByText("Deliver feature", { exact: true }).click();
  await btn("Open in Agents").click();
  await expect(tab("Agents")).toHaveAttribute("aria-selected", "true");
  await btn("Propose plan").click();
  await expect(page.getByText("After 2, 3", { exact: true })).toBeVisible();
  await tab("Backlog").click();
  await expect(page.getByText("Your backlog is empty")).toBeVisible();
  await tab("Agents").click();
  await btn("Approve 4 subtasks").click();
  await expect(page.getByRole("status")).toContainText("4 subtasks added");
  await tab("Backlog").click();
  await expect(page.getByRole("row")).toHaveCount(5);
  await page.getByRole("button", { name: /Verify Deliver feature/ }).click();
  await expect(page.getByText("Depends on (2)")).toBeVisible();
  await page.keyboard.press("Escape");
  await tab("Agents").click();
  await btn("Project policy").click();
  await page
    .getByRole("combobox", { name: "Maximum autonomy" })
    .selectOption("1");
  await btn("Save policy").click();
  await expect(btn("Get suggestions")).toBeVisible();
  await expect(btn("Propose plan")).toHaveCount(0);
});
test("Agent library · reusable skills, agent versions and disabling on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await btn("New skill").click();
  await field("Skill name").fill("Test devices");
  await field("Step title").fill("Try {task} on mobile");
  await field("Step instructions").fill("Test a small screen");
  await btn("Create skill").click();
  await btn("New agent").click();
  await field("Agent name").fill("Mobile QA");
  await page.getByRole("checkbox", { name: /Test devices/ }).check();
  await btn("Create agent").click();
  await expect(page.getByRole("heading", { name: "Mobile QA" })).toBeVisible();
  await field("Choose task for agent").selectOption({ index: 1 });
  await btn("Propose plan").click();
  await expect(page.getByText(/^Try .+ on mobile$/)).toBeVisible();
  await btn("Reject").click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
  await btn("Edit agent").click();
  await page.getByRole("combobox", { name: "Autonomy" }).selectOption("0");
  await btn("Save new version").click();
  await expect(btn("Disabled")).toBeDisabled();
  await btn("Edit agent").click();
  await page.getByRole("combobox", { name: "Load version" }).selectOption("1");
  await btn("Save new version").click();
  await expect(btn("Propose plan")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("Agent graph · historical routes, parallel steps and approved task links", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const view = page.getByRole("region", { name: "Communication graph" });
  const detail = page.getByRole("region", { name: "Node details" });
  await page.goto("/");
  await btn("New project").click();
  await field("Project name").fill("Graph sandbox");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Graph sandbox" }),
  ).toBeVisible();
  await btn("New task").click();
  await field("Title").fill("Release");
  await field("Description").fill("- [ ] Design screens\n- [ ] Build routes");
  await btn("Create task").click();
  await page.getByText("Release", { exact: true }).click();
  await btn("Open in Agents").click();
  await btn("Propose plan").click();
  await btn("Approve 4 subtasks").click();
  await expect(page.getByRole("status")).toContainText("4 subtasks added");
  await btn("Edit agent").click();
  await field("Agent name").fill("Release lead");
  await btn("Save new version").click();
  await expect(
    page.getByRole("heading", { name: "Release lead" }),
  ).toBeVisible();
  await btn("Trace run").click();
  await expect(
    view.getByRole("button", { name: /Agent · v1 Planner/ }),
  ).toBeVisible();
  await expect(view.getByText("Release lead")).toHaveCount(0);
  await field("Find graph node").selectOption("step-3");
  await expect(
    detail.getByRole("heading", { name: "Depends on" }),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "Design screens" }),
  ).toBeVisible();
  await detail.getByRole("button", { name: "Build routes" }).click();
  await expect(
    view.getByRole("button", { name: /Build routes/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(view.locator(".mapNode.upstream")).toHaveCount(6);
  await detail.getByRole("button", { name: /^Open / }).click();
  await expect(field("Title")).toHaveValue("Build routes");
  await page.keyboard.press("Escape");
  await detail.getByRole("button", { name: /View run/ }).click();
  await expect(page.getByRole("status")).toContainText("4 subtasks added");
  await btn("Graph").click();
  await expect(view.getByText("Release lead")).toBeVisible();
  await expect(detail).toContainText("Effective · Planner");
  await field("Graph source").selectOption({ index: 1 });
  await expect(view.getByText("Planner", { exact: true })).toBeVisible();
});

test("Agent graph · keyboard selection, zoom and return to library on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await btn("Graph").click();
  const view = page.getByRole("region", { name: "Communication graph" });
  // The starting zoom depends on how many agents share a row.
  await btn("Actual size").click();
  await expect(btn("Actual size")).toHaveText("100%");
  await btn("Zoom in").click();
  await expect(btn("Actual size")).toHaveText("115%");
  await btn("Fit graph").click();
  await expect
    .poll(() =>
      view.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1,
      ),
    )
    .toBe(true);
  const root = view.getByRole("button", { name: /Project supervisor/ });
  await root.focus();
  await page.keyboard.press("Enter");
  await expect(root).toHaveAttribute("aria-pressed", "true");
  const detail = page.getByRole("region", { name: "Node details" });
  await expect(
    detail.getByRole("heading", { name: "Project supervisor" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await btn("Open in library").click();
  await expect(
    page.getByRole("heading", { name: "Project supervisor" }),
  ).toBeVisible();
});

test("AI settings · an owner can enable manual drafts, review usage and turn the model off", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await expect(btn("Run with Ollama")).toHaveCount(0);
  await btn("AI settings").click();
  await expect(
    page.getByText("OpenAI · $0.00 monthly cap", { exact: true }),
  ).toBeVisible();
  await expect(btn("Review OpenAI request")).toHaveCount(0);
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await field("Daily attempts per project").fill("1");
  await btn("Save AI settings").click();
  await btn("AI settings").click();
  await btn("Warm up model").click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText(
    "fixture:local is ready",
  );
  await expect(page.getByText(/0 local attempts used today/)).toBeVisible();
  await btn("Cancel").click();
  await field("Choose task for agent").selectOption({ index: 1 });
  await btn("Run with Ollama").click();
  await expect(page.getByText("Confirm the release checklist.")).toBeVisible();
  await expect(
    page.getByText(/Ollama · fixture:local · 120 input tokens/),
  ).toBeVisible();
  await expect(btn("Run with Ollama")).toBeDisabled();
  await expect(btn("Propose plan")).toBeEnabled();
  await btn("Reject").click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
  await btn("AI settings").click();
  await page.getByRole("combobox", { name: "Ollama model" }).selectOption("");
  await btn("Save AI settings").click();
  await expect(btn("Run with Ollama")).toHaveCount(0);
});

test("OpenAI · preview, cancel and explicit consent use separate requests", async ({
  page,
}) => {
  const budget = {
    model: "test",
    limitMicros: 100000,
    usedMicros: 0,
    reserveMicros: 30000,
  };
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const actions: string[] = [];
  await page.route("**/api/projects/*/agents", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: { ...(await response.json()), cloud: budget },
      });
    }
    const { op, ticket } = req.postDataJSON();
    actions.push(op);
    if (op === "preview")
      return route.fulfill({
        json: { ticket: "test-confirm", content: "Sample context", budget },
      });
    expect(ticket).toBe("test-confirm");
    return route.fulfill({ json: { id: 1 } });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page.getByLabel("Choose task for agent").selectOption({ index: 1 });
  await btn("Review OpenAI request").click();
  await expect(page.getByLabel("Data sent to OpenAI")).toHaveValue(
    "Sample context",
  );
  await btn("Cancel").click();
  expect(actions).toEqual(["preview"]);
  await btn("Review OpenAI request").click();
  await btn("Send to OpenAI").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(actions).toEqual(["preview", "preview", "openai"]);
  // Allow the final library refresh to release its response before browser teardown.
  await page.unrouteAll({ behavior: "wait" });
});

test("Agent memory · keyboard and mobile controls manage scoped notes and confirmed retention", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Memory" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await btn("Memory").focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("No saved notes")).toBeVisible();
  await btn("New note").click();
  await expect(dialog.getByText(/Everyone with agent access/)).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Scope", exact: true })
    .selectOption("planner");
  await dialog.getByLabel("Note text").fill("Always check empty CSV files.");
  await btn("Save note").click();
  await expect(
    dialog.getByText("Agent · Planner", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText(/Saved by You/)).toBeVisible();
  await expect(dialog.getByText(/Expires /)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await btn("Memory").click();
  await btn("Replace").click();
  await dialog.getByLabel("Note text").fill("Keep the header row.");
  await btn("Replace note").click();
  await expect(dialog.getByText("Keep the header row.")).toBeVisible();
  await btn("New note").click();
  await dialog.getByLabel("Note text").fill("Team convention");
  await btn("Save note").click();
  await expect(dialog.getByText("Team convention")).toBeVisible();
  await dialog.getByLabel("Search memory").fill("header");
  await expect(dialog.getByRole("article")).toHaveCount(1);
  await btn("Forget").click();
  await expect(dialog.getByText(/backups/)).toBeVisible();
  await btn("Forget note").click();
  await expect(dialog.getByText("Team convention")).toBeVisible();
  await expect(dialog.getByText("Keep the header row.")).toHaveCount(0);
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
    true,
  );
  const preview = async () => {
    await btn("Retention · 30 days").click();
    await dialog.getByLabel("Keep notes for").selectOption("0");
    await btn("Preview change").click();
    await expect(dialog.getByText(/1 note.*permanently removed/)).toBeVisible();
  };
  await preview();
  await btn("Cancel").click();
  await expect(dialog.getByText("Team convention")).toBeVisible();
  await preview();
  await btn("Confirm change").click();
  await expect(dialog.getByText("Memory is off")).toBeVisible();
  await expect(btn("New note")).toHaveCount(0);
  await btn("Retention · Off").click();
  await dialog.getByLabel("Keep notes for").selectOption("30");
  await btn("Preview change").click();
  await btn("Confirm change").click();
  await expect(dialog.getByText("No saved notes")).toBeVisible();
});

test("Agent memory · saving a run excerpt requires review and preserves its source", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await page.getByLabel("Choose task for agent").selectOption({ index: 2 });
  await btn("Propose plan").click();
  await expect(btn("Save to memory")).toBeEnabled();
  const source = await page.getByLabel("Select run").inputValue();
  await btn("Save to memory").click();
  const dialog = page.getByRole("dialog", { name: "Memory" });
  await expect(dialog.getByLabel("Note text")).not.toHaveValue("");
  await btn("Cancel").click();
  await expect(dialog.getByText("No saved notes")).toBeVisible();
  await page.keyboard.press("Escape");
  await btn("Save to memory").click();
  await dialog.getByLabel("Note text").fill("Check both platforms");
  await btn("Save note").click();
  await expect(
    dialog.getByText("Run #" + source + " ·", { exact: false }),
  ).toBeVisible();
  await expect(dialog.getByText("Check both platforms")).toBeVisible();
  await btn("Forget").click();
  await btn("Forget note").click();
  await expect(dialog.getByText("No saved notes")).toBeVisible();
});

test("Agent memory · replacing a note after another tab adds an agent preserves scope", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/agents/memory"),
  );
  await btn("Memory").click();
  const snapshot = await response;
  const { projectId, revision } = await snapshot.json();
  const url = snapshot.url().replace(/\/memory$/, "");
  const other = page.context().request;
  const agent = await other.post(url, {
    data: {
      op: "agent",
      version: 0,
      body: { ...fromTemplate(4), name: "Second tab" },
    },
  });
  expect(agent.ok()).toBeTruthy();
  const { id } = await agent.json();
  const saved = await other.post(snapshot.url(), {
    data: {
      op: "save",
      projectId,
      revision,
      agentId: id,
      sourceId: null,
      text: "Keep this scoped",
    },
  });
  expect(saved.ok()).toBeTruthy();
  await btn("Refresh memory").click();
  await btn("Replace").click();
  const dialog = page.getByRole("dialog", { name: "Memory" });
  await expect(dialog.getByRole("combobox", { name: "Scope" })).toHaveValue(id);
  await dialog.getByLabel("Note text").fill("Still scoped");
  await btn("Replace note").click();
  await expect(dialog.getByText("Agent · Second tab")).toBeVisible();
  const notes = await (await other.get(snapshot.url())).json();
  expect(notes.notes[0].agentId).toBe(id);
});

async function recallPage(page: import("@playwright/test").Page, name: string) {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page.getByLabel("Project name", { exact: true }).fill(name);
  await btn("Create project").click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await btn("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Add CSV export");
  await btn("Create task").click();
  await page.getByText("Add CSV export", { exact: true }).click();
  const library = page.waitForResponse((r) =>
    new URL(r.url()).pathname.endsWith("/agents"),
  );
  await btn("Open in Agents").click();
  const url = (await library).url().split("?")[0] + "/memory";
  const { projectId } = await (await page.request.get(url)).json();
  const notes = [
    "Quote CSV fields",
    "Check empty files",
    "Other project note",
    "Release review",
    "Verify names",
    "Hidden supervisor detail",
  ];
  for (const [revision, text] of notes.entries()) {
    const save = await page.request.post(url, {
      data: {
        projectId,
        revision,
        op: "save",
        text,
        agentId:
          revision === 1 ? "planner" : revision === 5 ? "supervisor" : null,
        sourceId: null,
      },
    });
    expect(save.status()).toBe(200);
  }
  return { btn, url, projectId, dialog: page.getByRole("dialog") };
}
test("Agent recall · mobile selection, review criteria, trace and stale approval", async ({
  page,
}) => {
  const { btn, url, projectId, dialog } = await recallPage(
    page,
    "Context workshop",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Context").focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("checkbox")).toHaveCount(5);
  await expect(dialog.getByText(/Hidden supervisor detail/)).toHaveCount(0);
  await expect(btn("Use local rules")).toBeDisabled();
  const boxes = dialog.getByRole("checkbox");
  for (let i = 0; i < 4; i++) await boxes.nth(i).check();
  await expect(boxes.last()).toBeDisabled();
  for (let i = 0; i < 3; i++) await boxes.nth(i).uncheck();
  await dialog.getByLabel("Search context").fill("Quote");
  await dialog.getByRole("checkbox").check();
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Use local rules").click();
  const context = page.getByRole("region", { name: "Run context" });
  await expect(context).toContainText("Check empty files");
  await expect(context).toContainText("Quote CSV fields");
  await expect(context).not.toContainText("Verify names");
  await btn("Trace run").click();
  const select = page.getByLabel("Find graph node");
  const saved = await (await page.request.get(url)).json();
  const note = saved.notes.find(
    (n: { text: string }) => n.text === "Quote CSV fields",
  );
  await select.selectOption("memory-" + note.id);
  await expect(
    page.getByRole("region", { name: "Node details" }),
  ).toContainText("Quote CSV fields");
  await page.getByRole("button", { name: /View run #/ }).click();
  await expect(context).toContainText("Quote CSV fields");
  // Another tab forgets the note. Reopening the trace must fetch fresh sources.
  expect(
    (
      await page.request.post(url, {
        data: {
          projectId,
          revision: saved.revision,
          op: "forget",
          id: note.id,
        },
      })
    ).status(),
  ).toBe(200);
  await btn("Trace run").click();
  await select.selectOption("memory-" + note.id);
  await expect(
    page.getByRole("region", { name: "Node details" }),
  ).toContainText("Unavailable");
  await page.getByRole("button", { name: /View run #/ }).click();
  await expect(
    page.getByRole("button", { name: /Approve .*subtasks/ }),
  ).toBeDisabled();
  await expect(context).not.toContainText("Quote CSV fields");
  await btn("Reject").click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
});
test("Agent recall · local preview can be canceled and only confirmation dispatches", async ({
  page,
}) => {
  const { btn, dialog } = await recallPage(page, "Ollama notes workshop");
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  const ops: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/agents")) {
      const body = r.postDataJSON();
      ops.push(body.op);
      expect(JSON.stringify(body)).not.toContain("Check empty files");
    }
  });
  const preview = async () => {
    await btn("Context").click();
    await dialog.getByRole("checkbox", { name: /Check empty files/ }).check();
    await btn("Preview Ollama request").click();
    const prompt = dialog.getByLabel("Ollama prompt");
    await expect(prompt).toContainText("Check empty files");
    await expect(prompt).not.toContainText("Quote CSV fields");
  };
  await preview();
  await page.keyboard.press("Escape");
  expect(ops).toEqual(["localPreview"]);
  await preview();
  await btn("Send to Ollama").click();
  await expect(page.getByRole("region", { name: "Run context" })).toContainText(
    "Notes sent to Ollama",
  );
  await expect(page.getByText("Confirm the release checklist.")).toBeVisible();
  expect(ops).toEqual(["localPreview", "localPreview", "generate"]);
});

test("Agent review · mobile keyboard preview, cancel, request, trace and decision", async ({
  page,
}) => {
  const { btn, dialog, url } = await recallPage(page, "Review workflow");
  await page.setViewportSize({ width: 390, height: 844 });
  const agents = url.slice(0, -"/memory".length);
  const configure = async (data: object) =>
    expect((await page.request.post(agents, { data })).status()).toBe(200);
  await configure({ op: "agent", version: 0, body: fromTemplate(4) });
  await configure({
    op: "agent",
    id: "planner",
    version: 1,
    body: {
      ...fromTemplate(0),
      skills: ["deliver"],
      instructions: "Define CSV dialect.",
    },
  });
  await btn("Refresh agents").click();
  await expect(
    page.getByRole("button", { name: /Reviewer/ }).first(),
  ).toBeVisible();
  const enter = async (button: ReturnType<typeof btn>) => {
    await expect(button).toBeEnabled();
    await button.focus();
    await page.keyboard.press("Enter");
  };
  await enter(btn("Propose plan"));
  const ask = async () => {
    await enter(btn("Ask for review"));
    await dialog
      .getByRole("combobox", { name: "Reviewer", exact: true })
      .selectOption({ label: "Reviewer" });
    await expect(
      dialog.getByText(/Step descriptions can repeat/),
    ).toBeVisible();
    await dialog
      .getByLabel("Review question")
      .fill("Are there checks for encoding?");
    await enter(btn("Preview rules review"));
    const prompt = dialog.getByLabel("Outgoing review");
    await expect(prompt).toBeFocused();
    await expect(prompt).toContainText("Define CSV dialect.");
    await expect(prompt).not.toContainText("Hidden supervisor detail");
    expect(
      await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
    ).toBeTruthy();
  };
  await ask();
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("2 of 2 slots available", { exact: true }),
  ).toBeVisible();
  await ask();
  await enter(btn("Confirm review"));
  const reply = page.getByRole("button", { name: /View reply #/ });
  await expect(reply).toBeVisible();
  await enter(btn("Trace run"));
  await expect(
    page.getByRole("list", { name: "Review exchanges" }),
  ).toContainText("Are there checks for encoding?");
  await enter(reply);
  await expect(page.getByText(/Missing Verify step/)).toBeVisible();
  await expect(btn("Ask for review")).toHaveCount(0);
  await enter(page.getByRole("button", { name: /View proposal #/ }));
  await expect(btn("Approve 1 subtask")).toBeEnabled();
  await enter(btn("Approve 1 subtask"));
  await expect(page.getByText(/1 subtask added to Backlog/)).toBeVisible();
});

test("Agent review · only selected reviewer context goes to the local provider", async ({
  page,
}) => {
  const { btn, dialog } = await recallPage(page, "Advice on CSV");
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  await btn("Propose plan").click();
  await btn("Ask for review").click();
  await dialog.getByText(/Optional context/).click();
  await expect(
    dialog.getByRole("checkbox", { name: /Check empty files/ }),
  ).toHaveCount(0);
  await dialog
    .getByRole("checkbox", { name: /Hidden supervisor detail/ })
    .check();
  await btn("Preview Ollama review").click();
  const prompt = dialog.getByLabel("Outgoing review");
  await expect(prompt).toContainText("Hidden supervisor detail");
  await expect(prompt).not.toContainText("Quote CSV fields");
  await expect(dialog.getByText(/1 local attempt/)).toBeVisible();
  await btn("Confirm review").click();
  await page.getByRole("button", { name: /View reply #/ }).click();
  await expect(page.getByText("Confirm the release checklist.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Run context" })).toContainText(
    "Hidden supervisor detail",
  );
  await page.getByRole("button", { name: /View proposal #/ }).click();
  await btn("Reject").click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
});

test("Agent review · opening an older reply never offers decisions on a different plan", async ({
  page,
}) => {
  const { btn, url, projectId } = await recallPage(page, "Past reviews");
  const path = url.slice(0, -"/memory".length);
  await btn("Propose plan").click();
  await btn("Ask for review").click();
  await btn("Preview rules review").click();
  await btn("Confirm review").click();
  const link = page.getByRole("button", { name: /View reply #/ });
  await expect(link).toBeVisible();
  const first = await (await page.request.get(path)).json();
  const parent = first.runs.find(
    (r: { state: string }) => r.state === "Pending",
  );
  const post = async (data: object) => {
    const result = await page.request.post(path, { data });
    expect(result.status()).toBe(200);
    return result.json();
  };
  const extra = await post({
    op: "agent",
    version: 0,
    body: { ...fromTemplate(2), level: 1 },
  });
  for (let i = 0; i < 31; i++)
    await post({
      op: "run",
      agentId: extra.id,
      version: 1,
      taskId: parent.taskId,
      revision: 1,
    });
  const unrelated = await (
    await page.request.post("/api/tasks", {
      data: { projectId, title: "Unrelated proposal" },
    })
  ).json();
  await post({
    op: "run",
    agentId: "planner",
    version: 1,
    taskId: unrelated.id,
    revision: 1,
  });
  await btn("Refresh agents").click();
  const recent = page.getByLabel("Select run", { exact: true });
  await expect(recent.locator("option")).toHaveCount(31);
  await recent.selectOption(String(parent.id));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/agents?runId=*", async (route) => {
    await gate;
    await route.continue();
  });
  await link.click();
  try {
    await expect(page.getByText(/Loading linked run/)).toBeVisible();
    await expect(btn("Reject")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Approve .*subtask/ }),
    ).toHaveCount(0);
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: /View proposal #/ }),
  ).toBeVisible();
  await expect(page.getByText("Suggested", { exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
  await page.getByRole("button", { name: /View proposal #/ }).click();
  await btn("Reject").click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "List", exact: true }).click();
  await page.getByRole("button", { name: /Add CSV export/ }).click();
  await btn("Open in Agents").click();
  await expect(recent).toHaveValue(String(parent.id));
  await expect(link).toBeVisible();
  await expect(btn("Reject")).toHaveCount(0);
  await link.click();
  await expect(page.getByText("Suggested", { exact: true })).toBeVisible();
});

test("Agent delegation · supervisor asks a direct report and explicitly saves its answer on mobile", async ({
  page,
}) => {
  const { btn, dialog, url } = await recallPage(page, "Delegated research");
  const agents = url.slice(0, -"/memory".length);
  const created = await page.request.post(agents, {
    data: { op: "agent", version: 0, body: fromTemplate(2) },
  });
  expect(created.status()).toBe(200);
  await btn("Refresh agents").click();
  await expect(
    page.getByRole("button", { name: /Researcher Planner/ }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: /Project supervisor Planner/ })
    .click();
  await btn("Propose plan").click();
  const delegate = btn("Delegate question");
  await expect(delegate).toBeEnabled();
  await delegate.focus();
  await page.keyboard.press("Enter");
  const picker = dialog.getByRole("combobox", { name: "Direct report" });
  await expect(picker.locator("option")).toHaveCount(2);
  await picker.selectOption({ label: "Researcher" });
  const input = dialog.getByRole("textbox", { name: "Question", exact: true });
  await expect(input).toHaveAttribute("maxlength", "400");
  await expect(btn("Preview guidance")).toBeDisabled();
  await input.fill("Where should we verify CSV requirements?");
  await btn("Preview guidance").click();
  const prompt = dialog.getByLabel("Outgoing question");
  await expect(prompt).toBeFocused();
  await expect(prompt).toContainText(
    "Where should we verify CSV requirements?",
  );
  await expect(prompt).not.toContainText('"steps"');
  await expect(dialog.getByText(/share two recipients/)).toBeVisible();
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("2 of 2 slots available", { exact: true }),
  ).toBeVisible();
  await delegate.click();
  await dialog
    .getByRole("combobox", { name: "Direct report" })
    .selectOption({ label: "Researcher" });
  await input.fill("Where should we verify CSV requirements?");
  await btn("Preview guidance").click();
  await btn("Confirm delegation").click();
  const reply = page.getByRole("button", { name: /View reply #/ });
  await expect(reply).toBeVisible();
  await btn("Trace run").click();
  await expect(
    page.getByRole("list", { name: "Exchange history" }),
  ).toContainText("Where should we verify CSV requirements?");
  await page.getByText("Read answer", { exact: true }).click();
  await expect(
    page.getByRole("list", { name: "Exchange history" }),
  ).toContainText("Guidance for");
  await reply.click();
  await expect(page.getByText(/Guidance for/)).toBeVisible();
  await expect(
    page
      .locator(".proposal > p")
      .filter({ hasText: "Research · Gather evidence for the task" }),
  ).toHaveCSS("white-space", "pre-line");
  await expect(btn("Delegate question")).toHaveCount(0);
  await expect(btn("Ask for review")).toHaveCount(0);
  const source = await page.getByLabel("Select run").inputValue();
  await btn("Save to memory").click();
  await dialog
    .getByLabel("Note text")
    .fill("Validate CSV against the signed interface contract.");
  await btn("Save note").click();
  await expect(dialog.getByRole("status")).toHaveText("Note saved.");
  await expect(
    dialog.getByText("Run #" + source + " ·", { exact: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: /View proposal #/ }).click();
  await expect(btn("Reject")).toBeEnabled();
});
test("Agent delegation · Ollama preview omits the supervisor's notes and shares the review limit", async ({
  page,
}) => {
  const { btn, dialog, url } = await recallPage(page, "Specialist advice");
  const agents = url.slice(0, -"/memory".length);
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  expect(
    (
      await page.request.post(agents, {
        data: { op: "agent", version: 0, body: fromTemplate(4) },
      })
    ).status(),
  ).toBe(200);
  await page
    .getByRole("button", { name: /Project supervisor Planner/ })
    .click();
  await btn("Context").click();
  await dialog
    .getByRole("checkbox", { name: /Hidden supervisor detail/ })
    .check();
  await btn("Use local rules").click();
  await btn("Delegate question").click();
  await dialog
    .getByRole("combobox", { name: "Direct report" })
    .selectOption({ label: "Planner" });
  await dialog
    .getByLabel("Question", { exact: true })
    .fill("Which edge cases should we check?");
  await dialog.getByText(/Optional context/).click();
  await dialog.getByRole("checkbox", { name: /Check empty files/ }).check();
  await btn("Preview Ollama question").click();
  const prompt = dialog.getByLabel("Outgoing question");
  await expect(prompt).toContainText("Check empty files");
  await expect(prompt).not.toContainText("Hidden supervisor detail");
  await expect(prompt).not.toContainText('"steps"');
  await btn("Confirm delegation").click();
  await page.getByRole("button", { name: /View reply #/ }).click();
  await expect(
    page.getByText("Check empty results and fields that contain commas."),
  ).toBeVisible();
  await page.getByRole("button", { name: /View proposal #/ }).click();
  await btn("Ask for review").click();
  const choices = dialog.getByRole("combobox", { name: "Reviewer" });
  await expect(choices.locator("option")).toHaveCount(1);
  await expect(choices.locator("option")).toHaveText("Reviewer");
  await btn("Preview rules review").click();
  await btn("Confirm review").click();
  await expect(page.getByRole("button", { name: /View reply #/ })).toHaveCount(
    2,
  );
  await expect(
    page.getByText("0 of 2 slots available", { exact: true }),
  ).toBeVisible();
  await expect(btn("Delegate question")).toHaveCount(0);
  await expect(btn("Ask for review")).toHaveCount(0);
  await expect(btn("Reject")).toBeEnabled();
});

async function workerPage(page: import("@playwright/test").Page, name: string) {
  const { btn } = await recallPage(page, name);
  await btn("Checklist workers").click();
  await btn("Enable workers").click();
  await expect(btn("Checklist workers")).toContainText("On");
  await btn("Edit agent").click();
  await page.getByLabel("Grant Checklist").check();
  await btn("Save new version").click();
  await expect(page.getByText("Checklist worker · Enabled")).toBeVisible();
  await btn("Duplicate agent").click();
  await expect(page.getByLabel("Grant Checklist")).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await btn("Propose plan").click();
  await btn("Approve 3 subtasks").click();
  await expect(page.getByText(/3 subtasks added/)).toBeVisible();
  const open = page.getByRole("button", { name: /^Open [A-Z]+\d*-\d+$/ });
  const dialog = page.getByRole("dialog", {
    name: "Checklist worker",
    exact: true,
  });
  return { btn, open, dialog };
}
test("Worker checklist · desktop blocks dependent work and accepts from an approved subtask", async ({
  page,
}) => {
  const { btn, open, dialog } = await workerPage(page, "Worker demo");
  await open.nth(1).click();
  await btn("Assign worker").click();
  await expect(dialog.getByRole("status")).toContainText("prerequisites");
  await expect(btn("Preview checklist")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(btn("Assign worker")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await open.first().click();
  await btn("Assign worker").press("Enter");
  await dialog.getByLabel("Additional criterion").fill("Verify UTF-8 encoding");
  await dialog.getByLabel("Include task description").uncheck();
  await btn("Preview checklist").press("Enter");
  await expect(
    dialog.getByRole("heading", { name: "Preview checklist" }),
  ).toBeFocused();
  await expect(dialog).toContainText("Verify UTF-8 encoding");
  await dialog.getByText("Inputs and worker settings").click();
  await expect(dialog).toContainText("Description · Excluded");
  await btn("Confirm assignment").press("Enter");
  await expect(dialog).toContainText("Unverified");
  await btn("Accept checklist").press("Enter");
  await expect(dialog.getByRole("status")).toContainText("Checklist accepted");
  await expect(dialog.getByText(/Planner · Accepted/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(btn("Assign worker")).toBeFocused();
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveValue("Backlog");
  await page
    .getByRole("combobox", { name: "Parent", exact: true })
    .selectOption({ index: 0 });
  await btn("Save changes").click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await open.first().click();
  await btn("Worker activity").click();
  await dialog.getByText(/Planner · Accepted/).click();
  await dialog.getByText("Input revisions").click();
  await expect(dialog).toContainText("Project supervisor v1 → Planner v2");
  await btn("Trace approved plan").click();
  await expect(
    page.getByRole("region", { name: "Worker activity" }),
  ).toContainText("Define success for Add CSV export");
});
test("Worker checklist · mobile trace, rejection and persistent reason", async ({
  page,
}) => {
  const { btn, dialog } = await workerPage(page, "Mobile worker");
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Trace run").click();
  const start = page
    .getByRole("region", { name: "Worker activity" })
    .getByRole("button")
    .first();
  await start.click();
  await btn("Preview checklist").click();
  await btn("Confirm assignment").click();
  await expect(btn("Reject checklist")).toBeEnabled();
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await dialog
    .getByLabel("Rejection reason")
    .fill("Add a test for a blank row.");
  await expect(btn("Accept checklist")).toBeDisabled();
  await btn("Reject checklist").press("Enter");
  await expect(dialog.getByRole("status")).toContainText("Checklist rejected");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await start.click();
  await dialog.getByText(/Planner · Rejected/).click();
  await expect(dialog).toContainText("Add a test for a blank row.");
  await expect(btn("Reject checklist")).toHaveCount(0);
});

async function briefPage(page: import("@playwright/test").Page, name: string) {
  const { btn, open } = await workerPage(page, name);
  await btn("Checklist workers").click();
  await btn("Enable Ollama briefs").click();
  await expect(page.getByText("Ollama brief · Not granted")).toBeVisible();
  await btn("Edit agent").click();
  await page.getByLabel("Grant Ollama brief").check();
  await btn("Save new version").click();
  await expect(page.getByText("Ollama brief · Select a model")).toBeVisible();
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  await expect(page.getByText("Ollama brief · Enabled")).toBeVisible();
  await open.first().click();
  await btn("Assign worker").click();
  const dialog = page.getByRole("dialog", {
    name: "Worker assignment",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  return { btn, dialog };
}

test("Worker brief · mobile request previews only selected references and shows usage before a decision", async ({
  page,
}) => {
  const { btn, dialog } = await briefPage(page, "Brief delivery");
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("Which fields require quotes?");
  await expect(dialog.getByLabel("Include task description")).not.toBeChecked();
  await dialog.getByText(/Optional context/).click();
  await dialog.getByRole("checkbox", { name: /Check empty files/ }).check();
  await expect(dialog.getByText(/Hidden supervisor detail/)).toHaveCount(0);
  await btn("Preview brief").press("Enter");
  const prompt = dialog.getByLabel("Outgoing brief prompt");
  await expect(prompt).toContainText("Check empty files");
  await expect(prompt).toContainText("Which fields require quotes?");
  await expect(prompt).not.toContainText("Quote CSV fields");
  await expect(prompt).not.toContainText("Complete this work");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Send brief to Ollama").press("Enter");
  await expect(dialog.getByRole("heading", { name: "Findings" })).toBeVisible();
  await expect(dialog).toContainText("Quote fields containing commas.");
  await expect(dialog).toContainText("120 input tokens · 30 output tokens");
  await expect(dialog).toContainText("Open questions");
  await expect(dialog).toContainText("Next steps");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Accept brief").press("Enter");
  await expect(dialog.getByText(/Planner · Brief · Accepted/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveValue("Backlog");
});

test("Worker brief · checklist context is explicit and switching deliverables clears it", async ({
  page,
}) => {
  const { btn, dialog } = await briefPage(page, "Context for workers");
  await dialog.getByText(/Optional context/).click();
  await dialog.getByRole("checkbox", { name: /Quote CSV fields/ }).check();
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await expect(dialog.getByText(/Optional context · 0 selected/)).toBeVisible();
  await dialog.getByLabel("Deliverable").selectOption("checklist");
  const note = dialog.getByRole("checkbox", { name: /Check empty files/ });
  await note.check();
  await btn("Preview checklist").click();
  await expect(dialog).toContainText("Check empty files");
  await expect(dialog).not.toContainText("Quote CSV fields");
  await btn("Confirm assignment").click();
  await expect(dialog).toContainText("Selected notes");
  await btn("Reject checklist").click();
  await expect(dialog.getByText(/Planner · Rejected/)).toBeVisible();
  await expect(
    dialog.getByRole("region", { name: "Brief attempts" }),
  ).toHaveCount(0);
});

test("Worker brief · disabling briefs while assigning restores the offline checklist", async ({
  page,
}) => {
  const { btn, dialog } = await briefPage(page, "Worker policy changes");
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("Private question");
  await dialog.getByText(/Optional context/).click();
  await dialog.getByRole("checkbox", { name: /Check empty files/ }).check();
  await page.route(/\/agents\/work\?taskId=/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, briefs: false } });
  });
  await btn("Refresh worker activity").click();
  const offline = page.getByRole("dialog", {
    name: "Checklist worker",
    exact: true,
  });
  await expect(offline.getByLabel("Additional criterion")).toHaveValue("");
  await expect(
    offline.getByText(/Optional context · 0 selected/),
  ).toBeVisible();
  await btn("Preview checklist").click();
  await expect(offline).not.toContainText("Private question");
  await expect(btn("Confirm assignment")).toBeVisible();
});

test("Worker brief · slow activity reads show cancellation from another tab before Ollama finishes", async ({
  page,
}) => {
  const { btn, dialog } = await briefPage(page, "Slow worker");
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("What is a CSV?");
  await btn("Preview brief").click();
  await expect(btn("Send brief to Ollama")).toBeVisible();
  let release!: () => void;
  const drain = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requestId = "",
    reads = 0;
  await page.route(/\/agents\/work$/, async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "confirmBrief") return route.continue();
    requestId = body.requestId;
    await drain;
    await route.fulfill({ json: { id: 1, status: "Cancelled" } });
  });
  await page.route(/\/agents\/work\?taskId=/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const running = ++reads === 1;
    // The first read outlasts the usual one-second polling interval.
    if (running) await new Promise((resolve) => setTimeout(resolve, 1250));
    const attempt = {
      id: 1,
      requestId,
      agent: "Planner",
      model: "fixture:local",
      created: Date.now(),
      attempt: 1,
      status: running ? "Running" : "Cancelled",
      canCancel: running,
      notes: [],
    };
    await route.fulfill({ response, json: { ...data, attempts: [attempt] } });
  });
  const closed = page.waitForResponse(
    (r) =>
      r.url().endsWith("/agents/work") &&
      r.request().postDataJSON()?.op === "confirmBrief",
  );
  try {
    await btn("Send brief to Ollama").click();
    await expect(btn("Cancel brief")).toBeVisible();
    await expect(dialog.getByText(/Brief cancelled\./)).toBeVisible();
    await expect(dialog.getByLabel("Deliverable")).toBeVisible();
    await btn("Preview brief").click();
    await expect(btn("Send brief to Ollama")).toBeVisible();
  } finally {
    release();
  }
  await closed;
  await expect(btn("Send brief to Ollama")).toBeVisible();
});

async function handoffPage(
  page: import("@playwright/test").Page,
  name: string,
) {
  const { btn, open, dialog } = await workerPage(page, name);
  await btn("New agent").click();
  await page
    .getByRole("combobox", { name: "Template", exact: true })
    .selectOption({ label: "Developer" });
  await page.getByLabel("Grant Checklist").check();
  await btn("Create agent").click();
  await expect(
    page.getByRole("heading", { name: "Developer", exact: true }),
  ).toBeVisible();
  await open.first().click();
  await btn("Assign worker").click();
  await dialog
    .getByRole("combobox", { name: "Checklist worker", exact: true })
    .selectOption({ label: "Planner" });
  await dialog.getByLabel("Include task description").uncheck();
  await dialog
    .getByLabel("Additional criterion")
    .fill("Check commas. Private extra detail.");
  await btn("Preview checklist").click();
  await btn("Confirm assignment").click();
  await btn("Accept checklist").click();
  await dialog.getByLabel("Hand off accepted work").selectOption({ index: 1 });
  await expect(
    dialog
      .getByRole("combobox", { name: "Checklist worker", exact: true })
      .locator("option:checked"),
  ).toHaveText("Developer");
  await expect(btn("Preview checklist")).toBeDisabled();
  return { btn, dialog };
}

test("Worker handoff · keyboard selection, preview and trace follow a single excerpt", async ({
  page,
}) => {
  const { btn, dialog } = await handoffPage(page, "Evidence handoff");
  const source = dialog.getByLabel("Source text");
  await source.focus();
  await source.press("Control+Home");
  const start = (await source.inputValue()).indexOf("Check commas.");
  expect(start).toBeGreaterThan(0);
  for (let i = 0; i < start; i++) await source.press("ArrowRight");
  for (const _ of "Check commas.") await source.press("Shift+ArrowRight");
  await expect(dialog.getByText("13 characters selected")).toBeVisible();
  await btn("Preview checklist").press("Enter");
  await expect(dialog).toContainText("Check commas.");
  await expect(dialog).not.toContainText("Private extra detail");
  await btn("Confirm assignment").press("Enter");
  await expect(dialog).toContainText("Planner → Developer");
  await btn("Accept checklist").press("Enter");
  await expect(dialog.getByText(/Developer · Accepted/)).toBeVisible();
  await expect(dialog.getByLabel("Hand off accepted work")).toHaveCount(0);
  await btn("Trace approved plan").click();
  const finder = page.getByLabel("Find graph node");
  const details = page.getByRole("region", { name: "Node details" });
  const target = finder
    .locator("option")
    .filter({ hasText: /Developer · Checklist #/ });
  await expect(target).toHaveCount(1);
  await finder.selectOption((await target.getAttribute("value")) as string);
  await details.getByRole("button", { name: "Hand off to Developer" }).click();
  await expect(details).toContainText("Check commas.");
  await expect(details).not.toContainText("Private extra detail");
  await details.getByRole("button", { name: /Planner · Checklist #/ }).click();
  await expect(details).toContainText("Accepted by");
  await details.getByRole("button", { name: "Hand off to Developer" }).click();
  await details
    .getByRole("button", { name: /Developer · Checklist #/ })
    .click();
  await btn("View worker activity").click();
  await expect(dialog.getByText(/Developer · Accepted/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(btn("View worker activity")).toBeFocused();
});

test.describe(() => {
  test.use({ hasTouch: true });
  test("Worker handoff · mobile selection and links between the decision and recipient", async ({
    page,
  }) => {
    const { btn, dialog } = await handoffPage(page, "Mobile evidence");
    await page.setViewportSize({ width: 390, height: 844 });
    await btn("Select all text").tap();
    await expect(dialog.locator("blockquote")).toContainText(
      "Private extra detail",
    );
    await btn("Select with two taps").tap();
    const source = dialog.getByLabel("Source text");
    await source.tap({ position: { x: 12, y: 17 } });
    await expect(dialog.getByRole("status")).toContainText("Start marked");
    await source.tap({ position: { x: 262, y: 17 } });
    await expect(dialog.locator("blockquote")).toHaveText(
      "Define success for Add CSV export",
    );
    await expect(dialog.locator("blockquote")).not.toContainText(
      "Private extra detail",
    );
    await btn("Preview checklist").click();
    await expect(dialog).toContainText("Handoff from Planner");
    expect(
      await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
    ).toBeTruthy();
    await btn("Confirm assignment").click();
    await dialog.getByRole("button", { name: /^Source #/ }).click();
    await expect(dialog.getByText(/Accepted by/)).toBeVisible();
    await dialog
      .getByRole("button", { name: /^Result #/ })
      .last()
      .click();
    await expect(btn("Accept checklist")).toBeVisible();
    await btn("Reject checklist").click();
    await expect(dialog.getByText(/Developer · Rejected/)).toBeVisible();
    await expect(dialog.getByLabel("Hand off accepted work")).toHaveCount(0);
    await btn("Trace approved plan").tap();
    const finder = page.getByLabel("Find graph node");
    const entry = finder
      .locator("option")
      .filter({ hasText: /Hand off to Developer/ });
    await expect(entry).toHaveCount(1);
    await finder.selectOption((await entry.getAttribute("value"))!);
    const details = page.getByRole("region", { name: "Node details" });
    await expect(details).toContainText("Define success for Add CSV export");
    await expect(details).not.toContainText("Private extra detail");
    await details
      .getByRole("button", { name: /Developer · Checklist #/ })
      .tap();
    await expect(details).toContainText("Rejected by");
    expect(
      await details.evaluate((d) => d.scrollWidth <= d.clientWidth),
    ).toBeTruthy();
  });
});

async function draftPage(
  page: import("@playwright/test").Page,
  name: string,
  mobile = false,
  fixtures = false,
  review = false,
  loop = false,
) {
  const { btn, open } = await workerPage(page, name);
  if (loop) {
    await btn("Checklist workers").click();
    await btn("Enable Ollama briefs").click();
    await expect(page.getByText("Ollama brief · Not granted")).toBeVisible();
    await btn("Edit agent").click();
    await page.getByLabel("Grant Ollama brief").check();
    await btn("Save new version").click();
    await expect(page.getByText("Ollama brief · Select a model")).toBeVisible();
  }
  await btn("Checklist workers").click();
  await btn("Enable code drafts").click();
  await expect(page.getByText("Code draft · Not granted")).toBeVisible();
  if (fixtures) {
    await btn("Checklist workers").click();
    await btn("Enable fixture tests").click();
    await expect(btn("New agent")).toBeEnabled();
  }
  await btn("New agent").click();
  await page
    .getByRole("combobox", { name: "Template", exact: true })
    .selectOption({ label: "Developer" });
  await page.getByLabel("Grant Code draft").check();
  await btn("Create agent").click();
  await expect(page.getByText("Code draft · Select a model")).toBeVisible();
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  await expect(page.getByText("Code draft · Enabled")).toBeVisible();
  if (review) {
    await btn("New agent").click();
    await page
      .getByRole("combobox", { name: "Template", exact: true })
      .selectOption({ label: "Reviewer" });
    await page.getByLabel("Grant Draft review").check();
    await btn("Create agent").click();
    await expect(page.getByText("Draft review · Enabled")).toBeVisible();
  }
  await open.first().click();
  await btn("Assign worker").click();
  const dialog = page.getByRole("dialog", {
    name: "Worker assignment",
    exact: true,
  });
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  if (loop) return { btn, dialog };
  await dialog.getByLabel("Deliverable").selectOption("draft");
  await dialog.getByText("Starter file", { exact: true }).click();
  await expect(dialog.getByLabel("CSV starter")).toContainText("serializeCsv");
  await dialog.getByLabel("Draft request").fill("Retain the header.");
  await expect(dialog.getByLabel("Include task description")).not.toBeChecked();
  await btn("Preview code draft").press("Enter");
  const prompt = dialog.getByLabel("Outgoing code draft prompt");
  await expect(prompt).toContainText("csv-v1");
  await expect(prompt).toContainText("serializeCsv");
  await expect(prompt).toContainText("Retain the header.");
  await expect(prompt).not.toContainText("Quote CSV fields");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Send code draft to Ollama").press("Enter");
  const result = dialog.getByRole("region", { name: "Code draft" });
  await expect(result).toContainText("csv.js · csv-v1");
  await expect(result).toContainText("Untested");
  await expect(result.getByLabel("Line changes")).toContainText(
    '+   const example = "<strong>CSV</strong>";',
  );
  await btn("Starter").press("Enter");
  await expect(result.locator("pre")).not.toContainText("escape");
  await btn("Proposed file").press("Enter");
  await expect(result.locator("pre")).toContainText("<strong>CSV</strong>");
  await expect(result.locator("pre strong")).toHaveCount(0);
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  return { btn, dialog };
}
test("Worker draft · inspect changes and reopen an accepted, untested file without updating the task", async ({
  page,
}) => {
  const { btn, dialog } = await draftPage(page, "Review a file");
  await btn("Accept code draft").press("Enter");
  await expect(
    dialog.getByText(/Developer · Code draft · Untested · Accepted/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveValue("Backlog");
  await btn("Assign worker").click();
  await dialog
    .getByText(/Developer · Code draft · Untested · Accepted/)
    .click();
  await expect(dialog.getByLabel("Line changes")).toContainText("escape");
  await expect(btn("Accept code draft")).toHaveCount(0);
});

test("Worker draft · mobile file views fit and rejection records a reason", async ({
  page,
}) => {
  const { btn, dialog } = await draftPage(page, "Mobile draft", true);
  await btn("Changes").press("Enter");
  await dialog
    .getByLabel("Rejection reason (optional)")
    .fill("Also escape commas.");
  await btn("Reject code draft").click();
  await dialog
    .getByText(/Developer · Code draft · Untested · Rejected/)
    .click();
  await expect(dialog).toContainText("Also escape commas.");
});

test("Worker fixture · explicit mobile preview and named results stay separate from the draft decision", async ({
  page,
}) => {
  const { btn, dialog } = await draftPage(page, "Test CSV", true, true);
  await btn("Run fixture tests").press("Enter");
  await expect(dialog.getByLabel("Exact file to test")).toContainText(
    "serializeCsv",
  );
  await expect(dialog).toContainText("csv-checks-v1");
  await expect(dialog).toContainText("Browser simulation");
  await expect(
    dialog.getByRole("region", { name: "Fixture reports" }),
  ).toHaveCount(0);
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Back to draft").click();
  await btn("Run fixture tests").click();
  await btn("Confirm fixture test").press("Enter");
  const reports = dialog.getByRole("region", { name: "Fixture reports" });
  await expect(reports).toContainText("Test #");
  await expect(reports).toContainText("Empty exportPass");
  await expect(reports).toContainText("CommasFail");
  await expect(reports).toContainText("Line breaksFail");
  await expect(reports).toContainText("Doubled quotesFail");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Reject code draft").click();
  await expect(
    dialog.getByText(/Developer · Code draft · Tests failed · Rejected/),
  ).toBeVisible();
});

test("Worker correction · mobile review, prompt confirmation, history and explicit retest", async ({
  page,
}) => {
  const { btn, dialog } = await draftPage(page, "Correct CSV", true, true);
  await expect(btn("Preview correction")).toHaveCount(0);
  await btn("Run fixture tests").click();
  await btn("Confirm fixture test").click();
  await expect(btn("Preview correction")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await btn("Assign worker").click();
  await dialog
    .getByLabel("Correction guidance (optional)")
    .fill("Preserve line breaks.");
  await btn("Preview correction").press("Enter");
  const prompt = dialog.getByLabel("Outgoing correction prompt");
  await expect(prompt).toContainText("previousBody");
  await expect(prompt).toContainText("Doubled quotes");
  await expect(prompt).toContainText("Preserve line breaks.");
  await expect(dialog.locator("pre strong")).toHaveCount(0);
  await btn("Back").click();
  await expect(btn("Preview correction")).toBeEnabled();
  await expect(dialog.getByLabel("Correction guidance (optional)")).toHaveValue(
    "Preserve line breaks.",
  );
  await btn("Preview correction").click();
  await btn("Send correction to Ollama").press("Enter");
  const current = dialog.getByRole("region", { name: "Code draft" }).first();
  await expect(current).toContainText("Correction 1 of 3");
  await expect(current).toContainText("Untested");
  await expect(current.getByLabel("Line changes")).toContainText(
    "−   const example",
  );
  await expect(
    dialog.getByText(/Developer · Code draft · Tests failed · Historical/),
  ).toBeVisible();
  await expect(btn("Preview correction")).toHaveCount(0);
  await current.getByRole("button", { name: /View draft #/ }).click();
  await expect(dialog.getByText("Commas", { exact: true })).toBeVisible();
  await btn("Run fixture tests").click();
  await expect(dialog.getByLabel("Exact file to test")).toContainText(
    "String.fromCharCode",
  );
  await expect(dialog.getByLabel("Exact file to test")).not.toContainText(
    "<strong>",
  );
  await btn("Confirm fixture test").click();
  await expect(current).toContainText("Tests failed");
  await expect(
    dialog.getByRole("region", { name: "Correct draft" }),
  ).toContainText("Attempt 2 of 3");
  const comparison = dialog.getByRole("group", { name: "Correction progress" });
  await expect(comparison).toContainText(
    "Still failing · Commas, Line breaks, Doubled quotes",
  );
  await expect(comparison).not.toContainText("New failures");
  await expect(
    dialog.getByRole("region", { name: "Fixture testing" }),
  ).toContainText("Trace a quote inside a header");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Reject code draft").click();
  await expect(
    dialog.getByText(/Developer · Code draft · Tests failed · Rejected/),
  ).toBeVisible();
  await expect(dialog.getByLabel("Deliverable")).toHaveValue("draft");
  await expect(dialog.getByLabel("Include task description")).not.toBeChecked();
});

test("Draft review · inspect a failed mobile draft and explicitly include only the recommendation", async ({
  page,
}) => {
  const { btn, dialog } = await draftPage(
    page,
    "Independent review",
    true,
    true,
    true,
  );
  await expect(
    dialog.getByRole("combobox", { name: "Draft reviewer", exact: true }),
  ).toContainText("Reviewer");
  await btn("Run fixture tests").click();
  await btn("Confirm fixture test").click();
  await expect(btn("Preview correction")).toBeVisible();
  await dialog.getByLabel("Review question (optional)").fill("Check quoting");
  await btn("Preview draft review").press("Enter");
  const prompt = dialog.getByLabel("Outgoing draft review prompt");
  await expect(prompt).toContainText("Check quoting");
  await expect(prompt).toContainText("Doubled quotes");
  await expect(prompt).toContainText("serializeCsv");
  await expect(dialog.locator("pre strong")).toHaveCount(0);
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Back").click();
  await expect(dialog.getByLabel("Review question (optional)")).toHaveValue(
    "Check quoting",
  );
  await btn("Preview draft review").click();
  await btn("Send draft review to Ollama").press("Enter");
  const result = dialog.getByRole("region", { name: "Draft reviews" });
  await expect(result).toContainText("The escape helper");
  await expect(result).toContainText("How to verify");
  await expect(btn("Accept code draft")).toBeEnabled();
  const select = dialog.getByRole("combobox", {
    name: "Reviewer suggestion",
    exact: true,
  });
  await expect(select).toHaveValue("");
  await select.selectOption({ index: 1 });
  await btn("Preview correction").click();
  const next = dialog.getByLabel("Outgoing correction prompt");
  await expect(next).toContainText("Wrap fields containing a comma");
  await expect(next).not.toContainText("The escape helper");
  await btn("Back").click();
  await expect(select).not.toHaveValue("");
  await btn("Preview correction").click();
  await btn("Send correction to Ollama").click();
  await expect(dialog.getByText(/Correction 1 of 3 .*Review #/)).toBeVisible();
  await expect(
    dialog.getByRole("region", { name: "Fixture testing" }),
  ).toContainText("Untested");
  await dialog.getByRole("button", { name: /View draft #/ }).click();
  await expect(result).toBeVisible();
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
});
test("Feedback loop · mobile guide prepares exact prompts and waits for every human confirmation", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn, dialog } = await draftPage(
    page,
    "Feedback team",
    true,
    true,
    true,
    true,
  );
  await dialog.getByText("Guided feedback loop", { exact: true }).click();
  await dialog.getByLabel("Additional criterion").fill("Keep my checklist");
  await btn("Start feedback loop").click();
  const guide = dialog.getByRole("region", { name: "Feedback loop" });
  await expect(guide).toContainText("Research");
  await expect(dialog.getByLabel("Additional criterion")).toHaveValue(
    "Keep my checklist",
  );
  await btn("Prepare research").click();
  const request = dialog.getByLabel("Brief request");
  await expect(request).toHaveValue(/CSV serialization/);
  await request.fill("Keep my edited brief");
  await btn("Pause guide").click();
  await expect(guide).toContainText("Paused");
  await expect(request).toHaveValue("Keep my edited brief");
  await btn("Resume guide").click();
  await expect(guide).toContainText("Research");
  await expect(request).toHaveValue("Keep my edited brief");
  await btn("Preview brief").click();
  await expect(dialog.getByLabel("Outgoing brief prompt")).not.toContainText(
    "Quote CSV fields",
  );
  await btn("Send brief to Ollama").click();
  await expect(guide).toContainText("Check brief");
  await btn("Accept brief").click();
  await btn("Prepare handoff").click();
  await expect(btn("Preview code draft")).toBeDisabled();
  await btn("Select all text").click();
  await btn("Preview code draft").click();
  await expect(dialog.getByLabel("Outgoing code draft prompt")).toContainText(
    "Quote fields containing commas.",
  );
  await btn("Send code draft to Ollama").click();
  await btn("Go to fixture testing").click();
  await expect(
    dialog.getByRole("region", { name: "Fixture testing" }),
  ).toBeFocused();
  await btn("Run fixture tests").click();
  await btn("Confirm fixture test").click();
  await btn("Preview reviewer request").click();
  await expect(dialog.getByLabel("Outgoing draft review prompt")).toContainText(
    "named case results",
  );
  await btn("Send draft review to Ollama").click();
  await expect(guide).toContainText("correction 1 of 3");
  await btn("Preview with suggestion").click();
  await expect(dialog.getByLabel("Outgoing correction prompt")).toContainText(
    "Wrap fields containing a comma",
  );
  await btn("Send correction to Ollama").click();
  await expect(guide).toContainText("fresh offline test");
  await expect(
    dialog.getByRole("region", { name: "Fixture testing" }),
  ).toContainText("Untested");
  expect(
    await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await dialog.getByLabel("Rejection reason").fill("Check empty rows first");
  await btn("End guide").click();
  await expect(guide).toHaveCount(0);
  await expect(dialog.getByLabel("Rejection reason")).toHaveValue(
    "Check empty rows first",
  );
  await dialog.getByLabel("Rejection reason").fill("");
  await expect(btn("Run fixture tests")).toBeEnabled();
  await expect(btn("Accept code draft")).toBeEnabled();
});

test("Worker queue · mobile request waits for a fresh project preview and records a decision separately", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn, dialog } = await briefPage(page, "Queued research");
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("Original text is private");
  await btn("Preview brief").click();
  await btn("Queue this step").click();
  const taskQueue = dialog.getByRole("region", { name: "Worker jobs" });
  await expect(taskQueue).toContainText("Queued");
  await expect(taskQueue).not.toContainText("Original text is private");
  await expect(btn("Accept brief")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await btn("Queue").click();
  const queue = page.getByRole("dialog", { name: "Project queue" });
  await queue.getByRole("button", { name: /Prepare job #/ }).click();
  await expect(btn("Preview queued step")).toBeDisabled();
  await queue
    .getByLabel("Request for this run")
    .fill("Which fields need quotes?");
  await btn("Preview queued step").press("Enter");
  await expect(queue).toContainText("Ready for review");
  await expect(queue.getByLabel("Queued prompt")).toContainText(
    "Which fields need quotes?",
  );
  await expect(queue.getByLabel("Queued prompt")).not.toContainText(
    "Original text is private",
  );
  expect(
    await queue.evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy();
  await btn("Confirm queued request").click();
  await expect(queue).toContainText("Completed");
  await queue.getByText("Job history").click();
  await expect(queue).toContainText("Running");
  await queue.getByRole("button", { name: "Worker activity" }).click();
  await expect(btn("Accept brief")).toBeEnabled();
});
test("Worker queue · queue and confirm an offline test without accepting the draft", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn, dialog } = await draftPage(page, "Queued tests", true, true);
  await btn("Run fixture tests").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  await expect(queue).toContainText("Queued");
  await expect(
    dialog.getByRole("region", { name: "Fixture testing" }),
  ).toContainText("Untested");
  await queue.getByRole("button", { name: /Prepare job #/ }).click();
  await btn("Preview queued step").click();
  await expect(queue.getByLabel("Queued file")).toContainText("serializeCsv");
  await btn("Confirm queued test").click();
  await expect(
    queue
      .getByRole("status")
      .filter({ hasText: /Job #\d+ · VM test result · Failed/ }),
  ).toBeVisible();
  await expect(queue.getByRole("article")).toContainText("Completed");
  await expect(queue.getByRole("article")).toContainText("Failed");
  await expect(btn("Accept code draft")).toBeEnabled();
});

test("Worker queue · cancellation remains accessible while confirmation is in flight", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn, dialog } = await briefPage(page, "Queue controls");
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("Research headers");
  await btn("Preview brief").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  // Simulate a reminder becoming due without depending on the host clock.
  await page.route(/\/agents\/work\/jobs\?.*due=1/, async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.delete("due");
    const response = await route.fetch({ url: url.href });
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, due: 1 } });
  });
  await queue.getByRole("button", { name: /Due reminders/ }).click();
  await expect(
    queue.getByRole("button", { name: "Show all jobs" }),
  ).toBeVisible();
  await queue.getByRole("button", { name: /Prepare job #/ }).click();
  await queue.getByLabel("Request for this run").fill("Check headers");
  await btn("Preview queued step").click();
  await expect(btn("Confirm queued request")).toBeVisible();
  let finish!: () => void;
  const pending = new Promise<void>((r) => (finish = r));
  let started = false,
    cancelled = false;
  await page.route(/\/agents\/work\/jobs(\?.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      const response = await route.fetch();
      const data = await response.json();
      if (started) {
        data.busy = !cancelled;
        Object.assign(data.jobs[0], {
          state: cancelled ? "Cancelled" : "Running",
          revision: 2,
          canPreview: false,
          canCancel: !cancelled,
        });
      }
      return route.fulfill({ response, json: data });
    }
    const body = req.postDataJSON();
    if (body.op === "confirm") {
      started = true;
      await pending;
      return route.fulfill({ json: { id: 1, status: "Cancelled" } });
    }
    if (body.op === "cancel" && body.revision === 2) {
      cancelled = true;
      return route.fulfill({ json: { id: 1, status: "Stopping" } });
    }
    return route.continue();
  });
  try {
    await btn("Confirm queued request").click();
    await expect(queue).toContainText("Running");
    await expect(
      queue.getByRole("button", { name: /Due reminders/ }),
    ).toBeVisible();
    await queue.getByRole("button", { name: /Cancel job #/ }).click();
    await expect(queue).toContainText("Cancelled");
    expect(cancelled).toBe(true);
  } finally {
    finish();
  }
});

test("Worker scheduling · mobile reminders, pause and manual linked retries", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn, dialog } = await briefPage(page, "Schedule a brief");
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await dialog.getByLabel("Brief request").fill("Research headers");
  await btn("Preview brief").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  const button = (name: string | RegExp) =>
    queue.getByRole("button", { name, exact: true });
  await button("Schedule").click();
  await queue.getByLabel("Local date and time").fill("2090-07-12T13:30");
  await queue.getByLabel("Time zone").fill("America/New_York");
  await queue.getByLabel("Repeat").selectOption("weekly");
  await button("Save reminder").click();
  await expect(queue).toContainText(
    "Weekly · 2090-07-12 13:30 · America/New_York",
  );
  await expect(button(/Prepare job #/)).toHaveCount(0);
  await button("Pause job").click();
  await expect(queue).toContainText("Paused");
  await button("Resume job").click();
  await expect(button("Pause job")).toBeVisible();
  await button("Clear reminder").click();
  await expect(button(/Prepare job #/)).toBeVisible();
  await button(/Cancel job #/).click();
  await button("Queue retry").click();
  await expect(queue).toContainText("Retry of job #");
  await expect(queue).toContainText("Linked retry #");
  await expect(queue).not.toContainText("Research headers");
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await button(/Prepare job #/).click();
  await expect(btn("Preview queued step")).toBeDisabled();
});

test("Worker parallel · project owner opts in and rolls back from the mobile queue", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { btn } = await briefPage(page, "Parallel settings");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await btn("Queue").click();
  const queue = page.getByRole("dialog", { name: "Project queue" });
  await queue.getByText("Parallel execution · Off", { exact: true }).click();
  await expect(queue).toContainText(
    "Existing queued previews require renewal.",
  );
  await queue
    .getByRole("button", { name: "Enable parallel execution" })
    .click();
  await expect(queue).toContainText(
    "Parallel execution · Model available · VM available",
  );
  await queue.getByText("Parallel execution · On", { exact: true }).click();
  await queue
    .getByRole("button", { name: "Disable parallel execution" })
    .click();
  await expect(queue).toContainText("Worker slot available");
  expect(
    await queue.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
});

test("Worker overlay · mobile queue filters, live plan status and round trip to evidence", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { btn, dialog } = await briefPage(page, "Live plan");
  await page.setViewportSize({ width: 360, height: 800 });
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await btn("Preview brief").click();
  await btn("Queue this step").click();
  await expect(
    dialog.getByRole("region", { name: "Worker jobs" }),
  ).toContainText("Queued");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await btn("Queue").click();
  const queue = page.getByRole("dialog", { name: "Project queue" });
  const filters = queue.getByRole("group", { name: "Filter jobs" });
  await filters.getByRole("button", { name: "Running" }).click();
  await expect(queue).toContainText("No matching jobs");
  await filters.getByRole("button", { name: "Queued" }).click();
  const job = queue.getByRole("article");
  await expect(job).toContainText("Queued");
  expect(
    await queue.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  const response = page.waitForResponse(
    (r) =>
      r.url().includes("/agents/work/trace?") && r.url().includes("view=live"),
  );
  await job.getByRole("button", { name: /Plan #/ }).click();
  const trace = await response;
  const current = (await trace.json()).jobs[0];
  const endpoint = trace.url().split("/trace?")[0] + "/jobs";
  const details = page.getByRole("region", { name: "Step execution" });
  await expect(details).toContainText("#" + current.id + " · Queued");
  const step = page.locator(".mapNode.step[aria-pressed=true]");
  await expect(step).toContainText("Queued");
  const ws = trace.request().headers()["x-workspace"];
  const pause = await page.request.post(endpoint, {
    headers: ws ? { "x-workspace": ws } : {},
    data: { op: "pause", id: current.id, revision: 1 },
  });
  expect(pause.ok()).toBeTruthy();
  await expect(step).toContainText("Paused", { timeout: 12000 });
  await expect(details).toContainText("This job is paused");
  await details.getByRole("button", { name: "View task queue" }).click();
  const task = page.getByRole("dialog", { name: "Task queue" });
  await task.getByRole("button", { name: /Resume job/ }).click();
  await task.getByRole("button", { name: /Prepare job/ }).click();
  await btn("Preview queued step").click();
  await btn("Confirm queued request").click();
  await expect(task.getByRole("article")).toContainText("Completed");
  await page.keyboard.press("Escape");
  await expect(details).toContainText("Completed");
  await expect(details).toContainText("Attempt #");
  expect(
    await details.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await details.getByRole("button", { name: "View worker activity" }).click();
  await expect(btn("Accept brief")).toBeEnabled();
});

test("Activity dashboard · queue to exact attempt, plan timeline and mobile focus", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { btn, dialog } = await briefPage(page, "Activity history");
  await dialog.getByLabel("Deliverable").selectOption("brief");
  await btn("Preview brief").click();
  await btn("Queue this step").click();
  await expect(
    dialog.getByRole("region", { name: "Worker jobs" }),
  ).toContainText("Queued");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await btn("Queue").click();
  const queue = page.getByRole("dialog", { name: "Project queue" });
  await queue.getByRole("button", { name: /Prepare job/ }).click();
  await btn("Preview queued step").click();
  await btn("Confirm queued request").click();
  await expect(queue.getByRole("article")).toContainText("Completed");
  await queue.getByText("Job history").click();
  await queue.getByRole("button", { name: /Inspect job #/ }).click();
  const job = page.getByRole("dialog", { name: /^Job #/ });
  await expect(job.getByRole("region", { name: "Job events" })).toContainText(
    "Running",
  );
  await btn("Open plan step").click();
  const step = page.getByRole("region", { name: "Step execution" });
  await step.getByRole("button", { name: "Step timeline" }).click();
  const view = page.getByRole("dialog", { name: "Activity", exact: true });
  await expect(view).toContainText(/Plan #\d+ · Task #\d+/);
  await expect(view).toContainText("1 of 1");
  const chart = view.getByRole("region", { name: "Plan timeline" });
  const bar = chart.getByRole("button").first();
  // Simulate completion after opening an inspector that still knows only
  // the running attempt. Evidence must resolve its newly published result.
  await page.route(
    "**/work/activity/jobs/*",
    async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.job.evidence.resultId = null;
      await route.fulfill({ response, json: data });
    },
    { times: 1 },
  );
  await bar.press("Enter");
  const attempt = job.getByRole("button", { name: /View attempt #/ });
  await attempt.click();
  await expect(page.getByRole("dialog", { name: /^Attempt #/ })).toContainText(
    "Brief attempts",
  );
  await page.keyboard.press("Escape");
  await expect(attempt).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bar).toBeFocused();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(chart).toBeHidden();
  const row = view
    .getByRole("region", { name: "Job list" })
    .getByRole("button")
    .first();
  await row.click();
  await expect(job).toContainText("Requested by");
  expect(
    await job
      .locator(".activityPanel")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await view.getByText("Filters", { exact: true }).click();
  expect(
    await view
      .locator(".activityPanel")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await row.click();
  await job.getByRole("button", { name: "View task queue" }).click();
  await expect(page.getByRole("dialog", { name: "Task queue" })).toContainText(
    "Completed",
  );
});

test("Activity dashboard · exact VM evidence and unavailable report", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { btn, dialog } = await draftPage(page, "Report history", true, true);
  await btn("Run fixture tests").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  await queue.getByRole("button", { name: /Prepare job/ }).click();
  await btn("Preview queued step").click();
  await btn("Confirm queued test").click();
  await expect(queue.getByRole("article")).toContainText("Completed");
  await queue.getByText("Job history").click();
  await queue.getByRole("button", { name: /Inspect job #/ }).click();
  const button = page.getByRole("button", { name: /View report #/ });
  await button.click();
  const report = page.getByRole("dialog", { name: /^Report #/ });
  await expect(
    report.getByRole("region", { name: "Fixture reports" }),
  ).toContainText("Failed");
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await page.route("**/agents/work/evidence/*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const item of data.history)
      for (const test of item.tests ?? []) test.id += 1000;
    await route.fulfill({ response, json: data });
  });
  await button.click();
  await expect(report).toContainText("Evidence unavailable");
  await expect(
    report.getByRole("region", { name: "Fixture reports" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await btn("Open plan step").click();
  await expect(
    page.getByRole("region", { name: "Step execution" }),
  ).toContainText("Completed");
});

test("Activity dashboard · active lanes, stable older pages and a filter change during polling", async ({
  page,
}) => {
  test.setTimeout(75000);
  const { btn } = await recallPage(page, "Activity filters");
  await btn("Activity").click();
  const view = page.getByRole("dialog", { name: "Activity", exact: true });
  await expect(view).toContainText("No queued activity");
  await expect(btn("Open queue")).toBeVisible();
  const empty = page.waitForResponse((r) =>
    r.url().includes("/work/activity?"),
  );
  await btn("Refresh").click();
  const data = await (await empty).json();
  const now = data.now;
  const row = (id: number, resource = "model", state = "Completed") => ({
    id,
    taskId: id,
    runId: 7,
    step: 0,
    agent: resource === "vm" ? "CSV" : "Researcher",
    resource,
    state,
    kind: resource === "vm" ? "Fixture test" : "Research brief",
    created: now - 5000 - id * 20,
    started: now - 4000,
    ended: now - 3000 + id,
    endToEndMs: 2000 + id * 21,
    valid: true,
  });
  const items = [
    { ...row(32, "model", "Running"), active: true, ended: null },
    { ...row(33, "vm", "Running"), active: true, ended: null },
    {
      ...row(34, "model", "Queued"),
      active: true,
      status: "Blocked",
      reason: "Waiting for prerequisites",
      started: null,
      ended: null,
    },
  ];
  const active = {
    ...data.active,
    items,
    counts: { Running: 2, Queued: 1, Stopping: 0 },
  };
  const metrics = {
    ...data.metrics,
    count: 31,
    completion: { numerator: 31, denominator: 31, ratio: 1 },
  };
  let reads = 0,
    filtered = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/work/activity**", async (route) => {
    const url = new URL(route.request().url());
    const params = url.searchParams;
    if (params.has("state")) {
      filtered++;
      if (filtered === 1) return route.fulfill({ json: data });
      return route.fulfill({
        status: 403,
        json: { message: "Access revoked" },
      });
    }
    const plan = url.pathname.endsWith("/runs/7");
    const older = params.has("cursor");
    const jobs = older
      ? [row(1)]
      : Array.from({ length: 30 }, (_, i) => row(31 - i));
    if (plan && ++reads === 2) await pending;
    await route.fulfill({
      json: {
        ...data,
        metrics,
        active,
        nextCursor: older ? null : "page-two",
        ...(plan
          ? {
              jobs: undefined,
              lanes: { model: jobs, vm: [], unclassified: [] },
              overlapMs: 1200,
            }
          : { jobs }),
      },
    });
  });
  const windowChoice = view.getByLabel("Activity window");
  await windowChoice.focus();
  await windowChoice.press("ArrowDown");
  await expect(windowChoice).toBeFocused();
  await expect(windowChoice).toHaveValue("7");
  await expect(view).toContainText("31 of 31");
  await expect(view).toContainText("Waiting for prerequisites");
  await btn("Older jobs").click();
  await expect(view).toContainText("updates paused");
  await expect(view).toContainText("#1 · Research brief");
  await expect(view).toContainText("31 of 31");
  await view.getByRole("button", { name: /Latest jobs/ }).click();
  await view.getByRole("button", { name: "Timeline #7" }).first().click();
  const chart = view.getByRole("region", { name: "Plan timeline" });
  await expect(chart).toContainText("#31 · Completed");
  await expect(
    view.getByRole("region", { name: "Job list" }).getByRole("button").nth(3),
  ).toContainText("#31 · Research brief");
  await expect(chart).toContainText("#32 · Running");
  await expect(chart).toContainText("#33 · Running");
  await expect(chart).toContainText("#34 · Blocked");
  await expect(view).toContainText("Completed overlap · 1.2 s");
  await view.getByText("Filters", { exact: true }).click();
  await view.getByLabel("Final state").selectOption("Failed");
  await expect.poll(() => reads, { timeout: 10000 }).toBe(2);
  await btn("Apply filters").click();
  await expect(view).toContainText("No queued activity");
  release();
  await expect(view).not.toContainText("Researcher");
  await btn("Refresh").click();
  await expect(view).toContainText("Access revoked");
  await expect(view).not.toContainText("Server capacity");
  await page.unroute("**/work/activity**");
  await view.getByText("Filters", { exact: true }).click();
  await view.getByRole("button", { name: "Reset" }).click();
  await expect(view).toContainText("No queued activity");
  await page.keyboard.press("Escape");
  await expect(btn("Activity")).toBeFocused();
});

test("Activity diagnostics · completed VM verdict, operator recovery and legacy fallback on mobile", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { btn, dialog } = await draftPage(
    page,
    "Diagnostic history",
    true,
    true,
  );
  await btn("Run fixture tests").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  await queue.getByRole("button", { name: /Prepare job/ }).click();
  await btn("Preview queued step").click();
  await btn("Confirm queued test").click();
  await expect(queue.getByRole("article")).toContainText("Completed");
  await queue.getByText("Job history").click();
  const inspect = queue.getByRole("button", { name: /Inspect job #/ });
  await inspect.click();
  const job = page.getByRole("dialog", { name: /^Job #/ });
  const note = job.getByRole("region", { name: "Job diagnosis" });
  await expect(note).toContainText("CSV checks failed");
  await expect(job).toContainText("Completed");
  const current = job.getByRole("region", { name: "Current recovery" });
  await expect(current).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 360, height: 800 });
  let locked = true;
  await page.route("**/work/activity/jobs/*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    Object.assign(data.job, {
      state: "Failed",
      kind: "Research brief",
      resource: "model",
      diagnostic: locked ? "model_timeout" : null,
      verdict: null,
      evidence: null,
    });
    data.recovery = locked ? "Operator required" : null;
    data.recoveryResources = locked ? ["model", "vm"] : [];
    await route.fulfill({ response, json: data });
  });
  await inspect.click();
  await expect(note).toContainText("Model timed out");
  await expect(current).toContainText("Operator verification required");
  await expect(
    current.getByRole("link", { name: "VM recovery procedure" }),
  ).toHaveAttribute("href", /fixture-runner.md#boundaries-and-recovery/);
  await expect(
    current.getByRole("link", { name: "Model recovery procedure" }),
  ).toHaveAttribute("href", /phase-4.5.1.md#controls-and-recovery/);
  expect(
    await job
      .locator(".activityPanel")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await page.keyboard.press("Escape");
  locked = false;
  await inspect.click();
  await expect(note).toContainText("No specific cause was recorded");
  await expect(current).toHaveCount(0);
  await expect(job).not.toContainText("Model timed out");
});

test("Activity waits · job and project show observed queue time with mobile labels", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { btn, dialog } = await draftPage(page, "Queue times", true, true);
  await btn("Run fixture tests").click();
  await btn("Queue this step").click();
  const queue = dialog.getByRole("region", { name: "Worker jobs" });
  await queue.getByRole("button", { name: /Prepare job/ }).click();
  await btn("Preview queued step").click();
  await btn("Confirm queued test").click();
  await expect(queue.getByRole("article")).toContainText("Completed");
  await queue.getByText("Job history").click();
  await queue.getByRole("button", { name: /Inspect job #/ }).click();
  const job = page.getByRole("dialog", { name: /^Job #/ });
  const waits = job.getByRole("region", { name: "Queue time breakdown" });
  await expect(waits).toContainText("% observed");
  await expect(waits).toContainText("Preview to confirmation");
  await expect(waits).toContainText("Capacity (estimate)");
  await expect(waits).toContainText("Unknown");
  await expect(job).toContainText("Before start");
  await page.setViewportSize({ width: 360, height: 800 });
  expect(
    await waits.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(job).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await btn("Activity").click();
  await page.getByText(/Timings and outcomes/).click();
  await expect(
    page.getByRole("region", { name: "Queue time breakdown" }),
  ).toContainText("1 finished job");
});

test("Workspace loads editors on demand and handles a missing chunk", async ({
  page,
}) => {
  let requests = 0;
  await page.route(/\/assets\/editor-[^/]+\.js$/, (route) => {
    requests++;
    return route.abort();
  });
  await page.goto("/");
  const create = page.getByRole("button", { name: "New project", exact: true });
  await expect(create).toBeVisible();
  expect(requests).toBe(0);
  await create.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("reload the page");
  expect(requests).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeVisible();
});

test("Repository library · setup guidance and on-demand source preview on mobile", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Repositories", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Repository library" });
  await expect(library.getByText("GitHub App setup required")).toBeVisible();
  await page.keyboard.press("Escape");
  const sha = "a".repeat(40);
  const allow = { allow: true, reason: "Owner", steps: [] };
  let approval = "";
  await page.route("**/api/repositories*", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const cmd = request.postDataJSON();
      expect(cmd.sha).toBe(sha);
      if (cmd.op === "file")
        return route.fulfill({
          json: { sha, content: "<strong>read only</strong>" },
        });
      expect(cmd.op).toBe("agent");
      approval = cmd.enabled ? cmd.sha : "";
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json: {
        configured: true,
        authorized: true,
        linked: true,
        interval: 900000,
        items: [
          {
            id: 7,
            revision: 3,
            accessible: true,
            name: "demo/desk",
            private: true,
            role: "Primary",
            branch: "main",
            sha,
            synced: Date.now(),
            approved: approval,
            rights: {
              readCode: allow,
              manageRepository: allow,
              grantAgentAccess: allow,
            },
          },
        ],
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Project repositories" }).click();
  await expect(library.getByText("demo/desk")).toBeVisible();
  await library.getByLabel("File at this commit").fill("README.md");
  await library.getByRole("button", { name: "View file" }).click();
  await expect(
    page.getByRole("dialog", { name: "README.md" }).locator("pre"),
  ).toHaveText("<strong>read only</strong>");
  await page.keyboard.press("Escape");
  page.once("dialog", (d) => d.accept());
  await library.getByRole("button", { name: "Approve this commit" }).click();
  await expect(library.getByText(/Approved for this commit/)).toBeVisible();
  await library.getByRole("button", { name: "Revoke approval" }).click();
  await expect(library.getByText(/Agent access is off/)).toBeVisible();
  expect(await library.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});

test("Agent focus · ask about a task without creating a plan and clear the question on task changes", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page.getByLabel("Project name", { exact: true }).fill("Task focus");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Task focus", exact: true }),
  ).toBeVisible();
  for (const title of ["Release checklist", "Mobile layout"]) {
    await btn("New task").click();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await btn("Create task").click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  const task = page.getByLabel("Choose task for agent");
  await task.selectOption({ index: 1 });
  await btn("Analyze task").click();
  await expect(page.getByText("Planner · Task analysis")).toBeVisible();
  await expect(btn("Approve plan")).toHaveCount(0);
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  const ask = page.getByRole("textbox", {
    name: "Question for Planner",
    exact: true,
  });
  const direction = page.getByLabel("Task constraints for Ollama");
  await direction.fill("Include mobile users");
  await ask.fill("Which check did we miss?");
  await btn("Ask agent").click();
  await expect(page.getByText("Planner · Answer")).toBeVisible();
  await expect(page.getByText("Confirm the release checklist.")).toBeVisible();
  await btn("Draft plan from answer").click();
  await btn("Generate plan").click();
  await expect(page.getByText(/Based on answer #/)).toBeVisible();
  await page.getByText(/Based on answer #/).click();
  await expect(page.getByText("Planner · Answer")).toBeVisible();
  await task.selectOption({ index: 2 });
  await expect(ask).not.toHaveValue("Which check did we miss?");
  await expect(direction).toHaveValue("");
});

test("Agent detail · include a parent, inspect the concrete draft and turn context off", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page.getByLabel("Project name", { exact: true }).fill("Parent context");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Parent context", exact: true }),
  ).toBeVisible();
  await btn("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Field notebook");
  await page
    .getByLabel("Description", { exact: true })
    .fill("People can read and search with zero downtime and no tracking.");
  await btn("Create task").click();
  await expect(page.getByText("Field notebook", { exact: true })).toBeVisible();
  await btn("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Research field notes");
  await page
    .getByRole("combobox", { name: "Parent", exact: true })
    .selectOption({ index: 1 });
  await btn("Create task").click();
  await page.getByText("Research field notes", { exact: true }).click();
  await btn("Open in Agents").click();
  const parent = page.getByRole("checkbox", { name: /Include parent task/ });
  await expect(parent).toBeChecked();
  await btn("Propose plan").click();
  await expect(
    page.getByText(/Set the boundary for “no tracking”/),
  ).toBeVisible();
  await expect(page.locator(".stepOutcome")).toHaveCount(3);
  await expect(page.locator(".stepOutcome").first()).toContainText("Done when");
  await parent.uncheck();
  await btn("Analyze task").click();
  await expect(page.getByText("Planner · Task analysis")).toBeVisible();
  await expect(parent).not.toBeChecked();
});

test("Agent revisions · preview, apply and save a corrected task, then revise a plan", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page.getByLabel("Project name", { exact: true }).fill("Draft workshop");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Draft workshop", exact: true }),
  ).toBeVisible();
  await btn("New task").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Export design");
  await btn("Create task").click();
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await page.getByLabel("Daily attempts per project").fill("5");
  await btn("Save AI settings").click();
  await page.getByLabel("Choose task for agent").selectOption({ index: 1 });
  await btn("Propose plan").click();
  await btn("Regenerate plan").click();
  const feedback = page.getByLabel("What should change?");
  await feedback.fill("Keep the export precise.");
  await btn("Generate revised plan").click();
  await expect(page.getByText(/Revised from plan #/)).toBeVisible();
  await page.getByRole("tab", { name: "List", exact: true }).click();
  await page.getByRole("button", { name: /Export design$/ }).click();
  await page
    .getByLabel("Description", { exact: true })
    .fill("Retain decimal precision");
  await btn("Regenerate with context").click();
  const correction = page.getByLabel("Extra context or corrections");
  await correction.fill("Keep the decimals");
  await correction.press("Enter");
  await btn("Preview rewrite").click();
  await expect(btn("Use draft")).toBeVisible();
  await expect(title).toHaveValue("Export design");
  await correction.fill("Change the format");
  await expect(btn("Use draft")).toHaveCount(0);
  await btn("Preview rewrite").click();
  await btn("Use draft").click();
  await expect(title).toHaveValue("Review the export format");
  await btn("Save changes").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: /Review the export format$/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Description", exact: true }),
  ).toHaveValue("Check exported values against the original records.");
});

test("Stage planning · review updates and missing work together before approving", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page.getByLabel("Project name", { exact: true }).fill("Stage workshop");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Stage workshop", exact: true }),
  ).toBeVisible();
  await btn("New task").click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Inventory transfer");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "Research the migration.\n1. Prepare inventory. Record all files.\n2. Copy documents. Preserve timestamps.\n3. Verify samples. Compare dates.",
    );
  await btn("Create task").click();
  await expect(
    page.getByText("Inventory transfer", { exact: true }),
  ).toBeVisible();
  await btn("New task").click();
  await title.fill("1. Prepare inventory");
  await page
    .getByRole("combobox", { name: "Parent", exact: true })
    .selectOption({ index: 1 });
  await btn("Create task").click();
  await page.getByText("Inventory transfer", { exact: true }).click();
  await btn("Open in Agents").click();
  await btn("Propose plan").click();
  await expect(page.getByText(/3 stages accounted for/)).toBeVisible();
  await expect(page.getByText("After 2", { exact: true })).toBeVisible();
  await expect(page.locator(".stepOutcome")).toHaveCount(3);
  await expect(page.getByText(/Update · /).first()).toBeVisible();
  await btn("Approve 1 update and 2 new tasks").click();
  await expect(page.getByRole("status")).toContainText("1 updated");
  await btn("Trace run").click();
  await expect(
    page.getByRole("button", { name: /Prepare inventory/ }).first(),
  ).toBeVisible();
});

test("Plan workflow · choose board, open created tasks and manage only a parent's children", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await button("New project").click();
  await page
    .getByLabel("Project name", { exact: true })
    .fill("Board approvals");
  await button("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Board approvals", exact: true }),
  ).toBeVisible();
  await button("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Data handover");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "1. Audit exports. Deliverable: reports.csv.\n2. Check totals. Compare sample rows.",
    );
  await button("Create task").click();
  const parent = page.getByText("Data handover", { exact: true }).first();
  await parent.click();
  await button("Open in Agents").click();
  await button("Propose plan").click();
  await page.getByLabel("New task destination").selectOption("To Do");
  await button("Approve 2 subtasks").click();
  await expect(page.getByRole("status")).toContainText("added to Board");
  await button("View new tasks").click();
  await expect(button("Show all tasks")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /BOA-\d+ 1\. Audit exports$/ }),
  ).toBeVisible();
  await button("Show all tasks").click();
  await page.getByRole("button", { name: /BOA-\d+ Data handover/ }).click();
  await page.getByText("Manage subtasks", { exact: true }).click();
  const box = page.locator(".childManager");
  await box.getByLabel("Select all direct subtasks").check();
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("Review 2 selected").click();
  await expect(box.getByLabel("Select all direct subtasks")).toBeChecked();
  page.once("dialog", (dialog) => dialog.accept());
  await button("Review 2 selected").click();
  await expect(box).toContainText("Trash (2)");
  await box.getByLabel("Subtask group").selectOption("Trash");
  await box.getByLabel("Select all direct subtasks").check();
  page.once("dialog", (dialog) => dialog.accept());
  await button("Review 2 selected").click();
  await expect(box).toContainText("Active (2)");
});

test("Plan workflow · confirm scope, critique, compare versions and approve a subset", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await btn("New project").click();
  await page
    .getByLabel("Project name", { exact: true })
    .fill("Approval workshop");
  await btn("Create project").click();
  await expect(
    page.getByRole("heading", { name: "Approval workshop", exact: true }),
  ).toBeVisible();
  await btn("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Archive reports");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "Baseline: CSV only.\n1. Export files. Deliverable: reports.csv.\n2. Verify export.\n3. Publish files.",
    );
  await btn("Create task").click();
  await page.getByText("Archive reports", { exact: true }).first().click();
  await btn("Open in Agents").click();
  await btn("AI settings").click();
  await btn("Find local models").click();
  await page
    .getByRole("combobox", { name: "Ollama model" })
    .selectOption("fixture:local");
  await btn("Save AI settings").click();
  await btn("Propose plan").click();
  await expect(btn("Approve 3 subtasks")).toBeDisabled();
  await btn("Review with Ollama").click();
  await btn("Revise with finding 1").click();
  await expect(page.getByLabel("What should change?")).toHaveValue(
    /publication is deferred/,
  );
  await page.getByLabel("Assumption 1 · Task").fill("CSV and JSON");
  await btn("Generate revised plan").click();
  await expect(page.getByText(/Revised from plan #/)).toBeVisible();
  await page.getByLabel("Compare with earlier plan").selectOption({ index: 1 });
  await expect(page.getByText("Changed · Planning assumptions")).toBeVisible();
  await page.getByLabel("Confirm these assumptions").check();
  await page.getByLabel("Include step 2").uncheck();
  await expect(page.getByLabel("Include step 3")).toBeDisabled();
  await btn("Approve 1 selected change").click();
  await expect(page.getByRole("status")).toContainText("2 skipped");
  await expect(btn("Draft new version")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await btn("Move to Board (1)").click();
  await expect(btn("Move to Board (1)")).toHaveCount(0);
  await btn("View new tasks").click();
  await page.getByRole("button", { name: /1\. Export files$/ }).click();
  await page.getByText("Stage fields", { exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Deliverable", exact: true }),
  ).toHaveValue("reports.csv");
});
