import assert from "node:assert/strict";
import test from "node:test";
import { FINE_KINDS, pauseIn, pausedBetween, type FinePause } from "./fine-pause-rules.js";

const pauses: FinePause[] = [
  { kind: "late_send", from: "2026-12-24", to: null, why: "Festive break" },
  { kind: "cart_log", from: "2026-12-24", to: "2027-01-04", why: "x" }
];

test("every kind has a label for the Owner's switch", () => {
  assert.equal(new Set(FINE_KINDS.map((row) => row.kind)).size, FINE_KINDS.length);
  for (const row of FINE_KINDS) assert.ok(row.label && row.detail);
});

test("an open pause covers every day from its start", () => {
  assert.equal(pauseIn(pauses, "late_send", "2026-12-23"), null);
  assert.ok(pauseIn(pauses, "late_send", "2026-12-24"));
  assert.ok(pauseIn(pauses, "late_send", "2027-03-01T09:00:00Z"));
  assert.equal(pauseIn(pauses, "late_send", ""), null);
});

test("a switch turned back on ends the pause the day before", () => {
  assert.ok(pauseIn(pauses, "cart_log", "2027-01-04"));
  assert.equal(pauseIn(pauses, "cart_log", "2027-01-05"), null);
});

test("each switch is separate", () => {
  assert.equal(pauseIn(pauses, "follow_up", "2026-12-25"), null);
});

test("a week touching the pause counts as paused", () => {
  assert.equal(pausedBetween(pauses, "late_send", "2026-12-20", "2026-12-26"), true);
  assert.equal(pausedBetween(pauses, "late_send", "2026-12-13", "2026-12-19"), false);
});
