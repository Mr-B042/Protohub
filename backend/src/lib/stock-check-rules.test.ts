import assert from "node:assert/strict";
import test from "node:test";
import { hubDay } from "./stock-check-rules.js";

const S = { hour: 12, fixMinutes: 30, amount: 100, from: "2026-12-07", workingDays: [1, 2, 3, 4, 5, 6], daysOff: ["2026-12-25"] };
const t = (hhmm: string, day = "2026-12-08") => Date.parse(`${day}T${hhmm}:00+01:00`);
const D = "2026-12-08"; // Tuesday

test("nothing pasted: to do before noon, missed after", () => {
  assert.equal(hubDay(D, [], false, t("11:59"), S).status, "todo");
  const after = hubDay(D, [], false, t("12:00"), S);
  assert.equal(after.status, "missed"); assert.equal(after.owesMissed, true);
});

test("pasted on time and matching: nothing owed", () => {
  const day = hubDay(D, [{ atMs: t("10:00"), matched: true }], false, t("18:00"), S);
  assert.equal(day.status, "matched"); assert.equal(day.owesMissed, false); assert.equal(day.owesMismatch, false);
});

test("pasted after noon: missed is owed even if it matches", () => {
  const day = hubDay(D, [{ atMs: t("12:10"), matched: true }], false, t("13:00"), S);
  assert.equal(day.status, "matched"); assert.equal(day.owesMissed, true); assert.equal(day.late, true);
});

test("mismatch fixed by pasting again within 30 minutes", () => {
  const pastes = [{ atMs: t("10:00"), matched: false }, { atMs: t("10:25"), matched: true }];
  assert.equal(hubDay(D, pastes.slice(0, 1), false, t("10:10"), S).status, "fixing");
  const day = hubDay(D, pastes, false, t("11:00"), S);
  assert.equal(day.status, "matched"); assert.equal(day.owesMismatch, false);
});

test("mismatch not fixed in 30 minutes: charged once, and a later fix doesn't undo it", () => {
  const day = hubDay(D, [{ atMs: t("10:00"), matched: false }], false, t("10:30"), S);
  assert.equal(day.status, "not_fixed"); assert.equal(day.owesMismatch, true);
  const later = hubDay(D, [{ atMs: t("10:00"), matched: false }, { atMs: t("10:45"), matched: true }], false, t("11:00"), S);
  assert.equal(later.owesMismatch, true);
  assert.equal(later.status, "matched");
});

test("pasting again doesn't move the 30 minutes", () => {
  const pastes = [{ atMs: t("10:00"), matched: false }, { atMs: t("10:20"), matched: false }];
  const day = hubDay(D, pastes, false, t("10:31"), S);
  assert.equal(day.fixByMs, t("10:30")); assert.equal(day.owesMismatch, true);
});

test("the system corrected to her count counts as fixed", () => {
  const day = hubDay(D, [{ atMs: t("10:00"), matched: false }], true, t("10:30"), S);
  assert.equal(day.status, "matched"); assert.equal(day.owesMismatch, false);
});

test("Sundays, days off and days before the start owe nothing", () => {
  assert.equal(hubDay("2026-12-13", [], false, t("13:00", "2026-12-13"), S).status, "rest");
  assert.equal(hubDay("2026-12-25", [], false, t("13:00", "2026-12-25"), S).owesMissed, false);
  assert.equal(hubDay("2026-12-05", [], false, t("13:00", "2026-12-05"), S).owesMissed, false);
});

test("a working day before the start is practice: real statuses, no charges", () => {
  const before = hubDay("2026-12-02", [], false, t("10:00", "2026-12-02"), S);
  assert.equal(before.status, "todo");
  const after = hubDay("2026-12-02", [], false, t("13:00", "2026-12-02"), S);
  assert.equal(after.status, "missed"); assert.equal(after.owesMissed, false);
  const bad = hubDay("2026-12-02", [{ atMs: t("10:00", "2026-12-02"), matched: false }], false, t("11:00", "2026-12-02"), S);
  assert.equal(bad.status, "not_fixed"); assert.equal(bad.owesMismatch, false);
});

test("a hub that wasn't holding stock at the deadline is not due", () => {
  const day = hubDay(D, [], false, t("14:00"), S, false);
  assert.equal(day.status, "not_due"); assert.equal(day.owesMissed, false);
});
