import { test } from "node:test";
import assert from "node:assert/strict";
import { costDay, costProblem, isCarryOverWaybill, isStockWaybill, needsDeliveryFee, shareWaybillCost, usesWaybillCosts, waybillFlags } from "./waybill-cost-rules.js";

const main = (id: string) => id === "rack" || id === "shelf";
const share = (lines: Array<[string, number]>, total: number) => Object.fromEntries(shareWaybillCost(lines.map(([productId, quantity]) => ({ productId, quantity })), total, main));

test("shared by piece count across main products; free gifts carry nothing", () => {
  assert.deepEqual(share([["rack", 10], ["shelf", 10]], 18_000), { rack: 9_000, shelf: 9_000 });
  assert.deepEqual(share([["shelf", 10], ["rack", 5]], 18_000), { shelf: 12_000, rack: 6_000 });
  // 5 racks + 9 shelves: 5/14 and 9/14 of 18,000 = 6,428.57 and 11,571.43 → whole naira adding to 18,000
  const odd = share([["rack", 5], ["shelf", 9]], 18_000);
  assert.equal(odd.rack + odd.shelf, 18_000);
  assert.deepEqual(odd, { rack: 6_429, shelf: 11_571 });
  // 40 hooks + 4 glue ride along free: only the shelves and racks share
  assert.deepEqual(share([["shelf", 3], ["rack", 3], ["hook", 40], ["glue", 4]], 6_000), { shelf: 3_000, rack: 3_000 });
});

test("no main product on the waybill: shared across everything", () => {
  assert.deepEqual(share([["hook", 30], ["glue", 10]], 4_000), { hook: 3_000, glue: 1_000 });
  assert.deepEqual(share([["rack", 5]], 0), {});
});

test("costs: delivery required and never ₦0, other needs a note", () => {
  assert.match(costProblem([], { requireDelivery: true }) ?? "", /what the delivery cost/i);
  assert.equal(costProblem([{ kind: "delivery", amount: 18_000 }], { requireDelivery: true }), null);
  // never ₦0, even with a reason
  assert.match(costProblem([{ kind: "delivery", amount: 0 }], { requireDelivery: true }) ?? "", /can't be ₦0/);
  assert.match(costProblem([{ kind: "delivery", amount: 0, note: "agent paid it" }], { requireDelivery: true }) ?? "", /can't be ₦0/);
  assert.match(costProblem([{ kind: "delivery", amount: 5_000 }, { kind: "other", amount: 500 }], { requireDelivery: true }) ?? "", /what the other cost/);
  assert.equal(costProblem([{ kind: "pickup", amount: 1_500 }], { requireDelivery: false }), null);
});

test("which waybills use per-waybill costs", () => {
  assert.equal(isStockWaybill({ to_location: "Customer:7148" }), false);
  assert.equal(usesWaybillCosts({ dispatched_date: "2026-12-13", to_location: "Kano" }), true);
  assert.equal(usesWaybillCosts({ dispatched_date: "2026-12-12", to_location: "Kano" }), false);
});

test("review flags: wallet must match the costs marked paid from it", () => {
  assert.deepEqual(waybillFlags({ hasDelivery: false, deliveryZero: false, total: 0, walletPaid: 0, walletExpected: 0 }), ["no_delivery_fee"]);
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: false, total: 8_000, walletPaid: 10_000, walletExpected: 8_000 }), ["wallet_over_cost"]);
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: true, total: 0, walletPaid: 3_000, walletExpected: 0 }), ["zero_fee", "wallet_no_cost"]);
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: false, total: 8_000, walletPaid: 8_000, walletExpected: 8_000 }), []);
  // ₦8,000 marked paid from the wallet, no wallet entry yet
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: false, total: 8_000, walletPaid: 0, walletExpected: 8_000 }), ["wallet_missing"]);
  // agent paid it: nothing expected from the wallet
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: false, total: 8_000, walletPaid: 0, walletExpected: 0 }), []);
  assert.deepEqual(waybillFlags({ hasDelivery: true, deliveryZero: false, total: 8_000, walletPaid: 0, walletExpected: 0, unpaidBy: 1 }), ["no_payer"]);
});

test("who paid: required on receive, agent needs which agent; cost belongs to the day received", () => {
  assert.match(costProblem([{ kind: "delivery", amount: 9_000 }], { requireDelivery: true, requirePayer: true }) ?? "", /who paid/);
  assert.match(costProblem([{ kind: "delivery", amount: 9_000, paidBy: "agent" }], { requireDelivery: true, requirePayer: true }) ?? "", /which agent/);
  assert.equal(costProblem([{ kind: "delivery", amount: 9_000, paidBy: "agent", paidByAgentId: "a1" }], { requireDelivery: true, requirePayer: true }), null);
  assert.match(costProblem([{ kind: "delivery", amount: 0, note: "our own rider" }], { requireDelivery: true, requirePayer: true }) ?? "", /can't be ₦0/);
  assert.equal(costDay({ received_date: "2026-12-20", dispatched_date: "2026-12-18" }), "2026-12-20");
  assert.equal(costDay({ dispatched_date: "2026-12-18" }), "2026-12-18");
});

test("waybills still on the road on 13 Dec use per-waybill costs, without a delivery fee", () => {
  const onRoad = { dispatched_date: "2026-12-11", to_location: "Enugu", status: "In Transit", received_date: null };
  assert.equal(usesWaybillCosts(onRoad), true);
  assert.equal(isCarryOverWaybill(onRoad), true);
  assert.equal(needsDeliveryFee(onRoad), false);
  const landedLater = { ...onRoad, status: "Received", received_date: "2026-12-14" };
  assert.equal(usesWaybillCosts(landedLater), true);
  assert.equal(needsDeliveryFee(landedLater), false);
  const landedBefore = { ...onRoad, status: "Received", received_date: "2026-12-12" };
  assert.equal(usesWaybillCosts(landedBefore), false);
  const fresh = { dispatched_date: "2026-12-13", to_location: "Enugu", status: "In Transit", received_date: null };
  assert.equal(usesWaybillCosts(fresh), true);
  assert.equal(needsDeliveryFee(fresh), true);
  assert.equal(usesWaybillCosts({ ...onRoad, to_location: "Customer: Ada" }), false);
  assert.equal(usesWaybillCosts({ ...onRoad, status: "Cancelled" }), false);
  assert.deepEqual(waybillFlags({ hasDelivery: false, deliveryZero: false, total: 0, walletPaid: 0, carryOver: true }), []);
});
