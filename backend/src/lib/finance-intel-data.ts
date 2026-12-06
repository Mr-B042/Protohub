// Loads what Finance & Accounting › Daily Financial Intelligence cannot work out
// in the browser: the stock log (to rebuild stock on any day since the log is
// exact), the network's stock today, supplier buys still on the way, and cash
// remitted by agents per day. Orders, expenses and profit come from the app's
// own data and profit helper, so every money figure matches the Dashboard.
// Read-only. Every query names the branch.

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { lagosDateKey } from "./sales-bonus-engine.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING } from "./query-limits.js";
import { isMissingTable } from "./stock-buy-data.js";
import { waybillItems } from "./stock-intel-data.js";
import { AUTO_FUND_START } from "./stock-fund-auto.js";
import { addEffect, emptyEffect, moveEffect, type MoveEffect } from "./finance-intel-model.js";

/** The stock log is proven exact from here (see finance-intel-model.ts). Same day the automatic Stock Fund starts. */
export const STOCK_LOG_START = AUTO_FUND_START;

const num = (value: unknown) => Number(value ?? 0) || 0;
const lagosStartIso = (day: string) => `${day}T00:00:00+01:00`;

export type FinanceIntelStock = {
  start: string;
  today: string;
  /** Pieces in the network right now, per product. */
  now: Array<{ productId: string; name: string; warehouse: number; hubs: number; inTransit: number }>;
  /** Stock-log effects per Lagos day and product, from STOCK_LOG_START. */
  moves: Array<{ date: string; productId: string } & MoveEffect>;
  /** Supplier buys paid for and not yet arrived (Stock Buying). Once received they show up as Stock Added. */
  openBuys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string }>;
  /** Cash agents handed over, per Lagos day and agent, from STOCK_LOG_START. */
  remitted: Array<{ date: string; agentId: string | null; amount: number }>;
};

export async function loadFinanceIntelStock(orgId: string, branchId: string): Promise<FinanceIntelStock> {
  const start = STOCK_LOG_START;
  const today = lagosTodayKey();
  const [productsRes, locationsRes, transitRes, buysRes, moves, remits] = await Promise.all([
    supabase.from("products").select("id, name, warehouse_stock").eq("org_id", orgId).eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    // Every hub, active or not: stock sitting at a closed hub is still stock.
    supabase.from("agent_locations").select("id, stock:agent_location_stock(product_id, quantity)").eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    supabase.from("waybill_records").select("items, product_id, product_name, quantity").eq("org_id", orgId).eq("branch_id", branchId).eq("status", "In Transit").limit(REPORT_ROW_CEILING),
    supabase.from("stock_buys").select("product_id, extra_pieces, pieces, cost_per_piece, total_cost, bought_on").eq("org_id", orgId).eq("branch_id", branchId).eq("status", "on_the_way").limit(REPORT_ROW_CEILING),
    fetchAllRowsOrThrow<any>(() => supabase.from("stock_movements")
      .select("id, product_id, type, qty, source_scope, destination_scope, from_agent_location_id, created_at")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("created_at", lagosStartIso(start))
      .order("created_at", { ascending: true }).order("id", { ascending: true }) as any),
    fetchAllRowsOrThrow<any>(() => supabase.from("remittance_transactions")
      .select("id, agent_id_snapshot, delta_amount, received_at")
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
  for (const p of productsRes.data ?? []) slot(String((p as any).id), String((p as any).name ?? "")).warehouse += num((p as any).warehouse_stock);
  for (const loc of locationsRes.data ?? []) {
    for (const s of ((loc as any).stock ?? []) as any[]) slot(String(s.product_id)).hubs += num(s.quantity);
  }
  for (const w of transitRes.data ?? []) {
    for (const item of waybillItems(w)) slot(item.productId, item.productName).inTransit += item.quantity;
  }

  const byDay = new Map<string, { date: string; productId: string } & MoveEffect>();
  for (const m of moves) {
    const date = lagosDateKey(String(m.created_at));
    const productId = String(m.product_id ?? "");
    if (!productId) continue;
    const key = `${date}|${productId}`;
    const row = byDay.get(key) ?? { date, productId, ...emptyEffect() };
    addEffect(row, moveEffect({
      type: String(m.type ?? ""), qty: num(m.qty), sourceScope: m.source_scope ?? null,
      destinationScope: m.destination_scope ?? null, fromAgentLocationId: m.from_agent_location_id ?? null
    }));
    byDay.set(key, row);
  }

  const remitByDay = new Map<string, { date: string; agentId: string | null; amount: number }>();
  for (const r of remits) {
    const date = lagosDateKey(String(r.received_at));
    const agentId = r.agent_id_snapshot ? String(r.agent_id_snapshot) : null;
    const key = `${date}|${agentId ?? ""}`;
    const row = remitByDay.get(key) ?? { date, agentId, amount: 0 };
    row.amount += num(r.delta_amount);
    remitByDay.set(key, row);
  }

  return {
    start, today,
    now: [...now.values()],
    moves: [...byDay.values()],
    openBuys: ((buysRes.error ? [] : buysRes.data) ?? []).map((b: any) => {
      const pieces = num(b.pieces) || num(b.extra_pieces);
      return { productId: String(b.product_id), pieces, cost: num(b.total_cost) || pieces * num(b.cost_per_piece), boughtOn: String(b.bought_on ?? "") };
    }),
    remitted: [...remitByDay.values()].map((r) => ({ ...r, amount: Math.round(r.amount * 100) / 100 }))
  };
}
