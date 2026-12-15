// Waybill costs: saving them, booking them as expenses, and the weekly check
// (Bright, 13 Dec 2026). Rules live in waybill-cost-rules.ts.
//
// Booking: a waybill's costs (delivery + storekeeper + pickup + other) become
// "Waybill" expenses EXP-WBC-<waybill>-<n>, one per payer x main product share,
// dated the day it was received (14 Dec 2026: costs are logged on receipt and
// belong to that week), linked by waybill_id. They replace any older single-fee
// row for the waybill (EXP-WB-<id>). The waybill's waybill_fee mirrors the total
// so every older reader (waybill list, loans) sees the same number.
//
// Wallet: a Manager-wallet waybill payment names its waybills and books no
// expense of its own; the waybill's expense rows carry that wallet as the
// account they were paid from (Cash Flow), like order delivery fees (PR #710).

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { REPORT_ROW_CEILING } from "./query-limits.js";
import { addDaysToDateKey, sundayWeekStartForDateKey } from "./sales-bonus-engine.js";
import {
  BLOCKING, COST_KINDS, COST_LABEL, PAYERS, PAYER_LABEL, WAYBILL_COSTS_FROM, costDay, costProblem, costTotal, isCarryOverWaybill, isStockWaybill, needsDeliveryFee, shareWaybillCost, usesWaybillCosts, waybillFlags,
  type CostEntry, type CostKind, type Payer, type ReviewFlag, type WaybillLine
} from "./waybill-cost-rules.js";

export class WaybillCostError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const CHUNK = 200;

export function waybillLines(row: any): WaybillLine[] {
  if (Array.isArray(row.items) && row.items.length > 0) {
    return row.items.map((i: any) => ({ productId: String(i.product_id ?? i.productId ?? ""), productName: String(i.product_name ?? i.productName ?? ""), quantity: num(i.quantity) }))
      .filter((l: WaybillLine) => l.productId && l.quantity > 0);
  }
  return row.product_id ? [{ productId: String(row.product_id), productName: String(row.product_name ?? ""), quantity: Math.max(1, num(row.quantity)) }] : [];
}

/** Products marked Main (shelf, rack...). Free gifts and add-ons are not. */
export async function mainProductIds(orgId: string): Promise<Set<string>> {
  const { data, error } = await supabase.from("products").select("id, role").eq("org_id", orgId).limit(REPORT_ROW_CEILING);
  if (error) throw new Error(`Could not load products: ${error.message}`);
  return new Set(((data ?? []) as any[]).filter((p) => String(p.role ?? "").toLowerCase() === "main").map((p) => String(p.id)));
}

async function agentNamesFor(orgId: string, ids: string[]) {
  const out = new Map<string, string>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return out;
  const { data, error } = await supabase.from("agents").select("id, name").eq("org_id", orgId).in("id", unique);
  if (error) throw new Error(`Could not load agents: ${error.message}`);
  for (const a of (data ?? []) as any[]) out.set(String(a.id), String(a.name ?? "Agent"));
  return out;
}

export type CostRow = { kind: CostKind; amount: number; note: string | null; paidBy: Payer | null; paidByAgentId: string | null; loggedByName: string; updatedAt: string };

export async function costsFor(orgId: string, waybillIds: string[]): Promise<Map<string, CostRow[]>> {
  const out = new Map<string, CostRow[]>();
  for (let i = 0; i < waybillIds.length; i += CHUNK) {
    const { data, error } = await supabase.from("waybill_costs").select("waybill_id, kind, amount, note, paid_by, paid_by_agent_id, logged_by_name, updated_at")
      .eq("org_id", orgId).in("waybill_id", waybillIds.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not load waybill costs: ${error.message}`);
    for (const r of (data ?? []) as any[]) {
      const list = out.get(String(r.waybill_id)) ?? [];
      list.push({ kind: r.kind, amount: num(r.amount), note: r.note ?? null, paidBy: r.paid_by ?? null, paidByAgentId: r.paid_by_agent_id ? String(r.paid_by_agent_id) : null, loggedByName: String(r.logged_by_name ?? ""), updatedAt: String(r.updated_at ?? "") });
      out.set(String(r.waybill_id), list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => COST_KINDS.indexOf(a.kind) - COST_KINDS.indexOf(b.kind));
  return out;
}

export type WalletLink = { txnId: string; walletId: string; amount: number; occurredAt: string; description: string; byName: string; waybillIds: string[] };

/** Recorded wallet waybill payments naming any of these waybills. */
export async function walletLinksFor(orgId: string, waybillIds: string[]): Promise<WalletLink[]> {
  if (waybillIds.length === 0) return [];
  const out: WalletLink[] = [];
  for (let i = 0; i < waybillIds.length; i += CHUNK) {
    const { data, error } = await supabase.from("manager_fund_transactions")
      .select("id, wallet_account_id, amount, occurred_at, description, paid_to, created_by_name, waybill_ids, status")
      .eq("org_id", orgId).neq("status", "voided").overlaps("waybill_ids", waybillIds.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not load wallet payments: ${error.message}`);
    for (const r of (data ?? []) as any[]) {
      if (out.some((x) => x.txnId === String(r.id))) continue;
      out.push({
        txnId: String(r.id), walletId: String(r.wallet_account_id), amount: num(r.amount), occurredAt: String(r.occurred_at ?? ""),
        description: [r.description, r.paid_to ? `paid to ${r.paid_to}` : null].filter(Boolean).join(" · "), byName: String(r.created_by_name ?? ""),
        waybillIds: (r.waybill_ids ?? []).map(String)
      });
    }
  }
  return out;
}

/** A payment for several waybills is shared by their logged costs (evenly if none has any). */
export function walletShareFor(link: WalletLink, waybillId: string, totals: Map<string, number>) {
  const ids = link.waybillIds;
  if (!ids.includes(waybillId)) return 0;
  const sum = ids.reduce((s, id) => s + (totals.get(id) ?? 0), 0);
  return sum > 0 ? (link.amount * (totals.get(waybillId) ?? 0)) / sum : link.amount / ids.length;
}

async function loadWaybill(orgId: string, waybillId: string) {
  const { data, error } = await supabase.from("waybill_records")
    .select("id, org_id, branch_id, items, product_id, product_name, quantity, status, dispatched_date, received_date, created_at, from_location, to_location, from_agent_id, to_agent_id")
    .eq("org_id", orgId).eq("id", waybillId).maybeSingle();
  if (error) throw new Error(`Could not load the waybill: ${error.message}`);
  return data as any | null;
}

/** A waybill's cost belongs to the week it was received (else the week it was sent). */
export const weekOf = (row: { received_date?: string | null; dispatched_date?: string | null; created_at?: string | null }) =>
  sundayWeekStartForDateKey(costDay(row) || lagosTodayKey());

async function weekRow(orgId: string, branchId: string | null, weekStart: string) {
  if (!branchId) return null;
  const { data, error } = await supabase.from("waybill_cost_weeks").select("*").eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).maybeSingle();
  if (error) throw new Error(`Could not load the week's check: ${error.message}`);
  return data as any | null;
}

/** Re-book a waybill's expenses from its costs. Safe to call any time; never doubles. */
export async function bookWaybillCosts(orgId: string, waybillId: string, waybill?: any) {
  const w = waybill ?? await loadWaybill(orgId, waybillId);
  if (!w || !usesWaybillCosts(w)) return { total: 0, booked: 0 };
  const costs = (await costsFor(orgId, [waybillId])).get(waybillId) ?? [];
  const total = Math.round(costTotal(costs) * 100) / 100;
  // Old single-fee rows and earlier shares go; the current shares are written fresh.
  const del1 = await supabase.from("expenses").delete().eq("org_id", orgId).eq("waybill_id", waybillId);
  if (del1.error) throw new Error(`Could not clear the old waybill expense: ${del1.error.message}`);
  const del2 = await supabase.from("expenses").delete().eq("org_id", orgId).eq("id", `EXP-WB-${waybillId}`);
  if (del2.error) throw new Error(`Could not clear the old waybill expense: ${del2.error.message}`);
  const up = await supabase.from("waybill_records").update({ waybill_fee: w.status === "Cancelled" ? 0 : total }).eq("org_id", orgId).eq("id", waybillId);
  if (up.error) throw new Error(`Could not update the waybill fee: ${up.error.message}`);
  if (w.status === "Cancelled" || total <= 0) return { total, booked: 0 };

  const lines = waybillLines(w);
  const main = await mainProductIds(orgId);
  const names = new Map(lines.map((l) => [l.productId, l.productName ?? ""]));
  const links = await walletLinksFor(orgId, [waybillId]);
  const walletId = links[0]?.walletId ?? null;
  const agentNames = await agentNamesFor(orgId, costs.map((c) => c.paidByAgentId).filter(Boolean) as string[]);
  const route = [w.from_location, w.to_location].filter(Boolean).join(" → ") || "—";
  const date = costDay(w);
  // One group per payer (a cost with no payer yet is its own group), each shared across main products.
  const groups = new Map<string, { payer: Payer | null; agentId: string | null; amount: number; parts: string[] }>();
  for (const c of costs.filter((x) => x.amount > 0)) {
    const key = `${c.paidBy ?? "unknown"}|${c.paidByAgentId ?? ""}`;
    const g = groups.get(key) ?? { payer: c.paidBy, agentId: c.paidByAgentId, amount: 0, parts: [] };
    g.amount += c.amount;
    g.parts.push(`${COST_LABEL[c.kind].toLowerCase()} ₦${Math.round(c.amount).toLocaleString("en-NG")}`);
    groups.set(key, g);
  }
  const rows: any[] = [];
  for (const g of groups.values()) {
    const shares = shareWaybillCost(lines, g.amount, (id) => main.has(id));
    const pieces = lines.filter((l) => shares.has(l.productId)).reduce((s, l) => s + l.quantity, 0);
    const payerText = !g.payer ? "payer not logged yet" : g.payer === "agent" ? `paid by agent ${agentNames.get(g.agentId ?? "") ?? ""} (take off their remittance)`.replace("  ", " ") : `paid from ${PAYER_LABEL[g.payer]}`;
    for (const [productId, amount] of shares) {
      const line = lines.find((l) => l.productId === productId)!;
      rows.push({
        id: `EXP-WBC-${waybillId}-${rows.length + 1}`, org_id: orgId, branch_id: w.branch_id ?? null, date, category: "Waybill",
        description: `Waybill #${waybillId} — ${route} — ${names.get(productId) || "product"} ${line.quantity} of ${pieces} pcs — ${g.parts.join(", ")} — ${payerText}`.slice(0, 500),
        amount, currency: "NGN", product_id: productId, waybill_id: waybillId,
        bank_account_id: g.payer === "manager_wallet" ? walletId : null,
        paid_by: g.payer ? (g.payer === "agent" ? `Agent: ${agentNames.get(g.agentId ?? "") ?? "agent"}` : PAYER_LABEL[g.payer]) : null
      });
    }
  }
  // Upsert, not insert: two saves of one waybill at once (a double tap on a
  // slow phone, 15 Dec 2026, WB-MXJGHZC6) both clear and then both write the
  // same EXP-WBC ids; the second insert failed with "already saved". The ids
  // are fixed per waybill, so writing them twice gives the same lines.
  const { error } = await supabase.from("expenses").upsert(rows, { onConflict: "id" });
  if (error) throw new Error(`Could not book the waybill costs: ${error.message}`);
  // A second save with fewer lines must not leave the first save's extra lines.
  const extra = await supabase.from("expenses").delete().eq("org_id", orgId).eq("waybill_id", waybillId).not("id", "in", `(${rows.map((r) => `"${r.id}"`).join(",")})`);
  if (extra.error) throw new Error(`Could not clear the old waybill expense: ${extra.error.message}`);
  return { total, booked: rows.length };
}

/**
 * Save the costs typed for one waybill (only the kinds given; `null` amount
 * removes a kind). Refused once the waybill's week is locked.
 */
export async function saveWaybillCosts(args: {
  orgId: string; user: { id: string; name: string; role: string }; waybillId: string;
  entries: Array<{ kind: CostKind; amount: number | null; note?: string | null; paidBy?: Payer | null; paidByAgentId?: string | null }>;
  requireDelivery?: boolean; requirePayer?: boolean; waybill?: any;
}) {
  const w = args.waybill ?? await loadWaybill(args.orgId, args.waybillId);
  if (!w) throw new WaybillCostError("Waybill not found.", 404);
  if (!isStockWaybill(w)) throw new WaybillCostError("Customer waybills carry no waybill cost here.");
  if (!usesWaybillCosts(w)) throw new WaybillCostError(`Waybills received before ${WAYBILL_COSTS_FROM} use the old weekly totals on Expenses.`);
  const week = await weekRow(args.orgId, w.branch_id ?? null, weekOf(w));
  if (week?.status === "locked") throw new WaybillCostError("This waybill's week is locked by the Owner. Ask the Owner to reopen it.", 409);

  const current = (await costsFor(args.orgId, [args.waybillId])).get(args.waybillId) ?? [];
  const next = new Map<CostKind, CostEntry>(current.map((c) => [c.kind, { kind: c.kind, amount: c.amount, note: c.note, paidBy: c.paidBy, paidByAgentId: c.paidByAgentId }]));
  for (const e of args.entries) {
    if (e.amount === null) next.delete(e.kind);
    else {
      const before = next.get(e.kind);
      const paidBy = e.paidBy !== undefined ? e.paidBy : before?.paidBy ?? null;
      next.set(e.kind, {
        kind: e.kind, amount: Math.round(e.amount * 100) / 100, note: e.note?.trim() || null, paidBy,
        paidByAgentId: paidBy === "agent" ? (e.paidByAgentId !== undefined ? e.paidByAgentId : before?.paidByAgentId ?? null) : null
      });
    }
  }
  // An agent who paid must be one on this waybill (the sender or the receiver).
  for (const e of next.values()) {
    if (e.paidBy === "agent" && e.paidByAgentId && ![w.from_agent_id, w.to_agent_id].filter(Boolean).map(String).includes(e.paidByAgentId)) {
      throw new WaybillCostError(`${COST_LABEL[e.kind]}: the agent who paid must be the sending or receiving agent on this waybill.`);
    }
  }
  if (next.has("delivery") === false && current.some((c) => c.kind === "delivery")) throw new WaybillCostError("The delivery fee can be changed, not removed.");
  // Once the waybill has arrived, every cost must say who paid it.
  const problem = costProblem([...next.values()], { requireDelivery: (args.requireDelivery ?? true) && needsDeliveryFee(w), requirePayer: args.requirePayer ?? w.status !== "In Transit" });
  if (problem) throw new WaybillCostError(problem);

  const now = new Date().toISOString();
  const keep = [...next.values()];
  const removed = current.filter((c) => !next.has(c.kind)).map((c) => c.kind);
  if (removed.length) {
    const { error } = await supabase.from("waybill_costs").delete().eq("org_id", args.orgId).eq("waybill_id", args.waybillId).in("kind", removed);
    if (error) throw new Error(`Could not remove a cost: ${error.message}`);
  }
  if (keep.length) {
    const { error } = await supabase.from("waybill_costs").upsert(keep.map((e) => ({
      org_id: args.orgId, branch_id: w.branch_id ?? null, waybill_id: args.waybillId, kind: e.kind, amount: e.amount, note: e.note ?? null,
      paid_by: e.paidBy ?? null, paid_by_agent_id: e.paidByAgentId ?? null,
      logged_by: args.user.id, logged_by_name: args.user.name, updated_at: now
    })), { onConflict: "waybill_id,kind" });
    if (error) throw new Error(`Could not save the costs: ${error.message}`);
  }
  // A ticked week goes back to the Manager when a cost changes after the tick.
  if (week?.status === "checked") await recordWeek(args.orgId, w.branch_id, weekOf(w), { status: "returned", owner_note: null }, args.user, "reopened: a cost changed after the check");
  return bookWaybillCosts(args.orgId, args.waybillId, w);
}

async function recordWeek(orgId: string, branchId: string, weekStart: string, patch: Record<string, unknown>, user: { id: string; name: string }, action: string) {
  const existing = await weekRow(orgId, branchId, weekStart);
  const history = [...((existing?.history as any[]) ?? []), { at: new Date().toISOString(), by: user.name, action }].slice(-30);
  const row = { org_id: orgId, branch_id: branchId, week_start: weekStart, history, updated_at: new Date().toISOString(), ...patch };
  const { error } = existing
    ? await supabase.from("waybill_cost_weeks").update(row).eq("id", existing.id)
    : await supabase.from("waybill_cost_weeks").insert(row);
  if (error) throw new Error(`Could not save the week: ${error.message}`);
}

export type WeekWaybill = {
  id: string; status: string; sentOn: string; receivedOn: string | null; route: string; toHub: string; pieces: number;
  fromAgent: { id: string; name: string } | null; toAgent: { id: string; name: string } | null;
  products: Array<{ productId: string; productName: string; quantity: number; main: boolean; share: number }>;
  costs: Array<CostRow & { paidByAgentName: string | null }>; total: number;
  walletExpected: number; walletPaid: number; wallet: Array<{ txnId: string; amount: number; description: string; byName: string }>;
  flags: ReviewFlag[];
  /** Sent before the change, received after: no delivery fee needed. */
  carryOver: boolean;
};

const WAYBILL_SELECT = "id, branch_id, items, product_id, product_name, quantity, status, dispatched_date, received_date, created_at, from_location, to_location, from_agent_id, to_agent_id";

/**
 * Everything the weekly check shows for one branch and Sunday week: the stock
 * waybills RECEIVED that week (their costs belong to it), plus those still on
 * the road (not blocking: their costs come when they are received).
 */
export async function waybillCostWeek(orgId: string, branchId: string, weekStart: string) {
  const end = addDaysToDateKey(weekStart, 6);
  const { data, error } = await supabase.from("waybill_records").select(WAYBILL_SELECT)
    .eq("org_id", orgId).eq("branch_id", branchId).or(`dispatched_date.gte.${WAYBILL_COSTS_FROM},status.eq.In Transit,received_date.gte.${WAYBILL_COSTS_FROM}`).lte("dispatched_date", end).neq("status", "Cancelled")
    .order("dispatched_date").limit(REPORT_ROW_CEILING);
  if (error) throw new Error(`Could not load the week's waybills: ${error.message}`);
  const stock = ((data ?? []) as any[]).filter((w) => usesWaybillCosts(w));
  const rows = stock.filter((w) => w.status !== "In Transit" && costDay(w) >= weekStart && costDay(w) <= end);
  const onTheRoad = stock.filter((w) => w.status === "In Transit").map((w) => ({ id: String(w.id), sentOn: String(w.dispatched_date).slice(0, 10), route: [w.from_location, w.to_location].filter(Boolean).join(" → ") }));
  const ids = rows.map((w) => String(w.id));
  const [costs, links, main] = await Promise.all([costsFor(orgId, ids), walletLinksFor(orgId, ids), mainProductIds(orgId)]);
  const agentNames = await agentNamesFor(orgId, [
    ...rows.flatMap((w) => [w.from_agent_id, w.to_agent_id]),
    ...[...costs.values()].flat().map((c) => c.paidByAgentId)
  ].filter(Boolean).map(String));
  const totals = new Map(ids.map((id) => [id, costTotal(costs.get(id) ?? [])]));
  const walletTotals = new Map(ids.map((id) => [id, (costs.get(id) ?? []).filter((c) => c.paidBy === "manager_wallet").reduce((s, c) => s + c.amount, 0)]));

  const waybills: WeekWaybill[] = rows.map((w) => {
    const id = String(w.id);
    const c = costs.get(id) ?? [];
    const total = totals.get(id) ?? 0;
    const mine = links.filter((l) => l.waybillIds.includes(id));
    // A payment for several waybills is shared by what each one says came from the wallet.
    const walletPaid = Math.round(mine.reduce((s, l) => s + walletShareFor(l, id, walletTotals), 0));
    const walletExpected = walletTotals.get(id) ?? 0;
    const lines = waybillLines(w);
    const shares = shareWaybillCost(lines, total, (pid) => main.has(pid));
    const delivery = c.find((x) => x.kind === "delivery");
    const agent = (aid: any) => aid ? { id: String(aid), name: agentNames.get(String(aid)) ?? "Agent" } : null;
    return {
      id, status: String(w.status), sentOn: String(w.dispatched_date).slice(0, 10), receivedOn: w.received_date ? String(w.received_date).slice(0, 10) : null,
      route: [w.from_location, w.to_location].filter(Boolean).join(" → "), toHub: String(w.to_location ?? ""), pieces: lines.reduce((s, l) => s + l.quantity, 0),
      fromAgent: agent(w.from_agent_id), toAgent: agent(w.to_agent_id),
      products: lines.map((l) => ({ productId: l.productId, productName: l.productName ?? "", quantity: l.quantity, main: main.has(l.productId), share: shares.get(l.productId) ?? 0 })),
      costs: c.map((x) => ({ ...x, paidByAgentName: x.paidByAgentId ? agentNames.get(x.paidByAgentId) ?? "Agent" : null })), total,
      walletExpected, walletPaid,
      wallet: mine.map((l) => ({ txnId: l.txnId, amount: Math.round(walletShareFor(l, id, walletTotals)), description: l.description, byName: l.byName })),
      flags: waybillFlags({ hasDelivery: Boolean(delivery), deliveryZero: Boolean(delivery && delivery.amount === 0), total, walletPaid, walletExpected, unpaidBy: c.filter((x) => x.amount > 0 && !x.paidBy).length, carryOver: isCarryOverWaybill(w) }),
      carryOver: isCarryOverWaybill(w)
    };
  });

  // Wallet waybill payments this week that name no waybill (logged the old way).
  const { data: loose, error: looseErr } = await supabase.from("manager_fund_transactions")
    .select("id, amount, occurred_at, description, paid_to, created_by_name, waybill_ids")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("category", "waybill").neq("status", "voided")
    .gte("occurred_at", `${weekStart}T00:00:00+01:00`).lte("occurred_at", `${end}T23:59:59+01:00`).limit(500);
  if (looseErr) throw new Error(`Could not load wallet payments: ${looseErr.message}`);
  const unlinkedWallet = ((loose ?? []) as any[]).filter((t) => !(t.waybill_ids ?? []).length)
    .map((t) => ({ txnId: String(t.id), amount: num(t.amount), occurredAt: String(t.occurred_at), description: [t.description, t.paid_to].filter(Boolean).join(" · "), byName: String(t.created_by_name ?? "") }));

  const byProduct = new Map<string, { productId: string; productName: string; amount: number; pieces: number }>();
  for (const w of waybills) for (const p of w.products) {
    if (!p.share) continue;
    const row = byProduct.get(p.productId) ?? { productId: p.productId, productName: p.productName, amount: 0, pieces: 0 };
    row.amount += p.share;
    row.pieces += p.quantity;
    byProduct.set(p.productId, row);
  }
  const byKind = Object.fromEntries(COST_KINDS.map((k) => [k, waybills.reduce((s, w) => s + (w.costs.find((c) => c.kind === k)?.amount ?? 0), 0)]));
  const byPayer = Object.fromEntries([...PAYERS, "unknown"].map((p) => [p, waybills.reduce((s, w) => s + w.costs.filter((c) => (c.paidBy ?? "unknown") === p).reduce((t, c) => t + c.amount, 0), 0)]));
  // Fees agents paid at their end: they take them off what they send us.
  const agentMap = new Map<string, { agentId: string; agentName: string; amount: number; waybills: string[] }>();
  for (const w of waybills) for (const c of w.costs) {
    if (c.paidBy !== "agent" || !c.paidByAgentId || c.amount <= 0) continue;
    const row = agentMap.get(c.paidByAgentId) ?? { agentId: c.paidByAgentId, agentName: c.paidByAgentName ?? "Agent", amount: 0, waybills: [] };
    row.amount += c.amount;
    if (!row.waybills.includes(w.id)) row.waybills.push(w.id);
    agentMap.set(c.paidByAgentId, row);
  }
  const week = await weekRow(orgId, branchId, weekStart);
  const blocking = waybills.filter((w) => w.flags.some((f) => BLOCKING.includes(f))).length + unlinkedWallet.length;
  return {
    weekStart, weekEnd: end, startsFrom: WAYBILL_COSTS_FROM, applies: end >= WAYBILL_COSTS_FROM, ended: lagosTodayKey() > end,
    waybills, onTheRoad, unlinkedWallet, byProduct: [...byProduct.values()].sort((a, b) => b.amount - a.amount), byKind, byPayer,
    agentPaid: [...agentMap.values()].sort((a, b) => b.amount - a.amount),
    total: waybills.reduce((s, w) => s + w.total, 0), walletPaid: waybills.reduce((s, w) => s + w.walletPaid, 0),
    missing: waybills.filter((w) => w.flags.includes("no_delivery_fee")).length, blocking,
    status: (week?.status ?? "open") as "open" | "checked" | "locked" | "returned",
    checkNote: week?.check_note ?? null, checkedByName: week?.checked_by_name ?? null, checkedAt: week?.checked_at ?? null,
    lockedByName: week?.locked_by_name ?? null, lockedAt: week?.locked_at ?? null, ownerNote: week?.owner_note ?? null,
    history: (week?.history ?? []) as Array<{ at: string; by: string; action: string }>
  };
}

/** Manager: "all this week's waybill costs are logged". Refused while something is missing. */
export async function checkWaybillWeek(orgId: string, branchId: string, weekStart: string, user: { id: string; name: string }, note: string | null) {
  const week = await waybillCostWeek(orgId, branchId, weekStart);
  if (!week.applies) throw new WaybillCostError(`Waybill costs are checked from the week of ${WAYBILL_COSTS_FROM}.`);
  if (week.status === "locked") throw new WaybillCostError("This week is already locked.", 409);
  if (!week.ended) throw new WaybillCostError("The week is not over yet: more waybills can still be sent. Check it from Sunday.");
  if (week.blocking > 0) throw new WaybillCostError(`${week.blocking} thing${week.blocking === 1 ? " still needs" : "s still need"} fixing first: a received waybill with no delivery fee or no payer, a cost marked paid from the Manager expense wallet that the wallet doesn't match, or a wallet payment that names no waybill.`);
  await recordWeek(orgId, branchId, weekStart, { status: "checked", check_note: note, checked_by: user.id, checked_by_name: user.name, checked_at: new Date().toISOString() }, user, "checked: all waybill costs logged");
}

/** Owner: lock (no more changes), return to the Manager with a note, or reopen a locked week. */
export async function decideWaybillWeek(orgId: string, branchId: string, weekStart: string, user: { id: string; name: string }, action: "lock" | "return" | "reopen", note: string | null) {
  const week = await weekRow(orgId, branchId, weekStart);
  if (action === "lock") {
    if (week?.status !== "checked") throw new WaybillCostError("The Manager has to check the week first.");
    await recordWeek(orgId, branchId, weekStart, { status: "locked", locked_by: user.id, locked_by_name: user.name, locked_at: new Date().toISOString(), owner_note: note }, user, "locked");
  } else if (action === "return") {
    if (!note || note.trim().length < 5) throw new WaybillCostError("Say what the Manager should look at again.");
    await recordWeek(orgId, branchId, weekStart, { status: "returned", owner_note: note.trim() }, user, `returned: ${note.trim()}`);
  } else {
    if (week?.status !== "locked") throw new WaybillCostError("Only a locked week can be reopened.");
    await recordWeek(orgId, branchId, weekStart, { status: "returned", owner_note: note, locked_at: null, locked_by: null, locked_by_name: null }, user, "reopened by the Owner");
  }
}

/** Waybills the wallet form can name (last 30 days, this branch), with their logged costs. */
export async function waybillsForWallet(orgId: string, branchId: string) {
  const since = addDaysToDateKey(lagosTodayKey(), -30);
  const from = since > WAYBILL_COSTS_FROM ? since : WAYBILL_COSTS_FROM;
  const { data, error } = await supabase.from("waybill_records")
    .select("id, items, product_id, product_name, quantity, status, dispatched_date, received_date, created_at, from_location, to_location")
    .eq("org_id", orgId).eq("branch_id", branchId).or(`dispatched_date.gte.${from},status.eq.In Transit,received_date.gte.${from}`).neq("status", "Cancelled").order("dispatched_date", { ascending: false }).limit(300);
  if (error) throw new Error(`Could not load waybills: ${error.message}`);
  const rows = ((data ?? []) as any[]).filter((w) => usesWaybillCosts(w));
  const costs = await costsFor(orgId, rows.map((w) => String(w.id)));
  return rows.map((w) => ({
    id: String(w.id), sentOn: String(w.dispatched_date).slice(0, 10), route: [w.from_location, w.to_location].filter(Boolean).join(" → "),
    products: waybillLines(w).map((l) => `${l.quantity} ${l.productName}`).join(", "), total: costTotal(costs.get(String(w.id)) ?? []),
    fromWallet: (costs.get(String(w.id)) ?? []).filter((c) => c.paidBy === "manager_wallet").reduce((s, c) => s + c.amount, 0),
    received: w.status === "Received", carryOver: isCarryOverWaybill(w)
  }));
}

/** One waybill's costs with what the Costs window needs: its agents and how the total splits. */
export async function waybillCostDetail(orgId: string, waybillId: string) {
  const w = await loadWaybill(orgId, waybillId);
  if (!w) throw new WaybillCostError("Waybill not found.", 404);
  const [costs, links, main] = await Promise.all([costsFor(orgId, [waybillId]), walletLinksFor(orgId, [waybillId]), mainProductIds(orgId)]);
  const names = await agentNamesFor(orgId, [w.from_agent_id, w.to_agent_id].filter(Boolean).map(String));
  const agent = (id: any) => id ? { id: String(id), name: names.get(String(id)) ?? "Agent" } : null;
  const rows = costs.get(waybillId) ?? [];
  const lines = waybillLines(w);
  // Each product's part of the total, split the same way the expenses are booked.
  const shares = shareWaybillCost(lines, rows.reduce((sum, c) => sum + Number(c.amount || 0), 0), (id) => main.has(id));
  return {
    waybill: {
      id: String(w.id), status: String(w.status), sentOn: w.dispatched_date ? String(w.dispatched_date).slice(0, 10) : null,
      receivedOn: w.received_date ? String(w.received_date).slice(0, 10) : null, route: [w.from_location, w.to_location].filter(Boolean).join(" → "),
      fromAgent: agent(w.from_agent_id), toAgent: agent(w.to_agent_id),
      products: lines.map((l) => ({ productId: l.productId, productName: l.productName ?? "", quantity: l.quantity, main: main.has(l.productId), share: shares.get(l.productId) ?? 0 })),
      usesCosts: usesWaybillCosts(w), carryOver: isCarryOverWaybill(w), locked: (await weekRow(orgId, w.branch_id ?? null, weekOf(w)))?.status === "locked"
    },
    costs: rows,
    wallet: links.map((l) => ({ txnId: l.txnId, amount: l.amount, description: l.description, byName: l.byName, sharedWith: l.waybillIds.length }))
  };
}

/** Before a stock waybill (from WAYBILL_COSTS_FROM) is marked received: its delivery fee and every payer must be logged. */
export async function receiveCostProblem(orgId: string, waybill: any): Promise<string | null> {
  if (!usesWaybillCosts(waybill)) return null;
  const costs = (await costsFor(orgId, [String(waybill.id)])).get(String(waybill.id)) ?? [];
  return costProblem(costs.map((c) => ({ kind: c.kind, amount: c.amount, note: c.note, paidBy: c.paidBy, paidByAgentId: c.paidByAgentId })), { requireDelivery: needsDeliveryFee(waybill), requirePayer: true });
}
