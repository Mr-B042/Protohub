import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/profit-share-bonus.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const M = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const rep = (over = {}) => ({
  repId: "bola", name: "Bola", placed: 60, delivered: 39, deliveredProfit: 780000, adCost: 450000,
  addOnProfit: 0, addOnOrders: 0, lateProfit: 0, lateOrders: 0, monthlySalary: 70000, ...over
});

// The rules page example: 60 orders, 39 delivered (65%), ₦780,000 profit − ₦450,000 ads.
test("rules page example: 2.75% of ₦330,000 = ₦9,075", () => {
  const r = M.repNewPay(rep(), 65);
  assert.equal(r.profitAfterAds, 330000);
  assert.equal(r.base, 9075);
  assert.equal(r.total, 9075);
});

test("base share steps by delivery rate", () => {
  assert.deepEqual([75, 70, 69.9, 65, 64.9, 60, 59.9, 55, 54.9].map(M.repBaseShare), [0.0375, 0.0375, 0.0275, 0.0275, 0.015, 0.015, 0.005, 0.005, 0]);
});

test("add-on share rises with the add-on rate", () => {
  assert.deepEqual([0, 7.9, 8, 11.9, 12, 15.9, 16, 40].map(M.repAddOnShare), [0.15, 0.15, 0.2, 0.2, 0.25, 0.25, 0.3, 0.3]);
});

test("Ada's case-study week: 72%, 6 add-ons worth ₦98,000, capped at 8% = ₦34,800", () => {
  const r = M.repNewPay(rep({ placed: 50, delivered: 36, deliveredProfit: 810000, adCost: 375000, addOnProfit: 98000, addOnOrders: 6 }), 72);
  assert.equal(r.profitAfterAds, 435000);
  assert.equal(r.base, Math.round(0.0375 * (435000 - 98000)));
  assert.equal(r.addOnShare, 0.3); // 6 of 36 = 16.7%
  assert.equal(r.addOns, 29400);
  assert.equal(r.cap, 34800);
  assert.equal(r.capped, true);
  assert.equal(r.total, 34800);
});

test("55–59%: 0.5% base, add-ons at half of the basic 15%", () => {
  const r = M.repNewPay(rep({ placed: 50, delivered: 29, deliveredProfit: 678000, adCost: 375000, addOnProfit: 98000, addOnOrders: 6 }), 58);
  assert.equal(r.base, Math.round(0.005 * (303000 - 98000)));
  assert.equal(r.addOns, 7350);
  assert.equal(r.total, 1025 + 7350);
});

test("under 55%: nothing", () => {
  const r = M.repNewPay(rep({ addOnProfit: 98000, addOnOrders: 6 }), 52);
  assert.equal(r.total, 0);
});

test("salary gate: profit after ads below the weekly salary pays nothing", () => {
  const weekly = M.weeklySalaryOf(70000); // 16,154
  assert.equal(Math.round(weekly), 16154);
  const r = M.repNewPay(rep({ deliveredProfit: 450000 + 16000 }), 72);
  assert.equal(r.gateMet, false);
  assert.equal(r.total, 0);
});

test("late deliveries pay at this week's base share, no second ad cost", () => {
  const r = M.repNewPay(rep({ lateProfit: 100000, lateOrders: 4 }), 65);
  assert.equal(r.late, 2750);
  assert.equal(r.total, 9075 + 2750);
});

test("manager: team share on profit minus add-ons, add-on growth, weakest-rep bonus, 7% cap", () => {
  const m = M.managerNewPay({
    rate: 69, teamProfitAfterAds: 1440000, teamAddOnProfit: 200000, previousAddOnProfit: [150000, 150000, 150000, 150000],
    reps: [{ name: "A", rate: 72, placed: 60 }, { name: "B", rate: 57, placed: 40 }]
  });
  assert.equal(m.teamShare, Math.round(0.022 * 1240000));
  assert.equal(m.addOns, Math.round(0.03 * 200000 + 0.1 * 50000));
  assert.equal(m.weakestBonus, 15000);
  assert.equal(m.total, Math.min(m.teamShare + m.addOns + 15000, Math.round(0.07 * 1440000)));
});

test("manager: a rep with under 10 orders counts as under 55%", () => {
  const m = M.managerNewPay({ rate: 66, teamProfitAfterAds: 1000000, teamAddOnProfit: 0, previousAddOnProfit: [], reps: [{ name: "A", rate: 70, placed: 50 }, { name: "New", rate: 80, placed: 6 }] });
  assert.equal(m.weakestBonus, 0);
  assert.equal(m.weakestName, "New");
});

test("manager 55–59%: add-ons at half of 3%, no growth part", () => {
  const m = M.managerNewPay({ rate: 57, teamProfitAfterAds: 900000, teamAddOnProfit: 100000, previousAddOnProfit: [0, 0, 0, 0], reps: [] });
  assert.equal(m.share, 0.004);
  assert.equal(m.addOns, 1500);
});

// ── Step 3: paying on the new rules ─────────────────────────────────────────

test("the server's copy of the new-rules maths is word for word the same", async () => {
  const server = await readFile(new URL("../backend/src/lib/profit-share-bonus.ts", import.meta.url), "utf8");
  assert.equal(server, source);
});

const oldTotals = (over = {}) => ({
  orders: 60, delivered: 39, deliveryRate: 65, baseBonus: 7800, upsellBonus: 2400, crossSellBonus: 1500, deliveryBonus: 11700,
  bonusBeforeRateCut: 9000, rateCut: 300, rateCutLabel: "60–64%: extras half", adjustments: 0, reviewBonus: 0, fines: 0, carriedFines: 0,
  finalBonus: 23400, unpaidFines: 0, systemFinalBonus: 23400, payoutChange: 0, ...over
});

test("report lines on the new rules: old extras go, profit share and add-on share come in", () => {
  const pay = M.repNewPay(rep({ addOnProfit: 40000, addOnOrders: 4, lateProfit: 20000 }), 65);
  const t = M.newRulesReportTotals(oldTotals({ reviewBonus: 500, adjustments: 200, fines: 1000, carriedFines: 100 }), pay);
  assert.equal(t.upsellBonus, 0);
  assert.equal(t.deliveryBonus, 0);
  assert.equal(t.baseBonus, pay.base + pay.late);
  assert.equal(t.crossSellBonus, pay.addOns);
  assert.equal(t.baseBonus + t.crossSellBonus, pay.total);
  assert.equal(t.rateCut, 0);
  assert.equal(t.rateCutLabel, undefined);
  assert.equal(t.finalBonus, pay.total + 500 + 200 - 1000 - 100);
  assert.equal(t.unpaidFines, 0);
  assert.equal(t.systemFinalBonus, undefined);
  assert.equal(t.payoutChange, undefined);
  // Untouched figures stay.
  assert.equal(t.orders, 60);
  assert.equal(t.deliveryRate, 65);
});

test("report lines under the 8% limit still add up to the bonus", () => {
  // Tiny profit after ads with big add-ons: the limit bites.
  const pay = M.repNewPay(rep({ deliveredProfit: 500000, adCost: 420000, addOnProfit: 70000, addOnOrders: 20 }), 72);
  assert.equal(pay.capped, true);
  const t = M.newRulesReportTotals(oldTotals({ deliveryRate: 72 }), pay);
  assert.equal(t.baseBonus + t.crossSellBonus, pay.total);
  assert.equal(t.rateCut, pay.beforeCap - pay.total);
  assert.equal(t.rateCutLabel, "8% limit");
  assert.equal(t.bonusBeforeRateCut, pay.beforeCap);
});

test("fines bigger than the bonus: nothing paid, the rest carries as unpaid fines", () => {
  const pay = M.repNewPay(rep(), 65); // ₦9,075
  const t = M.newRulesReportTotals(oldTotals({ fines: 10000, carriedFines: 500 }), pay);
  assert.equal(t.finalBonus, 0);
  assert.equal(t.unpaidFines, 10000 + 500 - 9075);
});

test("a whole report moves onto the new rules at its own delivery rate", () => {
  const money = rep({ addOnProfit: 30000, addOnOrders: 6 });
  const snap = { repId: "bola", totals: oldTotals({ deliveryRate: 70 }), orders: [] };
  const out = M.withNewRulesPay(snap, money);
  assert.equal(out.rules, M.NEW_RULES_ID);
  assert.equal(out.newRules.pay.rate, 70);
  assert.deepEqual(out.newRules.money, money);
  assert.equal(out.totals.baseBonus + out.totals.crossSellBonus, M.repNewPay(money, 70).total);
  assert.equal(snap.totals.baseBonus, 7800, "the original snapshot is not changed");
});

test("a rep with no orders shows the new rules at nothing", () => {
  const out = M.withNewRulesPay({ totals: oldTotals({ deliveryRate: 0, reviewBonus: 800 }) }, M.emptyRepWeek("ada", "Ada", 70000));
  assert.equal(out.newRules.pay.total, 0);
  assert.equal(out.totals.finalBonus, 800, "review bonus still paid");
});

test("manager snapshot: same total as the manager maths, parts add up, old shape kept", () => {
  const reps = [
    rep({ repId: "a", name: "Ada", placed: 60, delivered: 44, deliveredProfit: 900000, adCost: 400000, addOnProfit: 60000, addOnOrders: 8 }),
    rep({ repId: "b", name: "Bola", placed: 40, delivered: 26, deliveredProfit: 520000, adCost: 300000, addOnProfit: 20000, addOnOrders: 2 })
  ];
  const repRates = { a: 73, b: 65 };
  const snap = M.managerNewRulesSnapshot({ teamRate: 70, reps, repRates, previousAddOnProfit: [50000, 60000, 70000, 60000] });
  const direct = M.managerNewPay({
    rate: 70,
    teamProfitAfterAds: reps.reduce((s, r) => s + M.repNewPay(r, repRates[r.repId]).profitAfterAds, 0),
    teamAddOnProfit: 80000, previousAddOnProfit: [50000, 60000, 70000, 60000],
    reps: reps.map((r) => ({ name: r.name, rate: repRates[r.repId], placed: r.placed }))
  });
  assert.equal(snap.total, direct.total);
  assert.equal(snap.performanceBonus + snap.supportBonus + snap.upsellBonus, snap.total);
  assert.equal(snap.deliveryRate, 70);
  assert.equal(snap.rules, M.NEW_RULES_ID);
  // Weakest rep at 65%: ₦30,000, scaled with the other parts because the 7% limit bites here.
  assert.equal(direct.weakestBonus, 30000);
  assert.equal(direct.capped, true);
  assert.equal(snap.supportBonus, Math.round(30000 * (direct.total / direct.beforeCap)));
  assert.equal(snap.newRules.capped, true);
  assert.equal(typeof snap.performanceNote, "string");
});
