// Stock Buying › Stock Health (Bright, 5 Dec 2026, design 3). Pure: no database.
//
// Three questions from the overstocking video:
//  1. "Where did this month's profit go?"  profit = cash paid in − stock money
//     − running costs (same rule as the Stock Fund). The part spent on stock
//     bought ABOVE the Buy Plan is "sitting in extra stock"; the rest is cash.
//  2. "Is our money growing?"  capital = stock at cost + Stock Fund + cash
//     still with agents, saved once a week so the trend can be drawn.
//  3. "Which products hold too much?"  months held = pieces held ÷ sold per month.

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const round = (n: number) => Math.round(n * 100) / 100;

export type HealthStatus = "overstocked" | "buy_soon" | "healthy" | "not_selling";

/** Over the overstock line = overstocked; under the months to cover = buy soon. */
export function healthStatus(args: { held: number; soldPerMonth: number; monthsToCover: number; overstockMonths: number }): { status: HealthStatus; monthsHeld: number | null } {
  const held = Math.max(0, num(args.held));
  const sold = Math.max(0, num(args.soldPerMonth));
  if (sold <= 0) return { status: held > 0 ? "not_selling" : "buy_soon", monthsHeld: null };
  const monthsHeld = Math.round((held / sold) * 10) / 10;
  if (monthsHeld > num(args.overstockMonths)) return { status: "overstocked", monthsHeld };
  if (monthsHeld < num(args.monthsToCover)) return { status: "buy_soon", monthsHeld };
  return { status: "healthy", monthsHeld };
}

/** Pieces above the overstock line (all of them when nothing sells), at cost. */
export function extraStockValue(args: { held: number; soldPerMonth: number; overstockMonths: number; unitCost: number }): { pieces: number; value: number } {
  const held = Math.max(0, num(args.held));
  const keep = Math.max(0, num(args.soldPerMonth)) * Math.max(0, num(args.overstockMonths));
  const pieces = Math.max(0, Math.round(held - keep));
  return { pieces, value: round(pieces * Math.max(0, num(args.unitCost))) };
}

/**
 * Where the month's profit went. Extra stock can't take more than the profit
 * itself; a month that lost money has nothing to split.
 */
export function profitSplit(profit: number, extraBought: number): { profit: number; inExtraStock: number; inCash: number } {
  const p = round(num(profit));
  if (p <= 0) return { profit: p, inExtraStock: 0, inCash: 0 };
  const inExtraStock = round(Math.min(p, Math.max(0, num(extraBought))));
  return { profit: p, inExtraStock, inCash: round(p - inExtraStock) };
}

export type CapitalWeek = { weekStart: string; stockValue: number; fund: number; withAgents: number; total: number };

export function capitalOf(parts: { stockValue: number; fund: number; withAgents: number }): number {
  // The automatic fund can be below zero (more stock sent to agents than stock
  // money came back); that stock already sits in stockValue, so count it signed.
  return round(Math.max(0, num(parts.stockValue)) + num(parts.fund) + Math.max(0, num(parts.withAgents)));
}

/** Change against the week before this one (null when there is no earlier week saved). */
export function changeVsLastWeek(weeks: CapitalWeek[], weekStart: string): number | null {
  const earlier = weeks.filter((w) => w.weekStart < weekStart).sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0];
  const current = weeks.find((w) => w.weekStart === weekStart);
  if (!earlier || !current) return null;
  return round(current.total - earlier.total);
}
