// Loan Turnover predictions (Bright, 13 Dec 2026): what the loan's stock still
// to sell should bring in, and the profit, judged from the last 8 weeks of
// REAL delivered orders at the same hubs.
//
// - Speed: pieces of that product delivered per week at that hub. A slow,
//   usual and good week (the 25th, 50th and 75th of its real weeks) give a
//   low / likely / high case. Weeks before the hub's first sale in the window
//   are left out (it likely had no stock yet).
// - Relay hubs (Abuja sends most stock on to the north): pieces a hub sent on
//   count too, as that hub's part of what the receiving hubs sold
//   (their sales x the share of their stock that came from it), earning what
//   pieces sell for there less the extra waybill fee, a few days later.
// - Money: what the order brought after the agent's delivery fee, split over
//   its products by cost (same rule as the loan's own sales).
// - Thin history falls back to the agent (all its hubs), then to the
//   product's usual hub; such rows say so and count as low confidence.
// - Accuracy: the same method run a month back (weeks 5-12 predicting the
//   last 4) against what really sold.
//
// Pure functions: loan-data.ts loads the rows.

import { addDays, daysBetween, median, sundayOf, type LotResult } from "./loan-model.js";

export const PREDICT_WEEKS = 8;
export const CHECK_WEEKS = 4;
/** Longest we look ahead; pieces still unsold then are "not in the next year". */
export const HORIZON_DAYS = 365;
const AGENT_PAY_DAYS = 7;

/** One product line of one delivered order, with its share of the order's money. */
export type HistorySale = { agentId: string; locationId: string | null; productId: string; day: string; pieces: number; net: number };
/** One product line of a stock waybill into an agent hub (from the store or another hub). */
export type HistoryMove = {
  fromAgentId: string | null; fromLocationId: string | null; toAgentId: string; toLocationId: string | null;
  productId: string; pieces: number; fee: number; sentOn: string; receivedOn: string | null;
};

export type Scenario = "slow" | "usual" | "good";
export const SCENARIOS: Scenario[] = ["slow", "usual", "good"];
export type Basis = "hub" | "agent" | "product" | "none";

const hubKey = (agentId: string, locationId: string | null) => `${agentId}|${locationId ?? ""}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const latest = (x: string, y: string) => (x > y ? x : y);

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Sunday weeks [start..] covering `count` full weeks that end before `beforeWeek`. */
function weekStarts(beforeWeek: string, count: number, skip = 0) {
  return Array.from({ length: count }, (_, i) => addDays(beforeWeek, -7 * (count + skip - i)));
}

type Rate = { perWeek: Record<Scenario, number>; netEach: number; pieces: number; weeks: number; relayShare: number; relayDays: number };

/**
 * Weekly pieces (own sales + its part of sales at hubs it sent to) and money per
 * piece for one hub and product over the given weeks. null = nothing sold.
 */
function hubRate(args: {
  match: (agentId: string, locationId: string | null) => boolean;
  productId: string; weeks: string[];
  sales: HistorySale[]; moves: HistoryMove[];
}): Rate | null {
  const { productId, weeks } = args;
  const from = weeks[0], to = addDays(weeks[weeks.length - 1], 6);
  const inWindow = (day: string) => day >= from && day <= to;
  const weekly = new Map(weeks.map((w) => [w, 0]));
  let ownPieces = 0, ownNet = 0;
  for (const s of args.sales) {
    if (s.productId !== productId || !inWindow(s.day) || !args.match(s.agentId, s.locationId)) continue;
    weekly.set(sundayOf(s.day), (weekly.get(sundayOf(s.day)) ?? 0) + s.pieces);
    ownPieces += s.pieces; ownNet += s.net;
  }

  // Relay: hubs this one sent the product to, and its share of their stock.
  const outs = args.moves.filter((m) => m.productId === productId && m.fromAgentId && args.match(m.fromAgentId, m.fromLocationId) && inWindow(m.sentOn) && !args.match(m.toAgentId, m.toLocationId));
  let relayPieces = 0, relayNet = 0, feeSent = 0, piecesSent = 0;
  const transit: number[] = [];
  const dests = new Map<string, { agentId: string; locationId: string | null; fromUs: number }>();
  for (const m of outs) {
    const k = hubKey(m.toAgentId, m.toLocationId);
    const d = dests.get(k) ?? { agentId: m.toAgentId, locationId: m.toLocationId, fromUs: 0 };
    d.fromUs += m.pieces; dests.set(k, d);
    feeSent += m.fee; piecesSent += m.pieces;
    if (m.receivedOn) transit.push(Math.max(0, daysBetween(m.sentOn, m.receivedOn)));
  }
  for (const d of dests.values()) {
    const inbound = args.moves.filter((m) => m.productId === productId && m.toAgentId === d.agentId && (m.toLocationId ?? "") === (d.locationId ?? "") && inWindow(m.sentOn))
      .reduce((s, m) => s + m.pieces, 0);
    const share = inbound > 0 ? Math.min(1, d.fromUs / inbound) : 0;
    if (share <= 0) continue;
    for (const s of args.sales) {
      if (s.productId !== productId || !inWindow(s.day) || s.agentId !== d.agentId || (s.locationId ?? "") !== (d.locationId ?? "")) continue;
      weekly.set(sundayOf(s.day), (weekly.get(sundayOf(s.day)) ?? 0) + s.pieces * share);
      relayPieces += s.pieces * share; relayNet += s.net * share;
    }
  }
  const pieces = ownPieces + relayPieces;
  if (pieces <= 0) return null;

  // Weeks from the first one with a sale (earlier ones likely had no stock).
  const series = weeks.map((w) => weekly.get(w) ?? 0);
  const first = series.findIndex((v) => v > 0);
  const active = series.slice(first).sort((a, b) => a - b);
  const feeEach = piecesSent > 0 ? feeSent / piecesSent : 0;
  const relayEach = relayPieces > 0 ? relayNet / relayPieces - feeEach : 0;
  return {
    perWeek: { slow: quantile(active, 0.25), usual: quantile(active, 0.5), good: quantile(active, 0.75) },
    netEach: (ownNet + relayEach * relayPieces) / pieces,
    pieces, weeks: active.length, relayShare: relayPieces / pieces,
    relayDays: transit.length ? median(transit) : 0
  };
}

/** Best rate for a hub and product: the hub, else the agent's hubs, else the product's usual hub. */
function rateFor(args: { agentId: string; locationId: string | null; productId: string; weeks: string[]; sales: HistorySale[]; moves: HistoryMove[] }): { rate: Rate | null; basis: Basis } {
  const { agentId, locationId, productId, weeks, sales, moves } = args;
  const hub = hubRate({ match: (a, l) => a === agentId && (l ?? "") === (locationId ?? ""), productId, weeks, sales, moves });
  if (hub && hub.weeks >= 2) return { rate: hub, basis: "hub" };
  const agent = hubRate({ match: (a) => a === agentId, productId, weeks, sales, moves });
  if (agent && agent.weeks >= 2) return { rate: agent, basis: "agent" };
  // The product's usual hub: the middle of every hub that sold it.
  const hubs = new Map<string, { agentId: string; locationId: string | null }>();
  for (const s of sales) if (s.productId === productId) hubs.set(hubKey(s.agentId, s.locationId), { agentId: s.agentId, locationId: s.locationId });
  const rates = [...hubs.values()].map((h) => hubRate({ match: (a, l) => a === h.agentId && (l ?? "") === (h.locationId ?? ""), productId, weeks, sales, moves: [] })).filter((r): r is Rate => Boolean(r && r.weeks >= 2));
  if (rates.length) {
    const mid = (pick: (r: Rate) => number) => median(rates.map(pick));
    return { rate: { perWeek: { slow: mid((r) => r.perWeek.slow), usual: mid((r) => r.perWeek.usual), good: mid((r) => r.perWeek.good) }, netEach: mid((r) => r.netEach), pieces: rates.reduce((s, r) => s + r.pieces, 0), weeks: Math.max(...rates.map((r) => r.weeks)), relayShare: 0, relayDays: 0 }, basis: "product" };
  }
  if (hub || agent) return { rate: hub ?? agent, basis: hub ? "hub" : "agent" };
  return { rate: null, basis: "none" };
}

export type PredictionRow = {
  hubLabel: string; state: string; productId: string; productName: string;
  left: number; onTheWay: number; readyOn: string;
  perWeek: Record<Scenario, number>; sellOutOn: Record<Scenario, string | null>;
  netEach: number; costEach: number; moneyIn: Record<Scenario, number>; profit: Record<Scenario, number>;
  basis: Basis; soldBefore: number; weeksSeen: number; relayShare: number; confidence: "good" | "fair" | "low";
};

/**
 * What the loan's unsold stock should bring in, three ways (slow / usual / good
 * weeks), from real sales in the PREDICT_WEEKS full weeks before this one.
 */
export function predictLoan(a: {
  lots: LotResult[]; sales: HistorySale[]; moves: HistoryMove[]; today: string;
  /** Loan figures so far (summarizeLoan). */
  amount: number; costOfSold: number; profitSoFar: number; pot: number; withAgent: number; targetTurnovers: number;
  installments: Array<{ position: number; dueOn: string; left: number }>;
  leadDays: number;
  /** Ad cost per piece sold, by product (16 Dec 2026): charged to predicted sales too. */
  adPerPiece?: Record<string, number>;
}) {
  const thisWeek = sundayOf(a.today);
  const weeks = weekStarts(thisWeek, PREDICT_WEEKS);

  // Unsold loan pieces, grouped by hub and product.
  type Group = { lots: LotResult[]; agentId: string; locationId: string | null; hubLabel: string; state: string; productId: string; productName: string };
  const groups = new Map<string, Group>();
  for (const lot of a.lots) {
    if (lot.left <= 0) continue;
    const k = `${hubKey(lot.agentId, lot.locationId)}|${lot.productId}`;
    const g = groups.get(k) ?? { lots: [], agentId: lot.agentId, locationId: lot.locationId, hubLabel: lot.hubLabel, state: lot.state, productId: lot.productId, productName: lot.productName };
    g.lots.push(lot); groups.set(k, g);
  }

  const end = a.installments.length ? a.installments.reduce((m, i) => (i.dueOn > m ? i.dueOn : m), a.installments[0].dueOn) : null;
  const horizon = addDays(a.today, HORIZON_DAYS);
  // Money in per day, per scenario (day key -> naira), and cost of pieces sold by the end date.
  const cash: Record<Scenario, Map<string, number>> = { slow: new Map(), usual: new Map(), good: new Map() };
  const costByEnd: Record<Scenario, number> = { slow: 0, usual: 0, good: 0 };
  const moneyByEnd: Record<Scenario, number> = { slow: 0, usual: 0, good: 0 };
  const addCash = (s: Scenario, day: string, v: number) => cash[s].set(day, (cash[s].get(day) ?? 0) + v);

  const rows: PredictionRow[] = [...groups.values()].map((g) => {
    const { rate, basis } = rateFor({ agentId: g.agentId, locationId: g.locationId, productId: g.productId, weeks, sales: a.sales, moves: a.moves });
    // Each lot can sell from the day it lands (on-the-way stock: sent + usual travel days).
    const parts = g.lots.map((l) => ({
      left: l.left, cost: l.unitCost,
      readyOn: l.receivedOn ? a.today : latest(addDays(l.dispatchedOn ?? a.today, a.leadDays), a.today)
    })).sort((x, y) => x.readyOn.localeCompare(y.readyOn));
    const left = parts.reduce((s, p) => s + p.left, 0);
    const onTheWay = g.lots.filter((l) => !l.receivedOn).reduce((s, l) => s + l.left, 0);
    const costEach = left > 0 ? parts.reduce((s, p) => s + p.left * p.cost, 0) / left : 0;
    const readyOn = parts[0]?.readyOn ?? a.today;
    const netEach = rate?.netEach ?? 0;
    const sellOutOn = { slow: null, usual: null, good: null } as Record<Scenario, string | null>;
    const moneyIn = { slow: 0, usual: 0, good: 0 } as Record<Scenario, number>;
    const profit = { slow: 0, usual: 0, good: 0 } as Record<Scenario, number>;

    for (const s of SCENARIOS) {
      const perDay = (rate?.perWeek[s] ?? 0) / 7;
      if (perDay <= 0) continue;
      // Day by day: sell what has landed, oldest lot first.
      const stock = parts.map((p) => ({ ...p }));
      let sold = 0, carry = 0;
      for (let day = a.today; day <= horizon && sold < left - 1e-9; day = addDays(day, 1)) {
        let can = perDay + carry;
        let soldToday = 0, costToday = 0;
        for (const p of stock) {
          if (p.readyOn > day || p.left <= 0 || can <= 0) continue;
          const take = Math.min(p.left, can);
          p.left -= take; can -= take; soldToday += take; costToday += take * p.cost;
        }
        carry = 0;
        if (soldToday <= 0) continue;
        sold += soldToday;
        const money = soldToday * netEach;
        moneyIn[s] += money; profit[s] += money - costToday - soldToday * Math.max(0, a.adPerPiece?.[g.productId] ?? 0);
        // Own sales pay in now; the part sold at hubs it sends on to comes a few days later.
        const relay = rate!.relayShare;
        addCash(s, day, money * (1 - relay));
        if (relay > 0) addCash(s, addDays(day, Math.round(rate!.relayDays)), money * relay);
        if (end && day <= end) { moneyByEnd[s] += money; costByEnd[s] += costToday; }
        if (sold >= left - 1e-9) sellOutOn[s] = day;
      }
    }
    const soldBefore = Math.round(rate?.pieces ?? 0);
    const weeksSeen = rate?.weeks ?? 0;
    const confidence: PredictionRow["confidence"] = basis === "hub" && weeksSeen >= 4 && soldBefore >= 10 ? "good" : basis === "hub" || basis === "agent" ? "fair" : "low";
    return {
      hubLabel: g.hubLabel, state: g.state, productId: g.productId, productName: g.productName, left: Math.round(left), onTheWay: Math.round(onTheWay), readyOn,
      perWeek: { slow: r2(rate?.perWeek.slow ?? 0), usual: r2(rate?.perWeek.usual ?? 0), good: r2(rate?.perWeek.good ?? 0) },
      sellOutOn, netEach: Math.round(netEach), costEach: Math.round(costEach),
      moneyIn: { slow: Math.round(moneyIn.slow), usual: Math.round(moneyIn.usual), good: Math.round(moneyIn.good) },
      profit: { slow: Math.round(profit.slow), usual: Math.round(profit.usual), good: Math.round(profit.good) },
      basis, soldBefore, weeksSeen, relayShare: Math.round((rate?.relayShare ?? 0) * 100) / 100, confidence
    };
  }).sort((x, y) => y.moneyIn.usual - x.moneyIn.usual);

  // Stock cost sold per day at each pace (what restocking would have to buy back).
  const costPerDay = Object.fromEntries(SCENARIOS.map((s) => [s, rows.reduce((t, r) => t + (r.perWeek[s] / 7) * r.costEach, 0)])) as Record<Scenario, number>;
  const totals = Object.fromEntries(SCENARIOS.map((s) => {
    const moneyIn = rows.reduce((t, r) => t + r.moneyIn[s], 0);
    const profitLeft = rows.reduce((t, r) => t + r.profit[s], 0);
    const outs = rows.map((r) => r.sellOutOn[s]);
    const sellOutOn = outs.length && outs.every(Boolean) ? (outs as string[]).reduce((m, d) => (d > m ? d : m)) : null;
    return [s, {
      moneyIn, profitLeft, profitEnd: Math.round(a.profitSoFar + profitLeft), sellOutOn,
      byEnd: end ? {
        moneyIn: Math.round(moneyByEnd[s]),
        // Only the stock bought so far.
        turns: a.amount > 0 ? Math.round(((a.costOfSold + costByEnd[s]) / a.amount) * 10) / 10 : null,
        // If you keep restocking as money comes in, selling at this pace until the last payment.
        turnsIfRestocked: a.amount > 0 ? Math.round(((a.costOfSold + costPerDay[s] * Math.max(0, daysBetween(a.today, end))) / a.amount) * 10) / 10 : null
      } : null
    }];
  })) as Record<Scenario, { moneyIn: number; profitLeft: number; profitEnd: number; sellOutOn: string | null; byEnd: { moneyIn: number; turns: number | null; turnsIfRestocked: number | null } | null }>;

  // Weekly money in (Sunday weeks), for the chart: up to 26 weeks.
  const weekly: Array<{ week: string } & Record<Scenario, number>> = [];
  for (let w = thisWeek, i = 0; i < 26; w = addDays(w, 7), i++) weekly.push({ week: w, slow: 0, usual: 0, good: 0 });
  for (const s of SCENARIOS) for (const [day, v] of cash[s]) {
    const row = weekly.find((x) => x.week === sundayOf(day));
    if (row) row[s] += v;
  }
  for (const row of weekly) for (const s of SCENARIOS) row[s] = Math.round(row[s]);
  while (weekly.length > 1 && SCENARIOS.every((s) => weekly[weekly.length - 1][s] === 0)) weekly.pop();

  // Payments: is there money for each one? Cash now + agents' unpaid money + sales paid in by then.
  let due = 0;
  const installments = [...a.installments].sort((x, y) => x.dueOn.localeCompare(y.dueOn)).map((i) => {
    due += i.left;
    const by = addDays(i.dueOn, -AGENT_PAY_DAYS);
    const have = Object.fromEntries(SCENARIOS.map((s) => {
      let t = Math.max(0, a.pot) + Math.max(0, a.withAgent);
      for (const [day, v] of cash[s]) if (day <= by) t += v;
      return [s, Math.round(t)];
    })) as Record<Scenario, number>;
    return { position: i.position, dueOn: i.dueOn, left: Math.round(i.left), dueSoFar: Math.round(due), have, covered: Object.fromEntries(SCENARIOS.map((s) => [s, have[s] >= due - 0.5])) as Record<Scenario, boolean> };
  });

  return {
    from: weeks[0], to: addDays(weeks[weeks.length - 1], 6), weeksUsed: PREDICT_WEEKS,
    rows, totals, weekly, installments, endOn: end,
    noHistory: rows.filter((r) => r.basis === "none").reduce((s, r) => s + r.left, 0),
    accuracy: checkAccuracy({ groups: [...groups.values()], sales: a.sales, moves: a.moves, thisWeek })
  };
}

/**
 * How good the method is here: run it a month back (weeks 5-12 before this one)
 * and compare the usual-week pieces it expected for the last 4 weeks with what
 * really sold, at the same hubs and products. null = not enough history.
 */
export function checkAccuracy(a: { groups: Array<{ agentId: string; locationId: string | null; productId: string }>; sales: HistorySale[]; moves: HistoryMove[]; thisWeek: string }) {
  const past = weekStarts(a.thisWeek, PREDICT_WEEKS, CHECK_WEEKS);
  const recent = weekStarts(a.thisWeek, CHECK_WEEKS);
  let expected = 0, actual = 0, rows = 0;
  const seen = new Set<string>();
  for (const g of a.groups) {
    const k = `${hubKey(g.agentId, g.locationId)}|${g.productId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const before = rateFor({ agentId: g.agentId, locationId: g.locationId, productId: g.productId, weeks: past, sales: a.sales, moves: a.moves });
    if (!before.rate || before.basis === "product" || before.basis === "none") continue;
    const after = hubRate({ match: before.basis === "hub" ? (x, l) => x === g.agentId && (l ?? "") === (g.locationId ?? "") : (x) => x === g.agentId, productId: g.productId, weeks: recent, sales: a.sales, moves: a.moves });
    expected += before.rate.perWeek.usual * CHECK_WEEKS;
    actual += after?.pieces ?? 0;
    rows++;
  }
  if (rows === 0 || expected <= 0) return null;
  const off = actual > 0 ? Math.abs(expected - actual) / actual : 1;
  return { weeks: CHECK_WEEKS, from: recent[0], expected: Math.round(expected), actual: Math.round(actual), offPct: Math.round(off * 100), rows };
}

