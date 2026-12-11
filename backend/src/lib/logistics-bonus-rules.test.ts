import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_BONUS_SETTINGS, chargeDays, cleanBonusSettings, deadlineFor, weekStatements, weeksUpTo } from "./logistics-bonus-rules.js";

const S = { ...DEFAULT_BONUS_SETTINGS };
const at = (iso: string) => Date.parse(iso);

test("a delivery is due 8 AM the next working day", () => {
  // Tue 8 Dec, 3 PM Lagos → Wed 9 Dec 8 AM.
  assert.equal(deadlineFor(at("2026-12-08T15:00:00+01:00"), S).dateKey, "2026-12-09");
  // Saturday → Monday (Sunday never counts).
  assert.equal(deadlineFor(at("2026-12-12T11:00:00+01:00"), S).dateKey, "2026-12-14");
  // Thu 24 Dec → Mon 28 Dec (25, 26 off, 27 Sunday).
  assert.equal(deadlineFor(at("2026-12-24T11:00:00+01:00"), S).dateKey, "2026-12-28");
  // 11:30 PM UTC on Tue is already Wed in Lagos → due Thu.
  assert.equal(deadlineFor(at("2026-12-08T23:30:00Z"), S).dateKey, "2026-12-10");
});

test("logged before 10 AM: nothing owed (due 9 AM, charged 10 AM)", () => {
  assert.deepEqual(chargeDays(at("2026-12-08T15:00:00+01:00"), at("2026-12-09T08:59:00+01:00"), S), []);
  assert.deepEqual(chargeDays(at("2026-12-08T15:00:00+01:00"), at("2026-12-09T09:59:00+01:00"), S), []);
  assert.deepEqual(chargeDays(at("2026-12-08T15:00:00+01:00"), at("2026-12-09T10:00:00+01:00"), S), ["2026-12-09"]);
  const d = deadlineFor(at("2026-12-08T15:00:00+01:00"), S);
  assert.equal(d.ms, at("2026-12-09T09:00:00+01:00")); assert.equal(d.chargeMs, at("2026-12-09T10:00:00+01:00"));
});

test("charged at 10 AM on the due day and again each working morning until logged", () => {
  const delivered = at("2026-12-10T15:00:00+01:00"); // Thu
  // Logged Fri 9 AM: due then, not charged yet.
  assert.deepEqual(chargeDays(delivered, at("2026-12-11T09:00:00+01:00"), S), []);
  // Logged Fri 11 AM: one charge (Fri 10 AM).
  assert.deepEqual(chargeDays(delivered, at("2026-12-11T11:00:00+01:00"), S), ["2026-12-11"]);
  // Logged Mon 9:30 AM: Fri + Sat (Sunday skipped, Monday's 10 AM not reached).
  assert.deepEqual(chargeDays(delivered, at("2026-12-14T09:30:00+01:00"), S), ["2026-12-11", "2026-12-12"]);
  // Logged Mon 10:00 AM exactly: Monday counts too.
  assert.deepEqual(chargeDays(delivered, at("2026-12-14T10:00:00+01:00"), S), ["2026-12-11", "2026-12-12", "2026-12-14"]);
});

test("nothing delivered before the start day is charged", () => {
  assert.deepEqual(chargeDays(at("2026-12-05T10:00:00+01:00"), at("2026-12-20T10:00:00+01:00"), S), []);
  assert.equal(chargeDays(at("2026-12-07T10:00:00+01:00"), at("2026-12-08T10:00:00+01:00"), S).length, 1);
  assert.equal(chargeDays(at("2026-12-07T10:00:00+01:00"), at("2026-12-08T09:30:00+01:00"), S).length, 0);
});

test("a week below zero is owed and comes off the next weeks until paid", () => {
  const weeks = ["2026-12-06", "2026-12-13", "2026-12-20"];
  const charges = new Map([
    ["2026-12-06", { lateLog: 9000, waybill: 500 }],   // 7,500 − 9,500 = −2,000
    ["2026-12-13", { lateLog: 6000, waybill: 0 }],     // 7,500 − 2,000 − 6,000 = −500
    ["2026-12-20", { lateLog: 1000, waybill: 0 }]      // 7,500 − 500 − 1,000 = 6,000
  ]);
  const out = weekStatements(weeks, charges, 7500);
  assert.deepEqual(out.map((w) => [w.broughtForward, w.net, w.payout, w.carriedForward]), [
    [0, -2000, 0, 2000],
    [2000, -500, 0, 500],
    [500, 6000, 6000, 0]
  ]);
});

test("a clean week pays the full bonus", () => {
  const [week] = weekStatements(["2026-12-06"], new Map(), 7500);
  assert.equal(week.payout, 7500);
  assert.equal(week.weekEnd, "2026-12-12");
});

test("weeks run from the start day's Sunday to this week", () => {
  assert.deepEqual(weeksUpTo("2026-12-07", "2026-12-21"), ["2026-12-06", "2026-12-13", "2026-12-20"]);
});

test("settings clean up bad values", () => {
  const s = cleanBonusSettings({ weekly_amount: -5, per_piece: "70", deadline_hour: 30, days_off: ["2026-12-25", "junk"], charges_from: "soon" });
  assert.equal(s.weeklyAmount, 7500);
  assert.equal(s.perPiece, 70);
  assert.equal(s.deadlineHour, 9);
  assert.equal(s.chargeHour, 10);
  assert.equal(cleanBonusSettings({ deadline_hour: 11, charge_hour: 10 }).chargeHour, 11, "never charged before it is due");
  assert.deepEqual(s.daysOff, ["2026-12-25"]);
  assert.equal(s.chargesFrom, "2026-12-07");
});

test("waybill checks and the weekly review come off the week too", () => {
  const [week] = weekStatements(["2026-12-13"], new Map([["2026-12-13", { lateLog: 500, waybill: 0, stockCheck: 100, waybillCheck: 400, review: 2000 }]]), 7500);
  assert.equal(week.waybillCheckFines, 400);
  assert.equal(week.reviewDeduction, 2000);
  assert.equal(week.net, 7500 - 500 - 100 - 400 - 2000);
  assert.equal(week.payout, 4500);
});

test("new settings default to the 13 Dec start", () => {
  const s = cleanBonusSettings({});
  assert.equal(s.reviewDeduction, 1000);
  assert.equal(s.waybillCheckAmount, 200);
  assert.equal(s.reviewFrom, "2026-12-13");
  assert.equal(s.waybillChecksFrom, "2026-12-13");
  assert.equal(cleanBonusSettings({ review_deduction: 500, waybill_check_amount: 300 }).reviewDeduction, 500);
});
