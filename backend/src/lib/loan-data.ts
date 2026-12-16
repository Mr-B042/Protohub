// Loan Turnover (Bright, 12 Dec 2026): loads one branch's loans, the waybills
// ticked to them and what those hubs delivered, then runs loan-model.ts.
// Every query names the branch itself. Records only: nothing here writes.

import { supabase } from "./supabase.js";
import { orderInventoryLinesBySource } from "./order-inventory.js";
import { lagosTodayKey } from "./salary-spread.js";
import { REPORT_ROW_CEILING, fetchAllRowsOrThrow } from "./query-limits.js";
import { loadUnitCosts } from "./stock-buy-data.js";
import { tidyState, waybillItems } from "./stock-intel-data.js";
import { mainProductIds } from "./waybill-cost-book.js";
import { isStockWaybill, shareWaybillCost } from "./waybill-cost-rules.js";
import {
  DEFAULT_LEAD_DAYS, addDays, countsAsPiece, dailySales, daysBetween, hubRows, loanCostFor, matchLots, median, onTrack, summarizeLoan, sundayOf,
  type InterestMode, type LoanDelivery, type LoanLot, type LoanTerms, type LoanTransfer, type LotResult, type LotTake
} from "./loan-model.js";
import { adsByOrderDay } from "./ad-cohort.js";
import { CHECK_WEEKS, PREDICT_WEEKS, predictLoan, type HistoryMove, type HistorySale } from "./loan-predict.js";

export const isMissingTable = (error: { code?: string; message?: string } | null | undefined) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? "")));

const num = (v: unknown) => Number(v ?? 0) || 0;
const CHUNK = 200;

async function inChunks<T>(ids: string[], run: (part: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, what: string) {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await run(ids.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not load ${what}: ${error.message}`);
    out.push(...(data ?? []));
  }
  return out;
}

/** What an order shipped, each line marked when it was a free gift (it earns none of the money). */
const orderLines = (row: any) => orderInventoryLinesBySource(row)
  .map((l) => ({ productId: String(l.productId), pieces: Math.max(0, num(l.quantity)), gift: l.sourceType === "free_gift" || Boolean(l.isFreeGift) }))
  .filter((l) => l.pieces > 0);

/** {"<product id>": cost} with only real, non-negative numbers. */
export function cleanCosts(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (value && typeof value === "object") for (const [k, v] of Object.entries(value as Record<string, unknown>)) { const n = Number(v); if (k && Number.isFinite(n) && n >= 0) out[k] = n; }
  return out;
}

export type LoanRow = {
  id: string; lender: string; amount: number; receivedOn: string; interestMode: InterestMode; interestValue: number;
  interestTotal: number; targetTurnovers: number; note: string | null; status: "active" | "closed"; createdByName: string; createdAt: string;
};

async function hubLabels(agentIds: string[], locationIds: string[]) {
  const [agents, locations] = await Promise.all([
    agentIds.length ? inChunks<any>(agentIds, (part) => supabase.from("agents").select("id, name, primary_base_state").in("id", part), "agents") : [],
    locationIds.length ? inChunks<any>(locationIds, (part) => supabase.from("agent_locations").select("id, name, state, city").in("id", part), "agent hubs") : []
  ]);
  return {
    agent: new Map(agents.map((a) => [String(a.id), { name: String(a.name ?? "Agent"), state: tidyState(a.primary_base_state) }])),
    location: new Map(locations.map((l) => [String(l.id), { name: String(l.name ?? ""), state: tidyState(l.state), city: String(l.city ?? "") }]))
  };
}

/** Every loan of the branch with its full picture. Loans are few, so one call loads them all. */
export async function loadLoanBook(args: { orgId: string; branchId: string }) {
  const today = lagosTodayKey();
  const loansRes = await supabase.from("loans").select("*").eq("org_id", args.orgId).eq("branch_id", args.branchId)
    .order("received_on", { ascending: false }).limit(500);
  if (loansRes.error) {
    if (isMissingTable(loansRes.error)) return { ready: false as const, today, loans: [] };
    throw new Error(`Could not load loans: ${loansRes.error.message}`);
  }
  const loanRows = (loansRes.data ?? []) as any[];
  const loanIds = loanRows.map((l) => String(l.id));
  if (loanIds.length === 0) return { ready: true as const, today, loans: [] };

  const [instRows, payRows, tickRows] = await Promise.all([
    inChunks<any>(loanIds, (part) => supabase.from("loan_installments").select("*").in("loan_id", part).order("position"), "loan payment dates"),
    inChunks<any>(loanIds, (part) => supabase.from("loan_repayments").select("*").in("loan_id", part).order("paid_on"), "loan repayments"),
    supabase.from("loan_waybills").select("*").eq("org_id", args.orgId).eq("branch_id", args.branchId).limit(REPORT_ROW_CEILING)
      .then((r) => { if (r.error) throw new Error(`Could not load ticked waybills: ${r.error.message}`); return (r.data ?? []) as any[]; })
  ]);

  const waybillIds = [...new Set(tickRows.map((t) => String(t.waybill_id)))];
  const waybills = await inChunks<any>(waybillIds, (part) => supabase.from("waybill_records")
    .select("id, product_id, product_name, quantity, items, waybill_fee, status, dispatched_date, received_date, created_at, to_agent_id, to_agent_location_id, to_location")
    .eq("org_id", args.orgId).in("id", part), "waybills");
  const waybillById = new Map(waybills.map((w) => [String(w.id), w]));

  const agentIds = [...new Set(waybills.map((w) => String(w.to_agent_id ?? "")).filter(Boolean))];
  const locationIds = [...new Set(waybills.map((w) => String(w.to_agent_location_id ?? "")).filter(Boolean))];
  const labels = await hubLabels(agentIds, locationIds);

  // Cost per piece set on the loan itself (bought dearer or cheaper than the system cost).
  const loanCosts = new Map<string, Record<string, number>>(loanRows.map((l) => [String(l.id), cleanCosts(l.product_costs)]));
  // Lots: one per ticked waybill line.
  const lots: LoanLot[] = [];
  const tickedCost = new Map<LoanLot, number>();
  // Waybill fees are shared across MAIN products by piece count (same rule as the
  // waybill costs booked in Expenses); free gifts riding along carry none.
  const mainIds = await mainProductIds(args.orgId);
  const feeShares = (row: any) => shareWaybillCost(waybillItems(row).map((i) => ({ productId: i.productId, quantity: i.quantity })), num(row.waybill_fee), (id) => mainIds.has(id));
  const productIds = new Set<string>();
  for (const tick of tickRows) {
    const w = waybillById.get(String(tick.waybill_id));
    if (!w || !w.to_agent_id || w.status === "Cancelled") continue;
    const items = waybillItems(w);
    const shares = feeShares(w);
    const snap = (tick.unit_costs ?? {}) as Record<string, number>;
    const agent = labels.agent.get(String(w.to_agent_id));
    const loc = w.to_agent_location_id ? labels.location.get(String(w.to_agent_location_id)) : undefined;
    const state = loc?.state || agent?.state || tidyState(w.to_location);
    for (const item of items) {
      productIds.add(item.productId);
      lots.push({
        loanId: String(tick.loan_id), waybillId: String(w.id), round: num(tick.round) || 1,
        agentId: String(w.to_agent_id), locationId: w.to_agent_location_id ? String(w.to_agent_location_id) : null,
        hubLabel: `${agent?.name ?? "Agent"}${loc?.name ? ` · ${loc.name}` : ""}`, state,
        productId: item.productId, productName: item.productName, pieces: item.quantity,
        unitCost: num(snap[item.productId]), fee: shares.get(item.productId) ?? 0,
        dispatchedOn: w.dispatched_date ? String(w.dispatched_date) : null,
        receivedOn: w.status === "Received" ? String(w.received_date ?? w.dispatched_date ?? String(w.created_at).slice(0, 10)) : null,
        main: mainIds.has(item.productId)
      });
      tickedCost.set(lots[lots.length - 1], num(snap[item.productId]));
    }
  }
  // Loan pieces = main products only (hooks and glue riding with a rack are not
  // extra pieces). A round with no main product at all counts every piece.
  const roundsWithMain = new Set(lots.filter((l) => l.main).map((l) => `${l.loanId}|${l.round}`));
  for (const lot of lots) if (!roundsWithMain.has(`${lot.loanId}|${lot.round}`)) lot.main = true;

  // Loan stock follows hub-to-hub waybills (Bright, 13 Dec 2026: Abuja sends most
  // stock on to the northern states). Read every waybill out of an agent hub
  // since the first loan stock arrived, keep those out of hubs loan stock can
  // reach (followed hub by hub), then read deliveries from all those hubs.
  const firstArrival = lots.reduce<string | null>((min, l) => (l.receivedOn && (!min || l.receivedOn < min) ? l.receivedOn : min), null);
  const tickedIds = new Set(tickRows.map((t) => String(t.waybill_id)));
  const transferRows = firstArrival
    ? await supabase.from("waybill_records")
      .select("id, product_id, product_name, quantity, items, waybill_fee, status, dispatched_date, received_date, created_at, from_agent_id, from_agent_location_id, to_agent_id, to_agent_location_id, to_location, notes")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).not("from_agent_id", "is", null).neq("status", "Cancelled")
      .gte("created_at", `${addDays(firstArrival, -7)}T00:00:00Z`).limit(REPORT_ROW_CEILING)
      .then((r) => { if (r.error) throw new Error(`Could not load hub-to-hub waybills: ${r.error.message}`); // Customer deliveries are not stock moves (16 Dec 2026): each delivered order
      // writes a "Customer:…" waybill out of the hub. Counted here they looked like
      // stock sent back to the store, took loan pieces a second time and filled
      // the loan-or-old list with 1-piece rows.
      return ((r.data ?? []) as any[]).filter((w) => !tickedIds.has(String(w.id)) && isStockWaybill(w) && !/auto-created on order delivery/i.test(String(w.notes ?? ""))); })
    : [];
  const reach = new Set(lots.map((l) => l.agentId));
  for (let grew = true; grew;) {
    grew = false;
    for (const w of transferRows) {
      if (reach.has(String(w.from_agent_id)) && w.to_agent_id && !reach.has(String(w.to_agent_id))) { reach.add(String(w.to_agent_id)); grew = true; }
    }
  }
  const relevant = transferRows.filter((w) => reach.has(String(w.from_agent_id)));
  const moreLabels = await hubLabels(
    [...new Set(relevant.map((w) => String(w.to_agent_id ?? "")).filter((id) => id && !labels.agent.has(id)))],
    [...new Set(relevant.map((w) => String(w.to_agent_location_id ?? "")).filter((id) => id && !labels.location.has(id)))]
  );
  for (const [k, v] of moreLabels.agent) labels.agent.set(k, v);
  for (const [k, v] of moreLabels.location) labels.location.set(k, v);
  const transfers: LoanTransfer[] = relevant.map((w) => {
    const toAgent = w.to_agent_id ? labels.agent.get(String(w.to_agent_id)) : undefined;
    const toLoc = w.to_agent_location_id ? labels.location.get(String(w.to_agent_location_id)) : undefined;
    const items = waybillItems(w);
    for (const i of items) productIds.add(i.productId);
    return {
      waybillId: String(w.id), fromAgentId: String(w.from_agent_id), fromLocationId: w.from_agent_location_id ? String(w.from_agent_location_id) : null,
      toAgentId: w.to_agent_id ? String(w.to_agent_id) : null, toLocationId: w.to_agent_location_id ? String(w.to_agent_location_id) : null,
      toLabel: w.to_agent_id ? `${toAgent?.name ?? "Agent"}${toLoc?.name ? ` · ${toLoc.name}` : ""}` : "Your store",
      toState: toLoc?.state || toAgent?.state || tidyState(w.to_location),
      dispatchedOn: String(w.dispatched_date ?? String(w.created_at).slice(0, 10)).slice(0, 10),
      receivedOn: w.status === "Received" ? String(w.received_date ?? w.dispatched_date ?? String(w.created_at).slice(0, 10)).slice(0, 10) : null,
      createdAt: String(w.created_at ?? ""),
      lines: (() => { const shares = feeShares(w); return items.map((i) => ({ productId: i.productId, pieces: i.quantity, fee: shares.get(i.productId) ?? 0 })); })(),
      fee: num(w.waybill_fee)
    };
  });

  // Loan stock or old stock, as the team marked each hub-to-hub waybill (16 Dec
  // 2026). "old" = carried none of the loan's pieces; unmarked = the guess.
  const choiceRows = relevant.length
    ? await inChunks<any>(relevant.map((w) => String(w.id)), (part) => supabase.from("loan_transfer_choices")
      .select("waybill_id, choice, set_by_name, set_at").eq("org_id", args.orgId).in("waybill_id", part), "loan stock marks")
    : [];
  const choices = new Map<string, { choice: "loan" | "old"; byName: string; at: string }>(choiceRows.map((c) => [String(c.waybill_id), { choice: c.choice, byName: String(c.set_by_name ?? ""), at: String(c.set_at ?? "") }]));
  const transfersUsed = transfers.filter((t) => choices.get(t.waybillId)?.choice !== "old");

  const sellingAgents = [...reach];
  // Orders not finished yet at these hubs, and how orders since the stock came ended.
  const FINAL = new Set(["Delivered", "Failed", "Cancelled", "Returned"]);
  const recentRows = firstArrival && sellingAgents.length
    ? await inChunks<any>(sellingAgents, (part) => supabase.from("orders")
      .select("id, agent_id, status, created_at, product_id, product_name, quantity, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).in("agent_id", part)
      .gte("created_at", `${addDays(firstArrival, -45)}T00:00:00Z`).limit(REPORT_ROW_CEILING), "orders at loan hubs")
    : [];
  const recentOrders = recentRows.map((row) => ({ agentId: String(row.agent_id), status: String(row.status ?? ""), createdOn: String(row.created_at ?? "").slice(0, 10), lines: orderLines(row) }));
  const orderRows = firstArrival && sellingAgents.length
    ? await inChunks<any>(sellingAgents, (part) => supabase.from("orders")
      .select("id, agent_id, agent_location_id, delivered_date, created_at, amount, logistics_cost, amount_remitted, remittance_status, product_id, product_name, package_name, customer, state, quantity, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).eq("status", "Delivered").in("agent_id", part)
      .gte("delivered_date", firstArrival).lte("delivered_date", today).limit(REPORT_ROW_CEILING), "delivered orders")
    : [];
  const deliveries: LoanDelivery[] = orderRows.map((row) => {
    const lines = orderLines(row);
    for (const l of lines) productIds.add(l.productId);
    const amount = num(row.amount);
    return {
      orderId: String(row.id), agentId: String(row.agent_id), locationId: row.agent_location_id ? String(row.agent_location_id) : null,
      deliveredOn: String(row.delivered_date).slice(0, 10), createdAt: String(row.created_at ?? ""), lines,
      // Agents keep their delivery fee before paying in; only a recorded fee nets off (agent-receivables rule).
      net: Math.max(0, amount - num(row.logistics_cost)), remitted: num(row.amount_remitted),
      paid: String(row.remittance_status ?? "") === "Paid"
    };
  });

  // Predictions read the branch's last 12 full weeks of real sales and stock
  // moves (8 to predict, 4 more to check last month's prediction).
  const historyFrom = addDays(sundayOf(today), -7 * (PREDICT_WEEKS + CHECK_WEEKS));
  const [historyOrders, historyWaybills] = await Promise.all([
    fetchAllRowsOrThrow<any>(() => supabase.from("orders")
      .select("id, agent_id, agent_location_id, delivered_date, amount, logistics_cost, product_id, product_name, quantity, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).eq("status", "Delivered").not("agent_id", "is", null)
      .gte("delivered_date", historyFrom).lte("delivered_date", today).order("id")),
    fetchAllRowsOrThrow<any>(() => supabase.from("waybill_records")
      .select("id, product_id, product_name, quantity, items, waybill_fee, status, dispatched_date, received_date, created_at, from_agent_id, from_agent_location_id, to_agent_id, to_agent_location_id, to_location")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).not("to_agent_id", "is", null).neq("status", "Cancelled")
      .gte("dispatched_date", historyFrom).order("id"))
  ]);
  const historyLines = historyOrders.map((row) => {
    const lines = orderLines(row);
    for (const l of lines) productIds.add(l.productId);
    return { row, lines };
  });

  const costs = await loadUnitCosts([...productIds]);
  const costOf = (id: string) => costs.get(id) ?? 0;
  for (const lot of lots) {
    if (!(lot.unitCost > 0)) { lot.unitCost = costOf(lot.productId); tickedCost.set(lot, lot.unitCost); }
    const own = loanCostFor(loanCosts.get(lot.loanId), lot.round, lot.productId);
    if (own !== null) lot.unitCost = own;
  }

  const { lots: matched, takes } = matchLots(lots, deliveries, costOf, transfersUsed);

  // Own money put into each round (16 Dec 2026).
  const fundingRows = loanIds.length
    ? await inChunks<any>(loanIds, (part) => supabase.from("loan_round_funding")
      .select("loan_id, round, own_money, note, set_by_name, set_at").eq("org_id", args.orgId).in("loan_id", part), "loan own money")
    : [];

  // Each waybill's cost parts and who paid them, for the round fee breakdown (16 Dec 2026).
  const feeWaybillIds = [...new Set(matched.map((l) => l.waybillId))];
  const costPartRows = feeWaybillIds.length
    ? await inChunks<any>(feeWaybillIds, (part) => supabase.from("waybill_costs")
      .select("waybill_id, kind, amount, note, paid_by, paid_by_agent_id, logged_by_name").eq("org_id", args.orgId).in("waybill_id", part), "waybill cost parts")
    : [];
  const transferById = new Map(transfers.map((t) => [t.waybillId, t]));

  // History for predictions: each order's money (after the agent's fee) split
  // over its products by cost, the same rule as the loan's own sales.
  const history: HistorySale[] = historyLines.flatMap(({ row, lines }) => {
    const net = Math.max(0, num(row.amount) - num(row.logistics_cost));
    const paid = lines.some((l) => !l.gift) ? lines.filter((l) => !l.gift) : lines;
    const orderCost = paid.reduce((t, l) => t + costOf(l.productId) * l.pieces, 0);
    const orderPieces = paid.reduce((t, l) => t + l.pieces, 0);
    return lines.map((l) => ({
      agentId: String(row.agent_id), locationId: row.agent_location_id ? String(row.agent_location_id) : null,
      productId: l.productId, day: String(row.delivered_date).slice(0, 10), pieces: l.pieces,
      net: !paid.includes(l) ? 0 : net * (orderCost > 0 ? (costOf(l.productId) * l.pieces) / orderCost : l.pieces / orderPieces)
    }));
  });
  const moves: HistoryMove[] = historyWaybills.flatMap((w) => {
    const shares = feeShares(w);
    return waybillItems(w).map((i) => ({
      fromAgentId: w.from_agent_id ? String(w.from_agent_id) : null, fromLocationId: w.from_agent_location_id ? String(w.from_agent_location_id) : null,
      toAgentId: String(w.to_agent_id), toLocationId: w.to_agent_location_id ? String(w.to_agent_location_id) : null,
      productId: i.productId, pieces: i.quantity, fee: shares.get(i.productId) ?? 0,
      sentOn: String(w.dispatched_date ?? String(w.created_at).slice(0, 10)).slice(0, 10),
      receivedOn: w.status === "Received" && w.received_date ? String(w.received_date).slice(0, 10) : null
    }));
  });
  // Usual days on the road from your store to a hub.
  const storeTrips = historyWaybills.filter((w) => !w.from_agent_id && w.status === "Received" && w.received_date && w.dispatched_date)
    .map((w) => Math.max(0, daysBetween(String(w.dispatched_date).slice(0, 10), String(w.received_date).slice(0, 10))));
  const leadDays = storeTrips.length ? Math.max(1, median(storeTrips)) : DEFAULT_LEAD_DAYS;

  // Ads (16 Dec 2026). Each delivered order carries its own ads: the spend on the
  // day it was placed ÷ that day's delivered orders (open ones at the usual rate),
  // ad-cohort.ts. Pieces still to sell are priced at the last 28 days' average.
  const AD_DAYS = 28;
  const adFrom = addDays(today, -(AD_DAYS - 1));
  const cohortFrom = addDays(firstArrival ?? today, -45);
  const loanMainIds = [...new Set(lots.filter((l) => l.main !== false).map((l) => l.productId))];
  const lagosDay = (ts: unknown) => new Date(new Date(String(ts)).getTime() + 3600_000).toISOString().slice(0, 10);
  const [adRows, cohortRows] = loanMainIds.length ? await Promise.all([
    inChunks<any>(loanMainIds, (part) => supabase.from("expenses").select("product_id, amount, date")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).eq("category", "Ad Spend").in("product_id", part)
      .gte("date", cohortFrom).lte("date", today), "ad spend"),
    inChunks<any>(loanMainIds, (part) => supabase.from("orders").select("id, product_id, created_at, status, quantity")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).in("product_id", part)
      .gte("created_at", `${addDays(cohortFrom, -1)}T23:00:00Z`).limit(REPORT_ROW_CEILING), "orders for ads")
  ]) : [[], []];
  const LOST = new Set(["Failed", "Cancelled", "Returned"]);
  const adPerPiece: Record<string, number> = {};
  const adOrder = new Map<string, number>();
  const adOrderDay = new Map<string, { day: string; spend: number; placed: number; delivered: number; open: number; final: boolean }>();
  const adInfo: Record<string, { spend: number; perOrder: number; perPiece: number; rate: number; days: number; from: string; to: string; recent: Array<{ day: string; spend: number; placed: number; delivered: number; lost: number; open: number; perDelivered: number; final: boolean }> }> = {};
  for (const pid of loanMainIds) {
    const spendByDay = new Map<string, number>();
    for (const e of adRows) if (String(e.product_id) === pid) spendByDay.set(String(e.date).slice(0, 10), (spendByDay.get(String(e.date).slice(0, 10)) ?? 0) + num(e.amount));
    const mine = cohortRows.filter((o) => String(o.product_id) === pid);
    const cohort = adsByOrderDay({
      spendByDay,
      orders: mine.map((o) => ({ id: String(o.id), day: lagosDay(o.created_at), status: o.status === "Delivered" ? "delivered" as const : LOST.has(String(o.status)) ? "lost" as const : "open" as const }))
    });
    for (const [oid, v] of cohort.perOrder) adOrder.set(oid, v);
    const dayRow = new Map(cohort.days.map((d) => [d.day, d]));
    for (const o of mine) { const d = dayRow.get(lagosDay(o.created_at)); if (d) adOrderDay.set(String(o.id), { day: d.day, spend: d.spend, placed: d.placed, delivered: d.delivered, open: d.open, final: d.final }); }
    // Average for pieces still to sell: the last 28 days, per delivered order ÷ pieces per order.
    const recent = cohort.days.filter((d) => d.day >= adFrom);
    const rSpend = recent.reduce((t, d) => t + d.spend, 0);
    const rExpected = recent.reduce((t, d) => t + d.expectedDelivered, 0);
    const perOrder = rExpected > 0 ? rSpend / rExpected : 0;
    const delivered = mine.filter((o) => o.status === "Delivered" && lagosDay(o.created_at) >= adFrom);
    const piecesEach = delivered.length ? Math.max(1, delivered.reduce((t, o) => t + Math.max(1, num(o.quantity)), 0) / delivered.length) : 1;
    if (perOrder > 0) adPerPiece[pid] = Math.round((perOrder / piecesEach) * 100) / 100;
    adInfo[pid] = {
      spend: Math.round(rSpend), perOrder: Math.round(perOrder), perPiece: Math.round(perOrder / piecesEach), rate: cohort.rate, days: AD_DAYS, from: adFrom, to: today,
      recent: recent.map((d) => ({ day: d.day, spend: d.spend, placed: d.placed, delivered: d.delivered, lost: d.lost, open: d.open, perDelivered: Math.round(d.perDelivered), final: d.final }))
    };
  }
  // Running costs (16 Dec 2026): every expense in the branch over the last 28 days
  // EXCEPT the ones already charged per order (ads, delivery, waybill), ÷ orders
  // delivered in those days. A loan sale carries its share of its order's money.
  const OPS_SKIP = new Set(["Ad Spend", "Delivery", "Waybill", "Failed Delivery"]);
  const opsRows = await fetchAllRowsOrThrow<any>(() => supabase.from("expenses").select("id, category, amount")
    .eq("org_id", args.orgId).eq("branch_id", args.branchId).gte("date", adFrom).lte("date", today).order("id"));
  const opsSpend = opsRows.filter((e) => !OPS_SKIP.has(String(e.category))).reduce((t, e) => t + num(e.amount), 0);
  const opsByCategory = new Map<string, number>();
  for (const e of opsRows) if (!OPS_SKIP.has(String(e.category))) opsByCategory.set(String(e.category), (opsByCategory.get(String(e.category)) ?? 0) + num(e.amount));
  const deliveredLately = historyLines.filter(({ row }) => String(row.delivered_date).slice(0, 10) >= adFrom).length;
  const opsPerOrder = deliveredLately > 0 ? opsSpend / deliveredLately : 0;
  const orderNet = new Map(orderRows.map((o) => [String(o.id), Math.max(0, num(o.amount) - num(o.logistics_cost))]));
  const takeOps = (t: LotTake) => { const net = orderNet.get(t.orderId) ?? 0; return net > 0 ? opsPerOrder * Math.min(1, t.earned / net) : 0; };
  const piecesPerOrder = (() => { const ds = Object.values(adInfo); return ds.length && ds[0].perOrder > 0 && ds[0].perPiece > 0 ? ds[0].perOrder / ds[0].perPiece : 1.25; })();
  const opsInfo = {
    perOrder: Math.round(opsPerOrder), perPiece: Math.round(opsPerOrder / piecesPerOrder), spend: Math.round(opsSpend), orders: deliveredLately, days: AD_DAYS,
    byCategory: [...opsByCategory.entries()].map(([category, amount]) => ({ category, amount: Math.round(amount) })).sort((a, b) => b.amount - a.amount)
  };

  // A loan take's ads: its order's ads × its share of the order's pieces of that product.
  const orderPiecesOf = new Map<string, number>();
  for (const t of takes) if (t.main !== false) orderPiecesOf.set(`${t.orderId}|${t.productId}`, (orderPiecesOf.get(`${t.orderId}|${t.productId}`) ?? 0) + t.pieces);
  const deliveredOrderProduct = new Map(orderRows.map((o) => [String(o.id), String(o.product_id ?? "")]));
  const takeAds = (t: LotTake) => {
    if (t.main === false || deliveredOrderProduct.get(t.orderId) !== t.productId) return 0;
    const all = orderPiecesOf.get(`${t.orderId}|${t.productId}`) ?? t.pieces;
    return all > 0 ? (adOrder.get(t.orderId) ?? 0) * (t.pieces / all) : 0;
  };

  const loans = loanRows.map((row) => {
    const id = String(row.id);
    const terms: LoanTerms = {
      id, amount: num(row.amount), receivedOn: String(row.received_on), interestMode: row.interest_mode as InterestMode,
      interestValue: num(row.interest_value), targetTurnovers: num(row.target_turnovers) || 1,
      installments: instRows.filter((i) => String(i.loan_id) === id).map((i) => ({ position: num(i.position), dueOn: String(i.due_on), amount: num(i.amount) })),
      repayments: payRows.filter((p) => String(p.loan_id) === id).map((p) => ({ paidOn: String(p.paid_on), amount: num(p.amount) }))
    };
    const mine = matched.filter((l) => l.loanId === id);
    const summary = summarizeLoan({
      terms, lots: mine, daily: dailySales(takes, id), today, adPerPiece,
      adByRound: takes.filter((t) => t.loanId === id).reduce<Record<number, number>>((m, t) => { const k = t.round ?? 1; m[k] = (m[k] ?? 0) + takeAds(t); return m; }, {}),
      opsByRound: takes.filter((t) => t.loanId === id).reduce<Record<number, number>>((m, t) => { const k = t.round ?? 1; m[k] = (m[k] ?? 0) + takeOps(t); return m; }, {}),
      opsPerPiece: opsPerOrder / piecesPerOrder,
      ownMoney: fundingRows.filter((f) => String(f.loan_id) === id).map((f) => ({ round: num(f.round), amount: num(f.own_money), note: f.note ?? null, byName: f.set_by_name ?? null, at: f.set_at ?? null }))
    });
    const prediction = row.status === "closed" || !mine.some((l) => l.left > 0) ? null : predictLoan({
      lots: mine, sales: history, moves, today, leadDays,
      amount: terms.amount, costOfSold: summary.costOfSold, profitSoFar: summary.profitSoFar, pot: summary.pot, withAgent: summary.withAgent,
      targetTurnovers: terms.targetTurnovers, adPerPiece,
      installments: summary.installments.filter((i) => i.left > 0).map((i) => ({ position: i.position, dueOn: i.dueOn, left: i.left }))
    });
    // Are we on track? Next to these hubs' usual pace for these products.
    const loanAgents = new Set(mine.map((l) => l.agentId));
    const mainIdsHere = new Set(mine.filter((l) => countsAsPiece(l)).map((l) => l.productId));
    const arrived = summary.rounds.reduce<string | null>((m, r) => (r.firstArrived && (!m || r.firstArrived < m) ? r.firstArrived : m), null);
    const NORMAL_DAYS = 28;
    const normalFrom = arrived ? addDays(arrived, -NORMAL_DAYS) : null;
    const before = normalFrom ? history.filter((h) => loanAgents.has(h.agentId) && mainIdsHere.has(h.productId) && h.day >= normalFrom && h.day < arrived!) : [];
    const beforePieces = before.reduce((t, h) => t + h.pieces, 0);
    const usualNet = beforePieces > 0 ? before.reduce((t, h) => t + h.net, 0) / beforePieces : null;
    const lastDue = summary.installments.reduce<string | null>((m, i) => (!m || i.dueOn > m ? i.dueOn : m), null);
    const mineOrders = recentOrders.filter((o) => loanAgents.has(o.agentId) && o.lines.some((l) => mainIdsHere.has(l.productId)));
    const mainPiecesOf = (o: typeof mineOrders[number]) => o.lines.filter((l) => mainIdsHere.has(l.productId)).reduce((t, l) => t + l.pieces, 0);
    const waiting = mineOrders.filter((o) => !FINAL.has(o.status));
    const waitingByStatus = Object.entries(waiting.reduce<Record<string, number>>((m, o) => { m[o.status] = (m[o.status] ?? 0) + 1; return m; }, {}))
      .map(([status, count]) => ({ status, count })).sort((x, y) => y.count - x.count);
    const sinceArrival = arrived ? mineOrders.filter((o) => o.createdOn >= arrived) : [];
    const track = {
      ...onTrack({
        pieces: summary.pieces, sold: summary.sold, firstArrived: arrived, today,
        normalPerDay: beforePieces / NORMAL_DAYS, normalDays: NORMAL_DAYS,
        netPerPiece: summary.netPerPiece ?? usualNet, toPay: summary.toPay, repaid: summary.repaid, lastDue,
        waitingOrders: waiting.length, waitingPieces: waiting.reduce((t, o) => t + mainPiecesOf(o), 0)
      }),
      waitingByStatus,
      newOrders: {
        total: sinceArrival.length,
        delivered: sinceArrival.filter((o) => o.status === "Delivered").length,
        lost: sinceArrival.filter((o) => o.status === "Failed" || o.status === "Cancelled" || o.status === "Returned").length,
        open: sinceArrival.filter((o) => !FINAL.has(o.status)).length
      },
      targetNeedPiecesPerDay: summary.turnForecast.needPiecesPerDay
    };
    // Hub-to-hub waybills out of this loan's hubs since the stock came: loan or old stock?
    const sentOn = arrived ? transfers.filter((t) => loanAgents.has(t.fromAgentId) && t.dispatchedOn >= arrived).map((t) => {
      const mainPieces = t.lines.filter((l) => mainIdsHere.has(l.productId)).reduce((x, l) => x + l.pieces, 0);
      const loanPieces = mine.filter((l) => l.waybillId === t.waybillId && countsAsPiece(l)).reduce((x, l) => x + l.pieces, 0);
      const from = mine.find((l) => l.agentId === t.fromAgentId)?.hubLabel ?? "Hub";
      const mark = choices.get(t.waybillId) ?? null;
      return { waybillId: t.waybillId, sentOn: t.dispatchedOn, receivedOn: t.receivedOn, from, to: t.toLabel, toState: t.toState, mainPieces, loanPieces, choice: mark?.choice ?? null, choiceBy: mark?.byName ?? null, choiceAt: mark?.at ?? null };
    }).filter((t) => t.mainPieces > 0 && (t.loanPieces > 0 || t.choice !== null)).sort((x, y) => x.sentOn.localeCompare(y.sentOn) || x.waybillId.localeCompare(y.waybillId)) : [];
    const loan: LoanRow = {
      id, lender: String(row.lender ?? ""), amount: terms.amount, receivedOn: terms.receivedOn, interestMode: terms.interestMode,
      interestValue: terms.interestValue, interestTotal: num(row.interest_total), targetTurnovers: terms.targetTurnovers,
      note: row.note ? String(row.note) : null, status: row.status === "closed" ? "closed" : "active",
      createdByName: String(row.created_by_name ?? ""), createdAt: String(row.created_at ?? "")
    };
    const ticks = tickRows.filter((t) => String(t.loan_id) === id);
    const own = loanCosts.get(id) ?? {};
    // One row per round x product: each restock can be bought at its own price.
    const productMap = new Map<string, { round: number; productId: string; productName: string; pieces: number; tickedValue: number }>();
    for (const lot of lots.filter((l) => l.loanId === id)) {
      const key = `${lot.round}:${lot.productId}`;
      const p = productMap.get(key) ?? { round: lot.round, productId: lot.productId, productName: lot.productName, pieces: 0, tickedValue: 0 };
      p.pieces += lot.pieces;
      p.tickedValue += lot.pieces * (tickedCost.get(lot) ?? 0);
      productMap.set(key, p);
    }
    const products = [...productMap.values()].map((p) => {
      const tickedCostEach = p.pieces > 0 ? Math.round((p.tickedValue / p.pieces) * 100) / 100 : 0;
      const loanCost = loanCostFor(own, p.round, p.productId);
      const used = loanCost ?? tickedCostEach;
      return { round: p.round, productId: p.productId, productName: p.productName, pieces: p.pieces, systemCost: costOf(p.productId), tickedCost: tickedCostEach, loanCost, usedCost: used, total: Math.round(used * p.pieces) };
    }).sort((a, b) => a.round - b.round || b.total - a.total);
    // Round fees, waybill by waybill: what each waybill cost, and the part this loan carries.
    const PAYER: Record<string, string> = { manager_wallet: "Manager expense wallet", office: "Office", company: "Company account", agent: "Agent" };
    const feeRounds = summary.rounds.map((rd) => {
      const byWaybill = new Map<string, LotResult[]>();
      for (const l of mine.filter((x) => x.round === rd.round)) byWaybill.set(l.waybillId, [...(byWaybill.get(l.waybillId) ?? []), l]);
      const lines = [...byWaybill.entries()].map(([wid, ls]) => {
        const onward = Boolean(ls[0].forwardedFrom);
        const t = transferById.get(wid);
        const w = waybillById.get(wid);
        const loanMain = ls.filter((l) => countsAsPiece(l)).reduce((x, l) => x + l.pieces, 0);
        const onBoardMain = onward
          ? (t?.lines ?? []).filter((x) => mainIds.has(x.productId)).reduce((x, l) => x + l.pieces, 0)
          : waybillItems(w ?? {}).filter((i) => mainIds.has(i.productId)).reduce((x, i) => x + i.quantity, 0);
        const parts = costPartRows.filter((c) => String(c.waybill_id) === wid && num(c.amount) > 0).map((c) => ({
          kind: String(c.kind), amount: num(c.amount), note: c.note ? String(c.note) : null,
          paidBy: c.paid_by === "agent" ? `${labels.agent.get(String(c.paid_by_agent_id ?? ""))?.name ?? "Agent"} (agent)` : c.paid_by ? PAYER[String(c.paid_by)] ?? String(c.paid_by) : null,
          loggedBy: c.logged_by_name ? String(c.logged_by_name) : null
        }));
        return {
          waybillId: wid, leg: onward ? "onward" as const : "first" as const,
          from: onward ? ls[0].forwardedFrom!.hubLabel : "Your store", to: ls[0].hubLabel,
          sentOn: ls[0].dispatchedOn ?? null, receivedOn: ls[0].receivedOn ?? null,
          waybillFee: onward ? num(t?.fee) : num(w?.waybill_fee), loanFee: Math.round(ls.reduce((x, l) => x + l.ownFee, 0)),
          loanPieces: loanMain, onBoardPieces: onBoardMain || loanMain,
          products: ls.map((l) => ({ productName: l.productName, pieces: l.pieces, main: countsAsPiece(l) })),
          parts
        };
      }).sort((a, b) => (a.leg === b.leg ? String(a.sentOn).localeCompare(String(b.sentOn)) : a.leg === "first" ? -1 : 1));
      return { round: rd.round, total: rd.fees, lines };
    });
    // Every sale of loan stock, order by order, with where each naira went (16 Dec 2026).
    const orderById = new Map(orderRows.map((o) => [String(o.id), o]));
    const saleMap = new Map<string, LotTake[]>();
    for (const t of takes) if (t.loanId === id) saleMap.set(t.orderId, [...(saleMap.get(t.orderId) ?? []), t]);
    const sales = [...saleMap.entries()].map(([orderId, ts]) => {
      const o = orderById.get(orderId);
      const lines = ts.map((t) => {
        const ads = takeAds(t);
        const ops = takeOps(t);
        const earned = t.earned, stock = t.cost, fee = t.fee ?? 0;
        return {
          productName: t.productName ?? "", main: t.main !== false, pieces: t.pieces, round: t.round ?? 1, waybillId: t.waybillId,
          earned: Math.round(earned), stock: Math.round(stock), fee: Math.round(fee), ads: Math.round(ads), ops: Math.round(ops), profit: Math.round(earned - stock - fee - ads - ops),
          paidIn: Math.round(t.paidIn ?? 0), withAgent: Math.round(t.withAgent ?? 0), sellDays: t.sellDays ?? null, via: t.via ?? []
        };
      });
      const sum = (k: "earned" | "stock" | "fee" | "ads" | "ops" | "profit" | "paidIn" | "withAgent") => lines.reduce((x, l) => x + l[k], 0);
      const gross = num(o?.amount), agentFee = num(o?.logistics_cost), net = Math.max(0, gross - agentFee);
      return {
        orderId, day: ts[0].day, hub: ts[0].hubLabel ?? "", state: ts[0].state ?? "",
        customer: String(o?.customer ?? "").trim().split(/\s+/)[0] || "", packageName: String(o?.package_name ?? o?.product_name ?? ""),
        gross, agentFee, net,
        // Part of the order's money that was NOT loan stock (other products on the same order).
        notLoan: Math.max(0, Math.round(net - sum("earned"))),
        mainPieces: lines.filter((l) => l.main).reduce((x, l) => x + l.pieces, 0),
        earned: sum("earned"), stock: sum("stock"), fee: sum("fee"), ads: sum("ads"), ops: sum("ops"), profit: sum("profit"),
        paidIn: sum("paidIn"), withAgent: sum("withAgent"), paid: String(o?.remittance_status ?? "") === "Paid",
        rounds: [...new Set(lines.map((l) => l.round))].sort(), sellDays: lines.find((l) => l.main)?.sellDays ?? null,
        via: lines.find((l) => l.main)?.via ?? [], lines,
        adDay: adOrderDay.get(orderId) ?? null
      };
    }).sort((a, b) => b.day.localeCompare(a.day) || b.orderId.localeCompare(a.orderId));
    return {
      loan, summary, prediction, products, track, sentOn, feeRounds, sales, ops: opsInfo,
      ads: [...new Set(mine.filter((l) => l.main !== false).map((l) => l.productId))].map((pid) => ({
        productId: pid, productName: mine.find((l) => l.productId === pid)?.productName ?? "", ...adInfo[pid], perPiece: adPerPiece[pid] ?? 0
      })),
      hubs: hubRows(mine),
      waybills: ticks.map((t) => {
        const w = waybillById.get(String(t.waybill_id));
        const wl = mine.filter((l) => l.waybillId === String(t.waybill_id));
        return {
          waybillId: String(t.waybill_id), round: num(t.round) || 1, found: Boolean(w),
          status: String(w?.status ?? "Missing"), dispatchedOn: w?.dispatched_date ? String(w.dispatched_date) : null,
          receivedOn: w?.received_date ? String(w.received_date) : null,
          hubLabel: wl[0]?.hubLabel ?? "—", state: wl[0]?.state ?? "",
          pieces: wl.reduce((s, l) => s + l.pieces, 0), sold: wl.reduce((s, l) => s + l.sold, 0),
          stockCost: Math.round(wl.reduce((s, l) => s + l.pieces * l.unitCost, 0)), fee: num(w?.waybill_fee),
          products: wl.map((l) => ({ productName: l.productName, pieces: l.pieces, sold: l.sold })),
          addedByName: String(t.added_by_name ?? "")
        };
      }).sort((a, b) => a.round - b.round || String(a.dispatchedOn).localeCompare(String(b.dispatchedOn))),
      repayments: payRows.filter((p) => String(p.loan_id) === id).map((p) => ({
        id: String(p.id), paidOn: String(p.paid_on), amount: num(p.amount), note: p.note ? String(p.note) : null, byName: String(p.created_by_name ?? "")
      }))
    };
  });
  return { ready: true as const, today, loans };
}

/** Waybills to agent hubs that can be ticked to a loan (last `days` days), with any loan already holding them. */
export async function loadWaybillOptions(args: { orgId: string; branchId: string; days: number }) {
  const since = addDays(lagosTodayKey(), -Math.max(7, Math.min(365, args.days)));
  const [wbRes, ticksRes, loansRes] = await Promise.all([
    supabase.from("waybill_records")
      .select("id, product_id, product_name, quantity, items, waybill_fee, status, dispatched_date, received_date, created_at, to_agent_id, to_agent_location_id, to_location, from_location, from_agent_id")
      .eq("org_id", args.orgId).eq("branch_id", args.branchId).not("to_agent_id", "is", null).neq("status", "Cancelled")
      .gte("created_at", `${since}T00:00:00Z`).order("created_at", { ascending: false }).limit(1000),
    supabase.from("loan_waybills").select("waybill_id, loan_id, round").eq("org_id", args.orgId).eq("branch_id", args.branchId).limit(REPORT_ROW_CEILING),
    supabase.from("loans").select("id, lender").eq("org_id", args.orgId).eq("branch_id", args.branchId).limit(500)
  ]);
  if (wbRes.error) throw new Error(`Could not load waybills: ${wbRes.error.message}`);
  if (ticksRes.error) throw new Error(`Could not load ticked waybills: ${ticksRes.error.message}`);
  if (loansRes.error) throw new Error(`Could not load loans: ${loansRes.error.message}`);
  const lenders = new Map(((loansRes.data ?? []) as any[]).map((l) => [String(l.id), String(l.lender)]));
  const tickedBy = new Map(((ticksRes.data ?? []) as any[]).map((t) => [String(t.waybill_id), { loanId: String(t.loan_id), round: num(t.round), lender: lenders.get(String(t.loan_id)) ?? "another loan" }]));
  const rows = (wbRes.data ?? []) as any[];
  const labels = await hubLabels(
    [...new Set(rows.map((w) => String(w.to_agent_id)))],
    [...new Set(rows.map((w) => String(w.to_agent_location_id ?? "")).filter(Boolean))]
  );
  const costs = await loadUnitCosts([...new Set(rows.flatMap((w) => waybillItems(w).map((i) => i.productId)))]);
  return rows.map((w) => {
    const items = waybillItems(w);
    const agent = labels.agent.get(String(w.to_agent_id));
    const loc = w.to_agent_location_id ? labels.location.get(String(w.to_agent_location_id)) : undefined;
    return {
      id: String(w.id), status: String(w.status), dispatchedOn: w.dispatched_date ? String(w.dispatched_date) : String(w.created_at).slice(0, 10),
      receivedOn: w.received_date ? String(w.received_date) : null,
      agentId: String(w.to_agent_id), agentName: agent?.name ?? "Agent", hubName: loc?.name ?? "", state: loc?.state || agent?.state || tidyState(w.to_location),
      from: String(w.from_location ?? ""), fromAgent: Boolean(w.from_agent_id),
      pieces: items.reduce((s, i) => s + i.quantity, 0),
      stockCost: Math.round(items.reduce((s, i) => s + i.quantity * (costs.get(i.productId) ?? 0), 0)),
      fee: num(w.waybill_fee),
      products: items.map((i) => ({ productId: i.productId, productName: i.productName, pieces: i.quantity, unitCost: costs.get(i.productId) ?? 0 })),
      tickedTo: tickedBy.get(String(w.id)) ?? null
    };
  });
}

/** Cost of one piece now, per product on these waybills: frozen on the tick. */
export async function unitCostSnapshot(orgId: string, waybillIds: string[]) {
  const rows = await inChunks<any>(waybillIds, (part) => supabase.from("waybill_records")
    .select("id, product_id, product_name, quantity, items, status, to_agent_id, from_agent_id, branch_id").eq("org_id", orgId).in("id", part), "waybills");
  const costs = await loadUnitCosts([...new Set(rows.flatMap((w) => waybillItems(w).map((i) => i.productId)))]);
  return rows.map((w) => ({
    id: String(w.id), status: String(w.status), toAgent: Boolean(w.to_agent_id), fromAgent: Boolean(w.from_agent_id), branchId: String(w.branch_id ?? ""),
    unitCosts: Object.fromEntries(waybillItems(w).map((i) => [i.productId, costs.get(i.productId) ?? 0]))
  }));
}
