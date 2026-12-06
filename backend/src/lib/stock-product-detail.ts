// Stock Buying › Stock Health › one product, in detail (Bright, 6 Dec 2026:
// "use product filter then it will give us a very detailed breakdown").
// Stock is counted the Stock Health way: pieces agents hold + waybills on the
// way to them; the warehouse is shown but never counted. Every query names the
// branch itself.

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING, selectByIdBatches } from "./query-limits.js";
import { orderInventoryLinesFromRow } from "./order-inventory.js";
import { resolveOrderCogs } from "./order-cogs.js";
import { loadHubStock } from "./state-restock.js";
import { loadBuyPlan, loadUnitCosts } from "./stock-buy-data.js";
import { lastDayOf } from "./stock-buy-model.js";
import { addDays, sundayOf } from "./stock-fund-model.js";
import { stockShareOfPayment } from "./stock-fund-model.js";
import { extraStockValue, healthStatus } from "./stock-health-model.js";
import { loadStockIntel } from "./stock-intel-data.js";

// Restock advice reuses Stock Intelligence (same rule as Product Trend ›
// Stock Intelligence, so the two pages never disagree): per hub, 7 days of
// sales + safety stock − usable − in transit, against the hub's own lead time.
export const WINDOW_CHOICES = [7, 14, 21, 28] as const;
const WEEKS_SHOWN = 8;
export type DetailPeriod = "this_week" | "last_week" | "this_month" | "last_month";
export const DETAIL_PERIODS: DetailPeriod[] = ["this_week", "last_week", "this_month", "last_month"];

const num = (value: unknown) => Number(value ?? 0) || 0;
const round = (n: number) => Math.round(n * 100) / 100;
const lagosStart = (dayKey: string) => `${dayKey}T00:00:00+01:00`;
const pcs = (n: number) => Math.round(n).toLocaleString("en-NG");
const windowLabel = (days: number) => (days === 7 ? "week" : `${days / 7} weeks`);

type Kind = "main" | "addOn" | "gift";
const kindOf = (source: string): Kind => (source === "free_gift" ? "gift" : source === "cross_sell" || source === "additional" ? "addOn" : "main");

export async function loadStockProductDetail(args: { orgId: string; branchId: string; productId: string; month?: string | null; period?: string | null; windowDays?: number | null }) {
  const { orgId, branchId, productId } = args;
  const today = lagosTodayKey();
  const thisMonth = today.slice(0, 7);
  const month = args.month && /^\d{4}-\d{2}$/.test(args.month) && args.month <= thisMonth ? args.month : thisMonth;
  // Week by week, like Stock Intelligence (Bright, 6 Dec 2026). The money panel
  // reads one period: this week / last week / this month / last month (or the
  // month picked on Stock Health when no period is given).
  const windowDays = (WINDOW_CHOICES as readonly number[]).includes(Number(args.windowDays)) ? Number(args.windowDays) : 7;
  const period: DetailPeriod | null = DETAIL_PERIODS.includes(args.period as DetailPeriod) ? (args.period as DetailPeriod) : null;
  const thisWeek = sundayOf(today);
  const prevMonth = (() => { const d = new Date(`${thisMonth}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
  const [monthFrom, monthTo] = period === "this_week" ? [thisWeek, today]
    : period === "last_week" ? [addDays(thisWeek, -7), addDays(thisWeek, -1)]
    : period === "last_month" ? [`${prevMonth}-01`, lastDayOf(prevMonth)]
    : period === "this_month" ? [`${thisMonth}-01`, today]
    : [`${month}-01`, month === thisMonth ? today : lastDayOf(month)];

  const plan = await loadBuyPlan({ orgId, branchId });
  const row = plan.rows.find((r) => r.productId === productId);
  const { data: product, error: productError } = await supabase.from("products")
    .select("id, name, image_url, active, catalog_type, warehouse_stock, packages:product_packages!product_packages_product_id_fkey(active)")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("id", productId).maybeSingle();
  if (productError) throw new Error(`Could not load the product: ${productError.message}`);
  if (!product) return null;
  const { monthsToAverage, monthsToCover, overstockMonths } = plan.settings;
  const months = [...plan.months, thisMonth];
  const unitCost = row?.unitCost ?? (await loadUnitCosts([productId])).get(productId) ?? 0;

  // ── Stock per agent hub ────────────────────────────────────────────────
  const hubRows = (await loadHubStock(orgId, branchId)).filter((h) => h.productId === productId);
  // Far enough back for the averaging months AND the weeks shown.
  const firstWeek = addDays(thisWeek, -7 * (WEEKS_SHOWN - 1));
  const deliveredFrom = [`${plan.months[0]}-01`, firstWeek].sort()[0];
  const [delivered, locationsRes] = await Promise.all([
    fetchAllRowsOrThrow<any>(() => supabase.from("orders")
      .select("id, product_id, product_name, quantity, delivered_date, agent_location_id, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
      .eq("org_id", orgId).eq("branch_id", branchId).neq("launch_stage", "silent")
      .eq("status", "Delivered").gte("delivered_date", deliveredFrom).lte("delivered_date", today)
      .order("id", { ascending: true }) as any),
    supabase.from("agent_locations").select("id, name, state, agent_id, agent:agents(name)")
      .eq("branch_id", branchId).limit(REPORT_ROW_CEILING)
  ]);
  if (locationsRes.error) throw new Error(`Could not load agent hubs: ${locationsRes.error.message}`);
  const locationName = new Map<string, { agent: string; hub: string; state: string }>();
  for (const loc of (locationsRes.data ?? []) as any[]) {
    locationName.set(String(loc.id), { agent: String(loc.agent?.name ?? "Agent"), hub: String(loc.name ?? ""), state: String(loc.state ?? "") });
  }

  const monthly = new Map(months.map((m) => [m, { main: 0, addOn: 0, gift: 0, orders: 0 }]));
  const weekKeys = Array.from({ length: WEEKS_SHOWN }, (_, i) => addDays(thisWeek, -7 * (WEEKS_SHOWN - 1 - i)));
  const weekly = new Map(weekKeys.map((w) => [w, { main: 0, addOn: 0, gift: 0, orders: 0 }]));
  const soldAtHub = new Map<string, number>();
  for (const order of delivered) {
    const day = String(order.delivered_date ?? "").slice(0, 10);
    const m = day.slice(0, 7);
    const bucket = monthly.get(m);
    const wk = day ? weekly.get(sundayOf(day)) : undefined;
    if (!bucket && !wk) continue;
    const lines = orderInventoryLinesFromRow(order).filter((l) => l.productId === productId);
    if (lines.length === 0) continue;
    const isMain = String(order.product_id ?? "") === productId;
    if (isMain) { if (bucket) bucket.orders += 1; if (wk) wk.orders += 1; }
    let pieces = 0;
    for (const line of lines) {
      if (bucket) bucket[kindOf(line.sourceType)] += num(line.quantity);
      if (wk) wk[kindOf(line.sourceType)] += num(line.quantity);
      pieces += num(line.quantity);
    }
    if (!bucket) continue;
    // Only the averaging months feed each hub's sells-per-month.
    if (m !== thisMonth && order.agent_location_id) soldAtHub.set(String(order.agent_location_id), (soldAtHub.get(String(order.agent_location_id)) ?? 0) + pieces);
  }

  const locationIds = new Set([...hubRows.map((h) => h.locationId), ...soldAtHub.keys()]);
  const hubs = [...locationIds].map((locationId) => {
    const stock = hubRows.find((h) => h.locationId === locationId);
    const left = Math.round(stock?.left ?? 0), onTheWay = Math.round(stock?.onTheWay ?? 0);
    const soldPerMonth = Math.round(((soldAtHub.get(locationId) ?? 0) / Math.max(1, monthsToAverage)) * 10) / 10;
    const held = left + onTheWay;
    const health = healthStatus({ held, soldPerMonth, monthsToCover, overstockMonths });
    const extra = extraStockValue({ held, soldPerMonth, overstockMonths, unitCost });
    const name = locationName.get(locationId);
    return {
      locationId, agentName: name?.agent ?? "Agent", hubName: name?.hub ?? "", state: name?.state || stock?.state || "",
      left, onTheWay, soldPerMonth, monthsHeld: health.monthsHeld, status: health.status,
      value: round(held * unitCost), extraPieces: extra.pieces, extraValue: extra.value
    };
  }).filter((h) => h.left + h.onTheWay > 0 || h.soldPerMonth > 0)
    .sort((a, b) => b.value - a.value || b.soldPerMonth - a.soldPerMonth);

  // ── Restock advice per hub (Bright, 6 Dec 2026: "tell us how much to restock
  // each state, or that they have enough") ─────────────────────────────
  const intel = await loadStockIntel({ orgId, branchId, windowDays, productId });
  const intelRows = new Map(intel.result.rows.filter((r) => r.productId === productId).map((r) => [r.locationId, r]));
  for (const r of intelRows.values()) {
    if (hubs.some((h) => h.locationId === r.locationId)) continue;
    if (r.usable + r.inTransit <= 0 && r.delivered <= 0) continue;
    hubs.push({ locationId: r.locationId, agentName: r.agentName, hubName: r.hubName, state: r.state, left: Math.round(r.onShelf - r.defective - r.missing), onTheWay: Math.round(r.inTransit),
      soldPerMonth: 0, monthsHeld: null, status: "not_selling", value: round((r.onShelf - r.defective - r.missing + r.inTransit) * unitCost), extraPieces: 0, extraValue: 0 });
  }
  const advised = hubs.map((h) => {
    const r = intelRows.get(h.locationId);
    const weekly = r ? Math.round(r.speed * 7 * 10) / 10 : 0;
    const daysLeft = r?.daysLeft ?? null;
    const usable = r ? Math.round(r.usable) : h.left;
    const reasons: string[] = [];
    let verdict: "send" | "enough" | "too_much" | "not_selling";
    let send = 0;
    if (r && r.restock > 0) {
      verdict = "send"; send = Math.ceil(r.restock);
      reasons.push(`${r.delivered} pcs delivered in the last ${windowLabel(windowDays)} (about ${weekly} a week).`);
      reasons.push(`${usable} usable${r.reserved > 0 ? ` after ${Math.round(r.reserved)} kept for open orders` : ""}${r.inTransit > 0 ? ` + ${Math.round(r.inTransit)} on the way` : ""}: ${daysLeft === null ? "no stock" : `lasts about ${Math.round(daysLeft * 10) / 10} days`}.`);
      reasons.push(`A restock takes about ${r.leadDays} days to arrive; ${send} pcs covers 7 days + ${r.safetyDays} safety days.`);
      if (r.atRiskOrders > 0) reasons.push(`About ${Math.ceil(r.atRiskOrders)} orders could be lost before stock arrives.`);
      if (r.primarySource) reasons.push(`Send from: ${r.primarySource}.`);
    } else if ((h.left + h.onTheWay) > 0 && (!r || r.delivered <= 0) && h.soldPerMonth <= 0) {
      verdict = "not_selling";
      reasons.push(`Holds ${pcs(h.left + h.onTheWay)} pcs but delivered none in the last ${monthsToAverage} months. Move this stock to a hub that sells it.`);
    } else if (h.status === "overstocked") {
      verdict = "too_much";
      reasons.push(`${h.monthsHeld} months of stock (${pcs(h.left + h.onTheWay)} pcs for ${pcs(h.soldPerMonth)} a month); over the ${overstockMonths}-month line.`);
      if (h.extraPieces > 0) reasons.push(`${pcs(h.extraPieces)} pcs above that line could move to a hub that is short.`);
    } else {
      verdict = "enough";
      reasons.push(daysLeft === null ? "Nothing to send: no recent sales." : `Stock lasts about ${Math.round(daysLeft)} days at ${weekly} a week, more than the ${r?.leadDays ?? 4}-day delivery time + safety days.`);
    }
    return { ...h, advice: { verdict, send, weekly, daysLeft: daysLeft === null ? null : Math.round(daysLeft * 10) / 10, deliveredInWindow: r?.delivered ?? 0, urgency: r?.status ?? null, reasons } };
  });
  const ORDER = { send: 0, not_selling: 1, too_much: 2, enough: 3 } as const;
  advised.sort((a, b) => ORDER[a.advice.verdict] - ORDER[b.advice.verdict] || b.advice.send - a.advice.send || b.value - a.value);
  const restock = {
    windowDays,
    sendTotal: advised.reduce((s, h) => s + h.advice.send, 0),
    sendHubs: advised.filter((h) => h.advice.verdict === "send").length,
    enoughHubs: advised.filter((h) => h.advice.verdict === "enough").length,
    tooMuchHubs: advised.filter((h) => h.advice.verdict === "too_much" || h.advice.verdict === "not_selling").length,
    tooMuchPieces: advised.filter((h) => h.advice.verdict === "too_much" || h.advice.verdict === "not_selling")
      .reduce((s, h) => s + (h.advice.verdict === "not_selling" ? h.left + h.onTheWay : h.extraPieces), 0)
  };

  const withAgents = hubs.reduce((s, h) => s + h.left, 0);
  const onTheWay = hubs.reduce((s, h) => s + h.onTheWay, 0);
  const held = withAgents + onTheWay;
  const soldPerMonth = row?.soldPerMonth ?? 0;
  const health = healthStatus({ held, soldPerMonth, monthsToCover, overstockMonths });
  const extra = extraStockValue({ held, soldPerMonth, overstockMonths, unitCost });

  // ── The picked month: orders placed, and cash paid in on them ──────────
  const [placed, remits] = await Promise.all([
    fetchAllRowsOrThrow<any>(() => supabase.from("orders")
      .select("id, status, amount")
      .eq("org_id", orgId).eq("branch_id", branchId).eq("product_id", productId).neq("launch_stage", "silent")
      .gte("created_at", lagosStart(monthFrom)).lt("created_at", lagosStart(addDays(monthTo, 1)))
      .order("id", { ascending: true }) as any),
    fetchAllRowsOrThrow<any>(() => supabase.from("remittance_transactions")
      .select("id, order_id, delta_amount")
      .eq("org_id", orgId).eq("branch_id", branchId)
      .gte("received_at", lagosStart(monthFrom)).lt("received_at", lagosStart(addDays(monthTo, 1)))
      .order("id", { ascending: true }) as any)
  ]);
  const byStatus = new Map<string, { count: number; value: number }>();
  for (const o of placed) {
    const s = String(o.status ?? "New");
    const cur = byStatus.get(s) ?? { count: 0, value: 0 };
    cur.count += 1; cur.value += num(o.amount);
    byStatus.set(s, cur);
  }
  const remitOrderIds = [...new Set(remits.map((r) => String(r.order_id ?? "")).filter(Boolean))];
  const paidOrders = (await selectByIdBatches<any>(remitOrderIds, (batch) => supabase.from("orders")
    .select("id, amount, logistics_cost, product_id, product_name, quantity, cogs_snapshot, cogs_snapshot_at, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
    .in("id", batch))).filter((o) => String(o.product_id ?? "") === productId);
  const lineCosts = await loadUnitCosts([...new Set(paidOrders.flatMap((o) => orderInventoryLinesFromRow(o).map((l) => l.productId)).filter(Boolean))] as string[]);
  const paidInfo = new Map(paidOrders.map((o) => {
    const live = orderInventoryLinesFromRow(o).reduce((s, l) => s + num(l.quantity) * (lineCosts.get(l.productId) ?? 0), 0);
    return [String(o.id), { amount: num(o.amount), fee: num(o.logistics_cost), cogs: resolveOrderCogs(o, live).amount }];
  }));
  let cashIn = 0, stockMoney = 0, payments = 0;
  for (const r of remits) {
    const info = paidInfo.get(String(r.order_id ?? ""));
    if (!info) continue;
    payments += 1;
    cashIn += num(r.delta_amount);
    stockMoney += stockShareOfPayment({ delta: num(r.delta_amount), orderAmount: info.amount, orderCogs: info.cogs, agentFee: info.fee });
  }

  const packages = ((product as any).packages ?? []) as Array<{ active: boolean }>;
  return {
    today, month, period, periodFrom: monthFrom, periodTo: monthTo, settings: plan.settings,
    product: {
      productId, name: String(product.name ?? "Product"), imageUrl: product.image_url ? String(product.image_url) : null, unitCost,
      onOrderForm: product.active !== false && String(product.catalog_type ?? "standard") !== "combo_only" && packages.some((p) => p.active)
    },
    stock: {
      withAgents, onTheWay, held, warehouse: Math.max(0, Math.round(num(product.warehouse_stock))),
      moneyTiedUp: round(held * unitCost), extraPieces: extra.pieces, extraValue: extra.value,
      monthsHeld: health.monthsHeld, status: health.status, soldPerMonth
    },
    plan: { need: row?.need ?? 0, alreadyHave: row?.alreadyHave ?? 0, safeToBuy: row?.safeToBuy ?? 0 },
    weekly: weekKeys.map((w) => ({ weekStart: w, weekEnd: addDays(w, 6), soFar: w === thisWeek, ...weekly.get(w)!, total: weekly.get(w)!.main + weekly.get(w)!.addOn + weekly.get(w)!.gift })),
    monthly: months.map((m) => ({ month: m, soFar: m === thisMonth, ...monthly.get(m)!, total: (monthly.get(m)!.main + monthly.get(m)!.addOn + monthly.get(m)!.gift) })),
    hubs: advised,
    restock,
    monthMoney: {
      ordersPlaced: placed.length,
      byStatus: [...byStatus.entries()].map(([status, v]) => ({ status, count: v.count, value: round(v.value) })).sort((a, b) => b.count - a.count),
      cashIn: round(cashIn), stockMoney: round(Math.max(0, stockMoney)), payments
    }
  };
}
