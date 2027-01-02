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
