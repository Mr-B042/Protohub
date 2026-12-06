// Loads what Finance & Accounting's intelligence tabs cannot work out in the
// browser: the stock log (to rebuild stock on any day since the log is exact),
// the network's stock today (per hub too), supplier buys, and cash remitted by
// agents. Orders, expenses and profit come from the app's own data and profit
// helper, so every money figure matches the Dashboard. Read-only. Every query
// names the branch.

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { lagosDateKey } from "./sales-bonus-engine.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING } from "./query-limits.js";
import { isMissingTable } from "./stock-buy-data.js";
import { waybillItems } from "./stock-intel-data.js";
import { AUTO_FUND_START } from "./stock-fund-auto.js";
import { addEffect, emptyEffect, emptyHubEffect, hubEffects, moveEffect, type HubEffect, type MoveEffect } from "./finance-intel-model.js";

/** The stock log is proven exact from here (see finance-intel-model.ts). Same day the automatic Stock Fund starts. */
export const STOCK_LOG_START = AUTO_FUND_START;

const num = (value: unknown) => Number(value ?? 0) || 0;
const lagosStartIso = (day: string) => `${day}T00:00:00+01:00`;

export type FinanceIntelStock = {
  start: string;
  today: string;
  /** Pieces in the network right now, per product. */
  now: Array<{ productId: string; name: string; warehouse: number; hubs: number; inTransit: number }>;
  /** Pieces at each agent hub right now, and on the way to it. */
  hubs: Array<{ locationId: string; agentId: string; state: string; productId: string; quantity: number; inTransit: number }>;
  /** Stock-log effects per Lagos day and product, from STOCK_LOG_START. */
  moves: Array<{ date: string; productId: string } & MoveEffect>;
  /** Stock-log effects per Lagos day, agent and product. */
  agentMoves: Array<{ date: string; agentId: string; productId: string } & HubEffect>;
  /** Supplier buys paid for and not yet arrived (Stock Buying). Once received they show up as Stock Added. */
  openBuys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string }>;
  /** Every supplier buy recorded in Stock Buying since STOCK_LOG_START. */
  buys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string; status: string; receivedOn: string | null; supplier: string }>;
  /** Cash agents handed over, per Lagos day and agent, from STOCK_LOG_START. */
  remitted: Array<{ date: string; agentId: string | null; amount: number }>;
  /** The same cash per Lagos day and product. */
  remittedByProduct: Array<{ date: string; productId: string | null; amount: number }>;
  /** The latest 150 remittances, one row each. */
  recentRemits: Array<{ at: string; agentId: string | null; orderId: string; amount: number; by: string; expected: number }>;
};

export async function loadFinanceIntelStock(orgId: string, branchId: string): Promise<FinanceIntelStock> {
  const start = STOCK_LOG_START;
  const today = lagosTodayKey();
  const [productsRes, locationsRes, transitRes, buysRes, moves, remits] = await Promise.all([
    supabase.from("products").select("id, name, warehouse_stock").eq("org_id", orgId).eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    // Every hub, active or not: stock sitting at a closed hub is still stock.
    supabase.from("agent_locations").select("id, agent_id, state, stock:agent_location_stock(product_id, quantity)").eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    supabase.from("waybill_records").select("items, product_id, product_name, quantity, to_agent_location_id").eq("org_id", orgId).eq("branch_id", branchId).eq("status", "In Transit").limit(REPORT_ROW_CEILING),
    supabase.from("stock_buys").select("product_id, pieces, extra_pieces, cost_per_piece, total_cost, bought_on, status, received_on, supplier").eq("org_id", orgId).eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    fetchAllRowsOrThrow<any>(() => supabase.from("stock_movements")
      .select("id, product_id, type, qty, source_scope, destination_scope, from_agent_location_id, to_agent_location_id, created_at")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("created_at", lagosStartIso(start))
      .order("created_at", { ascending: true }).order("id", { ascending: true }) as any),
    fetchAllRowsOrThrow<any>(() => supabase.from("remittance_transactions")
      .select("id, order_id, agent_id_snapshot, product_id_snapshot, delta_amount, received_at, logged_by_name, expected_remittance_snapshot")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("received_at", lagosStartIso(start))
      .order("received_at", { ascending: true }).order("id", { ascending: true }) as any)
  ]);
  if (productsRes.error) throw new Error(`Could not load products: ${productsRes.error.message}`);
  if (locationsRes.error) throw new Error(`Could not load agent hubs: ${locationsRes.error.message}`);
  if (transitRes.error) throw new Error(`Could not load waybills on the way: ${transitRes.error.message}`);
  if (buysRes.error && !isMissingTable(buysRes.error)) throw new Error(`Could not load stock buys: ${buysRes.error.message}`);

  const now = new Map<string, FinanceIntelStock["now"][number]>();
  const slot = (productId: string, name = "") => {
    const row = now.get(productId) ?? { productId, name, warehouse: 0, hubs: 0, inTransit: 0 };
    if (!row.name && name) row.name = name;
    now.set(productId, row);
    return row;
  };
  const hubOf = new Map<string, { agentId: string; state: string }>();
  const hubRows = new Map<string, FinanceIntelStock["hubs"][number]>();
  const hubSlot = (locationId: string, productId: string) => {
    const hub = hubOf.get(locationId);
    if (!hub) return null;
    const key = `${locationId}|${productId}`;
    const row = hubRows.get(key) ?? { locationId, agentId: hub.agentId, state: hub.state, productId, quantity: 0, inTransit: 0 };
    hubRows.set(key, row);
    return row;
  };
  for (const p of productsRes.data ?? []) slot(String((p as any).id), String((p as any).name ?? "")).warehouse += num((p as any).warehouse_stock);
  for (const loc of (locationsRes.data ?? []) as any[]) {
    hubOf.set(String(loc.id), { agentId: String(loc.agent_id ?? ""), state: String(loc.state ?? "").trim() });
    for (const s of (loc.stock ?? []) as any[]) {
      slot(String(s.product_id)).hubs += num(s.quantity);
      const row = hubSlot(String(loc.id), String(s.product_id));
      if (row) row.quantity += num(s.quantity);
    }
  }
  for (const w of (transitRes.data ?? []) as any[]) {
    for (const item of waybillItems(w)) {
      slot(item.productId, item.productName).inTransit += item.quantity;
      const row = w.to_agent_location_id ? hubSlot(String(w.to_agent_location_id), item.productId) : null;
      if (row) row.inTransit += item.quantity;
    }
  }

  const byDay = new Map<string, { date: string; productId: string } & MoveEffect>();
  const byAgent = new Map<string, { date: string; agentId: string; productId: string } & HubEffect>();
  for (const m of moves) {
    const date = lagosDateKey(String(m.created_at));
    const productId = String(m.product_id ?? "");
    if (!productId) continue;
    const row = { type: String(m.type ?? ""), qty: num(m.qty), sourceScope: m.source_scope ?? null, destinationScope: m.destination_scope ?? null, fromAgentLocationId: m.from_agent_location_id ?? null, toAgentLocationId: m.to_agent_location_id ?? null };
    const key = `${date}|${productId}`;
    const day = byDay.get(key) ?? { date, productId, ...emptyEffect() };
    addEffect(day, moveEffect(row));
    byDay.set(key, day);
    for (const [locationId, e] of hubEffects(row)) {
      const agentId = hubOf.get(locationId)?.agentId;
      if (!agentId) continue;
      const akey = `${date}|${agentId}|${productId}`;
      const a = byAgent.get(akey) ?? { date, agentId, productId, ...emptyHubEffect() };
      a.received += e.received; a.delivered += e.delivered; a.returned += e.returned; a.sentOut += e.sentOut; a.adjust += e.adjust;
      byAgent.set(akey, a);
    }
  }

  const remitByDay = new Map<string, { date: string; agentId: string | null; amount: number }>();
  const remitByProduct = new Map<string, { date: string; productId: string | null; amount: number }>();
  for (const r of remits) {
    const date = lagosDateKey(String(r.received_at));
    const agentId = r.agent_id_snapshot ? String(r.agent_id_snapshot) : null;
    const productId = r.product_id_snapshot ? String(r.product_id_snapshot) : null;
    const a = remitByDay.get(`${date}|${agentId ?? ""}`) ?? { date, agentId, amount: 0 };
    a.amount += num(r.delta_amount);
    remitByDay.set(`${date}|${agentId ?? ""}`, a);
    const p = remitByProduct.get(`${date}|${productId ?? ""}`) ?? { date, productId, amount: 0 };
    p.amount += num(r.delta_amount);
    remitByProduct.set(`${date}|${productId ?? ""}`, p);
  }
  const round = <T extends { amount: number }>(rows: T[]) => rows.map((r) => ({ ...r, amount: Math.round(r.amount * 100) / 100 }));

  const buys = ((buysRes.error ? [] : buysRes.data) ?? []).map((b: any) => {
    const pieces = num(b.pieces) || num(b.extra_pieces);
    return {
      productId: String(b.product_id), pieces, cost: num(b.total_cost) || pieces * num(b.cost_per_piece), boughtOn: String(b.bought_on ?? ""),
      status: String(b.status ?? "on_the_way"), receivedOn: b.received_on ? String(b.received_on) : null, supplier: String(b.supplier ?? "")
    };
  });

  return {
    start, today,
    now: [...now.values()],
    hubs: [...hubRows.values()].filter((h) => h.quantity !== 0 || h.inTransit !== 0),
    moves: [...byDay.values()],
    agentMoves: [...byAgent.values()],
    openBuys: buys.filter((b) => b.status === "on_the_way").map(({ productId, pieces, cost, boughtOn }) => ({ productId, pieces, cost, boughtOn })),
    buys: buys.filter((b) => b.boughtOn >= start || b.status === "on_the_way"),
    remitted: round([...remitByDay.values()]),
    remittedByProduct: round([...remitByProduct.values()]),
    recentRemits: remits.slice(-150).reverse().map((r) => ({
      at: String(r.received_at), agentId: r.agent_id_snapshot ? String(r.agent_id_snapshot) : null, orderId: String(r.order_id ?? ""),
      amount: num(r.delta_amount), by: String(r.logged_by_name ?? ""), expected: num(r.expected_remittance_snapshot)
    }))
  };
}

// ── Decision tracking (Financial Decision Center) ──────────────────────────

export const DECISION_STATUSES = ["new", "under_review", "approved", "in_progress", "completed", "dismissed"] as const;
export const DECISION_PRIORITIES = ["critical", "high", "medium", "low"] as const;

const decisionDto = (r: any) => ({
  key: String(r.decision_key), title: String(r.title ?? ""), subject: String(r.subject ?? ""), priority: String(r.priority ?? "medium"),
  status: String(r.status ?? "new"), reason: String(r.reason ?? ""), expectedOutcome: String(r.expected_outcome ?? ""),
  actualOutcome: String(r.actual_outcome ?? ""), evidence: String(r.evidence ?? ""), decidedByName: String(r.decided_by_name ?? ""), decidedAt: String(r.decided_at ?? "")
});
export type FinanceDecision = ReturnType<typeof decisionDto>;

export async function listDecisions(orgId: string, branchId: string): Promise<FinanceDecision[]> {
  const res = await supabase.from("finance_decisions").select("*").eq("org_id", orgId).eq("branch_id", branchId).order("decided_at", { ascending: false }).limit(500);
  if (res.error) {
    if (isMissingTable(res.error)) return [];
    throw new Error(`Could not load decisions: ${res.error.message}`);
  }
  return (res.data ?? []).map(decisionDto);
}

export async function saveDecision(args: {
  orgId: string; branchId: string; userId: string; userName: string;
  body: { key: string; title: string; subject: string; priority: string; status: string; reason: string; expectedOutcome: string; actualOutcome: string; evidence: string };
}): Promise<FinanceDecision> {
  const { orgId, branchId, body } = args;
  const res = await supabase.from("finance_decisions").upsert({
    org_id: orgId, branch_id: branchId, decision_key: body.key, title: body.title, subject: body.subject, priority: body.priority,
    status: body.status, reason: body.reason, expected_outcome: body.expectedOutcome, actual_outcome: body.actualOutcome, evidence: body.evidence,
    decided_by: args.userId, decided_by_name: args.userName, decided_at: new Date().toISOString()
  }, { onConflict: "branch_id,decision_key" }).select("*").single();
  if (res.error) {
    if (isMissingTable(res.error)) throw new Error("Decision tracking is still being set up on the database. Try again in a few minutes.");
    throw new Error(`Could not save the decision: ${res.error.message}`);
  }
  return decisionDto(res.data);
}
