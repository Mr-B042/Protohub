import { test } from "node:test";
import assert from "node:assert/strict";
import { capitalOf, changeVsLastWeek, extraStockValue, healthStatus, profitSplit } from "./stock-health-model.js";

const lines = { monthsToCover: 1, overstockMonths: 1.5 };

test("months held decides the status (design 3 rows)", () => {
  assert.deepEqual(healthStatus({ held: 1200, soldPerMonth: 410, ...lines }), { status: "overstocked", monthsHeld: 2.9 });
  assert.deepEqual(healthStatus({ held: 550, soldPerMonth: 1000, ...lines }), { status: "buy_soon", monthsHeld: 0.6 });
  assert.deepEqual(healthStatus({ held: 640, soldPerMonth: 520, ...lines }), { status: "healthy", monthsHeld: 1.2 });
});

test("stock that does not sell is its own status; nothing held and nothing sold is buy soon", () => {
  assert.deepEqual(healthStatus({ held: 30, soldPerMonth: 0, ...lines }), { status: "not_selling", monthsHeld: null });
  assert.equal(healthStatus({ held: 0, soldPerMonth: 0, ...lines }).status, "buy_soon");
});

test("extra stock = pieces above 1.5 months of sales, at cost", () => {
  assert.deepEqual(extraStockValue({ held: 1200, soldPerMonth: 410, overstockMonths: 1.5, unitCost: 6000 }), { pieces: 585, value: 3_510_000 });
  assert.deepEqual(extraStockValue({ held: 500, soldPerMonth: 410, overstockMonths: 1.5, unitCost: 6000 }), { pieces: 0, value: 0 });
  assert.deepEqual(extraStockValue({ held: 30, soldPerMonth: 0, overstockMonths: 1.5, unitCost: 100 }), { pieces: 30, value: 3000 });
});

test("design: ₦2.1m profit, ₦800k in extra stock, ₦1.3m in cash", () => {
  assert.deepEqual(profitSplit(2_100_000, 800_000), { profit: 2_100_000, inExtraStock: 800_000, inCash: 1_300_000 });
});

test("extra stock never takes more than the profit; a loss has nothing to split", () => {
  assert.deepEqual(profitSplit(500_000, 900_000), { profit: 500_000, inExtraStock: 500_000, inCash: 0 });
  assert.deepEqual(profitSplit(-200_000, 900_000), { profit: -200_000, inExtraStock: 0, inCash: 0 });
});

test("capital = stock + fund + with agents, and the change against last week", () => {
  assert.equal(capitalOf({ stockValue: 18_200_000, fund: 8_400_000, withAgents: 3_100_000 }), 29_700_000);
  const weeks = [
    { weekStart: "2026-11-22", stockValue: 0, fund: 0, withAgents: 0, total: 29_100_000 },
    { weekStart: "2026-11-29", stockValue: 0, fund: 0, withAgents: 0, total: 29_700_000 }
  ];
  assert.equal(changeVsLastWeek(weeks, "2026-11-29"), 600_000);
  assert.equal(changeVsLastWeek(weeks, "2026-11-22"), null);
});
