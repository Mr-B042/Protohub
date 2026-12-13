// Waybill costs, one waybill at a time (Bright, 13 Dec 2026).
//
// Each stock waybill carries its own costs: the delivery fee (required, never
// ₦0), and a storekeeper fee, pickup fee or
// other cost that can be added later. The total is shared across the waybill's
// MAIN products by piece count (10 racks + 10 shelves = half each; 5 racks + 9
// shelves = 5/14 and 9/14). Free gifts riding along carry none. A waybill with
// no main product shares across everything on it. Pure: no database here.

export const WAYBILL_COSTS_FROM = "2026-12-13";
export const COST_KINDS = ["delivery", "storekeeper", "pickup", "other"] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const COST_LABEL: Record<CostKind, string> = { delivery: "Delivery fee", storekeeper: "Storekeeper fee", pickup: "Pickup fee", other: "Other cost" };

// Who paid each cost (Bright, 14 Dec 2026). Every option is still OUR expense;
// the payer only says where the money came from.
export const PAYERS = ["manager_wallet", "agent", "office", "company"] as const;
export type Payer = (typeof PAYERS)[number];
export const PAYER_LABEL: Record<Payer, string> = {
  manager_wallet: "Manager expense wallet",
  agent: "Agent paid (take it off their remittance)",
  office: "Owerri office",
  company: "Company account / Owner"
};

export type CostEntry = { kind: CostKind; amount: number; note?: string | null; paidBy?: Payer | null; paidByAgentId?: string | null };
export type WaybillLine = { productId: string; productName?: string; quantity: number };

/** Customer waybills (made by orders) are not stock transfers and carry no cost here. */
export const isStockWaybill = (row: { to_location?: string | null }) => !String(row.to_location ?? "").startsWith("Customer:");

type WaybillDates = { dispatched_date?: string | null; created_at?: string | null; to_location?: string | null; status?: string | null; received_date?: string | null };
const sentDay = (row: WaybillDates) => String(row.dispatched_date ?? row.created_at ?? "").slice(0, 10);

/**
 * Sent before WAYBILL_COSTS_FROM but not received by then (Bright, 13 Dec 2026):
 * its arrival costs are logged on the waybill like a new one, else the money
 * paid when it lands has nowhere to go. Its delivery fee was usually paid when
 * it was sent and booked the old way, so it isn't required (no double count).
 */
export const isCarryOverWaybill = (row: WaybillDates) =>
  isStockWaybill(row) && sentDay(row) < WAYBILL_COSTS_FROM && row.status !== "Cancelled"
  && (row.received_date ? String(row.received_date).slice(0, 10) >= WAYBILL_COSTS_FROM : row.status === "In Transit");

/** Waybills sent from this day on, and those still on the road then, use per-waybill costs. */
export const usesWaybillCosts = (row: WaybillDates) =>
  isStockWaybill(row) && (sentDay(row) >= WAYBILL_COSTS_FROM || isCarryOverWaybill(row));

/** A carry-over waybill needs no delivery fee; every other one does. */
export const needsDeliveryFee = (row: WaybillDates) => !isCarryOverWaybill(row);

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
export function costProblem(entries: CostEntry[], opts: { requireDelivery: boolean; requirePayer?: boolean }): string | null {
  const seen = new Set<string>();
  for (const e of entries) {
    if (!COST_KINDS.includes(e.kind)) return "Unknown cost type.";
    if (seen.has(e.kind)) return `${COST_LABEL[e.kind]} is typed twice.`;
    seen.add(e.kind);
    if (!Number.isFinite(e.amount) || e.amount < 0) return `${COST_LABEL[e.kind]} must be ₦0 or more.`;
    if (e.amount > 10_000_000) return `${COST_LABEL[e.kind]} looks too big. Check the amount.`;
    const note = (e.note ?? "").trim();
    // Never ₦0 (Bright, 14 Dec 2026): even when an agent or our own rider paid,
    // type what it cost and pick who paid it.
    if (e.kind === "delivery" && e.amount <= 0) return "Type what the delivery cost. It can't be ₦0: if an agent or our own rider paid, type the amount and pick who paid it.";
    if (e.kind === "other" && e.amount > 0 && note.length < 3) return "Say what the other cost was for.";
    if (e.paidBy && !PAYERS.includes(e.paidBy)) return "Unknown payer.";
    if (e.paidBy === "agent" && !e.paidByAgentId) return `${COST_LABEL[e.kind]}: pick which agent paid it.`;
    if (opts.requirePayer && e.amount > 0 && !e.paidBy) return `${COST_LABEL[e.kind]}: say who paid it.`;
  }
  if (opts.requireDelivery && !seen.has("delivery")) return "Type what the delivery cost for this waybill, and who paid it.";
  return null;
}

export const costTotal = (entries: CostEntry[]) => entries.reduce((s, e) => s + Math.max(0, e.amount), 0);

export type ReviewFlag = "no_delivery_fee" | "no_payer" | "wallet_no_cost" | "wallet_over_cost" | "wallet_missing" | "zero_fee";

/**
 * Problems the Manager must see before ticking the week. walletExpected = costs
 * marked "Manager expense wallet"; walletPaid = what wallet entries naming this
 * waybill actually paid. The two must agree.
 */
export function waybillFlags(w: { hasDelivery: boolean; deliveryZero: boolean; total: number; walletPaid: number; walletExpected?: number; unpaidBy?: number; carryOver?: boolean }): ReviewFlag[] {
  const flags: ReviewFlag[] = [];
  const expected = w.walletExpected ?? w.total;
  if (!w.hasDelivery && !w.carryOver) flags.push("no_delivery_fee");
  else if (w.deliveryZero) flags.push("zero_fee");
  if ((w.unpaidBy ?? 0) > 0) flags.push("no_payer");
  if (w.walletPaid > 0 && expected <= 0) flags.push("wallet_no_cost");
  else if (w.walletPaid > expected + 0.5) flags.push("wallet_over_cost");
  else if (expected > w.walletPaid + 0.5) flags.push("wallet_missing");
  return flags;
}

/** Flags that stop the week being ticked "all logged" (₦0 with a reason is allowed). */
export const BLOCKING: ReviewFlag[] = ["no_delivery_fee", "no_payer", "wallet_no_cost", "wallet_over_cost", "wallet_missing"];

/** The day a waybill's cost belongs to: the day it was received (else the day it was sent). */
export const costDay = (w: { received_date?: string | null; dispatched_date?: string | null; created_at?: string | null }) =>
  String(w.received_date ?? w.dispatched_date ?? w.created_at ?? "").slice(0, 10);
