import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { refreshAccessToken } from "./client.js";

globalThis.localStorage = {
  getItem(key) { return key === "refresh_token" ? "test-refresh-token" : ""; },
  setItem() {},
  removeItem() {},
};

test("access-token refresh has a finite timeout", async () => {
  const originalPost = axios.post;
  let requestConfig;
  axios.post = async (_url, _body, config) => {
    requestConfig = config;
    return { data: { access: "test-access-token", refresh: "test-refresh-token" } };
  };
  try {
    assert.equal(await refreshAccessToken(), "test-access-token");
    assert.equal(requestConfig.timeout, 10_000);
  } finally {
    axios.post = originalPost;
  }
});
