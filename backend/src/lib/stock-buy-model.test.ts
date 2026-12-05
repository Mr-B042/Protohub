import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBuyPlan, buildBuyRow, checkBuy, fullMonthsBefore, lastDayOf, DEFAULT_BUY_SETTINGS, type BuyPlanInput } from "./stock-buy-model.js";

const input = (over: Partial<BuyPlanInput> = {}): BuyPlanInput => ({
  productId: "p", name: "Shelf", imageUrl: null, unitCost: 11500, warehouse: 0, inHubs: 0, onTheWay: 0, monthlyPieces: [1000, 1000, 1000], ...over
});

test("the video's example: need 1,000, have 500 -> buy 500", () => {
  const row = buildBuyRow(input({ warehouse: 300, inHubs: 200 }), DEFAULT_BUY_SETTINGS);
  assert.equal(row.need, 1000);
  assert.equal(row.alreadyHave, 500);
  assert.equal(row.safeToBuy, 500);
  assert.equal(row.cost, 500 * 11500);
  assert.equal(row.status, "buy");
});

test("on the way counts as already have, so it is not bought twice", () => {
  const row = buildBuyRow(input({ warehouse: 300, inHubs: 200, onTheWay: 500 }), DEFAULT_BUY_SETTINGS);
  assert.equal(row.safeToBuy, 0);
  assert.equal(row.status, "enough");
});

test("more than 1.5 months held is overstocked and buys nothing", () => {
  const row = buildBuyRow(input({ monthlyPieces: [400, 400, 400], warehouse: 900, inHubs: 300 }), DEFAULT_BUY_SETTINGS);
  assert.equal(row.monthsHeld, 3);
  assert.equal(row.safeToBuy, 0);
  assert.equal(row.status, "overstocked");
});

test("stock that sold nothing is 'not selling', with no months figure", () => {
  const row = buildBuyRow(input({ monthlyPieces: [0, 0, 0], warehouse: 50 }), DEFAULT_BUY_SETTINGS);
  assert.equal(row.status, "not_selling");
  assert.equal(row.monthsHeld, null);
  assert.equal(row.safeToBuy, 0);
});

test("months to cover scales the need", () => {
  const row = buildBuyRow(input({ warehouse: 500 }), { ...DEFAULT_BUY_SETTINGS, monthsToCover: 1.5, overstockMonths: 2 });
  assert.equal(row.need, 1500);
  assert.equal(row.safeToBuy, 1000);
});

test("plan drops products neither held nor sold, puts buys first, totals add up", () => {
  const plan = buildBuyPlan([
    input({ productId: "dead", name: "Dead", monthlyPieces: [0, 0, 0] }),
    input({ productId: "over", name: "Over", monthlyPieces: [100, 100, 100], warehouse: 400, unitCost: 1000 }),
    input({ productId: "buy", name: "Buy", warehouse: 500 })
  ], DEFAULT_BUY_SETTINGS);
  assert.deepEqual(plan.rows.map((r) => r.productId), ["buy", "over"]);
  assert.equal(plan.totals.safeToBuyCost, 500 * 11500);
  assert.equal(plan.totals.piecesHeld, 900);
  assert.equal(plan.totals.heldAtCost, 500 * 11500 + 400 * 1000);
  assert.equal(plan.totals.productsToBuy, 1);
  assert.equal(plan.totals.overstocked, 1);
});

test("buying 2,000 when 500 is safe: 1,500 extra, its cost and months to sell", () => {
  const check = checkBuy({ pieces: 2000, costPerPiece: 11500, safeToBuy: 500, soldPerMonth: 750 });
  assert.equal(check.extraPieces, 1500);
  assert.equal(check.extraCost, 17250000);
  assert.equal(check.extraMonths, 2);
  assert.equal(checkBuy({ pieces: 400, costPerPiece: 1, safeToBuy: 500, soldPerMonth: 10 }).extraPieces, 0);
});

test("full months are the ones before today's month, across a year end", () => {
  assert.deepEqual(fullMonthsBefore("2027-01-06", 3), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(fullMonthsBefore("2026-12-05", 1), ["2026-11"]);
  assert.equal(lastDayOf("2026-02"), "2026-02-28");
  assert.equal(lastDayOf("2026-12"), "2026-12-31");
});
