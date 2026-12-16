// Loan Turnover (Bright, 12 Dec 2026): pure maths, no database.
//
// A loan buys stock. The waybills that carried that stock are ticked to the
// loan (round 1, 2, 3 ... = each time the money goes round). Each ticked
// waybill line is a "lot": pieces of one product at one agent hub.
//
// Matching rule (Bright chose "loan stock first"): once a lot has arrived,
// every piece of that product the hub delivers counts against the loan
// lots, oldest arrival first, until the lot is used up. Deliveries before the
// lot arrived never count.
//
// Money for a delivered piece = the order's money after the agent's delivery
// fee, shared across the order's pieces by their cost. Paid in = the same
// share of what the agent has sent; the rest is still with the agent.

export type InterestMode = "amount" | "percent" | "percent_month";

export type LoanLot = {
  loanId: string;
  waybillId: string;
  round: number;
  agentId: string;
  locationId: string | null;
  hubLabel: string;
  state: string;
  productId: string;
  productName: string;
  pieces: number;
  unitCost: number;
  /** This line's part of the waybill fee. */
  fee: number;
  dispatchedOn: string | null;
  /** null = still on the way: nothing can be sold from it yet. */
  receivedOn: string | null;
  /** Set on stock that loan stock reached by a hub-to-hub transfer (not ticked). */
  forwardedFrom?: { waybillId: string; agentId: string; locationId: string | null; hubLabel: string; state: string } | null;
  /** Hubs it passed through before this one, first to last. */
  via?: string[];
  /** Day the loan stock first left your store (for days-to-sell). */
  firstSentOn?: string | null;
  /**
   * false = an add-on or free gift riding with the main product (hooks, glue).
   * Its cost and money still count; it is NOT counted as loan pieces (Bright,
   * 15 Dec 2026: "360 pcs is wrong, it's supposed to be 30, the main product").
   */
  main?: boolean;
};

/** Counted as loan pieces: main products (anything not marked otherwise). */
export const countsAsPiece = (lot: Pick<LoanLot, "main">) => lot.main !== false;

/** A waybill out of an agent hub: loan stock there moves with it (Bright, 13 Dec 2026). */
export type LoanTransfer = {
  waybillId: string;
  fromAgentId: string;
  fromLocationId: string | null;
  /** null = back to your store: the pieces leave the loan's selling stock. */
  toAgentId: string | null;
  toLocationId: string | null;
  toLabel: string;
  toState: string;
  dispatchedOn: string;
  receivedOn: string | null;
  createdAt: string;
  lines: Array<{ productId: string; pieces: number; /** This line's share of the fee (main products only); else by pieces. */ fee?: number }>;
  fee: number;
};

export type LoanDelivery = {
  orderId: string;
  agentId: string;
  locationId: string | null;
  deliveredOn: string;
  createdAt: string;
  /** gift = a free gift: it leaves stock (its cost counts) but earns none of the order's money (Bright, 13 Dec 2026). */
  lines: Array<{ productId: string; pieces: number; gift?: boolean }>;
  /** Order money after the agent's delivery fee (the gross when no fee is recorded yet). */
  net: number;
  remitted: number;
  paid: boolean;
};

export type LoanTerms = {
  id: string;
  amount: number;
  receivedOn: string;
  interestMode: InterestMode;
  interestValue: number;
  targetTurnovers: number;
  installments: Array<{ position: number; dueOn: string; amount: number }>;
  repayments: Array<{ paidOn: string; amount: number }>;
};

/**
 * A loan's own cost for one piece: "<round>:<product id>" (that round only),
 * else "<product id>" (every round), else null = the cost frozen at tick.
 */
export function loanCostFor(costs: Record<string, number> | undefined, round: number, productId: string): number | null {
  if (!costs) return null;
  return costs[`${round}:${productId}`] ?? costs[productId] ?? null;
}

export type LotResult = LoanLot & {
  sold: number; left: number; earned: number; paidIn: number; withAgent: number; costOfSold: number; lastSale: string | null;
  /** Pieces sent on to other hubs / back to the store. */
  forwarded: number; returned: number;
  /** Σ days × pieces: store → sold (for the average), and arrival → sent on (time sitting at a relay hub). */
  sellDaysSum: number; relayDaysSum: number;
  /** This waybill's own fee for these pieces (`fee` is what they carry in all, earlier legs included). */
  ownFee: number;
  /** Fee each piece carries (earlier legs included), fixed when the lot is made. */
  feeEach: number;
};

/** Days used to measure the selling pace. */
export const PACE_DAYS = 14;

const round2 = (v: number) => Math.round(v * 100) / 100;
export const dayMs = 86_400_000;
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / dayMs);
export const addDays = (key: string, days: number) => new Date(Date.parse(`${key}T12:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
export const sundayOf = (key: string) => addDays(key, -new Date(`${key}T12:00:00Z`).getUTCDay());

/** Interest for the whole loan. percent_month counts every started month up to the last payment. */
export function interestTotal(terms: Pick<LoanTerms, "amount" | "receivedOn" | "interestMode" | "interestValue" | "installments">) {
  const value = Math.max(0, Number(terms.interestValue) || 0);
  if (terms.interestMode === "amount") return round2(value);
  if (terms.interestMode === "percent") return round2((terms.amount * value) / 100);
  const lastDue = terms.installments.reduce((max, i) => (i.dueOn > max ? i.dueOn : max), terms.receivedOn);
  return round2((terms.amount * value * loanMonths(terms.receivedOn, lastDue)) / 100);
}

export const loanMonths = (receivedOn: string, lastDue: string) => Math.max(1, Math.ceil(daysBetween(receivedOn, lastDue) / 30));

/** Even split of a total over n payments, every `everyDays` days from the first date. The last one takes the rounding. */
export function evenInstallments(total: number, count: number, firstDue: string, everyDays: number) {
  const n = Math.max(1, Math.min(24, Math.floor(count)));
  const each = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => ({
    position: i + 1,
    dueOn: addDays(firstDue, i * everyDays),
    amount: i === n - 1 ? round2(total - each * (n - 1)) : each
  }));
}

/** What is wrong with a plan, or null. Payments must add up to the amount borrowed + interest. */
export function planProblem(args: { amount: number; receivedOn: string; interest: number; installments: Array<{ dueOn: string; amount: number }> }) {
  if (!(args.amount > 0)) return "Type the amount you borrowed.";
  if (args.installments.length === 0) return "Add at least one payment date.";
  for (const [i, inst] of args.installments.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inst.dueOn)) return `Payment ${i + 1} needs a date.`;
    if (inst.dueOn < args.receivedOn) return `Payment ${i + 1} is before the day you got the loan.`;
    if (!(inst.amount > 0)) return `Payment ${i + 1} needs an amount above zero.`;
  }
  const sum = round2(args.installments.reduce((s, i) => s + i.amount, 0));
  const total = round2(args.amount + args.interest);
  if (Math.abs(sum - total) > 0.5) return `The payments add up to ${sum.toLocaleString("en-NG")} but you owe ${total.toLocaleString("en-NG")} (amount borrowed + interest). Make them match.`;
  return null;
}

const sameHub = (lot: LoanLot, agentId: string, locationId: string | null) =>
  lot.agentId === agentId && (!lot.locationId || !locationId || lot.locationId === locationId);

export type LotTake = {
  loanId: string; waybillId: string; orderId: string; day: string; pieces: number; earned: number; cost: number; main: boolean;
  /** Detail for the per-sale breakdown (16 Dec 2026). */
  productId?: string; productName?: string; round?: number; hubLabel?: string; state?: string;
  paidIn?: number; withAgent?: number; fee?: number; sellDays?: number | null; via?: string[];
};

/**
 * Follow loan stock from the ticked waybills to where it sells. In date order:
 * a lot becomes sellable when it is received; a delivery from the hub counts
 * against loan lots there (loan stock first, oldest arrival first); a waybill
 * OUT of the hub takes loan pieces the same way and carries them to the next
 * hub as a new lot (with their share of both waybill fees), or back to the
 * store. Lots from ALL loans go in together so a piece is never counted twice.
 */
export function matchLots(lots: LoanLot[], deliveries: LoanDelivery[], costOf: (productId: string) => number, transfers: LoanTransfer[] = []): { lots: LotResult[]; takes: LotTake[] } {
  const takes: LotTake[] = [];
  const blank = (lot: LoanLot): LotResult => ({ ...lot, sold: 0, left: lot.pieces, earned: 0, paidIn: 0, withAgent: 0, costOfSold: 0, lastSale: null, forwarded: 0, returned: 0, sellDaysSum: 0, relayDaysSum: 0, ownFee: lot.fee, feeEach: lot.pieces > 0 ? lot.fee / lot.pieces : 0, via: lot.via ?? [], firstSentOn: lot.firstSentOn ?? lot.dispatchedOn ?? lot.receivedOn });
  const results: LotResult[] = lots.map(blank);
  const byPool = new Map<string, LotResult[]>();
  const addToPool = (lot: LotResult) => {
    if (!lot.receivedOn) return;
    const key = `${lot.agentId}|${lot.productId}`;
    const pool = byPool.get(key) ?? [];
    pool.push(lot);
    pool.sort((x, y) => (x.receivedOn! < y.receivedOn! ? -1 : x.receivedOn! > y.receivedOn! ? 1 : x.waybillId.localeCompare(y.waybillId)));
    byPool.set(key, pool);
  };
  results.forEach(addToPool);

  /** Loan lots at this hub holding this product on this day, oldest arrival first. */
  const available = (agentId: string, locationId: string | null, productId: string, day: string) =>
    (byPool.get(`${agentId}|${productId}`) ?? []).filter((lot) => lot.left > 0 && lot.receivedOn! <= day && sameHub(lot, agentId, locationId));

  type Event = { day: string; at: string; kind: 0 | 1; sale?: LoanDelivery; move?: LoanTransfer };
  const events: Event[] = [
    ...deliveries.map((d) => ({ day: d.deliveredOn, at: d.createdAt, kind: 1 as const, sale: d })),
    ...transfers.map((t) => ({ day: t.dispatchedOn, at: t.createdAt, kind: 0 as const, move: t }))
  ].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : x.at < y.at ? -1 : x.at > y.at ? 1 : x.kind - y.kind));

  for (const ev of events) {
    if (ev.move) {
      const t = ev.move;
      const totalPieces = t.lines.reduce((sum, l) => sum + l.pieces, 0);
      const feePerPiece = totalPieces > 0 ? t.fee / totalPieces : 0;
      for (const line of t.lines) {
        let need = line.pieces;
        const lineFeeEach = line.fee !== undefined && line.pieces > 0 ? line.fee / line.pieces : feePerPiece;
        for (const lot of available(t.fromAgentId, t.fromLocationId, line.productId, t.dispatchedOn)) {
          if (need <= 0) break;
          const take = Math.min(need, lot.left);
          need -= take;
          // The part of the earlier fees these pieces carry moves with them (fixed per piece).
          const carried = lot.feeEach * take;
          lot.left -= take;
          lot.relayDaysSum += Math.max(0, daysBetween(lot.receivedOn!, t.dispatchedOn)) * take;
          if (!t.toAgentId) { lot.returned += take; continue; }
          lot.forwarded += take;
          lot.fee -= carried;
          const child = blank({
            loanId: lot.loanId, waybillId: t.waybillId, round: lot.round, agentId: t.toAgentId, locationId: t.toLocationId,
            hubLabel: t.toLabel, state: t.toState, productId: lot.productId, productName: lot.productName, pieces: take,
            unitCost: lot.unitCost, fee: carried + lineFeeEach * take, dispatchedOn: t.dispatchedOn, receivedOn: t.receivedOn,
            forwardedFrom: { waybillId: lot.waybillId, agentId: lot.agentId, locationId: lot.locationId, hubLabel: lot.hubLabel, state: lot.state },
            via: [...(lot.via ?? []), lot.hubLabel], firstSentOn: lot.firstSentOn, main: lot.main
          });
          child.ownFee = lineFeeEach * take;
          results.push(child);
          addToPool(child);
        }
      }
      continue;
    }
    const d = ev.sale!;
    // The order's money goes to the products the customer paid for; free gifts get none.
    const paid = d.lines.some((l) => !l.gift) ? d.lines.filter((l) => !l.gift) : d.lines;
    const orderCost = paid.reduce((sum, l) => sum + Math.max(0, costOf(l.productId)) * l.pieces, 0);
    const orderPieces = paid.reduce((sum, l) => sum + l.pieces, 0);
    if (orderPieces <= 0) continue;
    const owed = d.paid ? 0 : Math.max(0, d.net - d.remitted);
    const remitted = Math.min(d.remitted, d.net);
    for (const line of d.lines) {
      let need = line.pieces;
      for (const lot of available(d.agentId, d.locationId, line.productId, d.deliveredOn)) {
        if (need <= 0) break;
        const take = Math.min(need, lot.left);
        need -= take;
        lot.left -= take;
        lot.sold += take;
        const share = !paid.includes(line) ? 0 : orderCost > 0 ? (Math.max(0, costOf(line.productId)) * take) / orderCost : take / orderPieces;
        lot.earned += d.net * share;
        lot.paidIn += remitted * share;
        lot.withAgent += owed * share;
        lot.costOfSold += lot.unitCost * take;
        if (lot.firstSentOn) lot.sellDaysSum += Math.max(0, daysBetween(lot.firstSentOn, d.deliveredOn)) * take;
        if (!lot.lastSale || d.deliveredOn > lot.lastSale) lot.lastSale = d.deliveredOn;
        takes.push({
          loanId: lot.loanId, waybillId: lot.waybillId, orderId: d.orderId, day: d.deliveredOn, pieces: take, earned: d.net * share, cost: lot.unitCost * take, main: countsAsPiece(lot),
          productId: lot.productId, productName: lot.productName, round: lot.round, hubLabel: lot.hubLabel, state: lot.state,
          paidIn: remitted * share, withAgent: owed * share, fee: lot.feeEach * take,
          sellDays: lot.firstSentOn ? Math.max(0, daysBetween(lot.firstSentOn, d.deliveredOn)) : null, via: [...(lot.via ?? []), lot.hubLabel]
        });
      }
    }
  }
  for (const lot of results) { lot.earned = round2(lot.earned); lot.paidIn = round2(lot.paidIn); lot.withAgent = round2(lot.withAgent); lot.costOfSold = round2(lot.costOfSold); lot.fee = round2(lot.fee); lot.ownFee = round2(lot.ownFee); }
  return { lots: results, takes };
}

/** Pieces (main products only) and money (everything) per day for one loan, from the takes matchLots logged. */
export function dailySales(takes: LotTake[], loanId: string) {
  const days = new Map<string, { pieces: number; earned: number; cost: number }>();
  for (const take of takes) {
    if (take.loanId !== loanId) continue;
    const day = days.get(take.day) ?? { pieces: 0, earned: 0, cost: 0 };
    if (take.main !== false) day.pieces += take.pieces;
    day.earned += take.earned;
    day.cost += take.cost;
    days.set(take.day, day);
  }
  return days;
}

export type InstallmentState = "paid" | "part_paid" | "overdue" | "due_soon" | "upcoming";
export type LoanHealth = "paid_off" | "safe" | "tight" | "at_risk" | "overdue" | "not_started";

/** Everything the page shows for one loan. `lots` are THIS loan's matched lots. */
export function summarizeLoan(args: {
  terms: LoanTerms;
  lots: LotResult[];
  /** Pieces and money per day from this loan's lots (dailySales). */
  daily: Map<string, { pieces: number; earned: number; cost?: number }>;
  today: string;
  /**
   * Own money put into a round (16 Dec 2026): the part of the round's stock +
   * fees paid from the owner's pocket. The rest of the round's cost is loan money.
   */
  ownMoney?: Array<{ round: number; amount: number; note?: string | null; byName?: string | null; at?: string | null }>;
  /**
   * Ad cost per piece sold, by product (Bright, 16 Dec 2026: "I hope you added the
   * ads spent?"). The product's Ad Spend ÷ its delivered pieces over the same days.
   */
  adPerPiece?: Record<string, number>;
  /**
   * Ads already carried by this loan's sales, per round, worked out order by order
   * (ad-cohort.ts: each delivered order carries its order-day's spend). When set it
   * replaces adPerPiece for pieces SOLD; adPerPiece still prices pieces left.
   */
  adByRound?: Record<number, number>;
  /**
   * Running costs (16 Dec 2026): salaries, airtime, other expenses not already
   * counted per order, shared per delivered order. opsByRound = what this loan's
   * sales carried; opsPerPiece prices the pieces still to sell.
   */
  opsByRound?: Record<number, number>;
  opsPerPiece?: number;
}) {
  const { terms, lots, today } = args;
  const ownByRound = new Map<number, { amount: number; note: string | null; byName: string | null; at: string | null }>();
  for (const o of args.ownMoney ?? []) if (o.amount > 0) ownByRound.set(o.round, { amount: round2(o.amount), note: o.note ?? null, byName: o.byName ?? null, at: o.at ?? null });
  const interest = interestTotal(terms);
  const toPay = round2(terms.amount + interest);
  const repaid = round2(terms.repayments.reduce((s, r) => s + r.amount, 0));
  const owedLeft = round2(Math.max(0, toPay - repaid));

  // Payments fill instalments in date order.
  let pool = repaid;
  const installments = [...terms.installments].sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.position - b.position).map((inst) => {
    const paid = Math.min(inst.amount, Math.max(0, pool));
    pool -= paid;
    const left = round2(inst.amount - paid);
    const daysAway = daysBetween(today, inst.dueOn);
    const state: InstallmentState = left <= 0.5 ? "paid" : daysAway < 0 ? "overdue" : paid > 0 ? "part_paid" : daysAway <= 7 ? "due_soon" : "upcoming";
    return { ...inst, paid: round2(paid), left: left <= 0.5 ? 0 : left, daysAway, state };
  });
  const next = installments.find((i) => i.left > 0) ?? null;

  // Rounds = turnovers.
  // Ticked lots carry the stock; lots reached by a transfer (forwardedFrom) are the same
  // pieces further on, so they add sales and their own fee but never pieces or stock cost.
  // Pieces count main products only (countsAsPiece); money counts everything.
  const roundMap = new Map<number, { round: number; pieces: number; arrived: number; sold: number; returned: number; stockCost: number; fees: number; tickedFees: number; earned: number; paidIn: number; withAgent: number; costOfSold: number; adCost: number; waybills: Set<string>; firstArrived: string | null; lastSale: string | null }>();
  const adRate = (productId: string) => Math.max(0, args.adPerPiece?.[productId] ?? 0);
  for (const lot of lots) {
    const root = !lot.forwardedFrom;
    const r = roundMap.get(lot.round) ?? { round: lot.round, pieces: 0, arrived: 0, sold: 0, returned: 0, stockCost: 0, fees: 0, tickedFees: 0, earned: 0, paidIn: 0, withAgent: 0, costOfSold: 0, adCost: 0, waybills: new Set<string>(), firstArrived: null, lastSale: null };
    const counted = countsAsPiece(lot);
    if (root) {
      if (counted) r.pieces += lot.pieces;
      if (lot.receivedOn) { if (counted) r.arrived += lot.pieces; if (!r.firstArrived || lot.receivedOn < r.firstArrived) r.firstArrived = lot.receivedOn; }
      r.stockCost += lot.pieces * lot.unitCost;
      r.tickedFees += lot.ownFee;
      r.waybills.add(lot.waybillId);
    }
    if (counted) { r.sold += lot.sold; r.returned += lot.returned; r.adCost += lot.sold * adRate(lot.productId); }
    r.fees += lot.ownFee;
    r.earned += lot.earned;
    r.paidIn += lot.paidIn;
    r.withAgent += lot.withAgent;
    r.costOfSold += lot.costOfSold;
    if (lot.lastSale && (!r.lastSale || lot.lastSale > r.lastSale)) r.lastSale = lot.lastSale;
    roundMap.set(lot.round, r);
  }
  if (args.adByRound) for (const r of roundMap.values()) r.adCost = Math.max(0, args.adByRound[r.round] ?? 0);
  const opsOf = (round: number) => Math.max(0, args.opsByRound?.[round] ?? 0);
  const rounds = [...roundMap.values()].sort((a, b) => a.round - b.round).map((r) => ({
    round: r.round, pieces: r.pieces, arrived: r.arrived, sold: r.sold, left: r.pieces - r.sold - r.returned, returned: r.returned,
    stockCost: round2(r.stockCost), fees: round2(r.fees), tickedFees: round2(r.tickedFees), earned: round2(r.earned), paidIn: round2(r.paidIn), withAgent: round2(r.withAgent),
    costOfSold: round2(r.costOfSold), waybills: r.waybills.size, firstArrived: r.firstArrived, lastSale: r.lastSale,
    soldPct: r.pieces > 0 ? Math.round((r.sold / r.pieces) * 1000) / 10 : 0,
    status: (r.arrived === 0 ? "on_the_way" : r.sold + r.returned >= r.pieces ? "sold_out" : "selling") as "on_the_way" | "selling" | "sold_out",
    daysToSell: r.firstArrived && r.sold + r.returned >= r.pieces && r.lastSale ? Math.max(1, daysBetween(r.firstArrived, r.lastSale) + 1) : null,
    ...(() => {
      // How the round was paid for: own money first set by the owner, the rest is loan money.
      const cost = round2(r.stockCost + r.tickedFees);
      const own = ownByRound.get(r.round);
      const ownMoney = round2(Math.min(own?.amount ?? 0, cost > 0 ? cost : own?.amount ?? 0));
      const ownShare = cost > 0 ? Math.min(1, ownMoney / cost) : 0;
      const profit = round2(r.earned - r.costOfSold - r.fees - r.adCost - opsOf(r.round));
      return {
        adCost: round2(r.adCost), opsCost: round2(opsOf(r.round)), cost, ownMoney, loanMoney: round2(Math.max(0, cost - ownMoney)), ownShare: Math.round(ownShare * 1000) / 1000,
        profit, ownProfit: round2(profit * ownShare), loanProfit: round2(profit * (1 - ownShare)),
        loanCostOfSold: round2(r.costOfSold * (1 - ownShare)),
        ownNote: own?.note ?? null, ownBy: own?.byName ?? null, ownAt: own?.at ?? null
      };
    })()
  }));
  const ownMoneyIn = round2(rounds.reduce((t, r) => t + r.ownMoney, 0));

  const sum = (pick: (l: LotResult) => number) => round2(lots.reduce((s, l) => s + pick(l), 0));
  const rootSum = (pick: (l: LotResult) => number) => round2(lots.filter((l) => !l.forwardedFrom).reduce((s, l) => s + pick(l), 0));
  const pieces = rootSum((l) => (countsAsPiece(l) ? l.pieces : 0));
  const sold = sum((l) => (countsAsPiece(l) ? l.sold : 0));
  const piecesReturned = sum((l) => (countsAsPiece(l) ? l.returned : 0));
  const piecesLeft = pieces - sold - piecesReturned;
  // Not yet at a hub: ticked waybills still on the road, and loan stock on a transfer still on the road.
  const piecesOnTheWay = sum((l) => (l.receivedOn || !countsAsPiece(l) ? 0 : l.pieces));
  const stockCost = rootSum((l) => l.pieces * l.unitCost);
  const fees = sum((l) => l.ownFee);
  const forwardFees = sum((l) => (l.forwardedFrom ? l.ownFee : 0));
  const spent = round2(stockCost + fees);
  const earned = sum((l) => l.earned);
  const paidIn = sum((l) => l.paidIn);
  const withAgent = sum((l) => l.withAgent);
  const costOfSold = sum((l) => l.costOfSold);
  const returnedCost = sum((l) => l.returned * l.unitCost);
  const costLeft = round2(stockCost - costOfSold - returnedCost);

  // Money in the loan pot: borrowed + own money put in − spent on stock + paid in by agents − paid back.
  const pot = round2(terms.amount + ownMoneyIn - spent + paidIn - repaid);
  // Round 1 = stock bought with the loan itself. What it did not use is still loan money
  // (negative = round 1 cost more than the loan, the rest came from elsewhere).
  const r1 = rounds.find((r) => r.round === 1);
  const firstRoundCost = r1?.stockCost ?? 0;
  const firstRoundFees = r1?.tickedFees ?? 0;
  const loanLeft = round2(terms.amount - firstRoundCost - firstRoundFees + (r1?.ownMoney ?? 0));
  const unusedLoan = Math.max(0, loanLeft);
  // Own money: what was set on rounds, plus any shortfall the pot still shows.
  const ownMoneyAdded = round2(ownMoneyIn + Math.max(0, -pot));
  // Turnovers count the LOAN's money only: stock paid with own money is left out.
  const loanCostOfSold = round2(rounds.reduce((t, r) => t + r.loanCostOfSold, 0));
  const turnovers = terms.amount > 0 ? Math.round((loanCostOfSold / terms.amount) * 100) / 100 : 0;
  const roundsDone = rounds.filter((r) => r.status === "sold_out").length;

  // Pace over the last PACE_DAYS days (or since the first lot arrived, if sooner).
  const firstArrived = lots.reduce<string | null>((min, l) => (l.receivedOn && (!min || l.receivedOn < min) ? l.receivedOn : min), null);
  const paceDays = firstArrived ? Math.max(1, Math.min(PACE_DAYS, daysBetween(firstArrived, today) + 1)) : 0;
  let pacePieces = 0;
  let paceEarned = 0;
  let paceCost = 0;
  if (paceDays > 0) {
    const from = addDays(today, -(paceDays - 1));
    for (const [day, v] of args.daily) if (day >= from && day <= today) { pacePieces += v.pieces; paceEarned += v.earned; paceCost += v.cost ?? 0; }
  }
  const earnedPerDay = paceDays > 0 ? round2(paceEarned / paceDays) : 0;
  const piecesPerDay = paceDays > 0 ? Math.round((pacePieces / paceDays) * 100) / 100 : 0;
  const netPerPiece = sold > 0 ? round2(earned / sold) : null;
  const daysToSellLeft = piecesPerDay > 0 ? Math.ceil(piecesLeft / piecesPerDay) : null;

  // Turnover forecast: at today's pace, how many times will the money go round
  // before the last payment? (Bright, 13 Dec 2026: "if we choose 2 but sales are
  // slow, tell us there won't be 2, 3 or 4".)
  const lastDue = installments.reduce<string | null>((m, i) => (!m || i.dueOn > m ? i.dueOn : m), null);
  const turnForecast = forecastTurnovers({
    amount: terms.amount, target: terms.targetTurnovers, costOfSold: loanCostOfSold, soldPieces: sold,
    // Only the loan's share of each day's sold stock turns the loan's money.
    costPerDay: paceDays > 0 ? (paceCost / paceDays) * (costOfSold > 0 ? loanCostOfSold / costOfSold : 1) : 0, today, endOn: lastDue, paid: owedLeft <= 0.5
  });

  // Safe plan: what the next payment needs from each day of sales.
  const daysToNext = next ? Math.max(1, next.daysAway) : null;
  const needPerDay = next ? round2(next.left / daysToNext!) : 0;
  const keepPercent = next && earnedPerDay > 0 ? Math.round((needPerDay / earnedPerDay) * 1000) / 10 : null;
  // Whole loan: money still coming (with agents + stock left at the price sold so far) + pot cash vs what is still owed.
  const stockLeftValue = netPerPiece !== null ? round2(piecesLeft * netPerPiece) : null;
  const stillComing = round2(withAgent + (stockLeftValue ?? 0) + Math.max(0, pot));
  const coverage = owedLeft > 0 ? Math.round((stillComing / owedLeft) * 100) / 100 : null;
  // Whole-loan % of every naira from loan stock to keep, to clear everything still owed.
  const wholeKeepPercent = owedLeft > 0 && stockLeftValue !== null && stockLeftValue + withAgent > 0
    ? Math.round((Math.max(0, owedLeft - Math.max(0, pot)) / (stockLeftValue + withAgent)) * 1000) / 10 : null;

  let health: LoanHealth;
  if (owedLeft <= 0.5) health = "paid_off";
  else if (next && next.state === "overdue") health = "overdue";
  else if (pieces === 0 || sold === 0) health = lots.length > 0 && sold === 0 && next && next.daysAway <= 14 ? "at_risk" : "not_started";
  else if ((keepPercent !== null && keepPercent > 100) || (coverage !== null && coverage < 1)) health = "at_risk";
  else if ((keepPercent !== null && keepPercent > 60) || (coverage !== null && coverage < 1.2)) health = "tight";
  else health = "safe";

  // Profit after interest. Interest counts in full from day one.
  // Ads: each main piece sold carries its product's ad cost per delivered piece.
  const adCost = round2(rounds.reduce((t, r) => t + r.adCost, 0));
  const leftAdRate = (() => {
    const w = lots.filter((l) => countsAsPiece(l) && l.left > 0);
    const n = w.reduce((t, l) => t + l.left, 0);
    return n > 0 ? w.reduce((t, l) => t + l.left * adRate(l.productId), 0) / n : sold > 0 ? adCost / sold : 0;
  })();
  const adPerPieceSold = sold > 0 ? round2(adCost / sold) : round2(leftAdRate);
  const opsCost = round2(rounds.reduce((t, r) => t + r.opsCost, 0));
  const opsPerPiece = Math.max(0, args.opsPerPiece ?? 0);
  const profitSoFar = round2(earned - costOfSold - fees - adCost - opsCost - interest);
  // The same profit split by whose money bought the stock; interest is the loan's.
  const ownProfitSoFar = round2(rounds.reduce((t, r) => t + r.ownProfit, 0));
  const loanProfitSoFar = round2(profitSoFar - ownProfitSoFar);
  const expectedProfit = netPerPiece !== null ? round2(profitSoFar + piecesLeft * (netPerPiece - leftAdRate - opsPerPiece) - costLeft) : null;

  // Where the cash from loan sales goes, in the owner's order of priority
  // (16 Dec 2026): 1 the loan + interest, 2 stock bought again from sales money,
  // 3 your own money back, 4 ads back, 5 running costs back, then what is left.
  // "Covered" = cash already paid in by agents; money with agents and unsold stock
  // are shown beside it, not counted as cash.
  const restockFromSales = round2(Math.max(0, spent - terms.amount - ownMoneyIn));
  const recovery = (() => {
    let cash = paidIn;
    const step = (key: string, need: number) => { const covered = round2(Math.min(cash, Math.max(0, need))); cash = round2(cash - covered); return { key, need: round2(Math.max(0, need)), covered, left: round2(Math.max(0, need) - covered) }; };
    const steps = [
      step("loan", toPay),
      step("restock", restockFromSales),
      step("own", ownMoneyIn),
      step("ads", adCost),
      step("ops", opsCost)
    ];
    return { cashIn: paidIn, withAgent, steps, leftOver: round2(cash) };
  })();
  const marginBeforeInterest = earned > 0 ? Math.round(((earned - costOfSold - adCost) / earned) * 1000) / 10 : null;
  const returnOnLoan = expectedProfit !== null && terms.amount > 0 ? Math.round((expectedProfit / terms.amount) * 1000) / 10 : null;

  // Repay or restock: how much of the pot can go back into stock without missing a payment.
  const transitDays = lots.filter((l) => l.receivedOn && l.dispatchedOn).map((l) => Math.max(0, daysBetween(l.dispatchedOn!, l.receivedOn!)));
  const advice = restockAdvice({
    pot, withAgent, earnedPerDay, earned, costOfSold, stockLeftValue,
    installments: installments.filter((i) => i.left > 0).map((i) => ({ position: i.position, dueOn: i.dueOn, left: i.left, daysAway: i.daysAway })),
    leadDays: transitDays.length ? Math.max(1, median(transitDays)) : DEFAULT_LEAD_DAYS
  });

  // Weekly series (Sunday weeks) since the loan came in.
  const weeks = new Map<string, { week: string; pieces: number; earned: number }>();
  for (let w = sundayOf(terms.receivedOn); w <= today; w = addDays(w, 7)) weeks.set(w, { week: w, pieces: 0, earned: 0 });
  for (const [day, v] of args.daily) {
    const w = weeks.get(sundayOf(day));
    if (w) { w.pieces += v.pieces; w.earned = round2(w.earned + v.earned); }
  }

  return {
    interest, toPay, repaid, owedLeft, paidPct: toPay > 0 ? Math.min(100, Math.round((repaid / toPay) * 1000) / 10) : 0,
    installments, next: next ? { ...next, daysToNext: daysToNext! } : null,
    rounds, roundsDone, turnovers, targetTurnovers: terms.targetTurnovers,
    pieces, sold, piecesLeft, piecesOnTheWay, piecesReturned, forwardFees, stockCost, fees, spent, earned, paidIn, withAgent, costOfSold, costLeft,
    pot, unusedLoan, loanLeft, ownMoneyAdded, ownMoneyIn, ownProfitSoFar, loanProfitSoFar, loanCostOfSold, firstRoundCost, firstRoundFees,
    paceDays, earnedPerDay, piecesPerDay, netPerPiece, daysToSellLeft,
    needPerDay, needPerWeek: round2(needPerDay * 7), keepPercent, wholeKeepPercent, stockLeftValue, stillComing, coverage,
    adCost, adPerPieceSold, opsCost, opsPerPiece, recovery, restockFromSales, health, profitSoFar, expectedProfit, marginBeforeInterest, returnOnLoan, advice, turnForecast,
    weeks: [...weeks.values()]
  };
}

export type LoanSummary = ReturnType<typeof summarizeLoan>;

/**
 * One row per agent hub: what loan stock reached it (ticked, or forwarded from
 * another hub), what it sold, sent on, earned and was paid, its landed cost per
 * piece (product cost + its share of every waybill fee on the way), average
 * days from your store to sold, and profit so far.
 */
export function hubRows(lots: LotResult[]) {
  type Row = {
    key: string; agentId: string; locationId: string | null; hubLabel: string; state: string;
    pieces: number; sold: number; left: number; onTheWay: number; forwarded: number; returned: number;
    earned: number; paidIn: number; withAgent: number; stockCost: number; keptCost: number; keptPieces: number;
    sellDaysSum: number; relayDaysSum: number; lastSale: string | null; waybills: Set<string>;
    routes: Map<string, number>; sentTo: Map<string, number>;
    products: Map<string, { productId: string; productName: string; pieces: number; sold: number; main: boolean }>;
    /** Pieces kept here of every product, for the landed cost when no main product came here. */
    keptAll: number; soldAll: number;
  };
  const map = new Map<string, Row>();
  const keyOf = (agentId: string, locationId: string | null) => `${agentId}|${locationId ?? ""}`;
  for (const lot of lots) {
    const key = keyOf(lot.agentId, lot.locationId);
    const row = map.get(key) ?? {
      key, agentId: lot.agentId, locationId: lot.locationId, hubLabel: lot.hubLabel, state: lot.state,
      pieces: 0, sold: 0, left: 0, onTheWay: 0, forwarded: 0, returned: 0, earned: 0, paidIn: 0, withAgent: 0, stockCost: 0,
      keptCost: 0, keptPieces: 0, keptAll: 0, soldAll: 0, sellDaysSum: 0, relayDaysSum: 0, lastSale: null, waybills: new Set<string>(),
      routes: new Map(), sentTo: new Map(), products: new Map()
    };
    // Hub totals count main-product pieces; add-ons and gifts show on their own product line.
    const counted = countsAsPiece(lot);
    if (counted) {
      row.pieces += lot.pieces;
      row.sold += lot.sold;
      row.left += lot.left;
      row.forwarded += lot.forwarded;
      row.returned += lot.returned;
      if (!lot.receivedOn) row.onTheWay += lot.pieces;
    }
    row.earned += lot.earned;
    row.paidIn += lot.paidIn;
    row.withAgent += lot.withAgent;
    row.stockCost += lot.pieces * lot.unitCost;
    // Pieces that stayed here (sold, left, returned) with the fees they carry.
    // Landed cost per MAIN piece carries the add-ons' cost with it.
    const kept = lot.pieces - lot.forwarded;
    if (counted) row.keptPieces += kept;
    row.keptAll += kept;
    row.soldAll += lot.sold;
    row.keptCost += kept * lot.unitCost + lot.fee;
    if (counted) { row.sellDaysSum += lot.sellDaysSum; row.relayDaysSum += lot.relayDaysSum; }
    row.waybills.add(lot.waybillId);
    const route = lot.via && lot.via.length ? lot.via.join(" → ") : "";
    if (route && counted) row.routes.set(route, (row.routes.get(route) ?? 0) + lot.pieces);
    if (lot.lastSale && (!row.lastSale || lot.lastSale > row.lastSale)) row.lastSale = lot.lastSale;
    const p = row.products.get(lot.productId) ?? { productId: lot.productId, productName: lot.productName, pieces: 0, sold: 0, main: counted };
    p.pieces += lot.pieces;
    p.sold += lot.sold;
    row.products.set(lot.productId, p);
    map.set(key, row);
  }
  // Where each relay hub sent its loan stock.
  for (const lot of lots) {
    if (!lot.forwardedFrom) continue;
    const row = map.get(keyOf(lot.forwardedFrom.agentId, lot.forwardedFrom.locationId));
    const to = `${lot.hubLabel}${lot.state ? ` (${lot.state})` : ""}`;
    if (row && countsAsPiece(lot)) row.sentTo.set(to, (row.sentTo.get(to) ?? 0) + lot.pieces);
  }
  return [...map.values()].map((r) => {
    // No main product here (only add-ons came): fall back to every piece.
    const onlyAddOns = r.keptPieces === 0;
    const landedPieces = onlyAddOns ? r.keptAll : r.keptPieces;
    const landed = landedPieces > 0 ? r.keptCost / landedPieces : null;
    const soldForProfit = onlyAddOns ? r.soldAll : r.sold;
    const avgSellDays = r.sold > 0 ? Math.round((r.sellDaysSum / r.sold) * 10) / 10 : null;
    const moved = r.forwarded + r.returned;
    return {
      key: r.key, agentId: r.agentId, locationId: r.locationId, hubLabel: r.hubLabel, state: r.state,
      pieces: r.pieces, sold: r.sold, left: r.left, onTheWay: r.onTheWay, forwarded: r.forwarded, returned: r.returned,
      earned: round2(r.earned), paidIn: round2(r.paidIn), withAgent: round2(r.withAgent), stockCost: round2(r.stockCost),
      soldPct: r.pieces > 0 ? Math.round((r.sold / r.pieces) * 1000) / 10 : 0,
      landedPerPiece: landed === null ? null : round2(landed),
      netPerPiece: r.sold > 0 ? round2(r.earned / r.sold) : null,
      profit: landed === null ? round2(r.earned) : round2(r.earned - landed * soldForProfit),
      avgSellDays,
      relayDays: moved > 0 ? Math.round((r.relayDaysSum / moved) * 10) / 10 : null,
      relay: r.forwarded > 0,
      routes: [...r.routes.entries()].map(([via, pieces]) => ({ via, pieces })),
      sentTo: [...r.sentTo.entries()].map(([to, pieces]) => ({ to, pieces })).sort((x, y) => y.pieces - x.pieces),
      lastSale: r.lastSale, waybills: r.waybills.size, products: [...r.products.values()].sort((a, b) => Number(b.main) - Number(a.main) || b.pieces - a.pieces)
    };
  }).sort((a, b) => Number(b.relay) - Number(a.relay) || b.pieces - a.pieces);
}

// ── Repay or restock ────────────────────────────────────────────────────────
// Bright, 12 Dec 2026: "suggest how much we can repay and how much to use in
// restocking by looking at the time frame ... so it can't choke us".
//
// Cash is projected day by day. Sales keep coming at today's pace, reach you
// CASH_LAG_DAYS later, and money with agents comes in over AGENT_PAY_DAYS. A
// restock only sells once the loan stock already at the hubs is gone (loan
// stock first) and after it reaches the hub (leadDays). The largest restock
// that still leaves every payment covered, plus SAFETY of that payment, is
// suggested; the rest is kept for the lender.

export const DEFAULT_LEAD_DAYS = 4;
export const CASH_LAG_DAYS = 3;
export const AGENT_PAY_DAYS = 7;
export const SAFETY = 0.1;
/** Restock only when the loan stock already out runs this many days past the time on the road. */
export const RESTOCK_WHEN_DAYS = 10;
/** Never buy more than this many days of sales in one restock (no overstocking). */
export const COVER_DAYS = 30;
const STEPS = 100;

export function median(values: number[]) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export type AdviceVerdict = "restock" | "not_yet" | "hold" | "short" | "no_sales" | "paid_off" | "empty_pot";

export function restockAdvice(a: {
  pot: number; withAgent: number; earnedPerDay: number; earned: number; costOfSold: number; stockLeftValue: number | null;
  installments: Array<{ position: number; dueOn: string; left: number; daysAway: number }>;
  leadDays: number;
}) {
  const pot = Math.max(0, a.pot);
  const backPerNaira = a.costOfSold > 0 ? a.earned / a.costOfSold : null; // money back for each ₦1 of stock sold
  const rate = Math.max(0, a.earnedPerDay);
  const daysCurrent = rate > 0 && a.stockLeftValue !== null ? a.stockLeftValue / rate : 0; // days to sell loan stock already out
  const restockStart = Math.max(a.leadDays, daysCurrent);
  const dues = [...a.installments].sort((x, y) => x.daysAway - y.daysAway);
  const lastDay = dues.length ? Math.max(0, dues[dues.length - 1].daysAway) : 0;

  /** Cash you hold on day t (from today) if R goes into stock today. */
  const cashOn = (t: number, R: number) => {
    const eff = Math.max(0, t - CASH_LAG_DAYS);
    const fromStock = rate * Math.min(eff, daysCurrent);
    const restockMoney = backPerNaira ? R * backPerNaira : 0;
    const fromRestock = Math.min(restockMoney, rate * Math.max(0, eff - restockStart));
    const fromAgents = a.withAgent * Math.min(1, t / AGENT_PAY_DAYS);
    return pot - R + fromStock + fromRestock + fromAgents;
  };
  /** Payments due by day t (late ones count from today). */
  const dueBy = (t: number) => dues.filter((d) => Math.max(0, d.daysAway) <= t).reduce((s, d) => s + d.left, 0);
  const worstGap = (R: number) => {
    let worst = Infinity;
    let at: (typeof dues)[number] | null = null;
    for (const d of dues) {
      const t = Math.max(0, d.daysAway);
      const gap = cashOn(t, R) - dueBy(t) - SAFETY * d.left;
      if (gap < worst) { worst = gap; at = d; }
    }
    return { gap: worst, at };
  };

  // One restock = at most COVER_DAYS of sales, at cost.
  const coverCost = backPerNaira && rate > 0 ? (rate * COVER_DAYS) / backPerNaira : 0;
  const tooEarly = daysCurrent > a.leadDays + RESTOCK_WHEN_DAYS;
  const restockFromDay = tooEarly ? Math.ceil(daysCurrent - a.leadDays - RESTOCK_WHEN_DAYS) : 0;

  let verdict: AdviceVerdict;
  let restock = 0;
  let later = 0;
  if (!backPerNaira || rate <= 0) { verdict = dues.length === 0 ? "paid_off" : "no_sales"; if (dues.length === 0) restock = pot; }
  else if (dues.length === 0) { verdict = "paid_off"; restock = Math.min(pot, coverCost); }
  else if (pot <= 0) verdict = "empty_pot";
  else {
    let safe = 0;
    for (let i = STEPS; i >= 0; i -= 1) {
      const R = (pot * i) / STEPS;
      if (worstGap(R).gap >= 0) { safe = R; break; }
    }
    const capped = Math.min(safe, coverCost);
    if (worstGap(0).gap < 0) verdict = "short";
    else if (tooEarly) { verdict = "not_yet"; later = capped; }
    else { restock = capped; verdict = restock >= pot * 0.05 ? "restock" : "hold"; }
  }
  restock = Math.floor(restock / 1000) * 1000; // round down to the thousand
  later = Math.floor(later / 1000) * 1000;
  const keep = Math.round(pot - restock);
  const zero = dues.length ? worstGap(0) : { gap: 0, at: null };
  const shortBy = verdict === "short" ? Math.round(-zero.gap) : 0;
  const back = backPerNaira ? Math.round(restock * backPerNaira) : 0;
  const sellDays = rate > 0 ? Math.ceil(back / rate) : null;

  // Day-by-day picture for the chart: cash with the suggested restock, cash if nothing is restocked, payments due.
  const horizon = Math.min(180, Math.max(14, lastDay + 7));
  const series = [] as Array<{ day: number; withRestock: number; keepAll: number; due: number }>;
  for (let t = 0; t <= horizon; t += 1) {
    series.push({ day: t, withRestock: Math.round(cashOn(t, restock) - dueBy(t)), keepAll: Math.round(cashOn(t, 0) - dueBy(t)), due: Math.round(dueBy(t)) });
  }

  return {
    verdict, pot: Math.round(pot), restock, keep, restockFromDay, laterRestock: later, coverDays: COVER_DAYS, keepPct: pot > 0 ? Math.round((keep / pot) * 1000) / 10 : 100,
    backPerNaira: backPerNaira === null ? null : Math.round(backPerNaira * 100) / 100,
    restockBack: back, restockProfit: Math.max(0, back - restock), restockSellDays: sellDays,
    restockStartsSelling: Math.ceil(restockStart), leadDays: Math.round(a.leadDays), daysCurrentStock: Math.ceil(daysCurrent),
    shortBy, shortAt: zero.at ? { position: zero.at.position, dueOn: zero.at.dueOn } : null,
    tightest: restock > 0 ? (() => { const w = worstGap(restock); return w.at ? { position: w.at.position, dueOn: w.at.dueOn, spare: Math.round(w.gap) } : null; })() : null,
    series
  };
}

export type RestockAdvice = ReturnType<typeof restockAdvice>;

// ── Turnover forecast ───────────────────────────────────────────────────────
// Turnovers = cost of loan stock sold ÷ amount borrowed. At today's selling pace
// (cost of loan stock sold a day, last PACE_DAYS days) up to the last payment
// date. Assumes you keep restocking so there is always loan stock to sell.

export type TurnForecastStatus = "reached" | "on_track" | "behind" | "no_sales" | "no_end";

export function forecastTurnovers(a: {
  amount: number; target: number; costOfSold: number; soldPieces: number; costPerDay: number;
  today: string; endOn: string | null; paid?: boolean;
}) {
  const now = a.amount > 0 ? a.costOfSold / a.amount : 0;
  const daysLeft = a.endOn ? Math.max(0, daysBetween(a.today, a.endOn)) : null;
  const pace = Math.max(0, a.costPerDay);
  const byEnd = daysLeft !== null && a.amount > 0 ? (a.costOfSold + pace * daysLeft) / a.amount : null;
  const costPerPiece = a.soldPieces > 0 ? a.costOfSold / a.soldPieces : null;
  /** Day the money has gone round n times at this pace (null = never at this pace). */
  const dateFor = (n: number) => {
    const still = n * a.amount - a.costOfSold;
    if (still <= 0) return a.today;
    return pace > 0 ? addDays(a.today, Math.ceil(still / pace)) : null;
  };
  const top = Math.max(4, a.target);
  const levels = Array.from({ length: top }, (_, i) => i + 1).map((n) => {
    const date = dateFor(n);
    return { turns: n, date, inTime: Boolean(date && (!a.endOn || date <= a.endOn)), done: now >= n };
  });
  const stillForTarget = Math.max(0, a.target * a.amount - a.costOfSold);
  const needPerDay = daysLeft && daysLeft > 0 ? stillForTarget / daysLeft : null;
  const speedUpPct = needPerDay !== null && pace > 0 ? Math.round((needPerDay / pace - 1) * 100) : null;

  let status: TurnForecastStatus;
  if (now >= a.target) status = "reached";
  else if (!a.endOn) status = "no_end";
  else if (pace <= 0) status = "no_sales";
  else status = byEnd !== null && byEnd >= a.target ? "on_track" : "behind";

  return {
    status, target: a.target, now: Math.round(now * 100) / 100,
    byEnd: byEnd === null ? null : Math.round(byEnd * 10) / 10,
    endOn: a.endOn, daysLeft,
    costPerDay: Math.round(pace),
    piecesPerDay: costPerPiece ? Math.round((pace / costPerPiece) * 10) / 10 : null,
    needCostPerDay: needPerDay === null ? null : Math.round(needPerDay),
    needPiecesPerDay: needPerDay !== null && costPerPiece ? Math.round((needPerDay / costPerPiece) * 10) / 10 : null,
    speedUpPct, targetDate: dateFor(a.target),
    reachable: levels.filter((l) => l.inTime || l.done).reduce((m, l) => Math.max(m, l.turns), 0),
    levels
  };
}

export type TurnForecast = ReturnType<typeof forecastTurnovers>;

// ── Are we on track? (Bright, 16 Dec 2026: "the rack is 6 pcs... we can't tell
// if we did well or not"). Puts the loan's sales next to what these hubs
// normally sell, what repaying needs, and the orders already waiting.
export type OnTrackVerdict = "too_early" | "no_history" | "ahead" | "on_track" | "behind" | "far_behind" | "sold_out";

export function onTrack(a: {
  pieces: number; sold: number; firstArrived: string | null; today: string;
  /** Main pieces a day these hubs sold of these products before the loan stock came. */
  normalPerDay: number; normalDays: number;
  /** Money per piece after the agent's fee: this loan's own, else the hubs' usual. */
  netPerPiece: number | null;
  toPay: number; repaid: number; lastDue: string | null;
  waitingOrders: number; waitingPieces: number;
}) {
  const daysSince = a.firstArrived ? Math.max(1, daysBetween(a.firstArrived, a.today) + 1) : 0;
  const expectedByNow = a.normalPerDay > 0 ? Math.min(a.pieces, Math.round(a.normalPerDay * daysSince)) : null;
  const ratio = expectedByNow && expectedByNow > 0 ? a.sold / expectedByNow : null;
  let verdict: OnTrackVerdict;
  if (a.pieces > 0 && a.sold >= a.pieces) verdict = "sold_out";
  else if (!a.firstArrived) verdict = "too_early";
  else if (a.normalPerDay <= 0 || expectedByNow === null) verdict = "no_history";
  else if (expectedByNow < 2) verdict = "too_early";
  else if (ratio! >= 1.1) verdict = "ahead";
  else if (ratio! >= 0.85) verdict = "on_track";
  else if (ratio! >= 0.5) verdict = "behind";
  else verdict = "far_behind";

  const owed = Math.max(0, a.toPay - a.repaid);
  const piecesToRepay = a.netPerPiece && a.netPerPiece > 0 ? Math.ceil(a.toPay / a.netPerPiece) : null;
  const daysLeft = a.lastDue ? Math.max(0, daysBetween(a.today, a.lastDue)) : null;
  const stillToSellForRepay = piecesToRepay !== null ? Math.max(0, piecesToRepay - a.sold) : null;
  const needPerDayToRepay = stillToSellForRepay !== null && daysLeft ? Math.round((stillToSellForRepay / daysLeft) * 10) / 10 : null;
  const normalDaysToSellAll = a.normalPerDay > 0 ? Math.ceil(a.pieces / a.normalPerDay) : null;
  const normalSellOutOn = a.firstArrived && normalDaysToSellAll !== null ? addDays(a.firstArrived, normalDaysToSellAll - 1) : null;
  return {
    daysSince, normalPerDay: Math.round(a.normalPerDay * 10) / 10, normalDays: a.normalDays,
    expectedByNow, sold: a.sold, pieces: a.pieces, verdict,
    pacePct: ratio === null ? null : Math.round(ratio * 100),
    netPerPiece: a.netPerPiece === null ? null : Math.round(a.netPerPiece),
    piecesToRepay, repayCoveredByStock: piecesToRepay !== null ? piecesToRepay <= a.pieces : null,
    stillToSellForRepay, needPerDayToRepay, daysLeft, owed: round2(owed),
    normalDaysToSellAll, normalSellOutOn,
    waitingOrders: a.waitingOrders, waitingPieces: a.waitingPieces
  };
}
export type OnTrack = ReturnType<typeof onTrack>;
