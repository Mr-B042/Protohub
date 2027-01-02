import test from "node:test";
import assert from "node:assert/strict";
import { addOnProfitOf, repMoneyForWeek, reportDay, type PreviewOrder } from "./profit-share-inputs.js";

const WEEK = "2027-01-03"; // Sunday; report Tuesday 12 Jan
const cost = (id: string | null | undefined) => (id === "racks" ? 9000 : id === "soap" ? 1500 : 0);
const order = (over: Partial<PreviewOrder>): PreviewOrder => ({
  id: Math.random().toString(36).slice(2), assigned_rep_id: "bola", status: "Delivered", amount: 39500, quantity: 1,
  product_id: "racks", cogs_snapshot: 9000, logistics_cost: 3500, placedKey: "2027-01-04", delivered_date: "2027-01-07", ...over
});

test("report day is the Tuesday after the week", () => {
  assert.equal(reportDay(WEEK), "2027-01-12");
});

test("placed, delivered by report day, profit and ad cost per order", () => {
  const orders = [
    order({}),
    order({ delivered_date: "2027-01-12" }), // report Tuesday still counts
    order({ delivered_date: "2027-01-13" }), // after report day: not delivered for this week
    order({ status: "Failed", delivered_date: null }),
    order({ assigned_rep_id: "kemi" })
  ];
  const { reps, adPerOrder } = repMoneyForWeek({ weekStart: WEEK, orders, placedAll: 10, adSpend: 75000, costOf: cost, repIds: ["bola", "kemi"] });
  assert.equal(adPerOrder, 7500);
  const bola = reps.find((r) => r.repId === "bola")!;
  assert.equal(bola.placed, 4);
  assert.equal(bola.delivered, 2);
  assert.equal(bola.deliveredProfit, 2 * (39500 - 9000 - 3500));
  assert.equal(bola.adCost, 4 * 7500);
  assert.equal(reps.find((r) => r.repId === "kemi")!.placed, 1);
});

test("upgrade extra profit: extra collected minus the extra pieces' cost", () => {
  // 1 → 2 racks: paid 53,200 instead of 39,500, cost 18,000 for 2 pieces.
  const a = addOnProfitOf(order({ amount: 53200, original_amount: 39500, quantity: 2, cogs_snapshot: 18000, upsell_from_qty: 1, upsell_to_qty: 2 }), cost);
  assert.equal(a.isUpsell, true);
  assert.equal(a.upsell, 13700 - 9000);
});

test("cross-sell extra profit: line price minus the pieces' cost; upsell part excludes the line", () => {
  const lines = [{ productId: "soap", amount: 14000, quantity: 3 }];
  const a = addOnProfitOf(order({ amount: 53500, original_amount: 39500, cogs_snapshot: 9000 + 4500, cross_sell_lines: lines }), cost);
  assert.equal(a.hasCrossSell, true);
  assert.equal(a.crossSell, 14000 - 4500);
  assert.equal(a.isUpsell, false);
});

test("add-on orders count only when an add-on brings ₦3,000+ extra profit", () => {
  const small = [{ productId: "soap", amount: 3500, quantity: 1 }]; // 2,000 extra
  const big = [{ productId: "soap", amount: 14000, quantity: 3 }]; // 9,500 extra
  const { reps } = repMoneyForWeek({
    weekStart: WEEK, placedAll: 2, adSpend: 0, costOf: cost, repIds: ["bola"],
    orders: [order({ cross_sell_lines: small, cogs_snapshot: 10500, amount: 43000 }), order({ cross_sell_lines: big, cogs_snapshot: 13500, amount: 53500 })]
  });
  assert.equal(reps[0].addOnOrders, 1);
  assert.equal(reps[0].addOnProfit, 2000 + 9500);
});

test("late deliveries: earlier orders delivered after their own report day land in this week", () => {
  const orders = [
    order({ placedKey: "2026-12-29", delivered_date: "2027-01-06" }), // report day was 5 Jan → late, counts here
    order({ placedKey: "2026-12-29", delivered_date: "2027-01-05" }), // on its own report day → last week's, not here
    order({ placedKey: "2026-12-20", delivered_date: "2027-01-13" }) // after this week's report day → next week
  ];
  const { reps } = repMoneyForWeek({ weekStart: WEEK, orders, placedAll: 1, adSpend: 7500, costOf: cost, repIds: ["bola"] });
  assert.equal(reps[0].lateOrders, 1);
  assert.equal(reps[0].lateProfit, 39500 - 9000 - 3500);
  assert.equal(reps[0].placed, 0);
  assert.equal(reps[0].adCost, 0);
});

test("a missing product-cost snapshot falls back to the product's cost × pieces", () => {
  const { reps } = repMoneyForWeek({ weekStart: WEEK, orders: [order({ cogs_snapshot: null, quantity: 2, amount: 53200 })], placedAll: 1, adSpend: 0, costOf: cost, repIds: ["bola"] });
  assert.equal(reps[0].deliveredProfit, 53200 - 18000 - 3500);
});
