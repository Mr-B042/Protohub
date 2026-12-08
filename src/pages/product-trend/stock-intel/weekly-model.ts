// ── Pieces Sold › Week by week (Bright, 2 Dec 2026) ────────────────────────
// "See all the weeks: last weeks' delivered pieces and orders as a summary,
// so we don't navigate week by week, and a prediction of the stock to have
// for this week / next week." Pure: no imports, so a test can load it.
// Weeks run Sunday to Saturday like every other week in the app.

export type SoldLine = { day: string; productId: string; state: string; agentId: string; pieces: number; orders: number };
export type OrderCell = { day: string; state: string; agentId: string; orders: number };
export type RestockLine = { day: string; productId: string; state: string; agentId: string; pieces: number; arrived: boolean };
export type StockRow = { state: string; agentId: string; productId: string; left: number; onTheWay: number };

const DAY = 86_400_000;
export const shift = (key: string, days: number) => new Date(Date.parse(`${key}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const sundayOf = (key: string) => shift(key, -new Date(`${key}T12:00:00Z`).getUTCDay());

/** The last `count` week starts (Sundays), oldest first, ending with this week. */
export function weekStarts(today: string, count: number) {
  const now = sundayOf(today);
  return Array.from({ length: count }, (_, i) => shift(now, -7 * (count - 1 - i)));
}

export type WeekRow = {
  weekStart: string; weekEnd: string; pieces: number; orders: number; restocked: number;
  /** Days of the week already lived (7 for a past week, 1–7 for this week). */
  days: number; partial: boolean;
  /** Change in pieces against the week before (null for the first, or when it had 0). */
  change: number | null;
};

/**
 * One row per week. `ordersFromLines`: with products picked, orders come from
 * the product lines (an order counted once per picked product), otherwise from
 * the order cells (each order once), the same rule as the tab's totals.
 */
export function weeklyRows(args: { today: string; weeks: string[]; lines: SoldLine[]; cells: OrderCell[]; restock: RestockLine[]; ordersFromLines: boolean }): WeekRow[] {
  const { today, weeks, lines, cells, restock, ordersFromLines } = args;
  const rows = weeks.map((weekStart) => {
    const weekEnd = shift(weekStart, 6);
    const inWeek = (day: string) => day >= weekStart && day <= weekEnd && day <= today;
    const pieces = lines.filter((l) => inWeek(l.day)).reduce((s, l) => s + l.pieces, 0);
    const orders = ordersFromLines
      ? lines.filter((l) => inWeek(l.day)).reduce((s, l) => s + l.orders, 0)
      : cells.filter((c) => inWeek(c.day)).reduce((s, c) => s + c.orders, 0);
    const restocked = restock.filter((r) => inWeek(r.day)).reduce((s, r) => s + r.pieces, 0);
    const days = today >= weekEnd ? 7 : Math.max(0, Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${weekStart}T12:00:00Z`)) / DAY) + 1);
    return { weekStart, weekEnd, pieces, orders, restocked, days, partial: days < 7, change: null as number | null };
  });
  for (let i = 1; i < rows.length; i += 1) {
    const before = rows[i - 1].pieces;
    // A part week is compared on a like-for-like daily rate, not its total.
    const now = rows[i].partial && rows[i].days > 0 ? (rows[i].pieces / rows[i].days) * 7 : rows[i].pieces;
    rows[i].change = before > 0 && rows[i].days > 0 ? (now - before) / before : null;
  }
  return rows;
}

export type Forecast = {
  /** Full weeks the forecast is based on (up to 4). */
  basedOn: number;
  perWeek: number; low: number; high: number;
  /** This week: what is in so far, and where it is heading at the recent daily rate. */
  thisWeekSoFar: number; thisWeekExpected: number; daysLeft: number;
  /** Last 4 full weeks against the 4 before them (null if not enough weeks). */
  trend: number | null;
};

/** Next week ≈ the average of the last 4 full weeks; low/high = the quietest and busiest of them. */
export function forecast(rows: WeekRow[]): Forecast | null {
  const full = rows.filter((r) => !r.partial);
  const last = full.slice(-4);
  if (last.length === 0) return null;
  const perWeek = last.reduce((s, r) => s + r.pieces, 0) / last.length;
  const before = full.slice(-8, -4);
  const beforeAvg = before.length === 4 ? before.reduce((s, r) => s + r.pieces, 0) / 4 : null;
  const current = rows.find((r) => r.partial) ?? null;
  const daysLeft = current ? 7 - current.days : 0;
  const soFar = current?.pieces ?? 0;
  return {
    basedOn: last.length, perWeek, low: Math.min(...last.map((r) => r.pieces)), high: Math.max(...last.map((r) => r.pieces)),
    thisWeekSoFar: soFar, thisWeekExpected: soFar + (perWeek / 7) * daysLeft, daysLeft,
    trend: beforeAvg && beforeAvg > 0 ? (perWeek - beforeAvg) / beforeAvg : null
  };
}

export type ProductNeed = {
  productId: string; perWeek: number; left: number; onTheWay: number;
  /** Weeks the stock (left + on the way) lasts at the forecast rate; null if it doesn't sell. */
  weeksCover: number | null;
  /** Pieces to send to cover the rest of this week and next week. */
  toSend: number;
};

/**
 * Per product: forecast a week (last 4 full weeks), stock now (left + on the
 * way) and what to send so it lasts the rest of this week plus next week.
 */
export function productNeeds(args: { rows: WeekRow[]; lines: SoldLine[]; stock: StockRow[] }): ProductNeed[] {
  const full = args.rows.filter((r) => !r.partial).slice(-4);
  const current = args.rows.find((r) => r.partial) ?? null;
  const daysLeft = current ? 7 - current.days : 0;
  const ids = new Set<string>([...args.lines.map((l) => l.productId), ...args.stock.map((s) => s.productId)]);
  const out: ProductNeed[] = [];
  for (const productId of ids) {
    const sold = full.length
      ? full.reduce((s, w) => s + args.lines.filter((l) => l.productId === productId && l.day >= w.weekStart && l.day <= w.weekEnd).reduce((a, l) => a + l.pieces, 0), 0) / full.length
      : 0;
    const left = args.stock.filter((s) => s.productId === productId).reduce((a, s) => a + Math.max(0, s.left), 0);
    const onTheWay = args.stock.filter((s) => s.productId === productId).reduce((a, s) => a + Math.max(0, s.onTheWay), 0);
    if (sold <= 0 && left <= 0 && onTheWay <= 0) continue;
    const need = (sold / 7) * (daysLeft + 7);
    out.push({ productId, perWeek: sold, left, onTheWay, weeksCover: sold > 0 ? (left + onTheWay) / sold : null, toSend: Math.max(0, Math.ceil(need - left - onTheWay)) });
  }
  return out.sort((a, b) => b.toSend - a.toSend || b.perWeek - a.perWeek);
}

// ── The week grid (Bright, 2 Dec 2026: "a detailed breakdown when we filter") ─
// One row per agent / state / product, one column per week (same order as
// `weeks`), pieces in each cell; total, a full-week average and the trend.

export type GridRow = { key: string; cells: number[]; total: number; perWeek: number; trend: number | null };

export function weekGrid(args: { today: string; weeks: string[]; lines: SoldLine[]; keyOf: (line: SoldLine) => string }): GridRow[] {
  const { today, weeks, lines, keyOf } = args;
  const at = new Map<string, number>(weeks.map((w, i) => [w, i]));
  const rows = new Map<string, number[]>();
  for (const line of lines) {
    if (line.day > today) continue;
    const i = at.get(sundayOf(line.day));
    if (i === undefined) continue;
    const key = keyOf(line);
    const cells = rows.get(key) ?? weeks.map(() => 0);
    cells[i] += line.pieces;
    rows.set(key, cells);
  }
  // Full weeks only (this week is still running).
  const fullIdx = weeks.map((w, i) => (shift(w, 6) < today ? i : -1)).filter((i) => i >= 0);
  return [...rows.entries()].map(([key, cells]) => {
    const full = fullIdx.map((i) => cells[i]);
    const last4 = full.slice(-4), before4 = full.slice(-8, -4);
    const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
    const trend = before4.length === 4 && avg(before4) > 0 ? (avg(last4) - avg(before4)) / avg(before4) : null;
    return { key, cells, total: cells.reduce((s, x) => s + x, 0), perWeek: avg(last4), trend };
  }).sort((a, b) => b.total - a.total);
}

// ── Month by month (Bright, 8 Dec 2026: "switch to month by month in case we need to") ─
// Same reading as the weeks, by calendar month (1st to the last day). The week
// functions above are left as they are; these work on any list of periods.

export type Span = { start: string; end: string };

export const monthOf = (key: string) => `${key.slice(0, 7)}-01`;
const addMonths = (start: string, n: number) => {
  const d = new Date(`${start}T12:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, 12)).toISOString().slice(0, 10);
};
export const monthEnd = (start: string) => shift(addMonths(start, 1), -1);

/** The last `count` calendar months, oldest first, ending with this month. */
export function monthSpans(today: string, count: number): Span[] {
  const now = monthOf(today);
  return Array.from({ length: count }, (_, i) => {
    const start = addMonths(now, -(count - 1 - i));
    return { start, end: monthEnd(start) };
  });
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY) + 1;

export type PeriodRow = {
  start: string; end: string; pieces: number; orders: number; restocked: number;
  /** Days of the period already lived, and its full length. */
  days: number; length: number; partial: boolean;
  /** Change in pieces a day against the period before (null for the first, or when it had 0). */
  change: number | null;
};

export function periodRows(args: { today: string; spans: Span[]; lines: SoldLine[]; cells: OrderCell[]; restock: RestockLine[]; ordersFromLines: boolean }): PeriodRow[] {
  const { today, spans, lines, cells, restock, ordersFromLines } = args;
  const rows = spans.map(({ start, end }) => {
    const inside = (day: string) => day >= start && day <= end && day <= today;
    const pieces = lines.filter((l) => inside(l.day)).reduce((s, l) => s + l.pieces, 0);
    const orders = ordersFromLines
      ? lines.filter((l) => inside(l.day)).reduce((s, l) => s + l.orders, 0)
      : cells.filter((c) => inside(c.day)).reduce((s, c) => s + c.orders, 0);
    const restocked = restock.filter((r) => inside(r.day)).reduce((s, r) => s + r.pieces, 0);
    const length = daysBetween(start, end);
    const days = today >= end ? length : Math.max(0, daysBetween(start, today));
    return { start, end, pieces, orders, restocked, days, length, partial: days < length, change: null as number | null };
  });
  for (let i = 1; i < rows.length; i += 1) {
    const before = rows[i - 1].pieces / rows[i - 1].length;
    rows[i].change = before > 0 && rows[i].days > 0 ? (rows[i].pieces / rows[i].days - before) / before : null;
  }
  return rows;
}

export type PeriodForecast = {
  basedOn: number; perPeriod: number; low: number; high: number;
  soFar: number; expected: number; daysLeft: number; trend: number | null;
};

/** Next period ≈ the average of the last `over` full periods; trend = those against the `over` before. */
export function periodForecast(rows: PeriodRow[], over: number): PeriodForecast | null {
  const full = rows.filter((r) => !r.partial);
  const last = full.slice(-over);
  if (last.length === 0) return null;
  const perPeriod = last.reduce((s, r) => s + r.pieces, 0) / last.length;
  const perDay = last.reduce((s, r) => s + r.pieces, 0) / last.reduce((s, r) => s + r.length, 0);
  const before = full.slice(-over * 2, -over);
  const beforeAvg = before.length === over ? before.reduce((s, r) => s + r.pieces, 0) / over : null;
  const current = rows.find((r) => r.partial) ?? null;
  const daysLeft = current ? current.length - current.days : 0;
  const soFar = current?.pieces ?? 0;
  return {
    basedOn: last.length, perPeriod, low: Math.min(...last.map((r) => r.pieces)), high: Math.max(...last.map((r) => r.pieces)),
    soFar, expected: soFar + perDay * daysLeft, daysLeft,
    trend: beforeAvg && beforeAvg > 0 ? (perPeriod - beforeAvg) / beforeAvg : null
  };
}

export type PeriodGridRow = { key: string; cells: number[]; total: number; per: number; trend: number | null };

export function periodGrid(args: { today: string; spans: Span[]; lines: SoldLine[]; keyOf: (line: SoldLine) => string; over: number }): PeriodGridRow[] {
  const { today, spans, lines, keyOf, over } = args;
  const rows = new Map<string, number[]>();
  for (const line of lines) {
    if (line.day > today) continue;
    const i = spans.findIndex((s) => line.day >= s.start && line.day <= s.end);
    if (i < 0) continue;
    const key = keyOf(line);
    const cells = rows.get(key) ?? spans.map(() => 0);
    cells[i] += line.pieces;
    rows.set(key, cells);
  }
  const fullIdx = spans.map((s, i) => (s.end < today ? i : -1)).filter((i) => i >= 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  return [...rows.entries()].map(([key, cells]) => {
    const full = fullIdx.map((i) => cells[i]);
    const last = full.slice(-over), before = full.slice(-over * 2, -over);
    const trend = before.length === over && avg(before) > 0 ? (avg(last) - avg(before)) / avg(before) : null;
    return { key, cells, total: cells.reduce((s, x) => s + x, 0), per: avg(last), trend };
  }).sort((a, b) => b.total - a.total);
}
