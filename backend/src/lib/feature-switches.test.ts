// Phase 3A: the "lists.slim" switch. Off (or unreadable) always means the old format.
import test from "node:test";
import assert from "node:assert/strict";
import { listFormat, switchStateFrom } from "./feature-switch-rules.js";

test("switch: on only when the row says on", () => {
  assert.equal(switchStateFrom({ data: { enabled: true } }), true);
  assert.equal(switchStateFrom({ data: { enabled: false } }), false);
  assert.equal(switchStateFrom({ data: null }), false);
  assert.equal(switchStateFrom({ data: { enabled: "true" } }), false);
});

test("switch: missing table or any read error reads as off", () => {
  assert.equal(switchStateFrom({ data: { enabled: true }, error: { code: "42P01", message: "relation feature_switches does not exist" } }), false);
  assert.equal(switchStateFrom({ data: null, error: { message: "timeout" } }), false);
});

test("list format: slim only for a browser that asks AND a switch that is on", () => {
  assert.equal(listFormat({ lite: true, byId: false, slimAsked: true, switchOn: true }), "slim");
  assert.equal(listFormat({ lite: true, byId: false, slimAsked: true, switchOn: false }), "lite");
  assert.equal(listFormat({ lite: true, byId: false, slimAsked: false, switchOn: true }), "lite");
  assert.equal(listFormat({ lite: false, byId: false, slimAsked: true, switchOn: true }), "full");
  // The detail window's full record is never slimmed.
  assert.equal(listFormat({ lite: true, byId: true, slimAsked: true, switchOn: true }), "full");
  assert.equal(listFormat({ lite: false, byId: true, slimAsked: false, switchOn: false }), "full");
});
