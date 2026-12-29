import { test, expect, type Page } from "@playwright/test";

// Keep UI tests offline. The API suite exercises real token validation separately.
async function setup(page: Page) {
  await page.route("**/api/setup", (route) =>
    route.fulfill({
      json: {
        local: false,
        personalMail: false,
        providers: ["google", "github"],
      },
    }),
  );
  await page.route("**/api/auth/google/prompt", (route) =>
    route.fulfill({
      json: { enabled: true, clientId: "web-client", nonce: "browser-nonce" },
    }),
  );
}
async function script(page: Page) {
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `let options;
    window.google={accounts:{id:{
      initialize(config){options=config},
      prompt(){
        if(options.auto_select && options.client_id==="web-client" && options.nonce==="browser-nonce")
          options.callback({credential:"sample-token"});
      },
      cancel(){}, disableAutoSelect(){}
    }}};`,
    }),
  );
}
test("One Tap opens the workspace and a paused prompt after sign-out leaves manual methods available", async ({
  page,
}) => {
  await setup(page);
  await script(page);
  let attempts = 0;
  await page.route("**/api/auth/sign-in/social", async (route) => {
    attempts++;
    expect(route.request().postDataJSON()).toEqual({
      provider: "google",
      idToken: { token: "sample-token", nonce: "browser-nonce" },
    });
    // Supply an independent test session. No provider credentials are used.
    const result = await page.request.post("/api/auth/sign-in/email", {
      headers: { origin: "http://127.0.0.1:4389" },
      data: { email: "tester@example.org", password: "test-only-784512" },
    });
    expect(result.ok()).toBeTruthy();
    await route.fulfill({ json: { redirect: false } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Account security" }).click();
  await page.unroute("**/api/auth/google/prompt");
  const paused = page.waitForResponse("**/api/auth/google/prompt");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  expect(await (await paused).json()).toEqual({ enabled: false });
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Continue with GitHub" }),
  ).toBeEnabled();
  expect(attempts).toBe(1);
});
test("One Tap and legacy OAuth redirects explain how to link without a prompt loop", async ({
  page,
}) => {
  await setup(page);
  await script(page);
  let prompts = 0;
  await page.route("**/api/auth/sign-in/social", (route) => {
    prompts++;
    return route.fulfill({
      status: 401,
      json: { code: "OAUTH_LINK_ERROR", message: "account not linked" },
    });
  });
  await page.goto("/");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Account security → Sign-in methods");
  await expect(page.getByLabel("Email address or username")).toBeEnabled();
  await page.goto("/api/auth/error?error=account_not_linked");
  await expect(alert).toContainText("choose Link");
  await expect(page).toHaveURL("/");
  expect(prompts).toBe(1);
});
test("blocked Google script keeps the OAuth button working", async ({
  page,
}) => {
  await setup(page);
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.abort(),
  );
  await page.route("**/api/auth/sign-in/social", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.provider).toEqual("google");
    expect(body.idToken).toBeUndefined();
    expect(body.errorCallbackURL).toEqual("http://127.0.0.1:4389/");
    await route.fulfill({
      json: { url: body.errorCallbackURL + "?error=access_denied" },
    });
  });
  const blocked = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("gsi/client"),
  );
  await page.goto("/");
  await blocked;
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("canceled");
});
