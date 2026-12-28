// Daily Ad Spend figures, worked out in ONE pass (Phase 1 speed work, 28 Dec 2026).
//
// ⚠️ Why this exists. The Daily Ad Spend grid asked eight helpers for every
// product × day cell (revenue, orders, TikTok orders, TikTok revenue, delivered,
// delivered revenue, placed, placed revenue), and each helper filtered the WHOLE
// order list. 28 products × 7 days × 8 helpers × ~6,700 orders, twice (phone and
// desktop layouts), on every redraw: one pause in a spend box froze the page for
// 4.4 seconds at 4x CPU slowdown. This index walks the orders once and every
// helper reads from it.
//
// The rules are the old helpers' rules, unchanged:
// - held duplicates (reviewHold) never count;
// - "live" = status not Cancelled or Failed (a missing status counts as New);
// - delivered = status Delivered;
// - TikTok = live AND the caller's TikTok test;
// - money is added in list order, exactly as the old .reduce did.

export type ProductDayFigures = {
  placed: number;
  placedRevenue: number;
  live: number;
  liveRevenue: number;
  delivered: number;
  deliveredRevenue: number;
  tiktok: number;
  tiktokRevenue: number;
};

export type IndexedOrder = {
  productId?: string;
  amount: number;
  status?: string;
  reviewHold?: boolean;
};

const EMPTY: ProductDayFigures = Object.freeze({
  placed: 0, placedRevenue: 0, live: 0, liveRevenue: 0, delivered: 0, deliveredRevenue: 0, tiktok: 0, tiktokRevenue: 0
});

const cellKey = (productId: string | undefined | null, day: string) => `${productId ?? "\u0000none"}\u0001${day}`;

export function buildOrderProductDayIndex<O extends IndexedOrder>(
  orders: readonly O[],
  dayOf: (order: O) => string,
  isTikTok: (order: O) => boolean
): Map<string, ProductDayFigures> {
  const index = new Map<string, ProductDayFigures>();
  for (const order of orders) {
    if (order.reviewHold) continue;
    const key = cellKey(order.productId, dayOf(order));
    let figures = index.get(key);
    if (!figures) { figures = { ...EMPTY }; index.set(key, figures); }
    figures.placed += 1;
    figures.placedRevenue = figures.placedRevenue + order.amount;
    const status = order.status ?? "New";
    if (status !== "Cancelled" && status !== "Failed") {
      figures.live += 1;
      figures.liveRevenue = figures.liveRevenue + order.amount;
      if (isTikTok(order)) {
        figures.tiktok += 1;
        figures.tiktokRevenue = figures.tiktokRevenue + order.amount;
      }
    }
    if (status === "Delivered") {
      figures.delivered += 1;
      figures.deliveredRevenue = figures.deliveredRevenue + order.amount;
    }
  }
  return index;
}

export const productDayFigures = (index: Map<string, ProductDayFigures>, productId: string, day: string): ProductDayFigures =>
  index.get(cellKey(productId, day)) ?? EMPTY;

export type IndexedExpense = { id: string | number; amount: number; productId?: string | null };

/**
 * Ad spend per product-day, split the same way the old helpers split it:
 * automatic Meta rows ("ads-auto-meta-…"), automatic TikTok rows
 * ("ads-auto-tiktok-…"), and everything typed (any other Ad Spend row).
 * Automatic rows keep a null product (unassigned spend); typed rows only count
 * for a real product id, as before.
 */
export function buildExpenseProductDayIndex<E extends IndexedExpense>(
  expenses: readonly E[],
  dayOf: (expense: E) => string,
  isAdSpend: (expense: E) => boolean
): Map<string, number> {
  const index = new Map<string, number>();
  const add = (key: string, amount: number) => index.set(key, (index.get(key) ?? 0) + amount);
  for (const expense of expenses) {
    if (!isAdSpend(expense)) continue;
    const id = String(expense.id);
    const day = dayOf(expense);
    if (id.startsWith("ads-auto-")) {
      if (id.startsWith("ads-auto-meta-")) add(`meta\u0002${cellKey(expense.productId ?? null, day)}`, expense.amount);
      if (id.startsWith("ads-auto-tiktok-")) add(`tiktok\u0002${cellKey(expense.productId ?? null, day)}`, expense.amount);
    } else if (typeof expense.productId === "string") {
      add(`typed\u0002${cellKey(expense.productId, day)}`, expense.amount);
    }
  }
  return index;
}

export const autoSpendFrom = (index: Map<string, number>, productId: string | null, day: string, platform: "meta" | "tiktok") =>
  index.get(`${platform}\u0002${cellKey(productId, day)}`) ?? 0;

export const typedSpendFrom = (index: Map<string, number>, productId: string, day: string) =>
  index.get(`typed\u0002${cellKey(productId, day)}`) ?? 0;
