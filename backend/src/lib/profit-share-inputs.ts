/**
 * New bonus rules preview (Bright, 25 Dec 2026): the money each sales rep's
 * week brought in, worked out the same way as the 12-week test Bright approved.
 * Read-only. The browser applies the shares (src/lib/profit-share-bonus.ts) using
 * the delivery rate on the rep's own weekly report, so both columns agree on rate.
 */

export type PreviewOrder = {
  id: string;
  assigned_rep_id?: string | null;
  status?: string | null;
  amount?: number | string | null;
  original_amount?: number | string | null;
  quantity?: number | string | null;
  product_id?: string | null;
  cogs_snapshot?: number | string | null;
  logistics_cost?: number | string | null;
  upsell_from_qty?: number | null;
  upsell_to_qty?: number | null;
  cross_sell_lines?: unknown;
  /** Lagos date the order was placed (YYYY-MM-DD). */
  placedKey: string;
  delivered_date?: string | null;
};

export type RepMoney = {
  repId: string;
  placed: number;
  delivered: number;
  deliveredProfit: number;
  adCost: number;
  upsellProfit: number;
  crossSellProfit: number;
  addOnProfit: number;
  addOnOrders: number;
  lateProfit: number;
  lateOrders: number;
};

export const ADD_ON_ORDER_MIN_PROFIT = 3000;

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export const addDays = (key: string, days: number) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Report Tuesday: orders delivered by then count in their own week. */
export const reportDay = (weekStart: string) => addDays(weekStart, 9);

const isDelivered = (order: PreviewOrder) => order.status === "Delivered" && Boolean(order.delivered_date);

export type CostOf = (productId: string | null | undefined) => number;

function orderCost(order: PreviewOrder, costOf: CostOf) {
  if (order.cogs_snapshot !== null && order.cogs_snapshot !== undefined && order.cogs_snapshot !== "") return num(order.cogs_snapshot);
  return costOf(order.product_id) * Math.max(1, num(order.quantity));
}

export const orderProfit = (order: PreviewOrder, costOf: CostOf) => num(order.amount) - orderCost(order, costOf) - num(order.logistics_cost);

/** Extra profit from the upgrade and from the cross-sell lines on one order. */
export function addOnProfitOf(order: PreviewOrder, costOf: CostOf) {
  const lines = Array.isArray(order.cross_sell_lines) ? order.cross_sell_lines as Array<Record<string, unknown>> : [];
  const xsAmount = lines.reduce((sum, line) => sum + num(line.amount), 0);
  const xsCost = lines.reduce((sum, line) => sum + costOf(typeof line.productId === "string" ? line.productId : null) * Math.max(1, num(line.quantity) || 1), 0);
  const from = num(order.upsell_from_qty);
  const to = num(order.upsell_to_qty);
  const isUpsell = to > from;
  let upsell = 0;
  if (isUpsell) {
    const amount = num(order.amount);
    const original = order.original_amount === null || order.original_amount === undefined || order.original_amount === "" ? amount : num(order.original_amount);
    const qty = num(order.quantity);
    const mainCostPerPiece = qty > 0 ? (orderCost(order, costOf) - xsCost) / qty : 0;
    upsell = (amount - original - xsAmount) - mainCostPerPiece * (to - from);
  }
  const crossSell = lines.length ? xsAmount - xsCost : 0;
  return { isUpsell, hasCrossSell: lines.length > 0, upsell, crossSell };
}

/**
 * One week's money per rep. `orders` holds this week's placed orders (not held
 * for review) plus earlier orders that may have been delivered late; `placedAll`
 * is every order placed in the branch that week, for the ad cost per order.
 */
export function repMoneyForWeek(input: {
  weekStart: string;
  orders: PreviewOrder[];
  placedAll: number;
  adSpend: number;
  costOf: CostOf;
  repIds: string[];
}): { reps: RepMoney[]; adPerOrder: number } {
  const { weekStart, costOf } = input;
  const weekEnd = addDays(weekStart, 6);
  const due = reportDay(weekStart);
  const lateFrom = addDays(weekStart, 3);
  const adPerOrder = input.placedAll > 0 ? input.adSpend / input.placedAll : 0;
  const byRep = new Map<string, RepMoney>();
  const get = (repId: string) => {
    let row = byRep.get(repId);
    if (!row) {
      row = { repId, placed: 0, delivered: 0, deliveredProfit: 0, adCost: 0, upsellProfit: 0, crossSellProfit: 0, addOnProfit: 0, addOnOrders: 0, lateProfit: 0, lateOrders: 0 };
      byRep.set(repId, row);
    }
    return row;
  };
  for (const repId of input.repIds) get(repId);
  for (const order of input.orders) {
    const repId = order.assigned_rep_id;
    if (!repId || !byRep.has(repId)) continue;
    const row = get(repId);
    if (order.placedKey >= weekStart && order.placedKey <= weekEnd) {
      row.placed += 1;
      if (isDelivered(order) && String(order.delivered_date) <= due) {
        row.delivered += 1;
        row.deliveredProfit += orderProfit(order, costOf);
        const a = addOnProfitOf(order, costOf);
        if (a.isUpsell) row.upsellProfit += a.upsell;
        if (a.hasCrossSell) row.crossSellProfit += a.crossSell;
        if ((a.isUpsell && a.upsell >= ADD_ON_ORDER_MIN_PROFIT) || (a.hasCrossSell && a.crossSell >= ADD_ON_ORDER_MIN_PROFIT)) row.addOnOrders += 1;
      }
    } else if (order.placedKey < weekStart && isDelivered(order)) {
      const d = String(order.delivered_date);
      // Delivered after its own report day, inside this week's window.
      if (d >= lateFrom && d <= due && d > reportDay(sundayOf(order.placedKey))) {
        row.lateOrders += 1;
        row.lateProfit += orderProfit(order, costOf);
      }
    }
  }
  const reps = Array.from(byRep.values()).map((row) => ({
    ...row,
    adCost: row.placed * adPerOrder,
    addOnProfit: Math.max(0, row.upsellProfit) + Math.max(0, row.crossSellProfit)
  }));
  return { reps, adPerOrder };
}

export function sundayOf(key: string) {
  const d = new Date(`${key}T12:00:00Z`);
  return addDays(key, -d.getUTCDay());
}
