// Automatic Stock Fund for one branch (Bright, 6 Dec 2026: "Stock Fund should
// be auto; any waybill received from the Lagos warehouse is a stock fund
// [spend]; back fill for last months"). Rules: autoFundWeeks in
// stock-fund-model.ts. Read only: worked out from agent payments and waybills
// each time, nothing is saved.

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { fetchAllRowsOrThrow } from "./query-limits.js";
import { loadUnitCosts } from "./stock-buy-data.js";
import { waybillItems } from "./stock-intel-data.js";
import { loadPaymentsWithCost } from "./stock-fund-data.js";
import { autoFundWeeks, stockShareOfPayment } from "./stock-fund-model.js";

/** The fund is counted from here (back-filled: Sept–Nov 2026 plus this month). */
export const AUTO_FUND_START = "2026-09-01";

const num = (value: unknown) => Number(value ?? 0) || 0;
/** Lagos calendar day of a timestamp (UTC+1, no daylight saving). */
const lagosDay = (iso: string) => new Date(new Date(iso).getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * A waybill from the warehouse: no sending agent or hub, going to an agent hub,
 * and not from a place named "... Hub" (old rows typed a hub as the sender).
 */
export const isWarehouseWaybill = (w: { from_agent_id?: unknown; from_agent_location_id?: unknown; to_agent_location_id?: unknown; from_location?: unknown }) =>
  !w.from_agent_id && !w.from_agent_location_id && Boolean(w.to_agent_location_id) && !/\bhub$/i.test(String(w.from_location ?? "").trim());

export async function loadAutoFund(orgId: string, branchId: string) {
  const today = lagosTodayKey();
  const start = AUTO_FUND_START;
  const [payments, waybills] = await Promise.all([
    loadPaymentsWithCost(orgId, branchId, start, today),
    fetchAllRowsOrThrow<any>(() => supabase.from("waybill_records")
      .select("id, status, received_date, from_location, from_agent_id, from_agent_location_id, to_agent_location_id, to_location, items, product_id, product_name, quantity")
      .eq("org_id", orgId).eq("branch_id", branchId).eq("status", "Received")
      .is("from_agent_id", null)
      .gte("received_date", start).lte("received_date", today)
      .order("id", { ascending: true }) as any)
  ]);
  const fromWarehouse = waybills.filter(isWarehouseWaybill);
  const lines = fromWarehouse.flatMap((w) => waybillItems(w).map((item) => ({ waybill: w, ...item })));
  const costs = await loadUnitCosts([...new Set(lines.map((l) => l.productId).filter(Boolean))]);
  const missingCost = new Set(lines.filter((l) => (costs.get(l.productId) ?? 0) <= 0).map((l) => String(l.waybill.id)));

  const result = autoFundWeeks({
    start, today,
    ins: payments.map((p) => ({ day: lagosDay(p.receivedAt), stock: stockShareOfPayment(p) })),
    outs: lines.map((l) => ({
      day: String(l.waybill.received_date).slice(0, 10), waybillId: String(l.waybill.id),
      pieces: num(l.quantity), value: num(l.quantity) * (costs.get(l.productId) ?? 0)
    }))
  });
  return { start, today, ...result, waybillsMissingCost: missingCost.size };
}
