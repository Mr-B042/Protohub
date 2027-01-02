import test from "node:test";
import assert from "node:assert/strict";
import { LAST_OLD_REPORT_DAY, legacyOrderBonusApplies, newRulesBonusByRep, newRulesWeeksForMonth } from "./profit-share-payroll.js";

test("old per-order bonus: only orders placed before 3 Jan 2027 and delivered by 5 Jan 2027", () => {
  assert.equal(LAST_OLD_REPORT_DAY, "2027-01-05");
  assert.equal(legacyOrderBonusApplies("2026-12-30", "2027-01-05"), true, "last week of 2026, delivered by its report day");
  assert.equal(legacyOrderBonusApplies("2026-12-30", "2027-01-06"), false, "late: paid on the new rules as a late delivery");
  assert.equal(legacyOrderBonusApplies("2027-01-03", "2027-01-04"), false, "placed in the first new-rules week");
  assert.equal(legacyOrderBonusApplies("2026-12-01", "2026-12-10"), true, "December stays as before");
  assert.equal(legacyOrderBonusApplies("", "2027-01-04"), false);
  assert.equal(legacyOrderBonusApplies("2026-12-30", ""), false);
});

test("new-rules weeks are paid in the month they end in, each exactly once", () => {
  assert.deepEqual(newRulesWeeksForMonth("2026-12-01", "2027-01-01"), []);
  assert.deepEqual(newRulesWeeksForMonth("2027-01-01", "2027-02-01"), ["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24"]);
  assert.deepEqual(newRulesWeeksForMonth("2027-02-01", "2027-03-01"), ["2027-01-31", "2027-02-07", "2027-02-14", "2027-02-21"]);
  const jan = new Set(newRulesWeeksForMonth("2027-01-01", "2027-02-01"));
  assert.equal(newRulesWeeksForMonth("2027-02-01", "2027-03-01").some((week) => jan.has(week)), false);
});

test("payroll pays only locked new-rules reports, and counts the ones still waiting", () => {
  const snap = (total: number) => ({ rules: "profit_share_2027", newRules: { pay: { total } } });
  const rows = [
    { rep_id: "ada", week_start: "2027-01-03", status: "locked", snapshot: snap(12000) },
    { rep_id: "ada", week_start: "2027-01-10", status: "manager_approved", snapshot: snap(9000) },
    { rep_id: "ada", week_start: "2027-01-17", status: "locked", snapshot: snap(3000.6) },
    { rep_id: "ada", week_start: "2027-01-31", status: "locked", snapshot: snap(99999) }, // February's week
    { rep_id: "bola", week_start: "2027-01-03", status: "locked", snapshot: { totals: { finalBonus: 5000 } } }, // old-rules report
    { rep_id: "bola", week_start: "2027-01-10", status: "locked", snapshot: snap(-50) }
  ];
  const byRep = newRulesBonusByRep(rows, newRulesWeeksForMonth("2027-01-01", "2027-02-01"));
  assert.equal(byRep.get("ada")?.total, 15001);
  assert.equal(byRep.get("ada")?.notLocked, 1);
  assert.deepEqual(byRep.get("ada")?.weeks.map((week) => week.weekStart), ["2027-01-03", "2027-01-10", "2027-01-17"]);
  assert.equal(byRep.get("bola")?.total, 0, "never below nothing; old-rules reports are not counted here");
  assert.equal(byRep.get("bola")?.weeks.length, 1);
});
