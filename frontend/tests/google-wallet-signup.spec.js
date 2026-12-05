import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";

const challengeMessage = "SatoshiCore Messenger wallet link v1\nOrigin: https://chat.satoshicore.org\nTest challenge";
const challengeToken = "A".repeat(43);
const custodyKeypair = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(9));
const raceCustodyKeypair = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(10));

test("a new Google signup creates and links its wallet without manual creation", async ({ page }) => {
  let linkConfirmation;
  let linkStartAttempts = 0;
  let linkConfirmAttempts = 0;
  let firstWalletAddress = "";
  let custodyRecord = null;
  let walletIsOpen = false;
  let selfOpenSubmissionCount = 0;
  let confirmationCallCount = 0;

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
  await page.route("**/api/wallet/custody/", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(custodyRecord
        ? { status: 200, contentType: "application/json", body: JSON.stringify(custodyRecord) }
        : { status: 404, contentType: "application/json", body: JSON.stringify({ code: "wallet_not_found" }) });
    }
    custodyRecord = {
      address: custodyKeypair.publicKey(), secret: custodyKeypair.secret(), created: true,
    };
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(custodyRecord) });
  });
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
    body: JSON.stringify({
      network: "NSAT Mainnet ; October 2026 ; bc3098829fffc717",
      address: new URL(route.request().url()).searchParams.get("address"),
      account_status: walletIsOpen ? "active" : "not_found",
      balance: walletIsOpen ? "0" : null,
      history: [],
    }),
  }));
  await page.route("**/api/wallet/self-open/preflight/**", async (route) => {
    const address = new URL(route.request().url()).searchParams.get("address");
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        network: "NSAT Mainnet ; October 2026 ; bc3098829fffc717",
        address,
        account_exists: false,
        available: true,
        protocol_version: 16,
      }),
    });
  });
  await page.route("**/api/wallet/submit/", async (route) => {
    selfOpenSubmissionCount += 1;
    const payload = route.request().postDataJSON();
    expect(payload.envelope_xdr).toMatch(/^[A-Za-z0-9+/]+=*$/);
    // Model a pending gateway acknowledgement; never send a real Mainnet tx.
    walletIsOpen = true;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "PENDING" }) });
  });
  await page.route("**/api/wallet/confirmation/**", async (route) => {
    confirmationCallCount += 1;
    const hash = new URL(route.request().url()).pathname.split("/").filter(Boolean).at(-1);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ hash, status: "confirmed", success: true, ledger: 513900 }),
    });
  });

  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with Google" }).click();

  await expect(page.getByText("YOUR NSAT ADDRESS")).toBeVisible();
  await expect(page.getByRole("button", { name: "Activate wallet for free" })).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.getItem("satoshicore:messenger-wallet-address:v1:4201"))).toBe(custodyKeypair.publicKey());
  await expect(page.getByRole("button", { name: "Create new wallet" })).toHaveCount(0);
  await expect.poll(() => linkStartAttempts).toBeGreaterThanOrEqual(2);
  await expect.poll(() => linkConfirmation?.signature || "").not.toBe("");
  expect(linkConfirmation.address).toMatch(/^G[A-Z2-7]{55}$/);
  expect(linkStartAttempts).toBeGreaterThanOrEqual(2);
  expect(linkConfirmAttempts).toBe(1);
  expect(linkConfirmation.address).toBe(firstWalletAddress);
  expect(linkConfirmation.token).toBe(challengeToken);
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("satoshicore:wallet-auto-link:v1:4201"))).toBeNull();

  await expect(page.locator(".wallet-native__account-summary")).toContainText("Wallet linked");
  await expect(page.getByRole("button", { name: "Activate wallet for free" })).toBeVisible();

  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await page.getByRole("button", { name: "Unlock to activate free" }).click();
  const unlockForm = page.locator(".wallet-native__inline-unlock");
  await expect(unlockForm).toBeVisible();
  await expect(page.getByText("Unlock this wallet to open its zero-balance Mainnet account.")).toHaveCount(0);
  await expect(unlockForm.locator("input[type='password']")).toHaveCount(0);
  await unlockForm.getByRole("button", { name: "Unlock with Google" }).click();
  await expect(unlockForm).toHaveCount(0);
  await page.getByRole("button", { name: "Activate wallet for free" }).click();
  const activationReview = page.getByRole("dialog", { name: "Review free wallet activation" });
  await expect(activationReview).toBeVisible();
  await expect(activationReview).toContainText("Starting balance");
  await expect(activationReview).toContainText("0 NSAT");
  await expect(activationReview).toContainText("Google sign-in controls access to this wallet.");
  await activationReview.getByRole("button", { name: "Cancel" }).click();
  expect(selfOpenSubmissionCount).toBe(0);

  await page.getByRole("button", { name: "Activate wallet for free" }).click();
  const confirmedReview = page.getByRole("dialog", { name: "Review free wallet activation" });
  await expect(confirmedReview).toBeVisible();
  await confirmedReview.getByRole("button", { name: "Open wallet for free" }).click();
  await expect.poll(() => selfOpenSubmissionCount).toBe(1);
  await expect.poll(() => confirmationCallCount).toBe(1);
  await expect(page.locator(".wallet-native__tx-status")).toContainText("Wallet opened on Mainnet");
  await expect(page.locator(".wallet-native__balance-label")).toContainText("Mainnet");
  expect(selfOpenSubmissionCount).toBe(1);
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
  await page.route("**/api/wallet/custody/", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "wallet_not_found" }) });
    }
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      address: raceCustodyKeypair.publicKey(), secret: raceCustodyKeypair.secret(), created: true,
    }) });
  });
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
