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
  it("lets the account report a bug, but not change a report's status", () => {
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports"), false);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports/BUG-1004/attachments"), false);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports/BUG-1004/messages"), false);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports/BUG-1004/me-too"), false);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports/BUG-1004/verify"), false);
    assert.equal(readOnlyBlocks("PATCH", "/api/bug-reports/BUG-1004"), true);
    assert.equal(readOnlyBlocks("DELETE", "/api/bug-reports/BUG-1004"), true);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports-admin"), true);
    assert.equal(readOnlyBlocks("POST", "/api/bug-reports/BUG-1004/messages/extra"), true);
  });
  it("still lets the account sign out and record its own session", () => {
    assert.equal(readOnlyBlocks("POST", "/api/auth/logout"), false);
    assert.equal(readOnlyBlocks("POST", "/api/auth/logout/"), false);
    assert.equal(readOnlyBlocks("POST", "/api/auth/presence"), false);
    assert.equal(readOnlyBlocks("POST", "/api/page-visits"), false);
    assert.equal(readOnlyBlocks("DELETE", "/api/page-visits"), true);
  });
});
