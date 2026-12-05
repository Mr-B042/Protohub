// Loads one branch for Stock Buying › Buy Plan and runs stock-buy-model.ts.
// Every query names the branch itself, so the figures never depend on the
// request filter having been applied.

import { supabase } from "./supabase.js";
import { orderInventoryLinesFromRow } from "./order-inventory.js";
import { lagosTodayKey } from "./salary-spread.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING } from "./query-limits.js";
import { loadHubStock } from "./state-restock.js";
import { buildBuyPlan, DEFAULT_BUY_SETTINGS, fullMonthsBefore, lastDayOf, type BuyPlanInput, type BuySettings } from "./stock-buy-model.js";

const num = (value: unknown) => Math.max(0, Number(value ?? 0) || 0);

/** Table not created yet (migration not applied): the page still opens. */
export const isMissingTable = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? ""));

export async function loadBuySettings(branchId: string): Promise<BuySettings & { saved: boolean; ready: boolean }> {
  const { data, error } = await supabase.from("stock_buy_settings")
    .select("months_to_average, months_to_cover, overstock_months").eq("branch_id", branchId).maybeSingle();
  if (error && isMissingTable(error)) return { ...DEFAULT_BUY_SETTINGS, saved: false, ready: false };
  if (error) throw new Error(`Could not load the buy settings: ${error.message}`);
  if (!data) return { ...DEFAULT_BUY_SETTINGS, saved: false, ready: true };
  return {
    monthsToAverage: Number(data.months_to_average) || DEFAULT_BUY_SETTINGS.monthsToAverage,
    monthsToCover: Number(data.months_to_cover) || DEFAULT_BUY_SETTINGS.monthsToCover,
    overstockMonths: Number(data.overstock_months) || DEFAULT_BUY_SETTINGS.overstockMonths,
    saved: true, ready: true
  };
}

/** Primary pricing wins, else the first row: the rule Inventory Value and batch costing use. */
export async function loadUnitCosts(productIds: string[]): Promise<Map<string, number>> {
  const costs = new Map<string, number>();
  if (productIds.length === 0) return costs;
  const { data, error } = await supabase.from("product_pricings")
    .select("product_id, unit_cost, is_primary, created_at").in("product_id", productIds)
    .order("created_at", { ascending: true }).limit(REPORT_ROW_CEILING);
  if (error) throw new Error(`Could not load product costs: ${error.message}`);
  const primary = new Set<string>();
  for (const row of (data ?? []) as any[]) {
    const id = String(row.product_id);
    if (primary.has(id)) continue;
    if (row.is_primary) { costs.set(id, Number(row.unit_cost ?? 0)); primary.add(id); }
    else if (!costs.has(id)) costs.set(id, Number(row.unit_cost ?? 0));
  }
  return costs;
}

export async function loadBuyPlan(args: { orgId: string; branchId: string }) {
  const { orgId, branchId } = args;
  const today = lagosTodayKey();
  const settings = await loadBuySettings(branchId);
  const months = fullMonthsBefore(today, settings.monthsToAverage);
  const from = `${months[0]}-01`;
  const to = lastDayOf(months[months.length - 1]);

  const [productsRes, hubStock, delivered, buysRes] = await Promise.all([
    supabase.from("products").select("id, name, image_url, warehouse_stock, active")
      .eq("org_id", orgId).eq("branch_id", branchId).limit(REPORT_ROW_CEILING),
    loadHubStock(orgId, branchId),
    fetchAllRowsOrThrow<any>(() => supabase.from("orders")
      .select("id, product_id, product_name, quantity, delivered_date, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
      .eq("org_id", orgId).eq("branch_id", branchId).neq("launch_stage", "silent")
      .eq("status", "Delivered").gte("delivered_date", from).lte("delivered_date", to)
      .order("id", { ascending: true }) as any),
    supabase.from("stock_buys").select("product_id, pieces").eq("branch_id", branchId).eq("status", "on_the_way").limit(REPORT_ROW_CEILING)
  ]);
  if (productsRes.error) throw new Error(`Could not load products: ${productsRes.error.message}`);
  if (buysRes.error && !isMissingTable(buysRes.error)) throw new Error(`Could not load stock buys: ${buysRes.error.message}`);

  const products = ((productsRes.data ?? []) as any[]);
  const costs = await loadUnitCosts(products.map((p) => String(p.id)));

  const monthIndex = new Map(months.map((m, i) => [m, i]));
  const used = new Map<string, number[]>();
  for (const row of delivered) {
    const index = monthIndex.get(String(row.delivered_date ?? "").slice(0, 7));
    if (index === undefined) continue;
    for (const line of orderInventoryLinesFromRow(row)) {
      const list = used.get(line.productId) ?? months.map(() => 0);
      list[index] += num(line.quantity);
      used.set(line.productId, list);
    }
  }
  const inHubs = new Map<string, number>();
  const onTheWay = new Map<string, number>();
  for (const row of hubStock) {
    inHubs.set(row.productId, (inHubs.get(row.productId) ?? 0) + row.left);
    onTheWay.set(row.productId, (onTheWay.get(row.productId) ?? 0) + row.onTheWay);
  }
  const fromSupplier = new Map<string, number>();
  for (const row of (buysRes.data ?? []) as any[]) fromSupplier.set(String(row.product_id), (fromSupplier.get(String(row.product_id)) ?? 0) + num(row.pieces));

  // Inactive products stay in only while they still hold stock or are being bought.
  const inputs: BuyPlanInput[] = products
    .filter((p) => p.active !== false || num(p.warehouse_stock) > 0 || (inHubs.get(String(p.id)) ?? 0) > 0)
    .map((p) => {
      const id = String(p.id);
      return {
        productId: id, name: String(p.name ?? "Product"), imageUrl: p.image_url ? String(p.image_url) : null,
        unitCost: costs.get(id) ?? 0,
        warehouse: num(p.warehouse_stock), inHubs: inHubs.get(id) ?? 0,
        onTheWay: (onTheWay.get(id) ?? 0) + (fromSupplier.get(id) ?? 0),
        monthlyPieces: used.get(id) ?? months.map(() => 0)
      };
    });
  const plan = buildBuyPlan(inputs, settings);
  return {
    today, months, settings,
    ready: settings.ready && !isMissingTable(buysRes.error),
    missingCost: plan.rows.filter((r) => r.unitCost <= 0).map((r) => r.name),
    ...plan,
    rows: plan.rows.map((row) => ({ ...row, onTheWayFromSupplier: fromSupplier.get(row.productId) ?? 0 }))
  };
}
