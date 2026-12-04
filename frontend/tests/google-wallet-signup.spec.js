import { test, expect } from "@playwright/test";

const challengeMessage = "SatoshiCore Messenger wallet link v1\nOrigin: https://chat.satoshicore.org\nTest challenge";
const challengeToken = "A".repeat(43);

test("a new Google signup creates and links its wallet without manual creation", async ({ page }) => {
  let linkConfirmation;
  let linkStartAttempts = 0;
  let linkConfirmAttempts = 0;
  let firstWalletAddress = "";

  await page.addInitScript(() => {
    window.google = {
      accounts: {
        id: {
          initialize: ({ callback }) => { window.__googleSignInCallback = callback; },
          renderButton: (container) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = "Continue with Google";
            button.addEventListener("click", () => window.__googleSignInCallback({ credential: "test-google-id-token" }));
            container.replaceChildren(button);
          },
        },
      },
    };
  });

  await page.route("http://127.0.0.1:4178/api/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ detail: "Not mocked by this test." }),
  }));
  await page.route("**/api/accounts/google/config/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ client_id: "test-client.apps.googleusercontent.com", csrf: "test-csrf" }),
  }));
  await page.route("**/api/accounts/google/login/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      access: "test-access-token",
      refresh: "test-refresh-token",
      is_new_user: true,
      auth_provider: "google",
      user: { id: 4201, email: "new-user@example.test", display_name: "New Google User", is_verified: true },
    }),
  }));
  await page.route("**/api/wallet/link/me/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ connected: false, address: "" }),
  }));
  // A functioning wallet provider may report backups as unavailable for a new
  // account. Wallet creation must still proceed on the user's device.
  await page.route("**/api/wallet/backup/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(route.request().method() === "PUT"
      ? { available: true, synced: true }
      : { available: false, backup: null }),
  }));
  await page.route("**/api/wallet/link/start/", (route) => {
    linkStartAttempts += 1;
    if (linkStartAttempts === 1) {
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Temporarily unavailable." }) });
    }
    return page.evaluate(() => window.localStorage.getItem("satoshicore:messenger-wallet-address:v1:4201"))
      .then((address) => {
        firstWalletAddress = address || "";
        const url = new URL("https://wallet.satoshicore.org/messenger-embed/");
        url.hash = new URLSearchParams({ token: challengeToken, message: challengeMessage }).toString();
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ wallet_url: url.toString() }) });
      });
  });
  await page.route("**/api/wallet/link/confirm/", async (route) => {
    linkConfirmAttempts += 1;
    linkConfirmation = route.request().postDataJSON();
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ connected: true, address: linkConfirmation.address }),
    });
  });
  await page.route("**/api/wallet/read/**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ account_status: "not_found", balance: "0", history: [] }),
  }));

  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();

  await expect(page.getByRole("heading", { name: "Back up your wallet" })).toBeVisible();
  await expect(page.locator(".wallet-native__recovery-key")).toHaveText(/^S[A-Z2-7]{55}$/);
  await expect(page.getByRole("button", { name: "Create new wallet" })).toHaveCount(0);
  await expect.poll(() => linkStartAttempts).toBeGreaterThanOrEqual(2);
  await expect.poll(() => linkConfirmation?.signature || "").not.toBe("");
  expect(linkConfirmation.address).toMatch(/^G[A-Z2-7]{55}$/);
  expect(linkStartAttempts).toBeGreaterThanOrEqual(2);
  expect(linkConfirmAttempts).toBe(1);
  expect(linkConfirmation.address).toBe(firstWalletAddress);
  expect(linkConfirmation.token).toBe(challengeToken);
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("satoshicore:wallet-auto-link:v1:4201"))).toBeNull();

  await page.getByLabel("I saved this recovery key somewhere safe.").check();
  await page.getByLabel("Wallet recovery password").fill("correct horse battery");
  await page.getByLabel("Confirm password").fill("correct horse battery");
  await page.getByRole("button", { name: "Save backup" }).click();
  await expect(page.locator(".wallet-native__account-summary")).toContainText("Wallet linked");
  await expect(page.getByText("YOUR NSAT ADDRESS")).toBeVisible();
});

test("automatic wallet linking stops if signup is signed out during its ownership challenge", async ({ page }) => {
  let releaseChallenge;
  let startedLinkChallenge;
  let linkConfirmation = null;
  const challengeGate = new Promise((resolve) => { releaseChallenge = resolve; });
  const challengeStarted = new Promise((resolve) => { startedLinkChallenge = resolve; });

  await page.addInitScript(() => {
    window.google = {
      accounts: {
        id: {
          initialize: ({ callback }) => { window.__googleSignInCallback = callback; },
          renderButton: (container) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = "Continue with Google";
            button.addEventListener("click", () => window.__googleSignInCallback({ credential: "test-google-id-token" }));
            container.replaceChildren(button);
          },
        },
      },
    };
  });
  await page.route("http://127.0.0.1:4178/api/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ detail: "Not mocked by this test." }),
  }));
  await page.route("**/api/accounts/google/config/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ client_id: "test-client.apps.googleusercontent.com", csrf: "test-csrf" }),
  }));
  await page.route("**/api/accounts/google/login/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      access: "test-access-token",
      refresh: "test-refresh-token",
      is_new_user: true,
      auth_provider: "google",
      user: { id: 4202, email: "race-user@example.test", display_name: "Race Test", is_verified: true },
    }),
  }));
  await page.route("**/api/wallet/link/me/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ connected: false, address: "" }),
  }));
  await page.route("**/api/wallet/backup/", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ available: false, backup: null }),
  }));
  await page.route("**/api/wallet/link/start/", async (route) => {
    startedLinkChallenge();
    await challengeGate;
    const url = new URL("https://wallet.satoshicore.org/messenger-embed/");
    url.hash = new URLSearchParams({ token: challengeToken, message: challengeMessage }).toString();
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ wallet_url: url.toString() }) });
  });
  await page.route("**/api/wallet/link/confirm/", async (route) => {
    linkConfirmation = route.request().postDataJSON();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ connected: true, address: linkConfirmation.address }),
    });
  });

  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await challengeStarted;
  await page.evaluate(() => window.dispatchEvent(new Event("mhtalk:signed-out")));
  await expect(page.getByRole("heading", { name: "Log in to SatoshiCore" })).toBeVisible();
  releaseChallenge();
  await page.waitForTimeout(250);

  expect(linkConfirmation).toBeNull();
});
