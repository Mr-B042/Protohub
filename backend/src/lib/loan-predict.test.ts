import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, sundayOf, type LotResult } from "./loan-model.js";
import { checkAccuracy, predictLoan, type HistoryMove, type HistorySale } from "./loan-predict.js";

const today = "2026-12-14"; // a Monday
const week0 = sundayOf(today); // 13 Dec
const lot = (o: Partial<LotResult>): LotResult => ({
  loanId: "L", waybillId: "W1", round: 1, agentId: "A", locationId: null, hubLabel: "Abuja", state: "FCT Abuja",
  productId: "shelf", productName: "Shelf", pieces: 14, unitCost: 6_000, fee: 0, dispatchedOn: "2026-12-01", receivedOn: "2026-12-05",
  sold: 0, left: 14, earned: 0, paidIn: 0, withAgent: 0, costOfSold: 0, lastSale: null, forwarded: 0, returned: 0,
  sellDaysSum: 0, relayDaysSum: 0, ownFee: 0, feeEach: 0, ...o
});
/** `perWeek` pieces in each of the `weeks` full weeks before this one, at 10,000 each. */
const steady = (agentId: string, perWeek: number, weeks = 8, productId = "shelf", net = 10_000): HistorySale[] =>
  Array.from({ length: weeks }, (_, i) => ({ agentId, locationId: null, productId, day: addDays(week0, -7 * (i + 1) + 2), pieces: perWeek, net: perWeek * net }));
const base = { amount: 100_000, costOfSold: 0, profitSoFar: -5_000, pot: 0, withAgent: 0, targetTurnovers: 2, installments: [], leadDays: 4 };

test("steady hub: sells out at its usual pace, money and profit from real prices", () => {
  const p = predictLoan({ ...base, lots: [lot({})], sales: steady("A", 7), moves: [], today });
  const r = p.rows[0];
  assert.equal(r.basis, "hub");
  assert.equal(r.confidence, "good");
  assert.equal(r.perWeek.usual, 7);
  assert.equal(r.moneyIn.usual, 140_000);
  assert.equal(r.profit.usual, 140_000 - 14 * 6_000);
  assert.equal(r.sellOutOn.usual, addDays(today, 13));
  assert.equal(p.totals.usual.profitEnd, -5_000 + 56_000);
});

test("slow, usual and good weeks come from the hub's real weeks", () => {
  const sales = [3, 5, 7, 9, 11, 13, 15, 17].map((n, i) => ({ agentId: "A", locationId: null, productId: "shelf", day: addDays(week0, -7 * (i + 1) + 1), pieces: n, net: n * 10_000 }));
  const r = predictLoan({ ...base, lots: [lot({ left: 100, pieces: 100 })], sales, moves: [], today }).rows[0];
  assert.ok(r.perWeek.slow < r.perWeek.usual && r.perWeek.usual < r.perWeek.good);
  assert.ok(r.sellOutOn.good! < r.sellOutOn.usual! && r.sellOutOn.usual! < r.sellOutOn.slow!);
});

test("weeks before the hub's first sale are left out (no stock yet)", () => {
  const r = predictLoan({ ...base, lots: [lot({})], sales: steady("A", 7, 3), moves: [], today }).rows[0];
  assert.equal(r.perWeek.usual, 7);
  assert.equal(r.weeksSeen, 3);
});

test("relay hub: counts its part of what the hubs it sends to sell, less the extra fee", () => {
  // Abuja sold nothing itself; sent 40 of B's 80 pieces; B sells 10 a week at 12,000.
  const moves: HistoryMove[] = [
    { fromAgentId: "A", fromLocationId: null, toAgentId: "B", toLocationId: null, productId: "shelf", pieces: 40, fee: 8_000, sentOn: addDays(week0, -50), receivedOn: addDays(week0, -47) },
    { fromAgentId: null, fromLocationId: null, toAgentId: "B", toLocationId: null, productId: "shelf", pieces: 40, fee: 0, sentOn: addDays(week0, -40), receivedOn: addDays(week0, -36) }
  ];
  const r = predictLoan({ ...base, lots: [lot({ left: 10, pieces: 10 })], sales: steady("B", 10, 8, "shelf", 12_000), moves, today }).rows[0];
  assert.equal(r.basis, "hub");
  assert.equal(r.perWeek.usual, 5);
  assert.equal(r.relayShare, 1);
  assert.equal(r.netEach, 12_000 - 200);
});

test("no history at the hub: the product's usual hub, marked low confidence", () => {
  const r = predictLoan({ ...base, lots: [lot({})], sales: [...steady("X", 4), ...steady("Y", 8), ...steady("Z", 6)], moves: [], today }).rows[0];
  assert.equal(r.basis, "product");
  assert.equal(r.confidence, "low");
  assert.equal(r.perWeek.usual, 6);
});

test("nothing like it ever sold: no prediction, counted as unknown", () => {
  const p = predictLoan({ ...base, lots: [lot({})], sales: [], moves: [], today });
  assert.equal(p.rows[0].basis, "none");
  assert.equal(p.noHistory, 14);
  assert.equal(p.totals.usual.sellOutOn, null);
});

test("stock on the way sells only from its expected arrival", () => {
  const r = predictLoan({ ...base, lots: [lot({ receivedOn: null, dispatchedOn: "2026-12-12" })], sales: steady("A", 7), moves: [], today }).rows[0];
  assert.equal(r.readyOn, "2026-12-16");
  assert.equal(r.onTheWay, 14);
  assert.equal(r.sellOutOn.usual, addDays("2026-12-16", 13));
});

test("payments: covered when cash by a week before the due day reaches what is due", () => {
  const p = predictLoan({
    ...base, lots: [lot({ left: 70, pieces: 70 })], sales: steady("A", 7), moves: [], today, pot: 20_000,
    installments: [{ position: 1, dueOn: addDays(today, 14), left: 60_000 }, { position: 2, dueOn: addDays(today, 21), left: 200_000 }]
  });
  // By day 7: 20,000 + 8 days of sales (80,000) = 100,000 >= 60,000.
  assert.equal(p.installments[0].covered.usual, true);
  assert.equal(p.installments[1].covered.usual, false);
});

test("accuracy: last month's prediction against what really sold", () => {
  const sales = [...steady("A", 10, 12).slice(4), ...steady("A", 8, 4)];
  const acc = checkAccuracy({ groups: [{ agentId: "A", locationId: null, productId: "shelf" }], sales, moves: [], thisWeek: week0 });
  assert.ok(acc);
  assert.equal(acc!.expected, 40);
  assert.equal(acc!.actual, 32);
  assert.equal(acc!.offPct, 25);
});

test("turns by the last payment: stock bought so far vs keep restocking at this pace", () => {
  const p = predictLoan({ ...base, lots: [lot({})], sales: steady("A", 7), moves: [], today, installments: [{ position: 1, dueOn: addDays(today, 70), left: 120_000 }] });
  // 14 pieces x 6,000 = 84,000 of 100,000 once: 0.8; restocking: 6,000 a day x 70 days = 4.2.
  assert.equal(p.totals.usual.byEnd!.turns, 0.8);
  assert.equal(p.totals.usual.byEnd!.turnsIfRestocked, 4.2);
});

test("free gifts bring no money: only their cost, which comes off profit", () => {
  const sales: HistorySale[] = steady("A", 7).map((x) => ({ ...x, productId: "hook", net: 0 }));
  const r = predictLoan({ ...base, lots: [lot({ productId: "hook", productName: "Hook", unitCost: 120, left: 14, pieces: 14 })], sales, moves: [], today }).rows[0];
  assert.equal(r.netEach, 0);
  assert.equal(r.moneyIn.usual, 0);
  assert.equal(r.profit.usual, -14 * 120);
});
