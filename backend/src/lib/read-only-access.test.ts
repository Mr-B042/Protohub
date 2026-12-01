import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readOnlyBlocks } from "./read-only-access.js";

describe("readOnlyBlocks", () => {
  it("lets reads through", () => {
    assert.equal(readOnlyBlocks("GET", "/api/orders?limit=5"), false);
    assert.equal(readOnlyBlocks("head", "/api/orders"), false);
    assert.equal(readOnlyBlocks("OPTIONS", "/api/orders"), false);
  });
  it("refuses every save, change and delete", () => {
    assert.equal(readOnlyBlocks("POST", "/api/orders"), true);
    assert.equal(readOnlyBlocks("PATCH", "/api/orders/6412/status"), true);
    assert.equal(readOnlyBlocks("PUT", "/api/products/1"), true);
    assert.equal(readOnlyBlocks("DELETE", "/api/auth/users/1"), true);
    assert.equal(readOnlyBlocks("POST", "/api/auth/invite"), true);
    assert.equal(readOnlyBlocks("POST", "/api/auth/set-password"), true);
  });
  it("still lets the account sign out", () => {
    assert.equal(readOnlyBlocks("POST", "/api/auth/logout"), false);
    assert.equal(readOnlyBlocks("POST", "/api/auth/logout/"), false);
  });
});
