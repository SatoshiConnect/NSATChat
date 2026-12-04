import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { describe, it } from "node:test";
import {
  generateWalletKeypair,
  readEncryptedWalletRecord,
  readKeystoreMeta,
  saveEncryptedWalletRecord,
  saveEncryptedWallet,
  saveDeviceEncryptedWallet,
  unlockEncryptedWallet,
  unlockEncryptedWalletRecord,
} from "./keystore.js";
import { walletAddressStorageKey } from "./storageKeys.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

describe("NSATChat device keystore", () => {
  it("stores only an encrypted secret and unlocks the same address", async () => {
    const storage = memoryStorage();
    const wallet = generateWalletKeypair();
    const saved = await saveEncryptedWallet(wallet.secret, "a long local wallet password", { storage });
    const stored = storage.getItem("satoshicore:messenger-keystore:v1");

    assert.equal(saved.address, wallet.address);
    assert.equal(readKeystoreMeta(storage).address, wallet.address);
    assert.equal(stored.includes(wallet.secret), false);
    assert.equal((await unlockEncryptedWallet("a long local wallet password", { storage })).address, wallet.address);
    await assert.rejects(unlockEncryptedWallet("incorrect password", { storage }), /wallet_unlock_failed/);
  });

  it("restores the encrypted backup on another device without storing the secret", async () => {
    const source = memoryStorage();
    const target = memoryStorage();
    const wallet = generateWalletKeypair();
    const saved = await saveEncryptedWallet(wallet.secret, "a long local wallet password", { storage: source });

    assert.equal(saved.record.address, wallet.address);
    assert.equal(readEncryptedWalletRecord(source).ciphertext, saved.record.ciphertext);
    saveEncryptedWalletRecord(saved.record, target);
    assert.equal(target.getItem("satoshicore:messenger-keystore:v1").includes(wallet.secret), false);
    assert.equal((await unlockEncryptedWalletRecord("a long local wallet password", saved.record)).address, wallet.address);
    assert.equal((await unlockEncryptedWallet("a long local wallet password", { storage: target })).address, wallet.address);
  });

  it("refuses malformed or tampered encrypted backup records", async () => {
    const storage = memoryStorage();
    const wallet = generateWalletKeypair();
    const saved = await saveEncryptedWallet(wallet.secret, "a long local wallet password", { storage });
    const tampered = { ...saved.record, ciphertext: `${saved.record.ciphertext.slice(0, -4)}AAAA` };

    assert.throws(() => saveEncryptedWalletRecord({ ...saved.record, iterations: 1 }, storage), /wallet_keystore_invalid/);
    await assert.rejects(unlockEncryptedWalletRecord("a long local wallet password", tampered), /wallet_unlock_failed/);
    assert.equal(readEncryptedWalletRecord(memoryStorage()), null);
  });

  it("rejects short passwords and invalid recovery keys", async () => {
    const wallet = generateWalletKeypair();
    const storage = memoryStorage();
    await assert.rejects(saveEncryptedWallet(wallet.secret, "short", { storage }), /wallet_password_invalid/);
    await assert.rejects(saveEncryptedWallet("not-a-secret", "a long local wallet password", { storage }), /wallet_recovery_key_invalid/);
  });

  it("keeps device wallets isolated by authenticated account", async () => {
    const storage = memoryStorage();
    const first = generateWalletKeypair();
    const second = generateWalletKeypair();
    await saveEncryptedWallet(first.secret, "first account password", { storage, ownerId: 10 });
    await saveEncryptedWallet(second.secret, "second account password", { storage, ownerId: 20 });

    assert.equal(readKeystoreMeta({ storage, ownerId: 10 }).address, first.address);
    assert.equal(readKeystoreMeta({ storage, ownerId: 20 }).address, second.address);
    assert.equal(readKeystoreMeta({ storage, ownerId: 30 }), null);
    assert.equal((await unlockEncryptedWallet("first account password", { storage, ownerId: 10 })).address, first.address);
    assert.equal((await unlockEncryptedWallet("second account password", { storage, ownerId: 20 })).address, second.address);
    assert.notEqual(walletAddressStorageKey(10), walletAddressStorageKey(20));
  });

  it("migrates a legacy wallet only when the authenticated linked address matches", async () => {
    const storage = memoryStorage();
    const wallet = generateWalletKeypair();
    const saved = await saveEncryptedWallet(wallet.secret, "legacy wallet password", { storage });

    assert.equal(readKeystoreMeta({ storage, ownerId: 20, expectedAddress: generateWalletKeypair().address }), null);
    assert.ok(storage.getItem("satoshicore:messenger-keystore:v1"));
    assert.equal(readKeystoreMeta({ storage, ownerId: 10, expectedAddress: saved.address }).address, saved.address);
    assert.equal(storage.getItem("satoshicore:messenger-keystore:v1"), null);
    assert.equal(readEncryptedWalletRecord({ storage, ownerId: 20 }), null);
  });

  it("creates a device-protected wallet without exposing its secret in storage", async () => {
    const storage = memoryStorage();
    const keys = new Map();
    const deviceKeyStore = {
      get: async (key) => keys.get(key),
      put: async (key, value) => keys.set(key, value),
      delete: async (key) => keys.delete(key),
    };
    const wallet = generateWalletKeypair();
    const saved = await saveDeviceEncryptedWallet(wallet.secret, { storage, ownerId: 31, cryptoProvider: webcrypto, deviceKeyStore });

    assert.equal(saved.address, wallet.address);
    assert.equal(readKeystoreMeta({ storage, ownerId: 31 }).deviceProtected, true);
    assert.equal(storage.getItem("satoshicore:messenger-keystore:v1:31").includes(wallet.secret), false);
    assert.equal((await unlockEncryptedWallet("", { storage, ownerId: 31, cryptoProvider: webcrypto, deviceKeyStore })).address, wallet.address);
    await assert.rejects(unlockEncryptedWallet("", { storage, ownerId: 32, cryptoProvider: webcrypto, deviceKeyStore }), /wallet_unlock_failed/);
  });
});
