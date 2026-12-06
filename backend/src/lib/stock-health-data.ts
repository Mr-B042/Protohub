// Loads one branch for Stock Buying › Stock Health and runs stock-health-model.ts.
// Reuses the Buy Plan (pieces held, sold per month, cost), the Stock Fund
// (cash split, fund balance) and the agent-receivables rule. Every query names
// the branch itself.

import { supabase } from "./supabase.js";
import { lagosTodayKey } from "./salary-spread.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING } from "./query-limits.js";
import { summariseReceivables } from "./agent-receivables.js";
import { isMissingTable, loadBuyPlan } from "./stock-buy-data.js";
import { lastDayOf } from "./stock-buy-model.js";
import { loadCashSplit } from "./stock-fund-data.js";
import { loadAutoFund } from "./stock-fund-auto.js";
import { addDays, sundayOf } from "./stock-fund-model.js";
import { capitalOf, changeVsLastWeek, extraStockValue, healthStatus, profitSplit, type CapitalWeek } from "./stock-health-model.js";

const num = (value: unknown) => Number(value ?? 0) || 0;

/** Cash collected by this branch's agents and not handed over (agent-receivables.ts rule). */
async function cashWithAgents(orgId: string, branchId: string) {
  // launch-safe: Owner-only page; every delivered order's unpaid cash is real money held.
  const rows = await fetchAllRowsOrThrow<any>(() => supabase.from("orders")
    .select("id, amount, amount_remitted, logistics_cost, remittance_status, agent_id, agent_name_snapshot, delivered_date")
    .eq("org_id", orgId).eq("branch_id", branchId)
    .eq("status", "Delivered").neq("review_hold", true)
    // Not .neq("remittance_status","Paid"): that drops NULL statuses (see cash-flow.ts).
    .or("remittance_status.is.null,remittance_status.neq.Paid")
    .order("id", { ascending: true }) as any);
  return summariseReceivables(rows.map((row) => ({
    orderId: String(row.id), agentId: row.agent_id ?? null, agentName: String(row.agent_name_snapshot ?? "").trim(),
    amount: num(row.amount), amountRemitted: num(row.amount_remitted), logisticsCost: num(row.logistics_cost),
    remittanceStatus: row.remittance_status ?? null, settledOn: row.delivered_date ?? null
  }))).totalOwed;
}

export async function loadStockHealth(args: { orgId: string; branchId: string; month?: string | null }) {
  const { orgId, branchId } = args;
  const today = lagosTodayKey();
  const thisMonth = today.slice(0, 7);
  const month = args.month && /^\d{4}-\d{2}$/.test(args.month) && args.month <= thisMonth ? args.month : thisMonth;
  const monthFrom = `${month}-01`;
  const monthTo = month === thisMonth ? today : lastDayOf(month);

  const [plan, cash, fund, withAgents, buysRes, formRes] = await Promise.all([
    loadBuyPlan({ orgId, branchId }),
    loadCashSplit(orgId, branchId, monthFrom, monthTo),
    loadAutoFund(orgId, branchId),
    cashWithAgents(orgId, branchId),
    supabase.from("stock_buys").select("extra_pieces, cost_per_piece")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("bought_on", monthFrom).lte("bought_on", monthTo).limit(REPORT_ROW_CEILING),
    // On the order form = active, not combo-only, and at least one live package.
    supabase.from("products").select("id, active, catalog_type, packages:product_packages!product_packages_product_id_fkey(active)")
      .eq("org_id", orgId).eq("branch_id", branchId).limit(REPORT_ROW_CEILING)
  ]);
  if (formRes.error) throw new Error(`Could not load the order-form products: ${formRes.error.message}`);
  const onForm = new Set(((formRes.data ?? []) as any[])
    .filter((p) => p.active !== false && String(p.catalog_type ?? "standard") !== "combo_only" && ((p.packages ?? []) as any[]).some((k) => k.active))
    .map((p) => String(p.id)));
  if (buysRes.error && !isMissingTable(buysRes.error)) throw new Error(`Could not load stock buys: ${buysRes.error.message}`);
  const { monthsToCover, overstockMonths } = plan.settings;

  // 1. Where the month's profit went.
  const extraBought = ((buysRes.data ?? []) as any[]).reduce((sum, b) => sum + num(b.extra_pieces) * num(b.cost_per_piece), 0);
  const split = profitSplit(cash.profit, extraBought);

  // 3. Months held per product (worked out first: capital needs the stock value).
  // Held = what agents hold in their hubs + waybills on the way to them (Bright,
  // 6 Dec 2026: "just agent hold" + "and on the way"). The warehouse and supplier
  // buys are left out here; the Buy Plan keeps counting them so it never says to
  // buy stock already owned.
  const agentHeld = (row: (typeof plan.rows)[number]) =>
    Math.max(0, Math.round(row.inHubs + Math.max(0, row.onTheWay - row.onTheWayFromSupplier)));
  const products = plan.rows.filter((row) => agentHeld(row) > 0 || row.soldPerMonth > 0).map((row) => {
    const held = agentHeld(row);
    const health = healthStatus({ held, soldPerMonth: row.soldPerMonth, monthsToCover, overstockMonths });
    const extra = extraStockValue({ held, soldPerMonth: row.soldPerMonth, overstockMonths, unitCost: row.unitCost });
    return {
      productId: row.productId, name: row.name, imageUrl: row.imageUrl, held, soldPerMonth: row.soldPerMonth,
      // Shown apart ("345 + 56 on the way") so the on-the-way part is clear.
      withAgents: Math.max(0, Math.round(row.inHubs)), onTheWay: Math.max(0, held - Math.max(0, Math.round(row.inHubs))),
      monthsHeld: health.monthsHeld, status: health.status, moneyTiedUp: Math.round(held * row.unitCost * 100) / 100,
      extraPieces: extra.pieces, extraValue: extra.value, missingCost: row.unitCost <= 0, onOrderForm: onForm.has(row.productId)
    };
  }).sort((a, b) => b.moneyTiedUp - a.moneyTiedUp);
  const stockValue = products.reduce((sum, p) => sum + p.moneyTiedUp, 0);
  const extraStockNow = products.reduce((sum, p) => sum + p.extraValue, 0);

  // 2. Capital check: save this week's reading, then read the last 12 weeks.
  const weekStart = sundayOf(today);
  // Automatic fund (Bright, 6 Dec 2026): stock money in − warehouse waybills out.
  const fundNow = fund.balance;
  const total = capitalOf({ stockValue, fund: fundNow, withAgents });
  let ready = plan.ready;
  const save = await supabase.from("stock_capital_weeks").upsert({
    branch_id: branchId, org_id: orgId, week_start: weekStart, stock_value: stockValue, fund: fundNow, with_agents: withAgents, total,
    updated_at: new Date().toISOString()
  }, { onConflict: "branch_id,week_start" });
  if (save.error && isMissingTable(save.error)) ready = false;
  else if (save.error) throw new Error(`Could not save this week's capital: ${save.error.message}`);
  const weeksRes = await supabase.from("stock_capital_weeks").select("week_start, stock_value, fund, with_agents, total")
    .eq("org_id", orgId).eq("branch_id", branchId).gte("week_start", addDays(weekStart, -7 * 11)).order("week_start", { ascending: true });
  if (weeksRes.error && !isMissingTable(weeksRes.error)) throw new Error(`Could not load the capital trend: ${weeksRes.error.message}`);
  const weeks: CapitalWeek[] = ((weeksRes.data ?? []) as any[]).map((w) => ({
    weekStart: String(w.week_start), stockValue: num(w.stock_value), fund: num(w.fund), withAgents: num(w.with_agents), total: num(w.total)
  }));

  return {
    today, ready, month, months: Array.from({ length: 6 }, (_, i) => {
      const d = new Date(`${thisMonth}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7);
    }),
    settings: plan.settings,
    profit: { ...split, cashIn: cash.cashIn, stockMoney: cash.stockMoney, runningCosts: cash.runningCosts, deliveryFeesKept: cash.deliveryFeesKept, extraBought, extraStockNow, monthFinished: month !== thisMonth },
    capital: { weekStart, stockValue, fund: fundNow, fundStarted: true, fundAuto: { start: fund.start, totalIn: fund.totalIn, totalOut: fund.totalOut }, withAgents, total, change: changeVsLastWeek(weeks, weekStart), weeks },
    products
  };
}
