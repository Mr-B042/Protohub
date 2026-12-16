import { test } from "node:test";
import assert from "node:assert/strict";
import { onTrack, dailySales, forecastTurnovers, type LoanTransfer, loanCostFor, restockAdvice, evenInstallments, hubRows, interestTotal, matchLots, planProblem, summarizeLoan, type LoanDelivery, type LoanLot, type LoanTerms } from "./loan-model.js";

const lot = (over: Partial<LoanLot>): LoanLot => ({
  loanId: "L1", waybillId: "WB-1", round: 1, agentId: "A", locationId: "H1", hubLabel: "Ikeja hub", state: "Lagos",
  productId: "P", productName: "Shelf", pieces: 10, unitCost: 1000, fee: 0, dispatchedOn: "2026-12-01", receivedOn: "2026-12-02", ...over
});
const order = (over: Partial<LoanDelivery>): LoanDelivery => ({
  orderId: "O1", agentId: "A", locationId: "H1", deliveredOn: "2026-12-03", createdAt: "2026-12-03T09:00:00Z",
  lines: [{ productId: "P", pieces: 1 }], net: 5000, remitted: 5000, paid: true, ...over
});
const cost = (id: string) => (id === "P" ? 1000 : id === "G" ? 250 : 0);

test("interest: fixed sum, % of the loan, % a month up to the last payment", () => {
  const base = { amount: 1_000_000, receivedOn: "2026-12-01", installments: [{ position: 1, dueOn: "2027-01-30", amount: 1 }] };
  assert.equal(interestTotal({ ...base, interestMode: "amount", interestValue: 80_000 }), 80_000);
  assert.equal(interestTotal({ ...base, interestMode: "percent", interestValue: 10 }), 100_000);
  // 60 days = 2 months at 5% a month
  assert.equal(interestTotal({ ...base, interestMode: "percent_month", interestValue: 5 }), 100_000);
});

test("even payments add up exactly and the plan check catches a mismatch", () => {
  const plan = evenInstallments(1_000_000, 3, "2027-01-01", 14);
  assert.deepEqual(plan.map((p) => p.dueOn), ["2027-01-01", "2027-01-15", "2027-01-29"]);
  assert.equal(plan.reduce((s, p) => s + p.amount, 0), 1_000_000);
  assert.equal(planProblem({ amount: 900_000, receivedOn: "2026-12-01", interest: 100_000, installments: plan }), null);
  assert.match(planProblem({ amount: 900_000, receivedOn: "2026-12-01", interest: 50_000, installments: plan }) ?? "", /Make them match/);
  assert.match(planProblem({ amount: 900_000, receivedOn: "2027-02-01", interest: 100_000, installments: plan }) ?? "", /before the day/);
});

test("loan stock sells first, oldest arrival first, across loans; sales before arrival never count", () => {
  const lots = [
    lot({ loanId: "L2", waybillId: "WB-2", pieces: 3, receivedOn: "2026-12-05" }),
    lot({ loanId: "L1", waybillId: "WB-1", pieces: 2, receivedOn: "2026-12-02" })
  ];
  const deliveries = [
    order({ orderId: "before", deliveredOn: "2026-12-01", lines: [{ productId: "P", pieces: 4 }] }),
    order({ orderId: "a", deliveredOn: "2026-12-03", lines: [{ productId: "P", pieces: 1 }] }),
    order({ orderId: "b", deliveredOn: "2026-12-06", lines: [{ productId: "P", pieces: 3 }] })
  ];
  const { lots: out, takes } = matchLots(lots, deliveries, cost);
  const l1 = out.find((l) => l.loanId === "L1")!;
  const l2 = out.find((l) => l.loanId === "L2")!;
  assert.equal(l1.sold, 2); // 1 from "a", 1 from "b"
  assert.equal(l2.sold, 2); // the other 2 from "b"
  assert.equal(l2.left, 1);
  assert.ok(!takes.some((t) => t.orderId === "before"));
});

test("a delivery waits for the lot that has arrived by then", () => {
  const lots = [lot({ pieces: 5, receivedOn: "2026-12-10" })];
  const { lots: out } = matchLots(lots, [order({ deliveredOn: "2026-12-09" })], cost);
  assert.equal(out[0].sold, 0);
});

test("other hubs of the same agent, other agents and other products never count", () => {
  const lots = [lot({ pieces: 5 })];
  const { lots: out } = matchLots(lots, [
    order({ orderId: "x", locationId: "H2" }),
    order({ orderId: "y", agentId: "B" }),
    order({ orderId: "z", lines: [{ productId: "Q", pieces: 1 }] }),
    order({ orderId: "ok", locationId: null })
  ], cost);
  assert.equal(out[0].sold, 1); // only "ok": no hub on the order, same agent
});

test("money is shared by cost across the order; unpaid part stays with the agent", () => {
  // 1 Shelf (cost 1000) + 4 gifts (cost 250 each) = 2000 cost; Shelf share = 50%.
  const { lots: out } = matchLots([lot({ pieces: 5 })], [order({ net: 10_000, remitted: 6_000, paid: false, lines: [{ productId: "P", pieces: 1 }, { productId: "G", pieces: 4 }] })], cost);
  assert.equal(out[0].earned, 5_000);
  assert.equal(out[0].paidIn, 3_000);
  assert.equal(out[0].withAgent, 2_000);
  assert.equal(out[0].costOfSold, 1_000);
});

const terms = (over: Partial<LoanTerms> = {}): LoanTerms => ({
  id: "L1", amount: 100_000, receivedOn: "2026-12-01", interestMode: "amount", interestValue: 10_000, targetTurnovers: 2,
  installments: [{ position: 1, dueOn: "2026-12-20", amount: 55_000 }, { position: 2, dueOn: "2027-01-10", amount: 55_000 }],
  repayments: [], ...over
});

test("summary: pot, turnovers, keep-aside % and profit after interest", () => {
  // 80 pieces at 1,000 = 80,000 of the 100,000 loan; 1,000 waybill fee.
  const lots = [lot({ pieces: 80, fee: 1000, receivedOn: "2026-12-02" })];
  const deliveries = Array.from({ length: 10 }, (_, i) => order({ orderId: `o${i}`, deliveredOn: `2026-12-${String(3 + i).padStart(2, "0")}`, lines: [{ productId: "P", pieces: 2 }], net: 4_000, remitted: 4_000, paid: true }));
  const { lots: out, takes } = matchLots(lots, deliveries, cost);
  const s = summarizeLoan({ terms: terms({ repayments: [{ paidOn: "2026-12-10", amount: 20_000 }] }), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" });
  assert.equal(s.sold, 20);
  assert.equal(s.earned, 40_000);
  assert.equal(s.toPay, 110_000);
  assert.equal(s.owedLeft, 90_000);
  // pot = 100,000 − 81,000 spent + 40,000 paid in − 20,000 paid back
  assert.equal(s.pot, 39_000);
  assert.equal(s.turnovers, 0.2); // 20,000 cost sold / 100,000
  // round 1 used 80,000 stock + 1,000 fee of the 100,000 loan
  assert.equal(s.loanLeft, 19_000);
  assert.equal(s.unusedLoan, 19_000);
  // next payment: 55,000 − 20,000 = 35,000 in 8 days → 4,375 a day
  assert.equal(s.next?.left, 35_000);
  assert.equal(s.needPerDay, 4_375);
  // pace: 40,000 over 11 days since arrival (2 → 12 Dec)
  assert.equal(s.earnedPerDay, Math.round((40_000 / 11) * 100) / 100);
  assert.ok(s.keepPercent! > 100);
  assert.equal(s.profitSoFar, 40_000 - 20_000 - 1_000 - 10_000);
  // 60 left × 2,000 a piece − 60,000 cost left
  assert.equal(s.expectedProfit, 9_000 + 60 * 2_000 - 60_000);
  assert.equal(s.installments[0].state, "part_paid");
});

test("health: paid off, overdue, and rounds sold out", () => {
  const { lots: out, takes } = matchLots([lot({ pieces: 2 })], [order({ lines: [{ productId: "P", pieces: 2 }] })], cost);
  const paid = summarizeLoan({ terms: terms({ repayments: [{ paidOn: "2026-12-10", amount: 110_000 }] }), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" });
  assert.equal(paid.health, "paid_off");
  assert.equal(paid.rounds[0].status, "sold_out");
  assert.equal(paid.roundsDone, 1);
  const late = summarizeLoan({ terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-25" });
  assert.equal(late.health, "overdue");
  assert.equal(late.installments[0].state, "overdue");
});

test("hub rows group lots per agent hub", () => {
  const { lots: out } = matchLots([lot({ pieces: 4 }), lot({ waybillId: "WB-9", productId: "G", productName: "Gift", pieces: 6, unitCost: 250 })], [order({})], cost);
  const rows = hubRows(out);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pieces, 10);
  assert.equal(rows[0].sold, 1);
  assert.equal(rows[0].waybills, 2);
});

test("loan money left: only round 1 uses the loan; going over shows as below zero", () => {
  const { lots: out, takes } = matchLots([lot({ round: 1, pieces: 120, fee: 500 }), lot({ waybillId: "WB-2", round: 2, pieces: 50 })], [], cost);
  const s = summarizeLoan({ terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" });
  assert.equal(s.firstRoundCost, 120_000);
  assert.equal(s.loanLeft, -20_500);
  assert.equal(s.unusedLoan, 0);
});

test("loan cost: that round's own cost, else the whole-loan cost, else none", () => {
  const costs = { "2:P": 9_000, P: 9_800 };
  assert.equal(loanCostFor(costs, 2, "P"), 9_000);
  assert.equal(loanCostFor(costs, 1, "P"), 9_800);
  assert.equal(loanCostFor(costs, 1, "Q"), null);
  assert.equal(loanCostFor(undefined, 1, "P"), null);
});

const adv = (over: Partial<Parameters<typeof restockAdvice>[0]>) => restockAdvice({
  pot: 500_000, withAgent: 0, earnedPerDay: 10_000, earned: 200_000, costOfSold: 100_000, stockLeftValue: 100_000,
  installments: [{ position: 1, dueOn: "2027-02-10", left: 300_000, daysAway: 60 }], leadDays: 4, ...over
});

test("advice: plenty of time = restock, but never more than 30 days of sales", () => {
  const a = adv({});
  assert.equal(a.verdict, "restock");
  // 30 days × 10,000 a day ÷ ₦2 back per ₦1 = 150,000 of stock
  assert.equal(a.restock, 150_000);
  assert.equal(a.keep, 350_000);
  assert.equal(a.restockBack, 300_000);
  assert.equal(a.restockStartsSelling, 10); // after the 10 days of loan stock already out
});

test("advice: loan stock already out lasts long = not yet, and when", () => {
  // 450,000 left at 10,000 a day = 45 days; restock from day 45 − 4 − 10 = 31
  const a = adv({ stockLeftValue: 450_000 });
  assert.equal(a.verdict, "not_yet");
  assert.equal(a.restock, 0);
  assert.equal(a.keep, 500_000);
  assert.equal(a.restockFromDay, 31);
  assert.equal(a.laterRestock, 150_000);
});

test("advice: payment in 5 days = keep almost all of it", () => {
  // cash on day 5 = 500,000 − R + 2 days of sales (20,000); needs 460,000 + 10%
  const a = adv({ installments: [{ position: 1, dueOn: "2026-12-17", left: 460_000, daysAway: 5 }] });
  assert.equal(a.verdict, "hold");
  assert.equal(a.restock, 10_000);
  assert.equal(a.keep, 490_000);
});

test("advice: not enough even keeping everything = short, and by how much", () => {
  const a = adv({ pot: 100_000, installments: [{ position: 1, dueOn: "2026-12-15", left: 300_000, daysAway: 3 }] });
  assert.equal(a.verdict, "short");
  assert.equal(a.restock, 0);
  assert.equal(a.shortBy, 230_000); // 330,000 needed − 100,000 held (no sales cash lands within 3 days)
});

test("advice: no sales yet, or nothing owed", () => {
  assert.equal(adv({ earnedPerDay: 0, earned: 0, costOfSold: 0 }).verdict, "no_sales");
  const done = adv({ installments: [] });
  assert.equal(done.verdict, "paid_off");
  assert.equal(done.restock, 150_000);
});

test("turnover forecast: slow sales say the target will not be reached, and what it takes", () => {
  // ₦1M loan, ₦600K of stock sold so far (0.6×), selling ₦20K of stock a day, 30 days to the last payment.
  const f = forecastTurnovers({ amount: 1_000_000, target: 2, costOfSold: 600_000, soldPieces: 600, costPerDay: 20_000, today: "2026-12-13", endOn: "2027-01-12" });
  assert.equal(f.status, "behind");
  assert.equal(f.byEnd, 1.2); // 600K + 30 × 20K = 1.2M
  assert.equal(f.reachable, 1);
  assert.equal(f.needCostPerDay, 46_667); // 1.4M still ÷ 30 days
  assert.equal(f.needPiecesPerDay, 46.7);
  assert.equal(f.speedUpPct, 133);
  assert.equal(f.targetDate, "2027-02-21"); // 1.4M ÷ 20K = 70 days
  assert.equal(f.levels[1].inTime, false);
});

test("turnover forecast: on track, already reached, no sales", () => {
  const base = { amount: 1_000_000, target: 2, costOfSold: 600_000, soldPieces: 600, today: "2026-12-13", endOn: "2027-01-12" };
  assert.equal(forecastTurnovers({ ...base, costPerDay: 50_000 }).status, "on_track");
  assert.equal(forecastTurnovers({ ...base, costPerDay: 50_000 }).reachable, 2);
  assert.equal(forecastTurnovers({ ...base, costOfSold: 2_100_000, costPerDay: 0 }).status, "reached");
  assert.equal(forecastTurnovers({ ...base, costPerDay: 0 }).status, "no_sales");
});

const move = (over: Partial<LoanTransfer>): LoanTransfer => ({
  waybillId: "WB-T1", fromAgentId: "A", fromLocationId: "H1", toAgentId: "K", toLocationId: "H9", toLabel: "Kano hub", toState: "Kano",
  dispatchedOn: "2026-12-03", receivedOn: "2026-12-05", createdAt: "2026-12-03T08:00:00Z", lines: [{ productId: "P", pieces: 4 }], fee: 400, ...over
});

test("transfers: loan stock forwarded from Abuja sells in Kano, counted once, with both fees", () => {
  // Abuja gets 10 loan pieces (fee 1,000), sells 2, forwards 4 to Kano (fee 400); Kano sells 3 after they arrive.
  const { lots: out, takes } = matchLots(
    [lot({ pieces: 10, fee: 1000, dispatchedOn: "2026-11-30", receivedOn: "2026-12-01" })],
    [
      order({ orderId: "abj", deliveredOn: "2026-12-02", lines: [{ productId: "P", pieces: 2 }] }),
      order({ orderId: "kano-early", agentId: "K", locationId: "H9", deliveredOn: "2026-12-04", lines: [{ productId: "P", pieces: 1 }] }),
      order({ orderId: "kano", agentId: "K", locationId: "H9", deliveredOn: "2026-12-06", lines: [{ productId: "P", pieces: 3 }] })
    ], cost, [move({})]);
  const abuja = out.find((l) => l.agentId === "A")!;
  const kano = out.find((l) => l.agentId === "K")!;
  assert.equal(abuja.sold, 2);
  assert.equal(abuja.forwarded, 4);
  assert.equal(abuja.left, 4);
  assert.equal(abuja.fee, 600); // 4 × 100 moved on with the pieces
  assert.equal(kano.pieces, 4);
  assert.equal(kano.sold, 3); // the sale before arrival does not count
  assert.equal(kano.fee, 800); // 400 carried from Lagos→Abuja + 400 Abuja→Kano
  assert.equal(kano.ownFee, 400);
  assert.equal(kano.sellDaysSum, 3 * 6); // 30 Nov → 6 Dec
  assert.ok(!takes.some((t) => t.orderId === "kano-early"));

  const s = summarizeLoan({ terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" });
  assert.equal(s.pieces, 10); // never counted twice
  assert.equal(s.sold, 5);
  assert.equal(s.piecesLeft, 5);
  assert.equal(s.stockCost, 10_000);
  assert.equal(s.fees, 1_400);
  assert.equal(s.forwardFees, 400);
  assert.equal(s.firstRoundFees, 1_000); // only the ticked waybill uses loan money

  const rows = hubRows(out);
  const abujaRow = rows.find((r) => r.agentId === "A")!;
  const kanoRow = rows.find((r) => r.agentId === "K")!;
  assert.equal(abujaRow.relay, true);
  assert.deepEqual(abujaRow.sentTo, [{ to: "Kano hub (Kano)", pieces: 4 }]);
  assert.equal(abujaRow.relayDays, 2); // arrived 1 Dec, sent on 3 Dec
  assert.equal(abujaRow.landedPerPiece, 1_100); // 1,000 + 100 fee
  assert.equal(kanoRow.landedPerPiece, 1_200); // 1,000 + 100 + 100
  assert.deepEqual(kanoRow.routes, [{ via: "Ikeja hub", pieces: 4 }]);
  assert.equal(kanoRow.avgSellDays, 6);
  assert.equal(kanoRow.profit, 5_000 - 3 * 1_200); // one order of 3 pieces, ₦5,000 after the fee
});

test("transfers: back to the store leaves the loan's stock; stock still on the road can't sell", () => {
  const { lots: out } = matchLots(
    [lot({ pieces: 5, receivedOn: "2026-12-01" })],
    [order({ agentId: "K", locationId: "H9", deliveredOn: "2026-12-08" })],
    cost,
    [move({ waybillId: "WB-R", toAgentId: null, toLocationId: null, lines: [{ productId: "P", pieces: 1 }] }),
     move({ waybillId: "WB-T2", receivedOn: null, lines: [{ productId: "P", pieces: 2 }] })]);
  const abuja = out.find((l) => l.agentId === "A")!;
  assert.equal(abuja.returned, 1);
  assert.equal(abuja.forwarded, 2);
  assert.equal(abuja.left, 2);
  const onRoad = out.find((l) => l.waybillId === "WB-T2")!;
  assert.equal(onRoad.sold, 0);
  const s = summarizeLoan({ terms: terms(), lots: out, daily: new Map(), today: "2026-12-12" });
  assert.equal(s.piecesReturned, 1);
  assert.equal(s.piecesLeft, 4);
  assert.equal(s.piecesOnTheWay, 2);
});

test("a free gift from loan stock earns none of the order's money; the main product gets it all", () => {
  const { lots } = matchLots(
    [lot({}), lot({ waybillId: "WB-1", productId: "G", productName: "Hook", pieces: 20, unitCost: 250 })],
    [order({ lines: [{ productId: "P", pieces: 1 }, { productId: "G", pieces: 4, gift: true }], net: 5000 })],
    cost
  );
  const main = lots.find((l) => l.productId === "P")!;
  const gift = lots.find((l) => l.productId === "G")!;
  assert.equal(main.earned, 5000);
  assert.equal(gift.earned, 0);
  assert.equal(gift.sold, 4);
  assert.equal(gift.costOfSold, 1000);
});

test("pieces count the main product only; add-ons still count in money (Bright, 15 Dec 2026)", () => {
  // Round 1: 30 racks (main) + 300 hooks + 30 glue riding along.
  const lots = [
    lot({ waybillId: "WB-R", productId: "P", productName: "5-in-1 Corner Racks", pieces: 30, unitCost: 10_000 }),
    lot({ waybillId: "WB-R", productId: "H", productName: "Adhesive Hook", pieces: 300, unitCost: 100, main: false }),
    lot({ waybillId: "WB-R", productId: "G", productName: "Oily Glue", pieces: 30, unitCost: 250, main: false })
  ];
  // One order: 1 rack with its 10 hooks and 1 glue.
  const sale = order({ lines: [{ productId: "P", pieces: 1 }, { productId: "H", pieces: 10, gift: true }, { productId: "G", pieces: 1, gift: true }], net: 20_000, remitted: 20_000 });
  const { lots: out, takes } = matchLots(lots, [sale], cost);
  const s = summarizeLoan({ terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" });
  const r1 = s.rounds[0];
  assert.equal(r1.pieces, 30);
  assert.equal(r1.sold, 1);
  assert.equal(r1.left, 29);
  assert.equal(s.pieces, 30);
  assert.equal(s.sold, 1);
  // Money still counts every product: 30×10,000 + 300×100 + 30×250
  assert.equal(r1.stockCost, 337_500);
  assert.equal(s.costOfSold, 10_000 + 1_000 + 250);
  assert.equal(s.earned, 20_000);
  // Hub total = main pieces; the add-ons keep their own line, marked.
  const hub = hubRows(out)[0];
  assert.equal(hub.pieces, 30);
  assert.equal(hub.sold, 1);
  assert.deepEqual(hub.products.map((p) => [p.productName, p.pieces, p.main]), [["5-in-1 Corner Racks", 30, true], ["Adhesive Hook", 300, false], ["Oily Glue", 30, false]]);
  // Landed cost per rack carries the hooks and glue: 337,500 / 30
  assert.equal(hub.landedPerPiece, 11_250);
  assert.equal(hub.profit, 20_000 - 11_250);
});

test("a hub that only got add-ons still works out its profit from every piece", () => {
  const out = matchLots([lot({ productId: "H", pieces: 10, unitCost: 100, main: false })], [order({ lines: [{ productId: "H", pieces: 2 }], net: 600 })], cost).lots;
  const hub = hubRows(out)[0];
  assert.equal(hub.pieces, 0);
  assert.equal(hub.landedPerPiece, 100);
  assert.equal(hub.profit, 600 - 200);
});

test("on track: 6 sold in 3 days where hubs usually sell 4 a day is behind", () => {
  const t = onTrack({ pieces: 30, sold: 6, firstArrived: "2026-12-14", today: "2026-12-16", normalPerDay: 4, normalDays: 28, netPerPiece: 35000, toPay: 597532, repaid: 0, lastDue: "2027-01-10", waitingOrders: 19, waitingPieces: 24 });
  assert.equal(t.daysSince, 3);
  assert.equal(t.expectedByNow, 12);
  assert.equal(t.verdict, "behind");
  assert.equal(t.pacePct, 50);
  assert.equal(t.piecesToRepay, 18);
  assert.equal(t.repayCoveredByStock, true);
  assert.equal(t.stillToSellForRepay, 12);
  assert.equal(t.daysLeft, 25);
  assert.equal(t.normalDaysToSellAll, 8);
});

test("on track: ahead, too early and no history", () => {
  const base = { pieces: 30, firstArrived: "2026-12-14", today: "2026-12-16", normalDays: 28, netPerPiece: 35000, toPay: 100000, repaid: 0, lastDue: "2027-01-10", waitingOrders: 0, waitingPieces: 0 };
  assert.equal(onTrack({ ...base, sold: 15, normalPerDay: 4 }).verdict, "ahead");
  assert.equal(onTrack({ ...base, sold: 11, normalPerDay: 4 }).verdict, "on_track");
  assert.equal(onTrack({ ...base, sold: 0, normalPerDay: 0.3 }).verdict, "too_early");
  assert.equal(onTrack({ ...base, sold: 2, normalPerDay: 0 }).verdict, "no_history");
  assert.equal(onTrack({ ...base, sold: 30, normalPerDay: 4 }).verdict, "sold_out");
});

test("own money in a round: pot, turnovers and profit split (16 Dec 2026)", () => {
  // Round 1: 10 pieces at 1,000 from the loan. Round 2: 40 pieces at 1,000
  // (40,000), of which 30,000 came from the owner's own pocket. Sales take the
  // oldest stock first: 10 from round 1, then 10 from round 2.
  const lots = [
    lot({ waybillId: "W1", pieces: 10, receivedOn: "2026-12-02" }),
    lot({ waybillId: "W2", round: 2, pieces: 40, receivedOn: "2026-12-05", dispatchedOn: "2026-12-04" })
  ];
  // 10 sold from each round's stock, 2,000 each, all paid in.
  const deliveries = Array.from({ length: 20 }, (_, i) => order({ orderId: `o${i}`, deliveredOn: `2026-12-${String(6 + (i % 5)).padStart(2, "0")}`, lines: [{ productId: "P", pieces: 1 }], net: 2_000, remitted: 2_000, paid: true }));
  const { lots: out, takes } = matchLots(lots, deliveries, cost);
  const base = { terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" };
  const none = summarizeLoan(base);
  const own = summarizeLoan({ ...base, ownMoney: [{ round: 2, amount: 30_000 }] });
  const r2 = own.rounds.find((r) => r.round === 2)!;
  assert.equal(r2.cost, 40_000);
  assert.equal(r2.ownMoney, 30_000);
  assert.equal(r2.loanMoney, 10_000);
  assert.equal(r2.ownShare, 0.75);
  // The owner's 30,000 is money in, so the pot is 30,000 higher than without it.
  assert.equal(own.pot, none.pot + 30_000);
  assert.equal(own.ownMoneyIn, 30_000);
  // Turnovers count only the loan's share of stock sold.
  assert.ok(own.turnovers < none.turnovers);
  // Profit split adds back up to the whole.
  assert.equal(Math.round(own.ownProfitSoFar + own.loanProfitSoFar), Math.round(own.profitSoFar));
});

test("ads: each main piece sold carries its product's ad cost (16 Dec 2026)", () => {
  const lots = [lot({ pieces: 20, receivedOn: "2026-12-02" })];
  const deliveries = Array.from({ length: 10 }, (_, i) => order({ orderId: `a${i}`, deliveredOn: `2026-12-0${3 + (i % 5)}`, lines: [{ productId: "P", pieces: 1 }], net: 5_000, remitted: 5_000, paid: true }));
  const { lots: out, takes } = matchLots(lots, deliveries, cost);
  const base = { terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12" };
  const noAds = summarizeLoan(base);
  const ads = summarizeLoan({ ...base, adPerPiece: { P: 1_500 } });
  assert.equal(ads.adCost, 15_000); // 10 sold × 1,500
  assert.equal(ads.adPerPieceSold, 1_500);
  assert.equal(ads.profitSoFar, noAds.profitSoFar - 15_000);
  assert.equal(ads.rounds[0].adCost, 15_000);
  // The pot is cash: ads are paid from the ad account, not the loan pot.
  assert.equal(ads.pot, noAds.pot);
  // Expected profit also charges the 10 pieces still to sell.
  assert.equal(ads.expectedProfit, (noAds.expectedProfit ?? 0) - 30_000);
});

test("running costs + where the cash goes, in order (16 Dec 2026)", () => {
  const lots = [lot({ pieces: 20, receivedOn: "2026-12-02" })];
  const deliveries = Array.from({ length: 10 }, (_, i) => order({ orderId: `r${i}`, deliveredOn: `2026-12-0${3 + (i % 5)}`, lines: [{ productId: "P", pieces: 1 }], net: 5_000, remitted: 5_000, paid: true }));
  const { lots: out, takes } = matchLots(lots, deliveries, cost);
  const base = { terms: terms(), lots: out, daily: dailySales(takes, "L1"), today: "2026-12-12", adPerPiece: { P: 1_000 } };
  const plain = summarizeLoan(base);
  const s = summarizeLoan({ ...base, opsByRound: { 1: 4_000 }, opsPerPiece: 400 });
  assert.equal(s.opsCost, 4_000);
  assert.equal(s.profitSoFar, plain.profitSoFar - 4_000);
  assert.equal(s.expectedProfit, (plain.expectedProfit ?? 0) - 4_000 - 10 * 400); // sold so far + the 10 still to sell
  assert.equal(s.pot, plain.pot); // running costs are not loan cash
  // 50,000 paid in: loan first (110,000 owed) takes it all; nothing reaches ads or running costs.
  const r = s.recovery;
  assert.deepEqual(r.steps.map((x) => x.key), ["loan", "restock", "own", "ads", "ops"]);
  assert.equal(r.cashIn, 50_000);
  assert.equal(r.steps[0].covered, 50_000);
  assert.equal(r.steps[0].left, 60_000);
  assert.equal(r.steps[3].need, 10_000);
  assert.equal(r.steps[3].covered, 0);
  assert.equal(r.leftOver, 0);
});
