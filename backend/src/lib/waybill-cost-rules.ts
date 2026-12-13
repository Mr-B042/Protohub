// Waybill costs, one waybill at a time (Bright, 13 Dec 2026).
//
// Each stock waybill carries its own costs: the delivery fee (required when the
// waybill is made; ₦0 only with a reason), and a storekeeper fee, pickup fee or
// other cost that can be added later. The total is shared across the waybill's
// MAIN products by piece count (10 racks + 10 shelves = half each; 5 racks + 9
// shelves = 5/14 and 9/14). Free gifts riding along carry none. A waybill with
// no main product shares across everything on it. Pure: no database here.

export const WAYBILL_COSTS_FROM = "2026-12-13";
export const COST_KINDS = ["delivery", "storekeeper", "pickup", "other"] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const COST_LABEL: Record<CostKind, string> = { delivery: "Delivery fee", storekeeper: "Storekeeper fee", pickup: "Pickup fee", other: "Other cost" };

export type CostEntry = { kind: CostKind; amount: number; note?: string | null };
export type WaybillLine = { productId: string; productName?: string; quantity: number };

/** Customer waybills (made by orders) are not stock transfers and carry no cost here. */
export const isStockWaybill = (row: { to_location?: string | null }) => !String(row.to_location ?? "").startsWith("Customer:");

/** Waybills from this day on use per-waybill costs. */
export const usesWaybillCosts = (row: { dispatched_date?: string | null; created_at?: string | null; to_location?: string | null }) =>
  isStockWaybill(row) && String(row.dispatched_date ?? row.created_at ?? "").slice(0, 10) >= WAYBILL_COSTS_FROM;

/**
 * Share a waybill's total across its products by piece count, main products
 * only (all products when none is main). Whole naira that add up exactly.
 */
export function shareWaybillCost(lines: WaybillLine[], total: number, isMain: (productId: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  const valid = lines.filter((l) => l.productId && l.quantity > 0);
  const main = valid.filter((l) => isMain(l.productId));
  const bearers = main.length ? main : valid;
  const pieces = bearers.reduce((s, l) => s + l.quantity, 0);
  const whole = Math.round(Math.max(0, total));
  if (!pieces || whole <= 0) return out;
  // Largest remainder: floor each share, then hand out the leftover naira.
  const raw = bearers.map((l) => ({ id: l.productId, exact: (whole * l.quantity) / pieces }));
  const floors = raw.map((r) => ({ ...r, amount: Math.floor(r.exact) }));
  let left = whole - floors.reduce((s, r) => s + r.amount, 0);
  for (const r of [...floors].sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)))) {
    if (left <= 0) break;
    r.amount += 1;
    left -= 1;
  }
  for (const r of floors) out.set(r.id, (out.get(r.id) ?? 0) + r.amount);
  return out;
}

/** What is wrong with the costs typed for one waybill, or null. */
export function costProblem(entries: CostEntry[], opts: { requireDelivery: boolean }): string | null {
  const seen = new Set<string>();
  for (const e of entries) {
    if (!COST_KINDS.includes(e.kind)) return "Unknown cost type.";
    if (seen.has(e.kind)) return `${COST_LABEL[e.kind]} is typed twice.`;
    seen.add(e.kind);
    if (!Number.isFinite(e.amount) || e.amount < 0) return `${COST_LABEL[e.kind]} must be ₦0 or more.`;
    if (e.amount > 10_000_000) return `${COST_LABEL[e.kind]} looks too big. Check the amount.`;
    const note = (e.note ?? "").trim();
    if (e.kind === "delivery" && e.amount === 0 && note.length < 5) return "Delivery fee is ₦0: say why (e.g. \"agent paid it\", \"our own rider\").";
    if (e.kind === "other" && e.amount > 0 && note.length < 3) return "Say what the other cost was for.";
  }
  if (opts.requireDelivery && !seen.has("delivery")) return "Type the delivery fee for this waybill. If there was none, type 0 and say why.";
  return null;
}

export const costTotal = (entries: CostEntry[]) => entries.reduce((s, e) => s + Math.max(0, e.amount), 0);

export type ReviewFlag = "no_delivery_fee" | "wallet_no_cost" | "wallet_over_cost" | "zero_fee";

/** Problems the Manager must see before ticking the week. */
export function waybillFlags(w: { hasDelivery: boolean; deliveryZero: boolean; total: number; walletPaid: number }): ReviewFlag[] {
  const flags: ReviewFlag[] = [];
  if (!w.hasDelivery) flags.push("no_delivery_fee");
  else if (w.deliveryZero) flags.push("zero_fee");
  if (w.walletPaid > 0 && w.total <= 0) flags.push("wallet_no_cost");
  else if (w.walletPaid > w.total + 0.5) flags.push("wallet_over_cost");
  return flags;
}

/** Flags that stop the week being ticked "all logged" (₦0 with a reason is allowed). */
export const BLOCKING: ReviewFlag[] = ["no_delivery_fee", "wallet_no_cost", "wallet_over_cost"];
