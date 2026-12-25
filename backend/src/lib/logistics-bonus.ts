// ── Logistics weekly bonus: loading, charging, statements (Bright, 2 Dec 2026)
// Rules: logistics-bonus-rules.ts. ₦7,500 a week; every delivered order not
// logged by 8 AM the next working day costs ₦50 per piece of its main
// product, again each working morning until it is logged; waybill follow-up
// fines come off the same bonus; a week below zero is owed into the next.
//
// The late-log charges live in logistics_log_charges, NOT rep_penalties, so
// payroll never takes them off the salary: they only reduce this bonus.
// Waybill fines are rep_penalties; payroll skips them for the bonus person
// (see bonusPayrollFor) so they come off once, here.

import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import {
  DEFAULT_BONUS_SETTINGS, addDays, chargeDays, cleanBonusSettings, deadlineFor, lagosDay, nextWorkingDay, atHourMs, weekStartOf, weekStatements, weeksUpTo,
  type BonusSettings, type WeekStatement
} from "./logistics-bonus-rules.js";
import { noWaybillReturns, reviewWeekProblem, reviewsFor, runWaybillChecks, shapeReview, waybillChecksFor, type ReviewRow, type WaybillCheckRow } from "./inventory-review.js";
import { finePauses, pauseIn } from "./fine-pause.js";

const LOGISTICS_ROLE = "Inventory Manager & Logistics Operations";
export const WAYBILL_PENALTY_TYPE = "waybill_follow_up_miss";
const PAGE = 1000;

export class BonusError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ── Settings and the person ─────────────────────────────────────────────────

export async function bonusSettingsFor(orgId: string): Promise<BonusSettings> {
  const { data, error } = await supabase.from("logistics_bonus_settings").select("*").eq("org_id", orgId).maybeSingle();
  if (error) throw error;
  return data ? cleanBonusSettings(data as any) : { ...DEFAULT_BONUS_SETTINGS };
}

/** The person on the bonus: the one set in Settings, else the only active Inventory & Logistics user (none or several: nobody). */
export async function bonusPersonFor(orgId: string, settings: BonusSettings): Promise<{ id: string; name: string } | null> {
  if (settings.responsibleUserId) {
    const { data, error } = await supabase.from("users").select("id, name, active").eq("org_id", orgId).eq("id", settings.responsibleUserId).maybeSingle();
    if (error) throw error;
    return data && (data as any).active !== false ? { id: String((data as any).id), name: String((data as any).name ?? "") } : null;
  }
  const { data, error } = await supabase.from("users").select("id, name").eq("org_id", orgId).eq("role", LOGISTICS_ROLE).eq("active", true);
  if (error) throw error;
  return (data ?? []).length === 1 ? { id: String((data as any[])[0].id), name: String((data as any[])[0].name ?? "") } : null;
}

export async function saveBonusSettings(orgId: string, byName: string | null, input: Partial<BonusSettings>) {
  const current = await bonusSettingsFor(orgId);
  const next = cleanBonusSettings({ ...current, ...input });
  const { error } = await supabase.from("logistics_bonus_settings").upsert({
    org_id: orgId, weekly_amount: next.weeklyAmount, per_piece: next.perPiece, deadline_hour: next.deadlineHour, charge_hour: next.chargeHour,
    working_days: next.workingDays, days_off: next.daysOff, charges_from: next.chargesFrom, responsible_user_id: next.responsibleUserId,
    stock_check_hour: next.stockCheckHour, stock_check_fix_minutes: next.stockCheckFixMinutes, stock_check_amount: next.stockCheckAmount, stock_check_from: next.stockCheckFrom,
    review_deduction: next.reviewDeduction, review_from: next.reviewFrom, waybill_check_amount: next.waybillCheckAmount, waybill_checks_from: next.waybillChecksFrom,
    updated_by_name: byName, updated_at: new Date().toISOString()
  }, { onConflict: "org_id" });
  if (error) throw error;
  return next;
}

// ── Deliveries ──────────────────────────────────────────────────────────────

type Line = {
  id: string; org_id: string; branch_id: string; order_id: string; product_id: string; product_name_snapshot: string; quantity: number;
  status: string; delivered_at: string; reconciled_at: string | null; updated_at: string | null;
  state_snapshot: string | null; agent_name_snapshot: string | null; issue_note: string | null;
};
const LINE_COLUMNS = "id, org_id, branch_id, order_id, product_id, product_name_snapshot, quantity, status, delivered_at, reconciled_at, updated_at, state_snapshot, agent_name_snapshot, issue_note";

/** Main-product lines delivered on or after `fromDay` (Lagos). Extras on the same order are not charged. */
async function mainLinesSince(orgId: string, fromDay: string): Promise<Line[]> {
  const fromIso = new Date(atHourMs(fromDay, 0)).toISOString();
  const lines: Line[] = [];
  for (let page = 0; page < 200; page += 1) {
    const { data, error } = await supabase.from("delivered_stock_reconciliation_lines").select(LINE_COLUMNS)
      .eq("org_id", orgId).gte("delivered_at", fromIso).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    lines.push(...((data ?? []) as Line[]));
    if ((data ?? []).length < PAGE) break;
  }
  const orderIds = Array.from(new Set(lines.map((line) => line.order_id)));
  const mainOf = new Map<string, string>();
  for (let i = 0; i < orderIds.length; i += 200) {
    const { data, error } = await supabase.from("orders").select("id, product_id").eq("org_id", orgId).in("id", orderIds.slice(i, i + 200));
    if (error) throw error;
    for (const row of (data ?? []) as any[]) mainOf.set(String(row.id), String(row.product_id ?? ""));
  }
  return lines.filter((line) => mainOf.get(line.order_id) === line.product_id);
}

/**
 * When the delivery stopped owing: logged (reconciled), flagged with a written
 * problem (exception), or taken back (voided / reversed). Pending: not yet.
 */
export function handledAt(line: Pick<Line, "status" | "reconciled_at" | "updated_at">): number | null {
  if (line.status === "pending") return null;
  if (line.status === "reconciled" && line.reconciled_at) return Date.parse(line.reconciled_at);
  return line.updated_at ? Date.parse(line.updated_at) : null;
}

// ── The job: write the morning charges ──────────────────────────────────────

async function chargeOrg(orgId: string, nowMs: number) {
  const settings = await bonusSettingsFor(orgId);
  if (lagosDay(nowMs) < settings.chargesFrom) return 0;
  const lines = await mainLinesSince(orgId, settings.chargesFrom);
  const person = await bonusPersonFor(orgId, settings);
  const pauses = await finePauses(orgId);
  const rows = lines.flatMap((line) => {
    const until = Math.min(handledAt(line) ?? nowMs, nowMs);
    return chargeDays(Date.parse(line.delivered_at), until, settings).map((day) => ({
      org_id: orgId, branch_id: line.branch_id, line_id: line.id, order_id: line.order_id, product_id: line.product_id,
      product_name: line.product_name_snapshot ?? "", pieces: Math.max(1, Number(line.quantity) || 1), delivered_at: line.delivered_at,
      charge_date: day, week_start: weekStartOf(day), amount: Math.max(1, Number(line.quantity) || 1) * settings.perPiece,
      user_id: person?.id ?? null, user_name: person?.name ?? "", state: person ? "charged" : "not_charged"
    }));
  }).filter((row) => !pauseIn(pauses, "late_delivery_log", row.charge_date));
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    // Insert-only: a charge already there (or cancelled) is left alone.
    const { data, error } = await supabase.from("logistics_log_charges")
      .upsert(rows.slice(i, i + 500), { onConflict: "line_id,charge_date", ignoreDuplicates: true }).select("id");
    if (error) throw error;
    written += (data ?? []).length;
  }
  return written;
}

export async function runLogisticsBonusJob(nowMs = Date.now()) {
  const { data: orgs, error } = await supabase.from("organizations").select("id");
  if (error) throw error;
  for (const org of (orgs ?? []) as Array<{ id: string }>) {
    try {
      const written = await chargeOrg(org.id, nowMs);
      if (written) logger.info("logistics bonus: late-log charges written", { orgId: org.id, written });
    } catch (jobError: any) {
      logger.error("logistics bonus job failed", { orgId: org.id, error: String(jobError?.message ?? jobError) });
    }
    // Waybill checks (11 Dec 2026): received too fast, entered late, no waybill.
    try {
      const settings = await bonusSettingsFor(org.id);
      const flagged = await runWaybillChecks(org.id, nowMs, settings, await bonusPersonFor(org.id, settings));
      if (flagged) logger.info("logistics bonus: waybill checks flagged", { orgId: org.id, flagged });
    } catch (jobError: any) {
      logger.error("waybill checks job failed", { orgId: org.id, error: String(jobError?.message ?? jobError) });
    }
  }
}

// ── Statements ──────────────────────────────────────────────────────────────

type ChargeRow = {
  id: string; order_id: string; product_name: string; pieces: number; delivered_at: string; charge_date: string; week_start: string;
  amount: number; state: string; decided_by_name: string | null; decision_note: string | null; user_id: string | null;
};

async function chargesFor(orgId: string, userId: string | null, fromWeek: string) {
  const out: ChargeRow[] = [];
  for (let page = 0; page < 100; page += 1) {
    let query = supabase.from("logistics_log_charges")
      .select("id, order_id, product_name, pieces, delivered_at, charge_date, week_start, amount, state, decided_by_name, decision_note, user_id")
      .eq("org_id", orgId).gte("week_start", fromWeek).order("charge_date", { ascending: false }).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (userId) query = query.eq("user_id", userId);
    const { data, error } = await query;
    if (error) throw error;
    out.push(...((data ?? []) as ChargeRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

async function waybillFinesFor(orgId: string, userId: string, fromDay: string) {
  const { data, error } = await supabase.from("waybill_follow_up_misses")
    .select("id, waybill_id, session_date, session_key, amount, state")
    .eq("org_id", orgId).eq("responsible_user_id", userId).eq("state", "charged").gte("session_date", fromDay).limit(5000);
  if (error) throw error;
  return ((data ?? []) as any[]).map((row) => ({
    id: String(row.id), waybillId: String(row.waybill_id), date: String(row.session_date), session: String(row.session_key),
    amount: Number(row.amount ?? 0), weekStart: weekStartOf(String(row.session_date))
  }));
}

function totalsByWeek(charges: ChargeRow[], fines: Array<{ weekStart: string; amount: number }>, stockChecks: StockCheckChargeRow[], waybillChecks: WaybillCheckRow[] = [], reviews: Map<string, ReviewRow> = new Map()) {
  const map = new Map<string, { lateLog: number; waybill: number; stockCheck: number; waybillCheck: number; review: number }>();
  const slot = (week: string) => { if (!map.has(week)) map.set(week, { lateLog: 0, waybill: 0, stockCheck: 0, waybillCheck: 0, review: 0 }); return map.get(week)!; };
  for (const row of waybillChecks) if (row.state === "charged") slot(String(row.week_start)).waybillCheck += Number(row.amount);
  for (const [week, row] of reviews) slot(week).review += Number(row.deduction ?? 0);
  for (const charge of charges) if (charge.state === "charged") slot(String(charge.week_start)).lateLog += Number(charge.amount);
  for (const fine of fines) slot(fine.weekStart).waybill += fine.amount;
  for (const row of stockChecks) if (row.state === "charged") slot(String(row.week_start)).stockCheck += Number(row.amount);
  return map;
}

type StockCheckChargeRow = {
  id: string; hub_label: string; check_date: string; week_start: string; kind: "missed" | "mismatch" | "copied_count"; amount: number; state: string;
  decided_by_name: string | null; decision_note: string | null;
};

async function stockCheckChargesFor(orgId: string, userId: string | null, fromWeek: string) {
  const out: StockCheckChargeRow[] = [];
  for (let page = 0; page < 100; page += 1) {
    let query = supabase.from("stock_check_charges")
      .select("id, hub_label, check_date, week_start, kind, amount, state, decided_by_name, decision_note")
      .eq("org_id", orgId).gte("week_start", fromWeek).order("check_date", { ascending: false }).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (userId) query = query.eq("user_id", userId);
    const { data, error } = await query;
    if (error) throw error;
    out.push(...((data ?? []) as StockCheckChargeRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  // A copied count marked "not fake" is never shown to her: she is only told
  // once a fine is written (Bright, 8 Dec 2026).
  return out.filter((row) => !(row.kind === "copied_count" && row.state === "not_charged"));
}

/** Statements for every week so far, for the bonus person. */
async function statementsFor(orgId: string, settings: BonusSettings, person: { id: string } | null, nowMs: number) {
  const firstWeek = weekStartOf(settings.chargesFrom);
  const charges = await chargesFor(orgId, person?.id ?? null, firstWeek);
  const fines = person ? await waybillFinesFor(orgId, person.id, settings.chargesFrom) : [];
  const stockChecks = await stockCheckChargesFor(orgId, person?.id ?? null, firstWeek);
  const waybillChecks = await waybillChecksFor(orgId, person?.id ?? null, firstWeek);
  const reviews = await reviewsFor(orgId, firstWeek);
  const weeks = lagosDay(nowMs) < firstWeek ? [] : weeksUpTo(settings.chargesFrom, lagosDay(nowMs));
  const reviewFromWeek = weekStartOf(settings.reviewFrom);
  // A week from the review start is only paid once its review is locked
  // (Bright, 11 Dec 2026: the bonus passes through the weekly report).
  const statements = weekStatements(weeks, totalsByWeek(charges, fines, stockChecks, waybillChecks, reviews), settings.weeklyAmount).map((row) => {
    const review = reviews.get(row.weekStart);
    const needsReview = row.weekStart >= reviewFromWeek;
    return { ...row, needsReview, reviewStatus: needsReview ? (review?.status ?? "waiting") : "not_needed", reviewAccuracy: review?.accuracy_score ?? null, reviewSpeed: review?.speed_score ?? null };
  });
  return { charges, fines, stockChecks, waybillChecks, reviews, statements };
}

/** Everything the page shows for one week (default: this week). */
export async function bonusPage(orgId: string, weekStartInput: string | null, nowMs = Date.now(), rangeInput: { from: string; to: string } | null = null) {
  const settings = await bonusSettingsFor(orgId);
  const person = await bonusPersonFor(orgId, settings);
  const today = lagosDay(nowMs);
  const { charges, fines, stockChecks, waybillChecks, reviews, statements } = await statementsFor(orgId, settings, person, nowMs);
  const thisWeek = weekStartOf(today);
  const weekStart = weekStartInput && /^\d{4}-\d{2}-\d{2}$/.test(weekStartInput) ? weekStartOf(weekStartInput) : thisWeek;
  // A date range (Bright, 2 Dec 2026: Today … This Year): the bonus is weekly,
  // so the cards add up every week that touches the range; the charge lists
  // keep only what is dated inside it.
  const range = rangeInput && /^\d{4}-\d{2}-\d{2}$/.test(rangeInput.from) && /^\d{4}-\d{2}-\d{2}$/.test(rangeInput.to)
    ? { from: rangeInput.from <= rangeInput.to ? rangeInput.from : rangeInput.to, to: rangeInput.from <= rangeInput.to ? rangeInput.to : rangeInput.from }
    : { from: weekStart, to: addDays(weekStart, 6) };
  const inWeeks = statements.filter((row) => row.weekEnd >= range.from && row.weekStart <= range.to);
  const single: WeekStatement = statements.find((row) => row.weekStart === weekStart) ?? weekStatements([weekStart], new Map(), settings.weeklyAmount)[0];
  const sumOf = (key: keyof WeekStatement) => inWeeks.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  const statement: WeekStatement = !rangeInput ? single : inWeeks.length === 0
    ? { ...weekStatements([weekStartOf(range.from)], new Map(), settings.weeklyAmount)[0], weekStart: weekStartOf(range.from), weekEnd: addDays(weekStartOf(range.to), 6), bonus: 0, net: 0, payout: 0 }
    : (() => {
      const last = inWeeks[inWeeks.length - 1];
      const payout = inWeeks.reduce((sum, row) => sum + row.payout, 0);
      return {
        weekStart: inWeeks[0].weekStart, weekEnd: last.weekEnd,
        bonus: inWeeks.reduce((sum, row) => sum + row.bonus, 0), broughtForward: inWeeks[0].broughtForward,
        lateLogCharges: inWeeks.reduce((sum, row) => sum + row.lateLogCharges, 0), waybillFines: inWeeks.reduce((sum, row) => sum + row.waybillFines, 0),
        stockCheckCharges: inWeeks.reduce((sum, row) => sum + row.stockCheckCharges, 0),
        waybillCheckFines: sumOf("waybillCheckFines"), reviewDeduction: sumOf("reviewDeduction"),
        net: payout - last.carriedForward, payout, carriedForward: last.carriedForward
      };
    })();
  const inRange = (day: string) => day >= range.from && day <= range.to;

  // Deliveries still waiting to be logged (charged or not yet), oldest first.
  const started = today >= settings.chargesFrom;
  const lines = started ? await mainLinesSince(orgId, settings.chargesFrom) : [];
  const toLog = lines.filter((line) => line.status === "pending").map((line) => {
    const deliveredMs = Date.parse(line.delivered_at);
    const deadline = deadlineFor(deliveredMs, settings);
    const days = chargeDays(deliveredMs, nowMs, settings);
    const pieces = Math.max(1, Number(line.quantity) || 1);
    const nextDay = days.length ? nextWorkingDay(days[days.length - 1], settings) : deadline.dateKey;
    return {
      lineId: line.id, orderId: line.order_id, product: line.product_name_snapshot, pieces, state: line.state_snapshot ?? "", agent: line.agent_name_snapshot ?? "",
      deliveredAt: line.delivered_at, deadlineMs: deadline.ms, late: days.length > 0, daysCharged: days.length,
      chargedSoFar: days.length * pieces * settings.perPiece, nextChargeMs: atHourMs(nextDay, settings.chargeHour), nextChargeAmount: pieces * settings.perPiece
    };
  }).sort((a, b) => a.deadlineMs - b.deadlineMs);
  const flagged = lines.filter((line) => line.status === "exception").map((line) => ({
    lineId: line.id, orderId: line.order_id, product: line.product_name_snapshot, pieces: Math.max(1, Number(line.quantity) || 1),
    note: line.issue_note ?? "", flaggedAt: line.updated_at
  }));

  const weekCharges = charges.filter((row) => (rangeInput ? inRange(String(row.charge_date)) : String(row.week_start) === weekStart)).map((row) => ({
    id: row.id, orderId: row.order_id, product: row.product_name, pieces: Number(row.pieces), date: String(row.charge_date),
    deliveredAt: row.delivered_at, amount: Number(row.amount), state: row.state, decidedByName: row.decided_by_name, note: row.decision_note
  }));
  const weekFines = fines.filter((row) => (rangeInput ? inRange(row.date) : row.weekStart === weekStart));
  const weekStockChecks = stockChecks.filter((row) => (rangeInput ? inRange(String(row.check_date)) : String(row.week_start) === weekStart)).map((row) => ({
    id: row.id, hub: row.hub_label, date: String(row.check_date), kind: row.kind, amount: Number(row.amount), state: row.state,
    decidedByName: row.decided_by_name, note: row.decision_note
  }));

  const weekWaybillChecks = waybillChecks.filter((row) => (rangeInput ? inRange(String(row.flag_date)) : String(row.week_start) === weekStart)).map((row) => ({
    id: row.id, kind: row.kind, waybillId: row.waybill_id, label: row.label, date: String(row.flag_date), amount: Number(row.amount), detail: row.detail ?? {},
    state: row.state, decidedByName: row.decided_by_name, note: row.decision_note
  }));

  return {
    nowMs, today, settings, person, started,
    waybillChecks: weekWaybillChecks,
    review: rangeInput ? null : shapeReview(reviews.get(weekStart)),
    reviewNeeded: !rangeInput && weekStart >= weekStartOf(settings.reviewFrom),
    week: statement,
    range, weekCount: rangeInput ? inWeeks.length : 1,
    weeks: [...(rangeInput ? inWeeks : statements)].reverse(),
    owedNow: statements.length ? statements[statements.length - 1].carriedForward : 0,
    toLog, flagged, charges: weekCharges, waybillFines: weekFines, stockCheckCharges: weekStockChecks,
    // Before the start day: what the first weeks would have looked like is not shown; only the date.
    startsOn: settings.chargesFrom
  };
}

export async function cancelCharge(orgId: string, chargeId: string, owner: { name: string | null }, note: string, table: "logistics_log_charges" | "stock_check_charges" | "waybill_check_flags" = "logistics_log_charges") {
  const { data, error } = await supabase.from(table).select("id, state").eq("org_id", orgId).eq("id", chargeId).maybeSingle();
  if (error) throw error;
  if (!data) throw new BonusError(404, "That charge was not found.");
  if ((data as any).state === "cancelled") return { ok: true };
  const { error: updateError } = await supabase.from(table).update({
    state: "cancelled", decided_by_name: owner.name ?? "Owner", decision_note: note.slice(0, 500), decided_at: new Date().toISOString()
  }).eq("org_id", orgId).eq("id", chargeId);
  if (updateError) throw updateError;
  return { ok: true };
}

// ── Payroll ─────────────────────────────────────────────────────────────────

/**
 * For payroll month `YYYY-MM`: the person on the bonus, what the bonus pays
 * for the weeks whose Saturday falls in that month, and that waybill fines
 * are already inside it (so payroll must not take them off the salary too).
 */
export async function bonusPayrollFor(orgId: string, month: string, nowMs = Date.now()) {
  const settings = await bonusSettingsFor(orgId);
  const person = await bonusPersonFor(orgId, settings);
  if (!person) return null;
  const { statements } = await statementsFor(orgId, settings, person, nowMs);
  const today = lagosDay(nowMs);
  // Only finished weeks pay; this week is still running. From the review
  // start, a week pays only once the Owner has locked its weekly review.
  const finished = statements.filter((row) => row.weekEnd.slice(0, 7) === month && row.weekEnd < today);
  const inMonth = finished.filter((row) => !row.needsReview || row.reviewStatus === "locked");
  return {
    userId: person.id,
    payout: inMonth.reduce((sum, row) => sum + row.payout, 0),
    weeks: inMonth,
    heldWeeks: finished.filter((row) => !inMonth.includes(row)).map((row) => row.weekStart),
    waybillFinesInsideBonusFrom: settings.chargesFrom
  };
}

export { addDays };

// ── Weekly review (Bright, 11 Dec 2026) ─────────────────────────────────────

/** What the Manager / Owner sees to score one week: the scores and what the system found. */
export async function reviewPage(orgId: string, weekInput: string | null, nowMs = Date.now()) {
  const settings = await bonusSettingsFor(orgId);
  const person = await bonusPersonFor(orgId, settings);
  const today = lagosDay(nowMs);
  // Default: the last finished week.
  const weekStart = weekInput && /^\d{4}-\d{2}-\d{2}$/.test(weekInput) ? weekStartOf(weekInput) : addDays(weekStartOf(today), -7);
  const { charges, fines, stockChecks, waybillChecks, reviews, statements } = await statementsFor(orgId, settings, person, nowMs);
  const statement = statements.find((row) => row.weekStart === weekStart) ?? null;
  const inWeek = <T extends { week_start?: string; weekStart?: string }>(row: T) => String(row.week_start ?? row.weekStart) === weekStart;
  const charged = (row: { state?: string }) => row.state === "charged";
  const lateLogs = charges.filter(inWeek).filter(charged);
  const stock = stockChecks.filter(inWeek).filter(charged);
  const wbFines = fines.filter(inWeek);
  const checks = waybillChecks.filter(inWeek);
  const count = (list: Array<{ amount: number | string }>) => ({ count: list.length, amount: list.reduce((sum, row) => sum + Number(row.amount), 0) });
  return {
    nowMs, today, weekStart, weekEnd: addDays(weekStart, 6), person,
    settings: { reviewDeduction: settings.reviewDeduction, reviewFrom: settings.reviewFrom, waybillCheckAmount: settings.waybillCheckAmount, weeklyAmount: settings.weeklyAmount },
    weekProblem: reviewWeekProblem(weekStart, settings, nowMs),
    review: shapeReview(reviews.get(weekStart)),
    statement,
    facts: {
      lateLogs: count(lateLogs),
      stockMissed: count(stock.filter((row) => row.kind === "missed")),
      stockNotFixed: count(stock.filter((row) => row.kind === "mismatch")),
      stockCopied: count(stock.filter((row) => row.kind === "copied_count")),
      waybillFollowUp: count(wbFines),
      tooFast: count(checks.filter(charged).filter((row) => row.kind === "too_fast")),
      lateEntry: count(checks.filter(charged).filter((row) => row.kind === "late_entry")),
      noWaybill: count(checks.filter(charged).filter((row) => row.kind === "no_waybill")),
      returnsNoWaybill: person && weekStart >= weekStartOf(settings.chargesFrom) ? await noWaybillReturns(orgId, person.id, weekStart) : { lines: 0, pieces: 0, hubs: 0 }
    },
    waybillChecks: checks.map((row) => ({ id: row.id, kind: row.kind, waybillId: row.waybill_id, label: row.label, date: String(row.flag_date), amount: Number(row.amount), detail: row.detail ?? {}, state: row.state, decidedByName: row.decided_by_name, note: row.decision_note }))
  };
}
