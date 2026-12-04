import { Keypair } from "@stellar/stellar-sdk";
import { walletKeystoreStorageKey } from "./storageKeys.js";
export { walletKeystoreStorageKey, walletAddressStorageKey } from "./storageKeys.js";

const STORAGE_KEY = "satoshicore:messenger-keystore:v1";
const DEVICE_KEY_DB = "satoshicore-wallet-device-keys";
const DEVICE_KEY_STORE = "keys";
const ITERATIONS = 600_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function optionsOf(options) {
  return options && typeof options.getItem === "function" ? { storage: options } : (options || {});
}

function readRecord(options = {}) {
  const { ownerId, expectedAddress, storage = globalThis.localStorage } = optionsOf(options);
  const key = walletKeystoreStorageKey(ownerId);
  const parse = (storageKey) => {
    try {
      const record = JSON.parse(storage?.getItem(storageKey) || "null");
      if (record?.version === 1) validateEncryptedRecord(record);
      else validateDeviceEncryptedRecord(record);
      return record;
    } catch {
      return null;
    }
  };
  const scoped = parse(key);
  if (scoped) return !expectedAddress || scoped.address === expectedAddress ? { record: scoped, key, storage } : null;
  if (!ownerId || !expectedAddress) return null;

  // Move the old single-account record only after the authenticated server
  // confirms its address. Never associate an unknown legacy key by guesswork.
  const legacy = parse(STORAGE_KEY);
  if (!legacy || legacy.address !== expectedAddress) return null;
  try {
    storage.setItem(key, JSON.stringify(legacy));
    storage.removeItem(STORAGE_KEY);
    return { record: legacy, key, storage };
  } catch {
    return { record: legacy, key: STORAGE_KEY, storage };
  }
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function cryptoApi(provider) {
  const api = provider || globalThis.crypto;
  if (!api?.subtle || !api?.getRandomValues) throw new Error("secure_crypto_unavailable");
  return api;
}

function deviceKeyStoreApi(store) {
  if (store) return store;
  if (!globalThis.indexedDB) throw new Error("wallet_device_storage_unavailable");
  const open = () => new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DEVICE_KEY_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DEVICE_KEY_STORE)) request.result.createObjectStore(DEVICE_KEY_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("wallet_device_storage_unavailable"));
  });
  const run = async (mode, operation) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(DEVICE_KEY_STORE, mode);
        const request = operation(transaction.objectStore(DEVICE_KEY_STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("wallet_device_storage_unavailable"));
        transaction.onabort = () => reject(new Error("wallet_device_storage_unavailable"));
      });
    } finally {
      db.close();
    }
  };
  return {
    get: (key) => run("readonly", (storeObject) => storeObject.get(key)),
    put: (key, value) => run("readwrite", (storeObject) => storeObject.put(value, key)),
    delete: (key) => run("readwrite", (storeObject) => storeObject.delete(key)),
  };
}

async function deriveEncryptionKey(password, salt, api) {
  if (typeof password !== "string" || password.length < 10 || password.length > 1024) {
    throw new Error("wallet_password_invalid");
  }
  const material = await api.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return api.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function generateWalletKeypair() {
  const keypair = Keypair.random();
  return { address: keypair.publicKey(), secret: keypair.secret() };
}

export function validateWalletSecret(secret) {
  if (typeof secret !== "string" || !/^S[A-Z2-7]{55}$/.test(secret.trim().toUpperCase())) {
    throw new Error("wallet_recovery_key_invalid");
  }
  const keypair = Keypair.fromSecret(secret.trim().toUpperCase());
  return { address: keypair.publicKey(), secret: keypair.secret() };
}

export function readKeystoreMeta(options = {}) {
  const stored = readRecord(options);
  return stored ? { address: stored.record.address, deviceProtected: stored.record.version === 2 } : null;
}

function validateEncryptedRecord(record) {
  if (record?.version !== 1 || record.kdf !== "PBKDF2-SHA256" || record.iterations !== ITERATIONS
    || record.cipher !== "AES-256-GCM" || !/^G[A-Z2-7]{55}$/.test(record.address || "")) {
    throw new Error("wallet_keystore_invalid");
  }
  const salt = fromBase64(record.salt);
  const iv = fromBase64(record.iv);
  const ciphertext = fromBase64(record.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > 512) {
    throw new Error("wallet_keystore_invalid");
  }
  return { ...record, salt, iv, ciphertext };
}

function validateDeviceEncryptedRecord(record) {
  if (record?.version !== 2 || record.protection !== "NON_EXTRACTABLE_DEVICE_KEY"
    || record.cipher !== "AES-256-GCM" || !/^G[A-Z2-7]{55}$/.test(record.address || "")) {
    throw new Error("wallet_keystore_invalid");
  }
  const iv = fromBase64(record.iv);
  const ciphertext = fromBase64(record.ciphertext);
  if (iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > 512) throw new Error("wallet_keystore_invalid");
  return { ...record, iv, ciphertext };
}

export function saveEncryptedWalletRecord(record, options = {}) {
  const { ownerId, storage = globalThis.localStorage } = optionsOf(options);
  if (!storage?.setItem) throw new Error("wallet_storage_unavailable");
  validateEncryptedRecord(record);
  storage.setItem(walletKeystoreStorageKey(ownerId), JSON.stringify(record));
  return { address: record.address };
}

export function readEncryptedWalletRecord(options = {}) {
  const record = readRecord(options)?.record || null;
  return record?.version === 1 ? record : null;
}

export async function saveDeviceEncryptedWallet(secret, { storage = globalThis.localStorage, ownerId, cryptoProvider, deviceKeyStore } = {}) {
  if (!ownerId || !storage?.setItem) throw new Error("wallet_device_storage_unavailable");
  const wallet = validateWalletSecret(secret);
  const api = cryptoApi(cryptoProvider);
  const keyStore = deviceKeyStoreApi(deviceKeyStore);
  const keyId = walletKeystoreStorageKey(ownerId);
  const key = await api.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = api.getRandomValues(new Uint8Array(12));
  const ciphertext = await api.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(wallet.secret));
  const record = {
    version: 2,
    address: wallet.address,
    protection: "NON_EXTRACTABLE_DEVICE_KEY",
    cipher: "AES-256-GCM",
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
  await keyStore.put(keyId, key);
  try {
    storage.setItem(keyId, JSON.stringify(record));
  } catch (error) {
    try { await keyStore.delete(keyId); } catch { /* cleanup best effort */ }
    throw error;
  }
  return { address: wallet.address, record };
}

export async function saveEncryptedWallet(secret, password, {
  storage = globalThis.localStorage,
  ownerId,
  cryptoProvider,
} = {}) {
  if (!storage?.setItem) throw new Error("wallet_storage_unavailable");
  const wallet = validateWalletSecret(secret);
  const api = cryptoApi(cryptoProvider);
  const salt = api.getRandomValues(new Uint8Array(16));
  const iv = api.getRandomValues(new Uint8Array(12));
  const key = await deriveEncryptionKey(password, salt, api);
  const ciphertext = await api.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(wallet.secret));
  const record = {
    version: 1,
    address: wallet.address,
    kdf: "PBKDF2-SHA256",
    iterations: ITERATIONS,
    cipher: "AES-256-GCM",
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
  storage.setItem(walletKeystoreStorageKey(ownerId), JSON.stringify(record));
  try { await deviceKeyStoreApi(undefined).delete(walletKeystoreStorageKey(ownerId)); } catch { /* password-protected mode has no device key */ }
  return { address: wallet.address, record };
}

export async function unlockEncryptedWalletRecord(password, encryptedRecord, { cryptoProvider } = {}) {
  const api = cryptoApi(cryptoProvider);
  try {
    const record = validateEncryptedRecord(encryptedRecord);
    const key = await deriveEncryptionKey(password, record.salt, api);
    const clear = await api.subtle.decrypt({ name: "AES-GCM", iv: record.iv }, key, record.ciphertext);
    const wallet = validateWalletSecret(decoder.decode(clear));
    if (wallet.address !== record.address) throw new Error("wallet_address_mismatch");
    return wallet;
  } catch {
    throw new Error("wallet_unlock_failed");
  }
}

export async function unlockEncryptedWallet(password, {
  storage = globalThis.localStorage,
  ownerId,
  expectedAddress,
  cryptoProvider,
  deviceKeyStore,
} = {}) {
  const stored = readRecord({ ownerId, expectedAddress, storage });
  if (stored?.record.version === 2) {
    const api = cryptoApi(cryptoProvider);
    const key = await deviceKeyStoreApi(deviceKeyStore).get(walletKeystoreStorageKey(ownerId));
    if (!key) throw new Error("wallet_unlock_failed");
    try {
      const record = validateDeviceEncryptedRecord(stored.record);
      const clear = await api.subtle.decrypt({ name: "AES-GCM", iv: record.iv }, key, record.ciphertext);
      const wallet = validateWalletSecret(decoder.decode(clear));
      if (wallet.address !== record.address) throw new Error("wallet_address_mismatch");
      return wallet;
    } catch {
      throw new Error("wallet_unlock_failed");
    }
  }
  return unlockEncryptedWalletRecord(password, stored?.record, { cryptoProvider });
}

export async function removeEncryptedWallet(options = {}) {
  const { ownerId, storage = globalThis.localStorage } = optionsOf(options);
  const key = walletKeystoreStorageKey(ownerId);
  storage?.removeItem(key);
  try { await deviceKeyStoreApi(options.deviceKeyStore).delete(key); } catch { /* password-protected mode has no device key */ }
}

export const WALLET_KDF_ITERATIONS = ITERATIONS;
