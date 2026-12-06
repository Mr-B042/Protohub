// Loads one branch for Stock Buying › Stock Fund and runs stock-fund-model.ts.
// Cash follows Cash Flow's rules: cash in = remittance_transactions.delta_amount
// (by received_at), running costs = expenses (by their own date). Every query
// names the branch itself.

import { supabase } from "./supabase.js";
import { orderInventoryLinesFromRow } from "./order-inventory.js";
import { resolveOrderCogs } from "./order-cogs.js";
import { lagosTodayKey } from "./salary-spread.js";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING, selectByIdBatches } from "./query-limits.js";
import { isMissingTable, loadUnitCosts } from "./stock-buy-data.js";
import { addDays, fundHistory, splitWeek, sundayOf, type FundBuy, type FundMove, type WeekPayment } from "./stock-fund-model.js";

const num = (value: unknown) => Number(value ?? 0) || 0;
const lagosStart = (dayKey: string) => `${dayKey}T00:00:00+01:00`;

export type FundSetup = { bankAccountId: string | null; bankAccountLabel: string; openingAmount: number; startedOn: string; updatedByName: string | null };

export async function loadWeekSplit(orgId: string, branchId: string, weekStart: string) {
  const weekEnd = addDays(weekStart, 6);
  return { weekStart, weekEnd, ...(await loadCashSplit(orgId, branchId, weekStart, weekEnd)) };
}

/**
 * Every agent payment between two days (both included), each with the order
 * facts its stock money is worked out from. Shared by the cash split and the
 * automatic Stock Fund, so both use one rule.
 */
export async function loadPaymentsWithCost(orgId: string, branchId: string, from: string, to: string) {
  const remits = await fetchAllRowsOrThrow<any>(() => supabase.from("remittance_transactions")
    .select("id, order_id, delta_amount, received_at")
    .eq("org_id", orgId).eq("branch_id", branchId)
    .gte("received_at", lagosStart(from)).lt("received_at", lagosStart(addDays(to, 1)))
    .order("id", { ascending: true }) as any);
  const orderIds = [...new Set(remits.map((r) => String(r.order_id ?? "")).filter(Boolean))];
  // launch-safe: Owner-only page; ids come from this branch's agent payments, and
  // every paid order's product cost is stock money, Silent Test included.
  const orders = await selectByIdBatches<any>(orderIds, (batch) => supabase.from("orders")
    .select("id, amount, logistics_cost, cogs_snapshot, cogs_snapshot_at, product_id, product_name, quantity, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
    .in("id", batch));
  const productIds = [...new Set(orders.flatMap((o) => orderInventoryLinesFromRow(o).map((l) => l.productId)).filter(Boolean))] as string[];
  const costs = await loadUnitCosts(productIds);
  const orderInfo = new Map<string, { amount: number; fee: number; cogs: number; missingCost: boolean }>();
  for (const order of orders) {
    const lines = orderInventoryLinesFromRow(order);
    const live = lines.reduce((sum, line) => sum + num(line.quantity) * (costs.get(line.productId) ?? 0), 0);
    const cogs = resolveOrderCogs(order, live);
    orderInfo.set(String(order.id), {
      amount: num(order.amount), fee: num(order.logistics_cost), cogs: cogs.amount,
      missingCost: cogs.source === "live" && lines.some((line) => (costs.get(line.productId) ?? 0) <= 0)
    });
  }
  return remits.map((r): WeekPayment & { receivedAt: string } => {
    const info = orderInfo.get(String(r.order_id ?? ""));
    return {
      receivedAt: String(r.received_at ?? ""),
      delta: num(r.delta_amount), orderAmount: info?.amount ?? 0, orderCogs: info?.cogs ?? 0, agentFee: info?.fee ?? 0, missingCost: !info || info.missingCost
    };
  });
}

/** Cash split for any run of days, first to last (both included). Used by Stock Health for a month. */
export async function loadCashSplit(orgId: string, branchId: string, from: string, to: string) {
  const [payments, expenses] = await Promise.all([
    loadPaymentsWithCost(orgId, branchId, from, to),
    fetchAllRowsOrThrow<any>(() => supabase.from("expenses")
      .select("id, category, amount, bank_account_id")
      .eq("org_id", orgId).eq("branch_id", branchId)
      .gte("date", from).lte("date", to)
      .order("id", { ascending: true }) as any)
  ]);
  // A stock purchase is the fund's job, never a running cost.
  // An order's own delivery fee (EXP-DEL-<order>, category Delivery) is kept by
  // the agent out of the cash, so cash in is already short of it: counting it
  // again took it out twice (1,792 of 1,793 paid orders, checked 6 Dec 2026).
  // Wallet-paid fees (bank_account_id set) were real cash out and stay.
  const agentKept = (e: any) => /^EXP-DEL-/.test(String(e.id ?? "")) && String(e.category ?? "").trim() === "Delivery" && !e.bank_account_id;
  const spends = expenses.filter((e) => !/^stock purchases?$/i.test(String(e.category ?? "").trim()));
  const runningCosts = spends.filter((e) => !agentKept(e)).reduce((sum, e) => sum + num(e.amount), 0);
  const deliveryFeesKept = spends.filter(agentKept).reduce((sum, e) => sum + num(e.amount), 0);
  return { ...splitWeek(payments, runningCosts), deliveryFeesKept: Math.round(deliveryFeesKept * 100) / 100 };
}

export async function loadFundSetup(branchId: string): Promise<{ ready: boolean; setup: FundSetup | null }> {
  const { data, error } = await supabase.from("stock_fund_settings")
    .select("bank_account_id, bank_account_label, opening_amount, started_on, updated_by_name").eq("branch_id", branchId).maybeSingle();
  if (error && isMissingTable(error)) return { ready: false, setup: null };
  if (error) throw new Error(`Could not load the Stock Fund: ${error.message}`);
  if (!data) return { ready: true, setup: null };
  return {
    ready: true,
    setup: {
      bankAccountId: data.bank_account_id ? String(data.bank_account_id) : null, bankAccountLabel: String(data.bank_account_label ?? ""),
      openingAmount: num(data.opening_amount), startedOn: String(data.started_on), updatedByName: data.updated_by_name ? String(data.updated_by_name) : null
    }
  };
}

export async function loadFundBalance(orgId: string, branchId: string) {
  const { ready, setup } = await loadFundSetup(branchId);
  if (!ready || !setup) return { ready, setup, balance: 0, moves: [] as FundMove[], history: [] as ReturnType<typeof fundHistory>["rows"] };
  const [movesRes, buysRes] = await Promise.all([
    supabase.from("stock_fund_moves").select("week_start, amount, expected_amount, moved_on, created_by_name")
      .eq("org_id", orgId).eq("branch_id", branchId).order("week_start", { ascending: true }).limit(REPORT_ROW_CEILING),
    supabase.from("stock_buys").select("id, bought_on, created_at, product_name, pieces, fund_paid, profit_paid, extra_reason")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("bought_on", setup.startedOn).limit(REPORT_ROW_CEILING)
  ]);
  if (movesRes.error) throw new Error(`Could not load the stock money moves: ${movesRes.error.message}`);
  if (buysRes.error) throw new Error(`Could not load stock buys: ${buysRes.error.message}`);
  const moves: FundMove[] = (movesRes.data ?? []).map((m: any) => ({
    weekStart: String(m.week_start), amount: num(m.amount), expectedAmount: num(m.expected_amount), movedOn: String(m.moved_on), createdByName: String(m.created_by_name ?? "")
  }));
  const buys: FundBuy[] = (buysRes.data ?? []).map((b: any) => ({
    id: String(b.id), boughtOn: String(b.bought_on), createdAt: String(b.created_at ?? ""), productName: String(b.product_name ?? ""),
    pieces: num(b.pieces), fundPaid: num(b.fund_paid), profitPaid: num(b.profit_paid), extraReason: b.extra_reason ? String(b.extra_reason) : null
  }));
  const history = fundHistory({ openingAmount: setup.openingAmount, startedOn: setup.startedOn, moves, buys });
  return { ready, setup, balance: history.balance, moves, history: history.rows };
}

/** The last FULL Sunday week before today. */
export const lastFullWeek = () => addDays(sundayOf(lagosTodayKey()), -7);

export async function loadFund(args: { orgId: string; branchId: string; weekStart?: string | null }) {
  const today = lagosTodayKey();
  const currentWeek = sundayOf(today);
  const requested = args.weekStart && /^\d{4}-\d{2}-\d{2}$/.test(args.weekStart) ? sundayOf(args.weekStart) : lastFullWeek();
  const weekStart = requested > currentWeek ? currentWeek : requested;
  const [fund, split, accountsRes] = await Promise.all([
    loadFundBalance(args.orgId, args.branchId),
    loadWeekSplit(args.orgId, args.branchId, weekStart),
    supabase.from("bank_accounts").select("id, name, bank_name, account_number_last4, active")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).limit(REPORT_ROW_CEILING)
  ]);
  if (accountsRes.error) throw new Error(`Could not load bank accounts: ${accountsRes.error.message}`);
  const move = fund.moves.find((m) => m.weekStart === weekStart) ?? null;
  const finished = addDays(weekStart, 7) <= today;
  return {
    today,
    ready: fund.ready,
    setup: fund.setup,
    balance: fund.balance,
    history: fund.history,
    week: {
      ...split,
      finished,
      move,
      // Profit is only safe once this week's stock money is in the Stock account.
      safeToTake: move ? Math.max(0, split.profit) : 0,
      locked: !move
    },
    // Recent weeks, newest first, for the week picker: was the stock money moved?
    weeks: Array.from({ length: 8 }, (_, i) => addDays(currentWeek, -7 * i)).map((w) => ({ weekStart: w, moved: fund.moves.some((m) => m.weekStart === w), current: w === currentWeek })),
    accounts: (accountsRes.data ?? []).filter((a: any) => a.active !== false).map((a: any) => ({
      id: String(a.id), label: [a.name, a.bank_name && a.bank_name !== a.name ? a.bank_name : null, a.account_number_last4 ? `•••${a.account_number_last4}` : null].filter(Boolean).join(" · ")
    }))
  };
}
