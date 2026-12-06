/**
 * Finance & Accounting › financial intelligence: pure numbers (Bright's spec +
 * designs, 6 Dec 2026).
 *
 * No imports on purpose (tests load this file alone). Revenue, cost and profit
 * come in from App.tsx's summarizeRecognizedProfit through `ProfitFn`, so every
 * figure agrees with the Dashboard and the existing finance tabs to the naira.
 *
 * Decisions (Bright, 6 Dec 2026):
 *  - Weeks run Sunday to Saturday, like pay, weekly reports and the Stock Fund.
 *  - Gross profit keeps the app's meaning: revenue − product cost − delivery fees.
 *  - Money put into stock = stock held at cost on the day the stock log becomes
 *    exact (1 Sep 2026) + supplier goods received since ("Stock Added") +
 *    Stock Buys still on the way. A buy that arrives is logged as Stock Added,
 *    so nothing is counted twice.
 *  - "Recovered" = the product cost of pieces delivered since that day. It is
 *    NOT cash: cash is shown on its own.
 */

// ── Shapes handed in by App.tsx ────────────────────────────────────────────

export type FiOrder = {
  id: string; status: string; amount: number; productId: string | null; productName: string;
  createdKey: string; deliveredKey: string; state: string; agentId: string | null; agentName: string;
  /** Pieces of every product in the order (main, bundle, add-ons, gifts). */
  lines: Array<{ productId: string; qty: number }>;
  units: number;
  /** Product cost when delivered (0 otherwise). */
  cogs: number;
  /** What the agent still owes on this order (agent-receivables rule). 0 when not delivered. */
  owed: number;
  deliveredOn?: string;
};
export type FiExpense = { id: string; type: string; amount: number; date: string; productId: string | null; productName: string; description: string };
export type FiProfit = {
  revenue: number; cogs: number; recognizedLogistics: number; recordedOperatingExpense: number;
  totalBonusExpense: number; managerBonusExpense: number; operatingExpense: number; grossProfit: number; netProfit: number;
};
export type Basis = "calendar" | "cohort";
export type FiFilter = { productId?: string; agentId?: string; state?: string };
export type PeriodKind = "day" | "week" | "month" | "custom";
export type Period = { kind: PeriodKind; from: string; to: string };
export type ProfitFn = (args: { period: Period; basis: Basis; filter: FiFilter }) => FiProfit & { sharedCostsLeftOut: boolean };

export type StockMove = { date: string; productId: string; received: number; delivered: number; toAgents: number; toWarehouse: number; adjust: number };
export type StockData = {
  start: string; today: string;
  now: Array<{ productId: string; name: string; warehouse: number; hubs: number; inTransit: number }>;
  moves: StockMove[];
  openBuys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string }>;
  remitted: Array<{ date: string; agentId: string | null; amount: number }>;
};

// ── Dates (plain YYYY-MM-DD, Lagos days) ───────────────────────────────────

export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const sundayOf = (day: string) => addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
export const monthEnd = (day: string) => {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
export const inRange = (day: string | undefined | null, from: string, to: string) => Boolean(day) && (day as string) >= from && (day as string) <= to;
export const daysOf = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
};

const fmt = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
/** "Sun, 6 Dec 2026" */
export const dayLabel = (day: string) => fmt(day, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const shortDay = (day: string) => fmt(day, { day: "numeric", month: "short" });
export const weekday = (day: string) => fmt(day, { weekday: "short" });

export type Preset = "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth";
export const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "thisWeek", label: "This Week" },
  { key: "lastWeek", label: "Last Week" }, { key: "thisMonth", label: "This Month" }, { key: "lastMonth", label: "Last Month" }
];

export function presetPeriod(preset: Preset, today: string): Period {
  switch (preset) {
    case "today": return { kind: "day", from: today, to: today };
    case "yesterday": { const y = addDays(today, -1); return { kind: "day", from: y, to: y }; }
    case "thisWeek": { const s = sundayOf(today); return { kind: "week", from: s, to: addDays(s, 6) }; }
    case "lastWeek": { const s = addDays(sundayOf(today), -7); return { kind: "week", from: s, to: addDays(s, 6) }; }
    case "thisMonth": return { kind: "month", from: monthStart(today), to: monthEnd(today) };
    case "lastMonth": { const m = addDays(monthStart(today), -1); return { kind: "month", from: monthStart(m), to: monthEnd(m) }; }
  }
}

/** Which preset (if any) a period is, so its button lights up. */
export function presetOf(p: Period, today: string): Preset | null {
  return PRESETS.find(({ key }) => { const q = presetPeriod(key, today); return q.from === p.from && q.to === p.to && q.kind === p.kind; })?.key ?? null;
}

/** The day, week or month either side (‹ ›). A custom range moves by its own length. */
export function shiftPeriod(p: Period, dir: 1 | -1): Period {
  if (p.kind === "day") { const d = addDays(p.from, dir); return { kind: "day", from: d, to: d }; }
  if (p.kind === "week") { const s = addDays(p.from, 7 * dir); return { kind: "week", from: s, to: addDays(s, 6) }; }
  if (p.kind === "month") { const m = dir > 0 ? addDays(monthEnd(p.from), 1) : addDays(p.from, -1); return { kind: "month", from: monthStart(m), to: monthEnd(m) }; }
  const len = daysBetween(p.from, p.to);
  return { kind: "custom", from: addDays(p.from, len * dir), to: addDays(p.to, len * dir) };
}

/** A period cut at today: a week or month still running is counted to today. */
export const counted = (p: Period, today: string): Period => ({ ...p, to: p.to > today ? today : p.to });

/**
 * What to compare with, like for like: a day with the same weekday last week,
 * a running week/month with the same number of days of the one before.
 */
export function comparePeriod(p: Period, today: string): { period: Period; label: string } {
  const c = counted(p, today);
  if (p.kind === "day") { const d = addDays(p.from, -7); return { period: { kind: "day", from: d, to: d }, label: `last ${weekday(d)}` }; }
  if (p.kind === "week") { const s = addDays(p.from, -7); return { period: { kind: "week", from: s, to: addDays(s, daysBetween(c.from, c.to) - 1) }, label: "last week" }; }
  if (p.kind === "month") {
    const prev = monthStart(addDays(p.from, -1));
    const end = addDays(prev, daysBetween(c.from, c.to) - 1);
    return { period: { kind: "month", from: prev, to: end > monthEnd(prev) ? monthEnd(prev) : end }, label: "last month" };
  }
  const len = daysBetween(c.from, c.to);
  return { period: { kind: "custom", from: addDays(c.from, -len), to: addDays(c.from, -1) }, label: "the days before" };
}

export function periodLabel(p: Period, today: string) {
  if (p.kind === "day") return p.from === today ? `Today, ${dayLabel(p.from)}` : dayLabel(p.from);
  if (p.kind === "month") return fmt(p.from, { month: "long", year: "numeric" });
  return `${shortDay(p.from)} – ${dayLabel(p.to)}`;
}

// ── Orders ─────────────────────────────────────────────────────────────────

export const matches = (o: FiOrder, f: FiFilter) =>
  (!f.productId || o.productId === f.productId) && (!f.agentId || o.agentId === f.agentId) && (!f.state || o.state === f.state);

export const isDelivered = (o: FiOrder) => o.status === "Delivered";
const FAILED = new Set(["Failed", "Cancelled"]);
export const isFailed = (o: FiOrder) => FAILED.has(o.status);

/** Orders placed in the period and what has happened to them so far (the cohort). */
export function cohort(orders: FiOrder[], p: Period, f: FiFilter) {
  const placed = orders.filter((o) => inRange(o.createdKey, p.from, p.to) && matches(o, f));
  const delivered = placed.filter(isDelivered).length;
  const failed = placed.filter(isFailed).length;
  return { placed: placed.length, delivered, failed, pending: placed.length - delivered - failed, rate: placed.length ? (delivered / placed.length) * 100 : null };
}

/** Delivered orders the basis counts: delivered in the period, or placed in it and delivered since. */
export const deliveredFor = (orders: FiOrder[], p: Period, basis: Basis, f: FiFilter) =>
  orders.filter((o) => isDelivered(o) && matches(o, f) && (basis === "calendar" ? inRange(o.deliveredKey, p.from, p.to) : inRange(o.createdKey, p.from, p.to)));

export const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + (pick(r) || 0), 0);
export const pct = (a: number, b: number) => (b ? (a / b) * 100 : null);

export const AD = "Ad Spend";
/** Ad spend in the period, for one product when filtered. Agent/state cannot own ad spend. */
export const adSpendIn = (expenses: FiExpense[], p: Period, f: FiFilter) =>
  sum(expenses.filter((e) => e.type === AD && inRange(e.date, p.from, p.to) && (!f.productId || e.productId === f.productId)), (e) => e.amount);

// ── Stock rebuilt from the stock log ───────────────────────────────────────

const netOf = (m: StockMove) => m.received - m.delivered + m.adjust;

/** Pieces in the network at the END of `day`, per product (today's count, walked back). */
export function stockAtEnd(stock: StockData, day: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of stock.now) out.set(n.productId, (out.get(n.productId) ?? 0) + n.warehouse + n.hubs + n.inTransit);
  for (const m of stock.moves) if (m.date > day) out.set(m.productId, (out.get(m.productId) ?? 0) - netOf(m));
  return out;
}

export type Snapshot = { known: boolean; opening: number; received: number; toAgents: number; delivered: number; toWarehouse: number; adjust: number; closing: number };

/** The stock panel: opening + received − taken off for deliveries ± corrections = closing. */
export function stockSnapshot(stock: StockData, p: Period, productId?: string): Snapshot {
  const to = p.to > stock.today ? stock.today : p.to;
  const known = p.from >= stock.start;
  const pick = (m: Map<string, number>) => (productId ? m.get(productId) ?? 0 : [...m.values()].reduce((a, b) => a + b, 0));
  const inside = stock.moves.filter((m) => inRange(m.date, p.from, to) && (!productId || m.productId === productId));
  const closing = pick(stockAtEnd(stock, to));
  const s = { received: sum(inside, (m) => m.received), toAgents: sum(inside, (m) => m.toAgents), delivered: sum(inside, (m) => m.delivered), toWarehouse: sum(inside, (m) => m.toWarehouse), adjust: sum(inside, (m) => m.adjust) };
  return { known, ...s, closing, opening: closing - s.received + s.delivered - s.adjust };
}

// ── Money put into stock, and how much has come back ───────────────────────

export type Recovery = {
  productId: string | null;
  openingPieces: number; openingValue: number; receivedValue: number; onTheWayValue: number;
  investment: number; recovered: number; unrecovered: number; recoveredPct: number | null;
  last28: number; weeksToRecover: number | null; status: "done" | "on_track" | "slow" | "at_risk" | "no_sales";
};

/**
 * Since the stock log start: opening stock at cost + goods received at cost +
 * buys on the way, against the product cost of pieces delivered.
 * Pace = the last 28 days' recovered cost; status from weeks left at that pace.
 */
export function recovery(stock: StockData, orders: FiOrder[], unitCost: (productId: string, day: string) => number, productId: string | null): Recovery {
  const start = stock.start;
  const before = addDays(start, -1);
  const opening = stockAtEnd(stock, before);
  let openingPieces = 0, openingValue = 0;
  for (const [pid, pieces] of opening) {
    if (productId && pid !== productId) continue;
    const q = Math.max(0, pieces);
    openingPieces += q;
    openingValue += q * unitCost(pid, start);
  }
  const receivedValue = sum(stock.moves.filter((m) => m.received > 0 && (!productId || m.productId === productId)), (m) => m.received * unitCost(m.productId, m.date));
  const onTheWayValue = sum(stock.openBuys.filter((b) => !productId || b.productId === productId), (b) => b.cost);
  const investment = openingValue + receivedValue + onTheWayValue;
  const recoveredSince = (from: string) => sum(orders.filter((o) => isDelivered(o) && o.deliveredKey >= from), (o) =>
    sum(o.lines.filter((l) => !productId || l.productId === productId), (l) => l.qty * unitCost(l.productId, o.deliveredKey)));
  const recovered = recoveredSince(start);
  const last28 = recoveredSince(addDays(stock.today, -27));
  const unrecovered = Math.max(0, investment - recovered);
  const weeksToRecover = unrecovered <= 0 ? 0 : last28 > 0 ? unrecovered / (last28 / 4) : null;
  const status: Recovery["status"] = unrecovered <= 0 ? "done" : weeksToRecover === null ? "no_sales" : weeksToRecover <= 8 ? "on_track" : weeksToRecover <= 16 ? "slow" : "at_risk";
  return { productId, openingPieces, openingValue, receivedValue, onTheWayValue, investment, recovered, unrecovered, recoveredPct: pct(recovered, investment), last28, weeksToRecover, status };
}

// ── Plain-English reading of the numbers ───────────────────────────────────

export type ProductRow = {
  productId: string; name: string; placed: number; delivered: number; rate: number | null; units: number;
  revenue: number; cogs: number; adSpend: number; net: number; margin: number | null; stockLeft: number | null;
};
export type AgentRow = { agentId: string; name: string; placed: number; delivered: number; rate: number | null; revenue: number; remitted: number; holding: number; holdingOrders: number };
export type Insight = { kind: "scale" | "keep" | "investigate" | "follow"; title: string; text: string };

const n0 = (v: number) => Math.round(v).toLocaleString("en-NG");
const p1 = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);

/** At most one card per kind, each with the figures behind it. Nothing is shown without enough orders. */
export function insights(products: ProductRow[], agents: AgentRow[], money: (v: number) => string): Insight[] {
  const out: Insight[] = [];
  const enough = products.filter((r) => r.delivered >= 3 && r.revenue > 0);
  const byNet = [...enough].sort((a, b) => b.net - a.net);
  const scale = byNet.find((r) => (r.rate ?? 0) >= 70 && (r.margin ?? 0) >= 30);
  if (scale) out.push({ kind: "scale", title: "Scale", text: `${scale.name}: ${p1(scale.rate)} delivered, ${p1(scale.margin)} profit on ${scale.delivered} orders. Strong enough to put more ad money behind.` });
  const keep = byNet.find((r) => r !== scale && (r.rate ?? 0) >= 60 && (r.margin ?? 0) >= 15);
  if (keep) out.push({ kind: "keep", title: "Keep & Optimize", text: `${keep.name}: ${p1(keep.rate)} delivered, ${p1(keep.margin)} profit. Working; test new ads and bigger packages to lift it.` });
  const heavyAds = [...enough].filter((r) => r.adSpend > 0).sort((a, b) => b.adSpend / b.revenue - a.adSpend / a.revenue)[0];
  const weak = [...enough].sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0))[0];
  if (weak && (weak.margin ?? 0) < 15) out.push({ kind: "investigate", title: "Investigate", text: `${weak.name}: ${p1(weak.margin)} profit (${money(weak.net)}) with ${p1(weak.rate)} delivered. Check its ad spend and delivery costs.` });
  else if (heavyAds && heavyAds.adSpend / heavyAds.revenue > 0.35) out.push({ kind: "investigate", title: "Investigate", text: `${heavyAds.name}: ads are ${p1((heavyAds.adSpend / heavyAds.revenue) * 100)} of its revenue (${money(heavyAds.adSpend)}). Review ad targeting.` });
  const holders = agents.filter((a) => a.holding > 0);
  if (holders.length) out.push({ kind: "follow", title: "Follow Up", text: `${holders.length} agent${holders.length === 1 ? " is" : "s are"} holding ${money(sum(holders, (a) => a.holding))} from ${n0(sum(holders, (a) => a.holdingOrders))} delivered orders not yet remitted. Follow up today.` });
  return out;
}

export type Alert = { tone: "red" | "amber" | "blue"; who: string; text: string };

export function alerts(args: { agents: AgentRow[]; lowStock: Array<{ name: string; left: number }>; netProfit: number; sharedCostsLeftOut: boolean; money: (v: number) => string }): Alert[] {
  const out: Alert[] = [];
  for (const a of [...args.agents].filter((x) => x.holding > 0).sort((x, y) => y.holding - x.holding).slice(0, 3)) {
    out.push({ tone: "red", who: a.name, text: `${a.holdingOrders} delivered order${a.holdingOrders === 1 ? "" : "s"} not remitted (${args.money(a.holding)})` });
  }
  if (!args.sharedCostsLeftOut && args.netProfit < 0) out.push({ tone: "red", who: "Net profit", text: `a loss of ${args.money(-args.netProfit)} for this period` });
  if (args.lowStock.length) out.push({ tone: "blue", who: "Inventory low", text: `${args.lowStock.length} product${args.lowStock.length === 1 ? "" : "s"} (≤ 20 pcs): ${args.lowStock.slice(0, 3).map((x) => `${x.name} ${x.left}`).join(", ")}` });
  return out;
}
