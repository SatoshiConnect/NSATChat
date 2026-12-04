const KEYSTORE_KEY = "satoshicore:messenger-keystore:v1";
const ADDRESS_KEY = "satoshicore:messenger-wallet-address:v1";

function accountKey(base, ownerId) {
  return ownerId === undefined || ownerId === null || ownerId === ""
    ? base
    : `${base}:${encodeURIComponent(String(ownerId))}`;
}

export function walletKeystoreStorageKey(ownerId) {
  return accountKey(KEYSTORE_KEY, ownerId);
}

export function walletAddressStorageKey(ownerId) {
  return accountKey(ADDRESS_KEY, ownerId);
}
