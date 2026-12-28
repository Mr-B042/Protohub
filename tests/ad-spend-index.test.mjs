// Daily Ad Spend index (Phase 1 speed work): every figure must equal what the
// old per-cell helpers returned, exactly, on a fixed dataset. The OLD helpers
// below are copied from App.tsx as they were on main at 7499e87.
import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { buildOrderProductDayIndex, productDayFigures, buildExpenseProductDayIndex, autoSpendFrom, typedSpendFrom } = await loadLib("ad-spend-index");

// Fixed pseudo-random data, the same every run.
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const PRODUCTS = ["p1", "p2", "p3", "p4"];
const DAYS = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];
const STATUSES = ["Delivered", "Failed", "Cancelled", "New", "Confirmed", "Postponed", undefined];
const TODAY = "2026-12-28";
const dayOf = (value) => (!value ? TODAY : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : value.slice(0, 10));

const orders = Array.from({ length: 1500 }, (_, i) => ({
  id: String(i),
  productId: rnd() < 0.03 ? undefined : pick(PRODUCTS),
  createdAt: rnd() < 0.02 ? undefined : `${pick(DAYS)}T${String(Math.floor(rnd() * 24)).padStart(2, "0")}:15:00`,
  date: rnd() < 0.5 ? pick(DAYS) : undefined,
  status: pick(STATUSES),
  reviewHold: rnd() < 0.05,
  amount: Math.round(rnd() * 100000) / 100 + (rnd() < 0.1 ? 0.1 : 0),
  source: rnd() < 0.1 ? "TikTok" : "Embed Form",
  utmSource: rnd() < 0.1 ? "TikTok_ads" : "facebook",
  formContext: rnd() < 0.05 ? { ttclid: "abc" } : {}
}));
const isTikTokOrder = (o) => (o.source ?? "") === "TikTok" || /tiktok/i.test(o.utmSource ?? "") || Boolean(o.formContext?.ttclid);
const key = (o) => dayOf(o.createdAt ?? o.date);

// ── OLD helpers (copied) ─────────────────────────────────
const old = {
  revenue: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && !["Cancelled", "Failed"].includes(o.status ?? "New")).reduce((s, o) => s + o.amount, 0),
  orders: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && !["Cancelled", "Failed"].includes(o.status ?? "New")).length,
  tiktokOrders: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && !["Cancelled", "Failed"].includes(o.status ?? "New") && isTikTokOrder(o)).length,
  tiktokRevenue: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && !["Cancelled", "Failed"].includes(o.status ?? "New") && isTikTokOrder(o)).reduce((s, o) => s + o.amount, 0),
  delivered: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && (o.status ?? "New") === "Delivered").length,
  revenueDelivered: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold && (o.status ?? "New") === "Delivered").reduce((s, o) => s + o.amount, 0),
  placed: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold).length,
  revenuePlaced: (p, d) => orders.filter((o) => o.productId === p && key(o) === d && !o.reviewHold).reduce((s, o) => s + o.amount, 0)
};
const field = { revenue: "liveRevenue", orders: "live", tiktokOrders: "tiktok", tiktokRevenue: "tiktokRevenue", delivered: "delivered", revenueDelivered: "deliveredRevenue", placed: "placed", revenuePlaced: "placedRevenue" };

test("every order figure matches the old per-cell helpers exactly", () => {
  const index = buildOrderProductDayIndex(orders, key, isTikTokOrder);
  let checked = 0;
  for (const p of PRODUCTS) for (const d of [...DAYS, TODAY, "2026-12-01"]) {
    const f = productDayFigures(index, p, d);
    for (const [name, fn] of Object.entries(old)) {
      assert.equal(f[field[name]], fn(p, d), `${name} ${p} ${d}`);
      checked += 1;
    }
  }
  assert.equal(checked, PRODUCTS.length * (DAYS.length + 2) * 8);
});

test("orders with no date count on today, as normalizeDateKey does", () => {
  const index = buildOrderProductDayIndex(orders, key, isTikTokOrder);
  const undated = orders.filter((o) => !o.createdAt && !o.date && o.productId === "p1" && !o.reviewHold).length;
  assert.ok(productDayFigures(index, "p1", TODAY).placed >= undated);
});

test("an empty day reads as zeros, and the zeros cannot be changed", () => {
  const index = buildOrderProductDayIndex([], key, isTikTokOrder);
  const f = productDayFigures(index, "p1", "2026-12-20");
  assert.deepEqual({ ...f }, { placed: 0, placedRevenue: 0, live: 0, liveRevenue: 0, delivered: 0, deliveredRevenue: 0, tiktok: 0, tiktokRevenue: 0 });
  assert.throws(() => { "use strict"; f.placed = 5; });
});

// ── Expenses ─────────────────────────────────────────────
const expenses = Array.from({ length: 600 }, (_, i) => {
  const kind = pick(["meta", "tiktok", "typed", "typed", "other"]);
  return {
    id: kind === "meta" ? `ads-auto-meta-${i}` : kind === "tiktok" ? `ads-auto-tiktok-${i}` : kind === "typed" ? `ads-tiktok-typed-${i}` : `exp-${i}`,
    type: kind === "other" ? (rnd() < 0.5 ? "Rent" : "Ad Spend") : "Ad Spend",
    category: rnd() < 0.1 ? "Ad Spend" : undefined,
    productId: rnd() < 0.15 ? (rnd() < 0.5 ? null : undefined) : pick(PRODUCTS),
    date: pick(DAYS),
    amount: Math.round(rnd() * 5000000) / 100
  };
});
const isAdSpendExpense = (e) => e.type === "Ad Spend" || e.category === "Ad Spend";
const isAutoAdSpend = (e) => String(e.id).startsWith("ads-auto-");
const oldAuto = (p, d, platform) => expenses.filter((e) => isAdSpendExpense(e) && String(e.id).startsWith(`ads-auto-${platform}-`) && (e.productId ?? null) === p && dayOf(e.date) === d).reduce((s, e) => s + e.amount, 0);
const oldTyped = (p, d) => expenses.filter((e) => isAdSpendExpense(e) && !isAutoAdSpend(e) && e.productId === p && dayOf(e.date) === d).reduce((s, e) => s + e.amount, 0);

test("ad spend (automatic Meta, automatic TikTok, typed) matches the old helpers exactly", () => {
  const index = buildExpenseProductDayIndex(expenses, (e) => dayOf(e.date), isAdSpendExpense);
  for (const p of [...PRODUCTS, null]) for (const d of DAYS) {
    assert.equal(autoSpendFrom(index, p, d, "meta"), oldAuto(p, d, "meta"), `meta ${p} ${d}`);
    assert.equal(autoSpendFrom(index, p, d, "tiktok"), oldAuto(p, d, "tiktok"), `tiktok ${p} ${d}`);
    if (p) assert.equal(typedSpendFrom(index, p, d), oldTyped(p, d), `typed ${p} ${d}`);
  }
});
