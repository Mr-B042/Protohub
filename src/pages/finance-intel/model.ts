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
  /** Delivery fee the agent recorded (0 = not priced yet), cash remitted so far, and Paid. */
  fee?: number;
  remitted?: number;
  paid?: boolean;
  deliveredOn?: string;
};
export type FiAgent = { id: string; name: string; phone?: string; whatsapp?: string; state?: string; monthly?: boolean; active?: boolean };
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

/**
 * Stock WITH AGENTS (not the warehouse) per product at the end of `day`, plus what
 * is on the way to them (Bright, 7 Dec 2026). Today's hub stock, with each hub
 * movement after `day` undone. "On the way" is only known for today (null before).
 * agentId: one agent's hubs only.
 */
export function agentStockAtEnd(
  stock: { today: string; hubs: Array<{ agentId: string; productId: string; quantity: number; inTransit: number }>;
    agentMoves: Array<{ date: string; agentId: string; productId: string; received: number; delivered: number; returned: number; sentOut: number; adjust: number }> },
  day: string, agentId?: string
): Map<string, { withAgents: number; onTheWay: number | null }> {
  const out = new Map<string, { withAgents: number; onTheWay: number | null }>();
  const current = day >= stock.today;
  const slot = (productId: string) => {
    const row = out.get(productId) ?? { withAgents: 0, onTheWay: current ? 0 : null };
    out.set(productId, row);
    return row;
  };
  for (const h of stock.hubs) {
    if (agentId && h.agentId !== agentId) continue;
    const row = slot(h.productId);
    row.withAgents += h.quantity;
    if (row.onTheWay !== null) row.onTheWay += h.inTransit;
  }
  for (const m of stock.agentMoves) {
    if (m.date <= day || (agentId && m.agentId !== agentId)) continue;
    slot(m.productId).withAgents -= m.received - m.delivered - m.returned - m.sentOut + (m.adjust ?? 0);
  }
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

/** The stock panel, agents only: opening + received − delivered − sent out ± corrections = with agents now. */
export type AgentSnapshot = { known: boolean; opening: number; received: number; delivered: number; sentOut: number; adjust: number; closing: number; onTheWay: number | null };

export function agentSnapshot(
  stock: Parameters<typeof agentStockAtEnd>[0] & { start: string },
  p: Period, productId?: string, agentId?: string
): AgentSnapshot {
  const to = p.to > stock.today ? stock.today : p.to;
  const known = p.from >= stock.start;
  const end = agentStockAtEnd(stock, to, agentId);
  const rows = productId ? [end.get(productId)].filter(Boolean) as Array<{ withAgents: number; onTheWay: number | null }> : [...end.values()];
  const closing = sum(rows, (r) => r.withAgents);
  const onTheWay = to >= stock.today ? sum(rows, (r) => r.onTheWay ?? 0) : null;
  const inside = stock.agentMoves.filter((m) => inRange(m.date, p.from, to) && (!productId || m.productId === productId) && (!agentId || m.agentId === agentId));
  const received = sum(inside, (m) => m.received), delivered = sum(inside, (m) => m.delivered);
  const sentOut = sum(inside, (m) => m.returned + m.sentOut), adjust = sum(inside, (m) => m.adjust ?? 0);
  return { known, received, delivered, sentOut, adjust, closing, onTheWay, opening: closing - received + delivered + sentOut - adjust };
}

/**
 * The same panel, one row per product (Bright, 22 Dec 2026). Products only
 * ever given away free are NOT rows of their own: they come back as one
 * "Free gifts" total with its items under it, so they never sit among the
 * products that sell. Rows add up exactly to agentSnapshot for all products.
 */
export type ProductSnapshot = AgentSnapshot & { productId: string };
export function agentSnapshotByProduct(
  stock: Parameters<typeof agentStockAtEnd>[0] & { start: string },
  p: Period, isGift: (productId: string) => boolean, agentId?: string
): { products: ProductSnapshot[]; gifts: { total: AgentSnapshot; items: ProductSnapshot[] } | null } {
  const ids = new Set<string>([...agentStockAtEnd(stock, p.to > stock.today ? stock.today : p.to, agentId).keys()]);
  for (const m of stock.agentMoves) if (!agentId || m.agentId === agentId) ids.add(m.productId);
  const rows = [...ids].map((productId) => ({ productId, ...agentSnapshot(stock, p, productId, agentId) }))
    .filter((r) => r.opening || r.received || r.delivered || r.sentOut || r.adjust || r.closing || r.onTheWay)
    .sort((a, b) => b.closing - a.closing || b.delivered - a.delivered);
  const items = rows.filter((r) => isGift(r.productId));
  if (items.length === 0) return { products: rows, gifts: null };
  const add = (k: "opening" | "received" | "delivered" | "sentOut" | "adjust" | "closing") => sum(items, (r) => r[k]);
  const onTheWay = items.some((r) => r.onTheWay !== null) ? sum(items, (r) => r.onTheWay ?? 0) : null;
  return {
    products: rows.filter((r) => !isGift(r.productId)),
    gifts: { items, total: { known: items[0].known, opening: add("opening"), received: add("received"), delivered: add("delivered"), sentOut: add("sentOut"), adjust: add("adjust"), closing: add("closing"), onTheWay } }
  };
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
  /** Pieces on the way to agents (known only when the dates end today). */
  onTheWay?: number | null;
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

// ── Agent money: what is due, when, and how late (spec §6.5–6.7) ────────────

/** Open = still on its way to a delivery outcome. */
export const OPEN_STATUSES = new Set(["New", "Confirmed", "In Process", "Dispatched", "Postponed"]);
export const isOpen = (o: FiOrder) => OPEN_STATUSES.has(o.status);

/**
 * When an agent must hand the cash over. Per-delivery agents: 2 days after the
 * delivery. Monthly agents (they settle fees at month end): 5 days after the
 * month the delivery fell in. Shown on the page with the rule.
 */
export const REMIT_DAYS = 2;
export const MONTHLY_GRACE_DAYS = 5;
export const dueDate = (deliveredKey: string, monthly: boolean) => (monthly ? addDays(monthEnd(deliveredKey), MONTHLY_GRACE_DAYS) : addDays(deliveredKey, REMIT_DAYS));

/** What an order should bring in: amount less the agent's recorded fee. */
export const dueOn = (o: FiOrder) => {
  const fee = o.fee ?? 0;
  return fee > 0 && fee < o.amount ? o.amount - fee : o.amount;
};
/** Cash handed over against an order (Paid = all of it). */
export const paidOn = (o: FiOrder) => (o.paid ? dueOn(o) : Math.min(dueOn(o), Math.max(0, o.remitted ?? 0)));

export const AGING = ["Not yet due", "1–3 days", "4–7 days", "8–14 days", "15+ days"] as const;
export type AgingBucket = (typeof AGING)[number];
export function agingOf(daysLate: number): AgingBucket {
  if (daysLate <= 0) return "Not yet due";
  if (daysLate <= 3) return "1–3 days";
  if (daysLate <= 7) return "4–7 days";
  if (daysLate <= 14) return "8–14 days";
  return "15+ days";
}
export const daysLate = (o: FiOrder, monthly: boolean, today: string) => (o.owed > 0 && o.deliveredKey ? daysBetween(dueDate(o.deliveredKey, monthly), today) - 1 : 0);

export type AgentStatus = "Healthy" | "Follow-up Required" | "Overdue" | "Critical";
/** Thresholds (spec §6.7): late cash decides, the remittance rate breaks ties. */
export const STATUS_RULES = { followUpRate: 85, criticalDays: 8, criticalRate: 60 };
export function agentStatus(a: { overdue: number; maxDaysLate: number; holding: number; remitRate: number | null }): AgentStatus {
  if (a.overdue > 0 && (a.maxDaysLate >= STATUS_RULES.criticalDays || (a.remitRate ?? 100) < STATUS_RULES.criticalRate)) return "Critical";
  if (a.overdue > 0) return "Overdue";
  if (a.holding > 0 || (a.remitRate ?? 100) < STATUS_RULES.followUpRate) return "Follow-up Required";
  return "Healthy";
}

export type AgentFull = AgentRow & {
  state: string; units: number; failed: number; pending: number; pendingValue: number; oldestPendingDays: number | null;
  overdue: number; maxDaysLate: number; aging: Record<AgingBucket, number>;
  dueInPeriod: number; paidInPeriod: number; remitRate: number | null; lastRemit: string | null;
  stockLeft: number; inTransit: number; stockValue: number; given: number; piecesDelivered: number; returned: number; sentOut: number;
  status: AgentStatus; monthly: boolean; phone: string; whatsapp: string;
};

/**
 * Everything the agent tabs show, one row per agent. Order figures follow the
 * filter; stock and cash held are "right now"; remitted is in the period.
 */
export function agentTable(args: {
  orders: FiOrder[]; agents: FiAgent[]; stock: StockData & { hubs?: Array<{ agentId: string; state: string; productId: string; quantity: number; inTransit: number }>; agentMoves?: Array<{ date: string; agentId: string; productId: string; received: number; delivered: number; returned: number; sentOut: number }> } | null;
  period: Period; filter: FiFilter; today: string; unitCost: (productId: string, day: string) => number;
}): AgentFull[] {
  const { orders, agents, stock, period: p, filter, today } = args;
  const info = new Map(agents.map((a) => [a.id, a]));
  const rows = new Map<string, AgentFull>();
  const row = (id: string, name = "") => {
    let r = rows.get(id);
    if (!r) {
      const a = info.get(id);
      r = {
        agentId: id, name: a?.name || name || "Agent", state: a?.state ?? "", placed: 0, delivered: 0, rate: null, revenue: 0, remitted: 0, holding: 0, holdingOrders: 0,
        units: 0, failed: 0, pending: 0, pendingValue: 0, oldestPendingDays: null, overdue: 0, maxDaysLate: 0,
        aging: { "Not yet due": 0, "1–3 days": 0, "4–7 days": 0, "8–14 days": 0, "15+ days": 0 },
        dueInPeriod: 0, paidInPeriod: 0, remitRate: null, lastRemit: null, stockLeft: 0, inTransit: 0, stockValue: 0, given: 0, piecesDelivered: 0, returned: 0, sentOut: 0,
        status: "Healthy", monthly: Boolean(a?.monthly), phone: a?.phone ?? "", whatsapp: a?.whatsapp ?? ""
      };
      rows.set(id, r);
    }
    return r;
  };
  const f = { ...filter, agentId: undefined };
  const placedDelivered = new Map<string, number>();
  for (const o of orders) {
    if (!o.agentId || !matches(o, f)) continue;
    const monthly = Boolean(info.get(o.agentId)?.monthly);
    if (inRange(o.createdKey, p.from, p.to)) {
      const r = row(o.agentId, o.agentName); r.placed += 1;
      if (isDelivered(o)) placedDelivered.set(o.agentId, (placedDelivered.get(o.agentId) ?? 0) + 1);
      if (isFailed(o)) r.failed += 1;
    }
    if (isDelivered(o) && inRange(o.deliveredKey, p.from, p.to)) {
      const r = row(o.agentId, o.agentName); r.delivered += 1; r.revenue += o.amount; r.units += o.units;
      r.dueInPeriod += dueOn(o); r.paidInPeriod += paidOn(o);
    }
    if (o.owed > 0) {
      const r = row(o.agentId, o.agentName); r.holding += o.owed; r.holdingOrders += 1;
      const late = daysLate(o, monthly, today);
      r.aging[agingOf(late)] += o.owed;
      if (late > 0) { r.overdue += o.owed; r.maxDaysLate = Math.max(r.maxDaysLate, late); }
    }
    if (isOpen(o) && o.status !== "New") {
      const r = row(o.agentId, o.agentName); r.pending += 1; r.pendingValue += o.amount;
      const age = daysBetween(o.createdKey, today) - 1;
      r.oldestPendingDays = Math.max(r.oldestPendingDays ?? 0, age);
    }
  }
  if (stock) {
    const pick = (productId: string) => !filter.productId || productId === filter.productId;
    if (!filter.productId && !filter.state) for (const m of stock.remitted) if (m.agentId) {
      if (inRange(m.date, p.from, p.to)) row(m.agentId).remitted += m.amount;
      const r = rows.get(m.agentId); if (r && (!r.lastRemit || m.date > r.lastRemit)) r.lastRemit = m.date;
    }
    for (const h of stock.hubs ?? []) if (h.agentId && pick(h.productId)) {
      const r = row(h.agentId); r.stockLeft += h.quantity; r.inTransit += h.inTransit; r.stockValue += (h.quantity + h.inTransit) * args.unitCost(h.productId, today);
      if (!r.state && h.state) r.state = h.state;
    }
    for (const m of stock.agentMoves ?? []) if (pick(m.productId) && inRange(m.date, p.from, p.to)) {
      const r = row(m.agentId); r.given += m.received; r.piecesDelivered += m.delivered; r.returned += m.returned; r.sentOut += m.sentOut;
    }
  }
  for (const r of rows.values()) {
    r.rate = pct(placedDelivered.get(r.agentId) ?? 0, r.placed);
    r.remitRate = pct(r.paidInPeriod, r.dueInPeriod);
    r.status = agentStatus(r);
  }
  return [...rows.values()].filter((r) => !filter.agentId || r.agentId === filter.agentId)
    .filter((r) => r.placed || r.delivered || r.remitted || r.holding || r.stockLeft || r.inTransit || r.pending)
    .sort((a, b) => b.placed - a.placed || b.holding - a.holding || b.stockLeft - a.stockLeft);
}

// ── Products: the shared table and what to do about each ────────────────────

export type ProductFull = ProductRow & {
  failed: number; pending: number; delivery: number; bonus: number; otherDirect: number; contribution: number;
  cpo: number | null; cpd: number | null; roas: number | null; breakEvenCpd: number | null; matureRate: number | null; matureDelivered: number;
  daysOfStock: number | null;
};

/** Orders placed at least this long ago have had time to reach an outcome. */
export const MATURE_DAYS = 7;

export function productTable(args: {
  orders: FiOrder[]; expenses: FiExpense[]; profit: ProfitFn; period: Period; basis: Basis; filter: FiFilter;
  names: Map<string, string>; stockEnd: Map<string, number> | null; today: string; onlyIds?: string[];
}): ProductFull[] {
  const { orders, expenses, profit, period: cp, basis, filter, today } = args;
  const peopleFilter = Boolean(filter.agentId || filter.state);
  const ids = new Set<string>(args.onlyIds ?? []);
  if (!args.onlyIds) for (const o of orders) {
    if (!o.productId || !matches(o, filter)) continue;
    if (inRange(o.createdKey, cp.from, cp.to) || (isDelivered(o) && inRange(o.deliveredKey, cp.from, cp.to))) ids.add(o.productId);
  }
  if (!args.onlyIds && !peopleFilter) for (const e of expenses) if (e.type === AD && e.productId && inRange(e.date, cp.from, cp.to) && (!filter.productId || e.productId === filter.productId)) ids.add(e.productId);
  const matureTo = addDays(today, -MATURE_DAYS);
  const last28From = addDays(today, -27);
  return [...ids].map((productId) => {
    const f = { ...filter, productId };
    const r = profit({ period: cp, basis, filter: f });
    const c = cohort(orders, cp, f);
    const d = deliveredFor(orders, cp, basis, f);
    const ad = peopleFilter ? 0 : adSpendIn(expenses, cp, f);
    const delivery = r.recognizedLogistics;
    const bonus = r.totalBonusExpense;
    const otherDirect = Math.max(0, r.recordedOperatingExpense - ad);
    const contribution = r.revenue - r.cogs - delivery - bonus - ad - otherDirect;
    const matureP = { ...cp, to: cp.to < matureTo ? cp.to : matureTo };
    const mature = matureP.from <= matureP.to ? cohort(orders, matureP, f) : null;
    const left = args.stockEnd ? Math.max(0, args.stockEnd.get(productId) ?? 0) : null;
    const sold28 = sum(orders.filter((o) => isDelivered(o) && o.deliveredKey >= last28From), (o) => sum(o.lines.filter((l) => l.productId === productId), (l) => l.qty));
    return {
      productId, name: args.names.get(productId) ?? d[0]?.productName ?? "Product", placed: c.placed, delivered: d.length, rate: c.rate,
      units: sum(d, (o) => o.units), revenue: r.revenue, cogs: r.cogs, adSpend: ad, net: r.netProfit, margin: pct(r.netProfit, r.revenue), stockLeft: left,
      failed: c.failed, pending: c.pending, delivery, bonus, otherDirect, contribution,
      cpo: c.placed ? ad / c.placed : null, cpd: c.delivered ? ad / c.delivered : null, roas: ad > 0 ? r.revenue / ad : null,
      breakEvenCpd: d.length ? (r.revenue - r.cogs - delivery - bonus) / d.length : null,
      matureRate: mature?.rate ?? null, matureDelivered: mature?.delivered ?? 0,
      daysOfStock: left === null ? null : sold28 > 0 ? left / (sold28 / 28) : null
    };
  }).sort((a, b) => b.revenue - a.revenue || b.adSpend - a.adSpend || b.placed - a.placed);
}

export type Verdict = "Scale" | "Maintain" | "Optimize" | "Pause" | "Insufficient Data" | "Awaiting Delivery Outcomes" | "Restock";
export type Decision = { verdict: Verdict; reason: string; action: string };

/**
 * Spec §7.8–7.10 and §9.3: never on ROAS alone. Checks, in order: enough
 * orders, outcomes in, contribution, cost per delivered vs break-even (with a
 * 20% safety margin), matured delivery rate, then stock.
 */
export function decide(r: ProductFull, money: (v: number) => string): Decision {
  const be = r.breakEvenCpd;
  if (r.placed < 5 || r.delivered < 3) return { verdict: "Insufficient Data", reason: `${r.placed} orders and ${r.delivered} delivered: too few to judge.`, action: "Keep collecting results before changing spend." };
  if (r.placed > 0 && r.pending / r.placed > 0.4) return { verdict: "Awaiting Delivery Outcomes", reason: `${r.pending} of ${r.placed} orders are still pending.`, action: "Wait for deliveries to finish before judging." };
  const cpdOk = r.cpd === null || (be !== null && r.cpd <= be * 0.8);
  const cpdOver = r.cpd !== null && be !== null && r.cpd > be;
  // Judge delivery on orders old enough to have an outcome (7+ days), when there are enough of them.
  const useMature = r.matureRate !== null && r.matureDelivered >= 5;
  const dr = (useMature ? r.matureRate : r.rate) ?? 0;
  const drText = `${dr.toFixed(1)}% delivered${useMature ? ` (orders ${MATURE_DAYS}+ days old)` : ""}`;
  if (r.contribution < 0 && cpdOver && r.matureDelivered >= 5) return { verdict: "Pause", reason: `Contribution ${money(r.contribution)}; cost per delivered ${money(r.cpd ?? 0)} is above break-even ${money(be ?? 0)}.`, action: "Investigate before spending more: ads, price or delivery cost." };
  if (r.daysOfStock !== null && r.daysOfStock < 7 && r.contribution > 0) return { verdict: "Restock", reason: `About ${Math.max(0, Math.floor(r.daysOfStock))} days of stock left at the last 4 weeks' sales.`, action: "Restock before increasing spend." };
  if (r.contribution > 0 && cpdOk && dr >= 70) return { verdict: "Scale", reason: `${drText}, contribution ${money(r.contribution)}, cost per delivered well under break-even.`, action: "Consider increasing the budget gradually while watching delivery rate and contribution." };
  if (r.contribution > 0 && (cpdOver || dr < 60)) return { verdict: "Optimize", reason: cpdOver ? `Cost per delivered ${money(r.cpd ?? 0)} is above break-even ${money(be ?? 0)}.` : `Only ${drText}.`, action: cpdOver ? "Improve the ads or the offer before spending more." : "Review states and agents with the most failed orders." };
  if (r.contribution > 0) return { verdict: "Maintain", reason: `Profitable (${money(r.contribution)}) but not yet strong enough to scale.`, action: "Keep spend steady and test new creatives." };
  return { verdict: "Optimize", reason: `Contribution ${money(r.contribution)} after ads and direct costs.`, action: "Check ad spend, price and delivery costs." };
}

// ── Cash forecast (spec §8.9) ───────────────────────────────────────────────

export type ForecastDay = { day: string; inflow: number; outflow: number; closing: number | null };
/**
 * Next 7 days from simple, stated assumptions: inflow = average daily
 * remittances of the last 14 days (base), outflow = average daily cash paid out
 * over the same days. Optimistic +20% in / −10% out, conservative −20% in / +10% out.
 */
export function forecast(args: { today: string; recentIn: number[]; recentOut: number[]; opening: number | null; scenario: "optimistic" | "base" | "conservative" }): ForecastDay[] {
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const k = args.scenario === "optimistic" ? { i: 1.2, o: 0.9 } : args.scenario === "conservative" ? { i: 0.8, o: 1.1 } : { i: 1, o: 1 };
  const inflow = avg(args.recentIn) * k.i, outflow = avg(args.recentOut) * k.o;
  let bal = args.opening;
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(args.today, i + 1);
    if (bal !== null) bal = bal + inflow - outflow;
    return { day, inflow, outflow, closing: bal };
  });
}

// ── Table/chart rows: one per day up to 31 days, otherwise one per Sunday week ──

export type Bucket = { key: string; from: string; to: string; label: string };
export function buckets(p: Period, today: string): Bucket[] {
  const c = counted(p, today);
  if (c.from > c.to) return [];
  if (daysBetween(c.from, c.to) <= 31) return daysOf(c.from, c.to).map((d) => ({ key: d, from: d, to: d, label: `${weekday(d)}, ${shortDay(d)}` }));
  const out: Bucket[] = [];
  for (let s = sundayOf(c.from); s <= c.to; s = addDays(s, 7)) {
    const from = s < c.from ? c.from : s;
    const e = addDays(s, 6);
    const to = e > c.to ? c.to : e;
    out.push({ key: from, from, to, label: `${shortDay(from)} – ${shortDay(to)}` });
  }
  return out;
}

// ── Product money recovery (spec §5) ────────────────────────────────────────

/** Product cost of pieces delivered, per delivery day, from `from` on. */
export function costByDay(orders: FiOrder[], unitCost: (productId: string, day: string) => number, productId: string | null, from: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const o of orders) {
    if (!isDelivered(o) || !o.deliveredKey || o.deliveredKey < from) continue;
    const v = sum(o.lines.filter((l) => !productId || l.productId === productId), (l) => l.qty * unitCost(l.productId, o.deliveredKey));
    if (v) out.set(o.deliveredKey, (out.get(o.deliveredKey) ?? 0) + v);
  }
  return out;
}

export type Pieces = {
  opening: number; received: number; onTheWay: number; purchased: number; sold: number; corrections: number;
  warehouse: number; hubs: number; inTransit: number; remaining: number; pending: number;
};
/** Where a product's pieces have gone since the stock log start. Moving stock between places is never a sale. */
export function piecesOf(stock: StockData, orders: FiOrder[], productId: string | null): Pieces {
  const mine = <T extends { productId: string | null }>(r: T) => !productId || r.productId === productId;
  const opening = sum([...stockAtEnd(stock, addDays(stock.start, -1))].filter(([pid]) => !productId || pid === productId), ([, q]) => Math.max(0, q));
  const moves = stock.moves.filter(mine);
  const received = sum(moves, (m) => m.received);
  const onTheWay = sum(stock.openBuys.filter(mine), (b) => b.pieces);
  const now = stock.now.filter(mine);
  const linePieces = (o: FiOrder) => sum(o.lines.filter((l) => !productId || l.productId === productId), (l) => l.qty);
  const sold = sum(orders.filter((o) => isDelivered(o) && o.deliveredKey >= stock.start), linePieces);
  const pending = sum(orders.filter((o) => isOpen(o) && o.status !== "New"), linePieces);
  const warehouse = sum(now, (n) => n.warehouse), hubs = sum(now, (n) => n.hubs), inTransit = sum(now, (n) => n.inTransit);
  return { opening, received, onTheWay, purchased: opening + received + onTheWay, sold, corrections: sum(moves, (m) => m.adjust), warehouse, hubs, inTransit, remaining: warehouse + hubs + inTransit, pending };
}

export type RecoveryLabel = "Capital Recovered" | "On Track" | "Recovering" | "At Risk" | "Needs Investigation";
/**
 * Spec §5.1: never on the percentage alone. Pace (weeks left at the last 4
 * weeks' rate) decides, and a product losing money since the log start is
 * flagged however far its stock has sold.
 */
export function recoveryLabel(r: Recovery, contribution: number | null): RecoveryLabel {
  if (r.status === "done") return "Capital Recovered";
  if (contribution !== null && contribution < 0) return "Needs Investigation";
  if (r.status === "no_sales") return "Needs Investigation";
  if (r.status === "on_track") return "On Track";
  if (r.status === "slow") return "Recovering";
  return "At Risk";
}
export const RECOVERY_TONE: Record<RecoveryLabel, "green" | "amber" | "red" | "blue" | "purple"> = {
  "Capital Recovered": "purple", "On Track": "green", Recovering: "amber", "At Risk": "red", "Needs Investigation": "red"
};

/** Money left after selling costs (no product cost): what pays back the stock (spec §5.3 C, ongoing model). */
export const afterSellingCosts = (r: FiProfit, adSpend: number) => r.revenue - r.recognizedLogistics - r.totalBonusExpense - Math.max(adSpend, r.recordedOperatingExpense);
