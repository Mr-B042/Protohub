import test from "node:test";
import assert from "node:assert/strict";
import { adsByOrderDay, type CohortOrder } from "./ad-cohort.js";

const o = (id: string, day: string, status: CohortOrder["status"]): CohortOrder => ({ id, day, status });

test("a finished day's spend is shared over its delivered orders only", () => {
  // 1 Dec: ₦30,000 bought 4 orders; 3 delivered, 1 failed → ₦10,000 each delivered.
  const r = adsByOrderDay({
    spendByDay: new Map([["2026-12-01", 30_000]]),
    orders: [o("a", "2026-12-01", "delivered"), o("b", "2026-12-01", "delivered"), o("c", "2026-12-01", "delivered"), o("d", "2026-12-01", "lost"),
      ...Array.from({ length: 10 }, (_, i) => o(`x${i}`, "2026-11-20", i < 7 ? "delivered" : "lost"))]
  });
  assert.equal(r.perOrder.get("a"), 10_000);
  assert.equal(r.perOrder.has("d"), false);
  assert.equal(r.days.find((d) => d.day === "2026-12-01")!.final, true);
});

test("open orders count at the usual delivery rate, so fresh days aren't overcharged", () => {
  // Usual rate: 9 delivered of 12 finished = 75% (8 older + the 1 from 15 Dec).
  // 15 Dec: ₦40,000, 1 delivered + 4 open → 1 + 4 × 0.75 = 4 expected → ₦10,000 each.
  const finished = [...Array.from({ length: 6 }, (_, i) => o(`f${i}`, "2026-12-01", "delivered")), ...Array.from({ length: 2 }, (_, i) => o(`l${i}`, "2026-12-01", "lost")),
    ...Array.from({ length: 2 }, (_, i) => o(`g${i}`, "2026-12-02", "delivered")), o("m", "2026-12-02", "lost")];
  const r = adsByOrderDay({
    spendByDay: new Map([["2026-12-15", 40_000]]),
    orders: [...finished, o("new1", "2026-12-15", "delivered"), ...Array.from({ length: 4 }, (_, i) => o(`open${i}`, "2026-12-15", "open"))]
  });
  assert.equal(r.rate, 0.75);
  const day = r.days.find((d) => d.day === "2026-12-15")!;
  assert.equal(day.expectedDelivered, 4);
  assert.equal(r.perOrder.get("new1"), 10_000);
  assert.equal(day.final, false);
});

test("every naira of spend on days with orders is carried by expected deliveries", () => {
  const r = adsByOrderDay({
    spendByDay: new Map([["2026-12-01", 20_000], ["2026-12-02", 10_000], ["2026-12-03", 5_000]]),
    orders: [o("a", "2026-12-01", "delivered"), o("b", "2026-12-01", "delivered"), o("c", "2026-12-02", "delivered"), o("d", "2026-12-02", "lost")]
  });
  const carried = r.days.reduce((t, d) => t + d.perDelivered * d.expectedDelivered, 0);
  assert.equal(Math.round(carried), 30_000);
  assert.equal(r.wasted, 5_000); // 3 Dec: spend but no orders
});
