import { supabase } from "./supabase.js";
import { FIRST_REPORT_WEEK } from "./weekly-report-workflow.js";

/**
 * Deliveries recorded too late for their own week's report (Bright, 29 Oct
 * 2026). An order marked Delivered AFTER the rep sent that week's report, but
 * dated inside that week, was in no report: the sent one did not have it and
 * the next one only takes orders delivered in its own week. One order (paid
 * nothing) was found that way.
 *
 * Such an order is now paid in the rep's NEXT report that has not been sent,
 * marked "lateRecorded" so the breakdown can say why. Once a report carrying
 * it is sent, the order counts as paid and is never offered again.
 */

const SENT = new Set(["submitted", "manager_approved", "owner_approved", "locked"]);

export type LateDelivery = { repId: string; orderId: string; deliveredDate: string; deliveredWeek: string; placedAt?: string | null; recordedAt?: string | null };

const sundayOf = (dateKey: string) => {
  const date = new Date(`${dateKey.slice(0, 10)}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
};
const addDays = (dateKey: string, days: number) => {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/**
 * The week whose bonus pays an order (Bright, 29 Oct 2026). From the week of
 * 25 Oct, an order placed in a week and delivered by that week's report day
 * (the Tuesday after) is paid in its own week; otherwise in the week it was
 * delivered. Same rule as bonusWeekFor in src/pages/weekly-report-model.ts.
 */
export const PAY_BY_REPORT_DAY_FROM = "2026-10-25";
export function bonusWeekFor(placedKey: string | null | undefined, deliveredKey: string | null | undefined): string | null {
  if (!deliveredKey) return null;
  const delivered = deliveredKey.slice(0, 10);
  const deliveredWeek = sundayOf(delivered);
  if (!placedKey) return deliveredWeek;
  const placedWeek = sundayOf(placedKey);
  if (placedWeek >= PAY_BY_REPORT_DAY_FROM && deliveredWeek === addDays(placedWeek, 7) && delivered <= addDays(placedWeek, 9)) return placedWeek;
  return deliveredWeek;
}
/** A Lagos calendar day (YYYY-MM-DD) from a timestamp. */
const lagosDay = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() + 60 * 60 * 1000).toISOString().slice(0, 10) : null);

type ReportRow = { rep_id: string; week_start: string; status: string; orders: any[] | null };
type OrderRow = { id: string | number; assigned_rep_id: string; delivered_date: string; created_at?: string | null };

/**
 * Pure: which delivered orders were missed by every sent report, and the week
 * each one is now paid in (the first week after its delivery whose report the
 * rep has not sent).
 */
export function findLateDeliveries(reports: ReportRow[], orders: OrderRow[]): Array<LateDelivery & { payWeek: string }> {
  const sentWeeks = new Map<string, Set<string>>();
  const paid = new Map<string, Set<string>>();
  for (const report of reports) {
    if (!SENT.has(report.status)) continue;
    const weekEnd = addDays(report.week_start, 6);
    (sentWeeks.get(report.rep_id) ?? sentWeeks.set(report.rep_id, new Set()).get(report.rep_id)!).add(report.week_start);
    const set = paid.get(report.rep_id) ?? paid.set(report.rep_id, new Set()).get(report.rep_id)!;
    for (const order of Array.isArray(report.orders) ? report.orders : []) {
      const delivered = String(order?.deliveredDate ?? "").slice(0, 10);
      const paidHere = order?.status === "Delivered" && delivered !== ""
        && (bonusWeekFor(order?.date ?? null, delivered) === report.week_start || (delivered >= report.week_start && delivered <= weekEnd));
      if (paidHere || order?.lateRecorded) set.add(String(order.id));
    }
  }
  const result: Array<LateDelivery & { payWeek: string }> = [];
  for (const order of orders) {
    const repId = order.assigned_rep_id;
    const deliveredDate = String(order.delivered_date).slice(0, 10);
    // The week that should have paid it (its own week when delivered by its report day).
    const deliveredWeek = bonusWeekFor(lagosDay(order.created_at), deliveredDate) ?? sundayOf(deliveredDate);
    const sent = sentWeeks.get(repId);
    // Its own week not sent yet: that report will take it in the normal way.
    if (!sent?.has(deliveredWeek)) continue;
    if (paid.get(repId)?.has(String(order.id))) continue;
    let payWeek = addDays(deliveredWeek, 7);
    while (sent.has(payWeek)) payWeek = addDays(payWeek, 7);
    result.push({ repId, orderId: String(order.id), deliveredDate, deliveredWeek, payWeek });
  }
  return result;
}

/** The late deliveries paid in this week's reports (all reps, or one). */
export async function lateDeliveriesFor(orgId: string, branchId: string, weekStart: string, repId: string | null = null): Promise<LateDelivery[]> {
  let reportsQuery = supabase.from("rep_weekly_reports").select("rep_id, week_start, status, orders:snapshot->orders")
    .eq("org_id", orgId).eq("branch_id", branchId).gte("week_start", FIRST_REPORT_WEEK).lt("week_start", weekStart);
  let ordersQuery = supabase.from("orders").select("id, assigned_rep_id, delivered_date, created_at").neq("launch_stage", "silent")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("status", "Delivered")
    .gte("delivered_date", FIRST_REPORT_WEEK).lt("delivered_date", weekStart)
    .not("assigned_rep_id", "is", null).or("review_hold.is.null,review_hold.eq.false");
  if (repId) {
    reportsQuery = reportsQuery.eq("rep_id", repId);
    ordersQuery = ordersQuery.eq("assigned_rep_id", repId);
  }
  // This week's own reports too: a rep who already sent this week is past it.
  let thisWeekQuery = supabase.from("rep_weekly_reports").select("rep_id, week_start, status")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart);
  if (repId) thisWeekQuery = thisWeekQuery.eq("rep_id", repId);
  const [reports, orders, thisWeek] = await Promise.all([reportsQuery, ordersQuery.limit(20000), thisWeekQuery]);
  if (reports.error) throw reports.error;
  if (orders.error) throw orders.error;
  if (thisWeek.error) throw thisWeek.error;
  const all = [...(reports.data ?? []) as any[], ...((thisWeek.data ?? []) as any[]).map((row) => ({ ...row, orders: [] }))];
  const late = findLateDeliveries(all, (orders.data ?? []) as any[])
    .filter((item) => item.payWeek === weekStart)
    .map(({ payWeek: _payWeek, ...item }) => item);
  if (late.length === 0) return late;
  // When it was placed and when it was marked Delivered: the second is why
  // its own week's report missed it.
  const ids = late.map((item) => item.orderId);
  const [{ data: placed, error: placedError }, { data: marks, error: marksError }] = await Promise.all([
    supabase.from("orders").select("id, created_at").neq("launch_stage", "silent").eq("org_id", orgId).in("id", ids),
    supabase.from("order_audit").select("order_id, created_at").eq("org_id", orgId).eq("to_status", "Delivered").in("order_id", ids)
  ]);
  if (placedError) throw placedError;
  if (marksError) throw marksError;
  const placedAt = new Map((placed ?? []).map((row: any) => [String(row.id), row.created_at as string]));
  const recordedAt = new Map<string, string>();
  for (const row of (marks ?? []) as any[]) {
    const key = String(row.order_id);
    if (!recordedAt.has(key) || String(row.created_at) > recordedAt.get(key)!) recordedAt.set(key, String(row.created_at));
  }
  return late.map((item) => ({ ...item, placedAt: placedAt.get(item.orderId) ?? null, recordedAt: recordedAt.get(item.orderId) ?? null }));
}

/**
 * Orders paid in a DIFFERENT week from the one bonusWeekFor gives them
 * (Bright, 22 Dec 2026: "fix this loophole"). Two ways that happens:
 *  - a sent report carried it (delivered or recorded after its own week's
 *    report went out): the week of that sent report;
 *  - no sent report has it yet, but its own week is sent: the next week the
 *    rep has not sent (findLateDeliveries).
 * Screens that add up rep bonus by week (Manager Dashboard, Bonus Coach) use
 * this on top of the pay rule, so they land every order in the report that
 * actually pays it. Pure.
 */
export function movedPayWeeks(reports: ReportRow[], orders: OrderRow[]): Record<string, string> {
  const moved: Record<string, string> = {};
  for (const report of reports) {
    if (!SENT.has(report.status)) continue;
    for (const order of Array.isArray(report.orders) ? report.orders : []) {
      const delivered = String(order?.deliveredDate ?? "").slice(0, 10);
      if (order?.status !== "Delivered" || !delivered) continue;
      const ruleWeek = bonusWeekFor(order?.date ?? null, delivered);
      const paidHere = order?.placedThisWeek === false || order?.lateRecorded || ruleWeek === report.week_start;
      if (paidHere && ruleWeek !== report.week_start) moved[String(order.id)] = report.week_start;
    }
  }
  for (const late of findLateDeliveries(reports, orders)) {
    if (!moved[late.orderId]) moved[late.orderId] = late.payWeek;
  }
  return moved;
}

/**
 * Upsell + cross-sell bonus each SENT report pays: { weekStart: { repId: amount } }
 * (Bright, 22 Dec 2026). Screens that show a rep's add-on bonus for a week read
 * this, so they show what the report pays, never a second sum. Pure.
 */
export function paidAddOnsByWeek(reports: Array<{ rep_id: string; week_start: string; status: string; upsell?: unknown; cross?: unknown }>): Record<string, Record<string, number>> {
  const paid: Record<string, Record<string, number>> = {};
  for (const report of reports) {
    if (!SENT.has(report.status)) continue;
    const amount = (Number(report.upsell) || 0) + (Number(report.cross) || 0);
    (paid[report.week_start] ??= {})[report.rep_id] = amount;
  }
  return paid;
}

/**
 * Upsell and cross-sell bonus each SENT report paid on each order it paid:
 * { orderId: { week, upsell, cross } } (Bright, 22 Dec 2026). The manager's
 * growth bonus takes off this, not a second full-rate sum. Pure.
 */
export function paidAddOnsByOrder(reports: ReportRow[]): Record<string, { week: string; upsell: number; cross: number }> {
  const paid: Record<string, { week: string; upsell: number; cross: number }> = {};
  for (const report of reports) {
    if (!SENT.has(report.status)) continue;
    for (const order of Array.isArray(report.orders) ? report.orders : []) {
      const delivered = String(order?.deliveredDate ?? "").slice(0, 10);
      if (order?.status !== "Delivered" || !delivered) continue;
      const paidHere = order?.placedThisWeek === false || order?.lateRecorded || bonusWeekFor(order?.date ?? null, delivered) === report.week_start;
      if (!paidHere) continue;
      paid[String(order.id)] = { week: report.week_start, upsell: Number(order?.upsellBonus) || 0, cross: Number(order?.crossSellBonus) || 0 };
    }
  }
  return paid;
}

/** movedPayWeeks for a branch (all reps, or one), plus what the sent reports paid. */
export async function payWeeksFor(orgId: string, branchId: string, repId: string | null = null): Promise<{ moved: Record<string, string>; paidAddOns: Record<string, Record<string, number>>; paidByOrder: Record<string, { week: string; upsell: number; cross: number }> }> {
  let reportsQuery = supabase.from("rep_weekly_reports").select("rep_id, week_start, status, orders:snapshot->orders, upsell:snapshot->totals->upsellBonus, cross:snapshot->totals->crossSellBonus")
    .eq("org_id", orgId).eq("branch_id", branchId).gte("week_start", FIRST_REPORT_WEEK);
  let ordersQuery = supabase.from("orders").select("id, assigned_rep_id, delivered_date, created_at").neq("launch_stage", "silent")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("status", "Delivered")
    .gte("delivered_date", FIRST_REPORT_WEEK)
    .not("assigned_rep_id", "is", null).or("review_hold.is.null,review_hold.eq.false");
  if (repId) {
    reportsQuery = reportsQuery.eq("rep_id", repId);
    ordersQuery = ordersQuery.eq("assigned_rep_id", repId);
  }
  const [reports, orders] = await Promise.all([reportsQuery, ordersQuery.limit(20000)]);
  if (reports.error) throw reports.error;
  if (orders.error) throw orders.error;
  const rows = (reports.data ?? []) as any[];
  return { moved: movedPayWeeks(rows, (orders.data ?? []) as any[]), paidAddOns: paidAddOnsByWeek(rows), paidByOrder: paidAddOnsByOrder(rows) };
}
