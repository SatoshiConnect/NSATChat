import { expect, test } from "@playwright/test";

test("auto wallet survives reload on its device and stays account-scoped", async ({ page }) => {
  await page.goto("/tests/fixtures/mobile-overflow.html");
  const first = await page.evaluate(async () => {
    const { generateWalletKeypair, saveDeviceEncryptedWallet, readKeystoreMeta, unlockEncryptedWallet } = await import("/src/features/wallet/keystore.js");
    const wallet = generateWalletKeypair();
    await saveDeviceEncryptedWallet(wallet.secret, { ownerId: "browser-test-account-a" });
    const record = localStorage.getItem("satoshicore:messenger-keystore:v1:browser-test-account-a");
    return {
      address: wallet.address,
      cleartextStored: record.includes(wallet.secret),
      metadata: readKeystoreMeta({ ownerId: "browser-test-account-a" }),
      differentAccount: readKeystoreMeta({ ownerId: "browser-test-account-b" }),
      unlockedAddress: (await unlockEncryptedWallet("", { ownerId: "browser-test-account-a" })).address,
    };
  });

  expect(first.cleartextStored).toBe(false);
  expect(first.metadata).toEqual({ address: first.address, deviceProtected: true });
  expect(first.differentAccount).toBeNull();
  expect(first.unlockedAddress).toBe(first.address);

  await page.reload();
  const restoredAddress = await page.evaluate(async () => {
    const { unlockEncryptedWallet } = await import("/src/features/wallet/keystore.js");
    return (await unlockEncryptedWallet("", { ownerId: "browser-test-account-a" })).address;
  });
  expect(restoredAddress).toBe(first.address);
});
