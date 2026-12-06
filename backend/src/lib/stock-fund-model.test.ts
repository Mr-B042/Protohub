import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, fundHistory, splitBuy, splitWeek, stockShareOfPayment, sundayOf } from "./stock-fund-model.js";

test("full payment carries the order's whole product cost", () => {
  assert.equal(stockShareOfPayment({ delta: 25000, orderAmount: 25000, orderCogs: 8000 }), 8000);
});

test("a part payment carries its share; a correction takes its share back", () => {
  assert.equal(stockShareOfPayment({ delta: 12500, orderAmount: 25000, orderCogs: 8000 }), 4000);
  assert.equal(stockShareOfPayment({ delta: -12500, orderAmount: 25000, orderCogs: 8000 }), -4000);
});

test("the agent's kept delivery fee: paying amount − fee is a FULL payment", () => {
  // ₦25,500 order, agent keeps ₦5,000, pays in ₦20,500: all ₦8,000 of goods came back.
  assert.equal(stockShareOfPayment({ delta: 20500, orderAmount: 25500, orderCogs: 8000, agentFee: 5000 }), 8000);
  // Half of what was due is half the goods.
  assert.equal(stockShareOfPayment({ delta: 10250, orderAmount: 25500, orderCogs: 8000, agentFee: 5000 }), 4000);
  // A fee as big as the order is not a fee to net off.
  assert.equal(stockShareOfPayment({ delta: 5000, orderAmount: 5000, orderCogs: 2000, agentFee: 5000 }), 2000);
  // Paying more than due never carries more than the goods' cost.
  assert.equal(stockShareOfPayment({ delta: 25500, orderAmount: 25500, orderCogs: 8000, agentFee: 5000 }), 8000);
});

test("never more stock money than the payment itself", () => {
  assert.equal(stockShareOfPayment({ delta: 5000, orderAmount: 5000, orderCogs: 9000 }), 5000);
  assert.equal(stockShareOfPayment({ delta: 3000, orderAmount: 0, orderCogs: 9000 }), 3000);
  assert.equal(stockShareOfPayment({ delta: 3000, orderAmount: 3000, orderCogs: 0 }), 0);
});

test("the design's week: ₦4m in, ₦1.92m stock, ₦1.47m costs, ₦610k profit", () => {
  const split = splitWeek([
    { delta: 2_000_000, orderAmount: 2_000_000, orderCogs: 960_000, missingCost: false },
    { delta: 2_000_000, orderAmount: 2_000_000, orderCogs: 960_000, missingCost: true }
  ], 1_470_000);
  assert.deepEqual(split, { cashIn: 4_000_000, stockMoney: 1_920_000, runningCosts: 1_470_000, profit: 610_000, payments: 2, paymentsMissingCost: 1 });
});

test("a week of only corrections has no negative stock money", () => {
  assert.equal(splitWeek([{ delta: -1000, orderAmount: 1000, orderCogs: 500, missingCost: false }], 0).stockMoney, 0);
});

test("a buy is paid from the fund first, the rest from profit", () => {
  assert.deepEqual(splitBuy(23_000_000, 8_400_000), { fundPaid: 8_400_000, profitPaid: 14_600_000 });
  assert.deepEqual(splitBuy(5_000, 8_400_000), { fundPaid: 5_000, profitPaid: 0 });
  assert.deepEqual(splitBuy(5_000, -200), { fundPaid: 0, profitPaid: 5_000 });
});

test("history runs oldest-first, shows newest first, and profit never enters the balance", () => {
  const { balance, rows } = fundHistory({
    openingAmount: 10_000_000, startedOn: "2026-12-01",
    moves: [{ weekStart: "2026-11-29", amount: 1_750_000, movedOn: "2026-12-06", expectedAmount: 1_750_000, createdByName: "Bright" }],
    buys: [
      { id: "b1", boughtOn: "2026-12-03", createdAt: "t1", productName: "Shelf", pieces: 500, fundPaid: 5_750_000, profitPaid: 0, extraReason: null },
      { id: "b2", boughtOn: "2026-12-04", createdAt: "t2", productName: "Hook", pieces: 2000, fundPaid: 4_250_000, profitPaid: 2_000_000, extraReason: "launch_push" },
      { id: "old", boughtOn: "2026-11-20", createdAt: "t0", productName: "Old", pieces: 1, fundPaid: 999, profitPaid: 0, extraReason: null }
    ]
  });
  assert.equal(balance, 1_750_000);
  assert.deepEqual(rows.map((r) => [r.kind, r.balance]), [["move", 1_750_000], ["profit", 0], ["buy", 4_250_000], ["opening", 10_000_000]]);
  assert.equal(rows[1].fromProfit, 2_000_000);
});

test("Sunday weeks", () => {
  assert.equal(sundayOf("2026-12-05"), "2026-11-29");
  assert.equal(sundayOf("2026-11-29"), "2026-11-29");
  assert.equal(addDays("2026-11-29", 6), "2026-12-05");
});

test("automatic fund: stock money in, received warehouse waybills out, running balance by Sunday week", async () => {
  const { autoFundWeeks } = await import("./stock-fund-model.js");
  const r = autoFundWeeks({
    start: "2026-11-01", today: "2026-11-18",
    ins: [{ day: "2026-11-02", stock: 100_000 }, { day: "2026-11-09", stock: 50_000 }, { day: "2026-10-30", stock: 999 }],
    outs: [
      { day: "2026-11-03", value: 30_000, pieces: 3, waybillId: "WB-1" },
      { day: "2026-11-03", value: 10_000, pieces: 1, waybillId: "WB-1" },
      { day: "2026-11-16", value: 200_000, pieces: 20, waybillId: "WB-2" }
    ]
  });
  assert.deepEqual(r.weeks.map((w) => [w.weekStart, w.stockIn, w.stockOut, w.waybills, w.balance]), [
    ["2026-11-01", 100_000, 40_000, 1, 60_000],
    ["2026-11-08", 50_000, 0, 0, 110_000],
    ["2026-11-15", 0, 200_000, 1, -90_000]
  ]);
  assert.equal(r.balance, -90_000);
  assert.equal(r.totalIn, 150_000);
  assert.equal(r.totalOut, 240_000);
});
