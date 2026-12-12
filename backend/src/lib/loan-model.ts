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
};

export type LoanDelivery = {
  orderId: string;
  agentId: string;
  locationId: string | null;
  deliveredOn: string;
  createdAt: string;
  lines: Array<{ productId: string; pieces: number }>;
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

export type LotResult = LoanLot & { sold: number; left: number; earned: number; paidIn: number; withAgent: number; costOfSold: number; lastSale: string | null };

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

const sameHub = (lot: LoanLot, d: LoanDelivery) =>
  lot.agentId === d.agentId && (!lot.locationId || !d.locationId || lot.locationId === d.locationId);

/**
 * Share every delivery out to the lots it sold from (loan stock first, oldest
 * arrival first). Lots from ALL loans go in together so one delivered piece is
 * never counted for two loans.
 */
export type LotTake = { loanId: string; waybillId: string; orderId: string; day: string; pieces: number; earned: number };

export function matchLots(lots: LoanLot[], deliveries: LoanDelivery[], costOf: (productId: string) => number): { lots: LotResult[]; takes: LotTake[] } {
  const takes: LotTake[] = [];
  const results: LotResult[] = lots.map((lot) => ({ ...lot, sold: 0, left: lot.pieces, earned: 0, paidIn: 0, withAgent: 0, costOfSold: 0, lastSale: null }));
  const byPool = new Map<string, LotResult[]>();
  for (const lot of results) {
    if (!lot.receivedOn) continue;
    const key = `${lot.agentId}|${lot.productId}`;
    const pool = byPool.get(key) ?? [];
    pool.push(lot);
    byPool.set(key, pool);
  }
  for (const pool of byPool.values()) pool.sort((a, b) => (a.receivedOn! < b.receivedOn! ? -1 : a.receivedOn! > b.receivedOn! ? 1 : a.waybillId.localeCompare(b.waybillId)));

  const ordered = [...deliveries].sort((a, b) => (a.deliveredOn < b.deliveredOn ? -1 : a.deliveredOn > b.deliveredOn ? 1 : a.createdAt.localeCompare(b.createdAt)));
  for (const d of ordered) {
    const orderCost = d.lines.reduce((s, l) => s + Math.max(0, costOf(l.productId)) * l.pieces, 0);
    const orderPieces = d.lines.reduce((s, l) => s + l.pieces, 0);
    if (orderPieces <= 0) continue;
    const owed = d.paid ? 0 : Math.max(0, d.net - d.remitted);
    const remitted = Math.min(d.remitted, d.net);
    for (const line of d.lines) {
      let need = line.pieces;
      const pool = byPool.get(`${d.agentId}|${line.productId}`);
      if (!pool || need <= 0) continue;
      for (const lot of pool) {
        if (need <= 0) break;
        if (lot.left <= 0 || lot.receivedOn! > d.deliveredOn || !sameHub(lot, d)) continue;
        const take = Math.min(need, lot.left);
        need -= take;
        lot.left -= take;
        lot.sold += take;
        const share = orderCost > 0 ? (Math.max(0, costOf(line.productId)) * take) / orderCost : take / orderPieces;
        lot.earned += d.net * share;
        lot.paidIn += remitted * share;
        lot.withAgent += owed * share;
        lot.costOfSold += lot.unitCost * take;
        if (!lot.lastSale || d.deliveredOn > lot.lastSale) lot.lastSale = d.deliveredOn;
        takes.push({ loanId: lot.loanId, waybillId: lot.waybillId, orderId: d.orderId, day: d.deliveredOn, pieces: take, earned: d.net * share });
      }
    }
  }
  for (const lot of results) { lot.earned = round2(lot.earned); lot.paidIn = round2(lot.paidIn); lot.withAgent = round2(lot.withAgent); lot.costOfSold = round2(lot.costOfSold); }
  return { lots: results, takes };
}

/** Pieces and money per day for one loan, from the takes matchLots logged. */
export function dailySales(takes: LotTake[], loanId: string) {
  const days = new Map<string, { pieces: number; earned: number }>();
  for (const take of takes) {
    if (take.loanId !== loanId) continue;
    const day = days.get(take.day) ?? { pieces: 0, earned: 0 };
    day.pieces += take.pieces;
    day.earned += take.earned;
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
  daily: Map<string, { pieces: number; earned: number }>;
  today: string;
}) {
  const { terms, lots, today } = args;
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
  const roundMap = new Map<number, { round: number; pieces: number; arrived: number; sold: number; stockCost: number; fees: number; earned: number; paidIn: number; withAgent: number; costOfSold: number; waybills: Set<string>; firstArrived: string | null; lastSale: string | null }>();
  for (const lot of lots) {
    const r = roundMap.get(lot.round) ?? { round: lot.round, pieces: 0, arrived: 0, sold: 0, stockCost: 0, fees: 0, earned: 0, paidIn: 0, withAgent: 0, costOfSold: 0, waybills: new Set<string>(), firstArrived: null, lastSale: null };
    r.pieces += lot.pieces;
    if (lot.receivedOn) { r.arrived += lot.pieces; if (!r.firstArrived || lot.receivedOn < r.firstArrived) r.firstArrived = lot.receivedOn; }
    r.sold += lot.sold;
    r.stockCost += lot.pieces * lot.unitCost;
    r.fees += lot.fee;
    r.earned += lot.earned;
    r.paidIn += lot.paidIn;
    r.withAgent += lot.withAgent;
    r.costOfSold += lot.costOfSold;
    r.waybills.add(lot.waybillId);
    if (lot.lastSale && (!r.lastSale || lot.lastSale > r.lastSale)) r.lastSale = lot.lastSale;
    roundMap.set(lot.round, r);
  }
  const rounds = [...roundMap.values()].sort((a, b) => a.round - b.round).map((r) => ({
    round: r.round, pieces: r.pieces, arrived: r.arrived, sold: r.sold, left: r.pieces - r.sold,
    stockCost: round2(r.stockCost), fees: round2(r.fees), earned: round2(r.earned), paidIn: round2(r.paidIn), withAgent: round2(r.withAgent),
    costOfSold: round2(r.costOfSold), waybills: r.waybills.size, firstArrived: r.firstArrived, lastSale: r.lastSale,
    soldPct: r.pieces > 0 ? Math.round((r.sold / r.pieces) * 1000) / 10 : 0,
    status: (r.arrived === 0 ? "on_the_way" : r.sold >= r.pieces ? "sold_out" : "selling") as "on_the_way" | "selling" | "sold_out",
    daysToSell: r.firstArrived && r.sold >= r.pieces && r.lastSale ? Math.max(1, daysBetween(r.firstArrived, r.lastSale) + 1) : null
  }));

  const sum = (pick: (l: LotResult) => number) => round2(lots.reduce((s, l) => s + pick(l), 0));
  const pieces = sum((l) => l.pieces);
  const sold = sum((l) => l.sold);
  const piecesLeft = pieces - sold;
  const piecesOnTheWay = sum((l) => (l.receivedOn ? 0 : l.pieces));
  const stockCost = sum((l) => l.pieces * l.unitCost);
  const fees = sum((l) => l.fee);
  const spent = round2(stockCost + fees);
  const earned = sum((l) => l.earned);
  const paidIn = sum((l) => l.paidIn);
  const withAgent = sum((l) => l.withAgent);
  const costOfSold = sum((l) => l.costOfSold);
  const costLeft = round2(stockCost - costOfSold);

  // Money in the loan pot: borrowed − spent on stock + paid in by agents − paid back.
  const pot = round2(terms.amount - spent + paidIn - repaid);
  // Round 1 = stock bought with the loan itself. What it did not use is still loan money
  // (negative = round 1 cost more than the loan, the rest came from elsewhere).
  const r1 = rounds.find((r) => r.round === 1);
  const firstRoundCost = r1?.stockCost ?? 0;
  const firstRoundFees = r1?.fees ?? 0;
  const loanLeft = round2(terms.amount - firstRoundCost - firstRoundFees);
  const unusedLoan = Math.max(0, loanLeft);
  const ownMoneyAdded = round2(Math.max(0, -pot));
  const turnovers = terms.amount > 0 ? Math.round((costOfSold / terms.amount) * 100) / 100 : 0;
  const roundsDone = rounds.filter((r) => r.status === "sold_out").length;

  // Pace over the last PACE_DAYS days (or since the first lot arrived, if sooner).
  const firstArrived = lots.reduce<string | null>((min, l) => (l.receivedOn && (!min || l.receivedOn < min) ? l.receivedOn : min), null);
  const paceDays = firstArrived ? Math.max(1, Math.min(PACE_DAYS, daysBetween(firstArrived, today) + 1)) : 0;
  let pacePieces = 0;
  let paceEarned = 0;
  if (paceDays > 0) {
    const from = addDays(today, -(paceDays - 1));
    for (const [day, v] of args.daily) if (day >= from && day <= today) { pacePieces += v.pieces; paceEarned += v.earned; }
  }
  const earnedPerDay = paceDays > 0 ? round2(paceEarned / paceDays) : 0;
  const piecesPerDay = paceDays > 0 ? Math.round((pacePieces / paceDays) * 100) / 100 : 0;
  const netPerPiece = sold > 0 ? round2(earned / sold) : null;
  const daysToSellLeft = piecesPerDay > 0 ? Math.ceil(piecesLeft / piecesPerDay) : null;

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
  const profitSoFar = round2(earned - costOfSold - fees - interest);
  const expectedProfit = netPerPiece !== null ? round2(profitSoFar + piecesLeft * netPerPiece - costLeft) : null;
  const marginBeforeInterest = earned > 0 ? Math.round(((earned - costOfSold) / earned) * 1000) / 10 : null;
  const returnOnLoan = expectedProfit !== null && terms.amount > 0 ? Math.round((expectedProfit / terms.amount) * 1000) / 10 : null;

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
    pieces, sold, piecesLeft, piecesOnTheWay, stockCost, fees, spent, earned, paidIn, withAgent, costOfSold, costLeft,
    pot, unusedLoan, loanLeft, ownMoneyAdded, firstRoundCost, firstRoundFees,
    paceDays, earnedPerDay, piecesPerDay, netPerPiece, daysToSellLeft,
    needPerDay, needPerWeek: round2(needPerDay * 7), keepPercent, wholeKeepPercent, stockLeftValue, stillComing, coverage,
    health, profitSoFar, expectedProfit, marginBeforeInterest, returnOnLoan,
    weeks: [...weeks.values()]
  };
}

export type LoanSummary = ReturnType<typeof summarizeLoan>;

/** One row per agent hub: what this loan sent there, sold, and was paid. */
export function hubRows(lots: LotResult[]) {
  const map = new Map<string, { key: string; agentId: string; locationId: string | null; hubLabel: string; state: string; pieces: number; sold: number; left: number; onTheWay: number; earned: number; paidIn: number; withAgent: number; stockCost: number; lastSale: string | null; waybills: Set<string>; products: Map<string, { productId: string; productName: string; pieces: number; sold: number }> }>();
  for (const lot of lots) {
    const key = `${lot.agentId}|${lot.locationId ?? ""}`;
    const row = map.get(key) ?? { key, agentId: lot.agentId, locationId: lot.locationId, hubLabel: lot.hubLabel, state: lot.state, pieces: 0, sold: 0, left: 0, onTheWay: 0, earned: 0, paidIn: 0, withAgent: 0, stockCost: 0, lastSale: null, waybills: new Set<string>(), products: new Map() };
    row.pieces += lot.pieces;
    row.sold += lot.sold;
    row.left += lot.left;
    if (!lot.receivedOn) row.onTheWay += lot.pieces;
    row.earned += lot.earned;
    row.paidIn += lot.paidIn;
    row.withAgent += lot.withAgent;
    row.stockCost += lot.pieces * lot.unitCost;
    row.waybills.add(lot.waybillId);
    if (lot.lastSale && (!row.lastSale || lot.lastSale > row.lastSale)) row.lastSale = lot.lastSale;
    const p = row.products.get(lot.productId) ?? { productId: lot.productId, productName: lot.productName, pieces: 0, sold: 0 };
    p.pieces += lot.pieces;
    p.sold += lot.sold;
    row.products.set(lot.productId, p);
    map.set(key, row);
  }
  return [...map.values()].map((r) => ({
    key: r.key, agentId: r.agentId, locationId: r.locationId, hubLabel: r.hubLabel, state: r.state,
    pieces: r.pieces, sold: r.sold, left: r.left, onTheWay: r.onTheWay,
    earned: round2(r.earned), paidIn: round2(r.paidIn), withAgent: round2(r.withAgent), stockCost: round2(r.stockCost),
    soldPct: r.pieces > 0 ? Math.round((r.sold / r.pieces) * 1000) / 10 : 0,
    lastSale: r.lastSale, waybills: r.waybills.size, products: [...r.products.values()].sort((a, b) => b.pieces - a.pieces)
  })).sort((a, b) => b.stockCost - a.stockCost);
}
