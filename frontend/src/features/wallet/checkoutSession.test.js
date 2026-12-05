import test from "node:test";
import assert from "node:assert/strict";

import { hasMatchingCheckoutAddress, hasMatchingCheckoutWallet } from "./checkoutSession.js";

test("an unlocked Google wallet session can sign its matching marketplace order", () => {
  assert.equal(hasMatchingCheckoutWallet({
    secret: "in-memory-signing-key",
    signingAddress: "GBUYER",
    buyerAddress: "gbuyer",
  }), true);
});

test("a missing key or a different wallet cannot authorize the order", () => {
  assert.equal(hasMatchingCheckoutWallet({
    secret: "",
    signingAddress: "GBUYER",
    buyerAddress: "GBUYER",
  }), false);
  assert.equal(hasMatchingCheckoutWallet({
    secret: "in-memory-signing-key",
    signingAddress: "GOTHER",
    buyerAddress: "GBUYER",
  }), false);
});

test("the checkout only hides the password when the unlocked address matches the order", () => {
  assert.equal(hasMatchingCheckoutAddress({ sessionReady: true, signingAddress: "GBUYER", buyerAddress: "gbuyer" }), true);
  assert.equal(hasMatchingCheckoutAddress({ sessionReady: true, signingAddress: "GOTHER", buyerAddress: "GBUYER" }), false);
  assert.equal(hasMatchingCheckoutAddress({ sessionReady: false, signingAddress: "GBUYER", buyerAddress: "GBUYER" }), false);
});
