import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/pages/finance-intel/model.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const M = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const TODAY = "2026-12-06"; // a Sunday

test("weeks run Sunday to Saturday", () => {
  assert.deepEqual(M.presetPeriod("thisWeek", TODAY), { kind: "week", from: "2026-12-06", to: "2026-12-12" });
  assert.deepEqual(M.presetPeriod("lastWeek", "2026-12-09"), { kind: "week", from: "2026-11-29", to: "2026-12-05" });
  assert.deepEqual(M.presetPeriod("lastMonth", TODAY), { kind: "month", from: "2026-11-01", to: "2026-11-30" });
});

test("‹ › moves by a day, a week or a month", () => {
  assert.deepEqual(M.shiftPeriod({ kind: "day", from: TODAY, to: TODAY }, -1), { kind: "day", from: "2026-12-05", to: "2026-12-05" });
  assert.deepEqual(M.shiftPeriod({ kind: "month", from: "2026-12-01", to: "2026-12-31" }, -1), { kind: "month", from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(M.shiftPeriod({ kind: "custom", from: "2026-12-01", to: "2026-12-03" }, 1), { kind: "custom", from: "2026-12-04", to: "2026-12-06" });
});

test("comparisons are like for like", () => {
  // A running month compares with the same number of days of last month.
  assert.deepEqual(M.comparePeriod({ kind: "month", from: "2026-12-01", to: "2026-12-31" }, TODAY).period, { kind: "month", from: "2026-11-01", to: "2026-11-06" });
  // A day compares with the same weekday last week.
  assert.deepEqual(M.comparePeriod({ kind: "day", from: TODAY, to: TODAY }, TODAY).period, { kind: "day", from: "2026-11-29", to: "2026-11-29" });
});

const stock = {
  start: "2026-09-01", today: TODAY,
  now: [{ productId: "A", name: "A", warehouse: 50, hubs: 30, inTransit: 20 }],
  moves: [
    { date: "2026-09-01", productId: "A", received: 0, delivered: 10, toAgents: 0, toWarehouse: 0, adjust: 0 },
    { date: "2026-12-05", productId: "A", received: 40, delivered: 5, toAgents: 25, toWarehouse: 0, adjust: -2 }
  ],
  openBuys: [{ productId: "A", pieces: 10, cost: 1000, boughtOn: "2026-12-01" }],
  remitted: []
};

test("stock adds up: opening + received − delivered ± corrections = closing", () => {
  const s = M.stockSnapshot(stock, { kind: "day", from: "2026-12-05", to: "2026-12-05" });
  assert.equal(s.closing, 100);
  assert.equal(s.opening, 100 - 40 + 5 + 2);
  assert.equal(s.toAgents, 25);
  assert.equal(s.opening + s.received - s.delivered + s.adjust, s.closing);
  assert.equal(s.known, true);
  assert.equal(M.stockSnapshot(stock, { kind: "month", from: "2026-08-01", to: "2026-08-31" }).known, false);
});

test("money put into stock against cost recovered by deliveries", () => {
  const orders = [
    { id: "1", status: "Delivered", amount: 0, productId: "A", productName: "A", createdKey: "2026-11-01", deliveredKey: "2026-11-20", state: "", agentId: null, agentName: "", lines: [{ productId: "A", qty: 4 }], units: 4, cogs: 0, owed: 0 },
    { id: "2", status: "Delivered", amount: 0, productId: "A", productName: "A", createdKey: "2026-08-01", deliveredKey: "2026-08-02", state: "", agentId: null, agentName: "", lines: [{ productId: "A", qty: 9 }], units: 9, cogs: 0, owed: 0 }
  ];
  const r = M.recovery(stock, orders, () => 100, null);
  // Opening on 1 Sep = 100 now − (−10 + 33) = 77 pieces.
  assert.equal(r.openingPieces, 77);
  assert.equal(r.investment, 77 * 100 + 40 * 100 + 1000);
  // Only deliveries from 1 Sep count.
  assert.equal(r.recovered, 400);
  assert.equal(r.unrecovered, r.investment - 400);
  assert.equal(r.last28, 400);
});

test("cohort keeps pending apart from failed", () => {
  const o = (id, status) => ({ id, status, amount: 0, productId: "A", productName: "A", createdKey: TODAY, deliveredKey: status === "Delivered" ? TODAY : "", state: "", agentId: null, agentName: "", lines: [], units: 0, cogs: 0, owed: 0 });
  const c = M.cohort([o("1", "Delivered"), o("2", "Failed"), o("3", "Confirmed"), o("4", "Delivered")], { kind: "day", from: TODAY, to: TODAY }, {});
  assert.deepEqual({ ...c }, { placed: 4, delivered: 2, failed: 1, pending: 1, rate: 50 });
});

const ord = (over) => ({ id: "x", status: "Delivered", amount: 10000, productId: "A", productName: "A", createdKey: "2026-12-01", deliveredKey: "2026-12-02", state: "Lagos", agentId: "g1", agentName: "G1", lines: [{ productId: "A", qty: 1 }], units: 1, cogs: 4000, owed: 0, fee: 2000, remitted: 0, paid: false, ...over });

test("cash due nets off the agent's recorded fee; Paid is fully paid", () => {
  assert.equal(M.dueOn(ord({})), 8000);
  assert.equal(M.dueOn(ord({ fee: 0 })), 10000);
  assert.equal(M.paidOn(ord({ remitted: 3000 })), 3000);
  assert.equal(M.paidOn(ord({ paid: true })), 8000);
});

test("due dates and aging", () => {
  assert.equal(M.dueDate("2026-12-02", false), "2026-12-04");
  assert.equal(M.dueDate("2026-11-20", true), "2026-12-05");
  assert.equal(M.agingOf(0), "Not yet due");
  assert.equal(M.agingOf(5), "4–7 days");
  assert.equal(M.agingOf(20), "15+ days");
  // Delivered 2 Dec, due 4 Dec: on 6 Dec it is 2 days late.
  assert.equal(M.daysLate(ord({ owed: 8000 }), false, "2026-12-06"), 2);
});

test("agent table: holding, overdue, remittance rate and status", () => {
  const orders = [ord({ id: "1", owed: 8000 }), ord({ id: "2", paid: true }), ord({ id: "3", status: "Dispatched", deliveredKey: "" })];
  const rows = M.agentTable({ orders, agents: [{ id: "g1", name: "Hub" }], stock: null, period: { kind: "week", from: "2026-11-29", to: "2026-12-05" }, filter: {}, today: "2026-12-06", unitCost: () => 0 });
  const r = rows[0];
  assert.equal(r.holding, 8000);
  assert.equal(r.overdue, 8000);
  assert.equal(r.remitRate, 50);
  assert.equal(r.pending, 1);
  assert.equal(r.status, "Critical"); // overdue and remittance rate below 60%
});

test("decisions never scale on thin or immature data", () => {
  const base = { productId: "A", name: "A", placed: 30, delivered: 22, rate: 75, units: 22, revenue: 500000, cogs: 150000, adSpend: 80000, net: 100000, margin: 20, stockLeft: 400,
    failed: 4, pending: 4, delivery: 60000, bonus: 10000, otherDirect: 0, contribution: 200000, cpo: 2667, cpd: 3636, roas: 6.25, breakEvenCpd: 12727, matureRate: 75, matureDelivered: 20, daysOfStock: 60 };
  const money = (v) => String(Math.round(v));
  assert.equal(M.decide(base, money).verdict, "Scale");
  assert.equal(M.decide({ ...base, placed: 3, delivered: 2 }, money).verdict, "Insufficient Data");
  assert.equal(M.decide({ ...base, pending: 20 }, money).verdict, "Awaiting Delivery Outcomes");
  assert.equal(M.decide({ ...base, contribution: -5000, cpd: 15000 }, money).verdict, "Pause");
  assert.equal(M.decide({ ...base, daysOfStock: 3 }, money).verdict, "Restock");
  assert.equal(M.decide({ ...base, cpd: 13000 }, money).verdict, "Optimize");
});

test("forecast states its scenarios", () => {
  const base = M.forecast({ today: "2026-12-06", recentIn: [100, 100], recentOut: [50, 50], opening: 1000, scenario: "base" });
  assert.equal(base.length, 7);
  assert.equal(base[6].closing, 1000 + 7 * 50);
  const low = M.forecast({ today: "2026-12-06", recentIn: [100], recentOut: [50], opening: 0, scenario: "conservative" });
  assert.equal(Math.round(low[0].inflow), 80);
});

test("stock breakdown by product adds up, with free gifts in one line", async () => {
  const { agentSnapshot, agentSnapshotByProduct } = M;
  const stock = {
    start: "2026-09-01", today: "2026-12-22",
    hubs: [
      { agentId: "a1", productId: "rack", quantity: 40, inTransit: 5 },
      { agentId: "a1", productId: "hook", quantity: 300, inTransit: 0 },
      { agentId: "a2", productId: "glue", quantity: 20, inTransit: 0 },
      { agentId: "a2", productId: "rack", quantity: 10, inTransit: 0 }
    ],
    agentMoves: [
      { date: "2026-12-05", agentId: "a1", productId: "rack", received: 30, delivered: 12, returned: 2, sentOut: 1, adjust: 0 },
      { date: "2026-12-06", agentId: "a1", productId: "hook", received: 100, delivered: 60, returned: 0, sentOut: 0, adjust: -3 },
      { date: "2026-12-07", agentId: "a2", productId: "glue", received: 0, delivered: 8, returned: 0, sentOut: 0, adjust: 0 }
    ]
  };
  const p = { kind: "month", from: "2026-12-01", to: "2026-12-22" };
  const gift = (id) => id === "hook" || id === "glue";
  const { products, gifts } = agentSnapshotByProduct(stock, p, gift);
  assert.deepEqual(products.map((r) => r.productId), ["rack"]);
  assert.deepEqual(gifts.items.map((r) => r.productId), ["hook", "glue"]);
  const all = agentSnapshot(stock, p);
  for (const k of ["opening", "received", "delivered", "sentOut", "adjust", "closing", "onTheWay"]) {
    assert.equal(products[0][k] + gifts.total[k], all[k], k);
  }
  assert.equal(agentSnapshotByProduct(stock, p, () => false).gifts, null);
  const one = agentSnapshotByProduct(stock, p, gift, "a2");
  assert.equal(one.products[0].closing, 10);
  assert.equal(one.gifts.total.closing, 20);
});
