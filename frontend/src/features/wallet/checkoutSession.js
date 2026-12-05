/** Whether the already-authenticated Wallet session can sign this order. */
export function hasMatchingCheckoutWallet({ secret, signingAddress, buyerAddress } = {}) {
  return typeof secret === "string"
    && secret.length > 0
    && typeof signingAddress === "string"
    && typeof buyerAddress === "string"
    && signingAddress.toUpperCase() === buyerAddress.toUpperCase();
}

export function hasMatchingCheckoutAddress({ sessionReady, signingAddress, buyerAddress } = {}) {
  return sessionReady === true
    && typeof signingAddress === "string"
    && typeof buyerAddress === "string"
    && signingAddress.toUpperCase() === buyerAddress.toUpperCase();
}
