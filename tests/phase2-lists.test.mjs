// Phase 2 speed work: paging maths, the agent index, and the matchMedia
// fallback. The OLD calculations below are copied from App.tsx as they were on
// main at cc04a38, so the new ones are checked against what staff saw before.
import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { pageWindow, pageItems, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } = await loadLib("paging");
const { groupByKey, groupOf } = await loadLib("group-index");
const { matchWithoutMatchMedia, minWidthFromQuery } = await loadLib("media-width");

test("paging: 25 rows by default, never more than 50", () => {
  assert.equal(DEFAULT_PAGE_SIZE, 25);
  assert.equal(MAX_PAGE_SIZE, 50);
  assert.deepEqual(pageWindow(495, 1), { page: 1, pages: 20, start: 0, end: 25, total: 495 });
  assert.deepEqual(pageWindow(495, 20), { page: 20, pages: 20, start: 475, end: 495, total: 495 });
  assert.equal(pageWindow(495, 1, 500).end - pageWindow(495, 1, 500).start, 50);
});

test("paging: a page past the end shows the last page, never a blank one", () => {
  // 51 rows on 3 pages; the last row on page 3 is completed -> 50 rows, 2 pages.
  assert.equal(pageWindow(51, 3).page, 3);
  const after = pageWindow(50, 3);
  assert.equal(after.page, 2);
  assert.equal(after.end - after.start, 25);
  // Empty list: page 1 of 1, nothing drawn, no crash.
  assert.deepEqual(pageWindow(0, 4), { page: 1, pages: 1, start: 0, end: 0, total: 0 });
  // Junk page numbers fall back to page 1.
  assert.equal(pageWindow(30, 0).page, 1);
  assert.equal(pageWindow(30, Number.NaN).page, 1);
});

test("paging: search runs on the FULL list, then pages; counts stay full", () => {
  const all = Array.from({ length: 495 }, (_, i) => ({ id: `a${i}`, agent: i % 7 === 0 ? "Kemi Test" : "Ola Sample" }));
  const matching = all.filter((row) => row.agent.toLowerCase().includes("kemi"));
  const { rows, window } = pageItems(matching, 1);
  assert.equal(window.total, matching.length); // count above the list = every match
  assert.equal(matching.length, 71);
  assert.equal(rows.length, 25);
  assert.deepEqual(rows, matching.slice(0, 25));
  // Every match reachable by paging, none twice, same order.
  const seen = [];
  for (let page = 1; page <= window.pages; page += 1) seen.push(...pageItems(matching, page).rows);
  assert.deepEqual(seen, matching);
});

// ---- Agent index: OLD code (cc04a38, App.tsx agentRows / agentStockValueFor)
let seed = 11;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const AGENTS = Array.from({ length: 55 }, (_, i) => ({ id: `ag${i}`, name: `Agent ${i}`, active: i % 9 !== 0 }));
const STATUSES = ["Delivered", "Failed", "Cancelled", "New", "Confirmed", "Postponed", undefined, "Delivered"];
const DAYS = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "", undefined];
const orders = Array.from({ length: 4000 }, (_, i) => ({
  id: `o${i}`,
  // missing agent, unknown agent, and duplicate orders all included
  agentId: rnd() < 0.08 ? undefined : rnd() < 0.03 ? "ag-unknown" : pick(AGENTS).id,
  status: pick(STATUSES),
  createdAt: pick(DAYS),
  productId: rnd() < 0.05 ? undefined : pick(["p1", "p2", "p3"]),
  amount: Math.round(rnd() * 90000),
  quantity: rnd() < 0.2 ? undefined : 1 + Math.floor(rnd() * 3)
}));
orders.push({ ...orders[10] }, { ...orders[11] }); // duplicate rows
const stock = Array.from({ length: 1500 }, () => ({ agentId: rnd() < 0.05 ? undefined : pick(AGENTS).id, productId: pick(["p1", "p2", "p3", "gone"]), quantity: Math.floor(rnd() * 20), defective: Math.floor(rnd() * 3), missing: Math.floor(rnd() * 2) }));
const products = [{ id: "p1", price: 39500 }, { id: "p2", price: 25000 }, { id: "p3", price: 12000 }];
const inPeriod = (order) => (order.createdAt ?? "") >= "2026-12-21" || !order.createdAt;
const productOk = (order) => order.productId !== "p3";
const qty = (order) => order.quantity ?? 1;

function oldAgentRows() {
  return AGENTS.map((agent) => {
    const assigned = orders.filter((order) => order.agentId === agent.id && inPeriod(order) && productOk(order));
    return rowFrom(agent, assigned, oldStockValue(agent.id), oldIssue(agent.id, "defective"), stock.filter((s) => s.agentId === agent.id));
  });
}
const oldStockValue = (agentId) => stock.filter((s) => s.agentId === agentId).reduce((sum, s) => { const p = products.find((x) => x.id === s.productId); return p ? sum + s.quantity * p.price : sum; }, 0);
const oldIssue = (agentId, field) => stock.filter((s) => s.agentId === agentId).reduce((sum, s) => { const p = products.find((x) => x.id === s.productId); return p ? sum + s[field] * p.price : sum; }, 0);

function newAgentRows() {
  const byAgent = groupByKey(orders, (order) => order.agentId);
  const stockByAgent = groupByKey(stock, (s) => s.agentId);
  const stockValue = (agentId) => groupOf(stockByAgent, agentId).reduce((sum, s) => { const p = products.find((x) => x.id === s.productId); return p ? sum + s.quantity * p.price : sum; }, 0);
  const issue = (agentId, field) => groupOf(stockByAgent, agentId).reduce((sum, s) => { const p = products.find((x) => x.id === s.productId); return p ? sum + s[field] * p.price : sum; }, 0);
  return AGENTS.map((agent) => {
    const assigned = groupOf(byAgent, agent.id).filter((order) => inPeriod(order) && productOk(order));
    return rowFrom(agent, assigned, stockValue(agent.id), issue(agent.id, "defective"), groupOf(stockByAgent, agent.id));
  });
}

function rowFrom(agent, assigned, stockValue, defectiveValue, stocks) {
  const deliveredList = assigned.filter((order) => (order.status ?? "New") === "Delivered");
  const pending = assigned.filter((order) => !["Delivered", "Cancelled", "Failed"].includes(order.status ?? "New")).length;
  const failed = assigned.filter((order) => ["Cancelled", "Failed"].includes(order.status ?? "New")).length;
  return {
    id: agent.id,
    assignedIds: assigned.map((o) => o.id),
    totalOrders: assigned.length,
    deliveries: deliveredList.length,
    deliveredUnits: deliveredList.reduce((sum, o) => sum + qty(o), 0),
    pending, failed,
    revenue: deliveredList.reduce((sum, o) => sum + o.amount, 0),
    successRate: assigned.length === 0 ? 0 : Math.round((deliveredList.length / assigned.length) * 100),
    stockValue, defectiveValue,
    units: stocks.reduce((sum, s) => sum + s.quantity, 0),
    stockCount: stocks.length
  };
}

test("agent index: every agent figure equals the old full scan, exactly", () => {
  const before = oldAgentRows();
  const after = newAgentRows();
  assert.deepEqual(after, before);
  // The data really exercises the cases: some agents have orders of each kind.
  assert.ok(before.some((r) => r.failed > 0) && before.some((r) => r.pending > 0) && before.some((r) => r.deliveries > 0));
  assert.ok(before.reduce((s, r) => s + r.totalOrders, 0) > 1000);
});

test("agent index: groups keep the original order and include missing keys", () => {
  const byAgent = groupByKey(orders, (order) => order.agentId);
  assert.deepEqual(groupOf(byAgent, undefined).map((o) => o.id), orders.filter((o) => o.agentId === undefined).map((o) => o.id));
  assert.deepEqual(groupOf(byAgent, "nobody"), []);
  let n = 0; for (const g of byAgent.values()) n += g.length;
  assert.equal(n, orders.length);
});

test("matchMedia missing: answer from the window width, not a guess", () => {
  assert.equal(minWidthFromQuery("(min-width: 640px)"), 640);
  assert.equal(minWidthFromQuery("(max-width: 640px)"), null);
  assert.equal(matchWithoutMatchMedia("(min-width: 640px)", 390, true), false); // phone -> phone layout
  assert.equal(matchWithoutMatchMedia("(min-width: 640px)", 1366, false), true);
  assert.equal(matchWithoutMatchMedia("(min-width: 640px)", 640, false), true);
  assert.equal(matchWithoutMatchMedia("(min-width: 640px)", undefined, true), true); // no width at all -> fallback
  assert.equal(matchWithoutMatchMedia("(orientation: portrait)", 390, true), true);
});
