import { Router, type Request } from "express";
import { z } from "zod";
import { humanFieldErrors } from "../lib/validation-message.js";
import { supabase } from "../lib/supabase.js";
import { requireAuth, requireRole, scopeOf } from "../middleware/auth.js";
import { expectedRepIdsForWeek } from "../lib/weekly-report-data.js";
import { approvedPayoutChanges } from "../lib/weekly-payout-changes.js";
import { notifyWeeklyReport } from "../lib/weekly-report-notifications.js";
import { branchFundManagers, loadFundWeek } from "./manager-funds.js";
import { disputesForWeek, logMissesForWeek } from "./log-misses.js";
import { MISSING_FEE_TYPE, missingFeesFor } from "../lib/missing-fee-penalty.js";
import { LATE_SEND_FINE_TYPE, lateSendsFor } from "../lib/late-send.js";
import { appealsForWeek, heldPenaltyIds, undecidedAppealCount } from "./fine-appeals.js";
import { NO_FEE_CHARGE_TYPE, attachDecisions, chargeReason, removeDecision, saveDecision, undecidedFor } from "../lib/review-order-decisions.js";
import { lateDeliveriesFor, payWeeksFor } from "../lib/late-deliveries.js";
import { newRulesPayWeek, newRulesWeekFor } from "../lib/profit-share-pay.js";
import { emptyRepWeek, managerNewRulesSnapshot, withNewRulesPay } from "../lib/profit-share-bonus.js";
import { QUESTION_COLUMNS, mapQuestion, notifyManagers, notifyOwner, openQuestionCount, questionsForWeek, syncAutoQuestions, type QuestionMessage } from "../lib/review-questions.js";
import { addDaysToDateKey, sundayWeekStartForDateKey, lagosDateKey, weekEndFromStart } from "../lib/sales-bonus-engine.js";
import { FIRST_REPORT_WEEK,
  CORRECTION_SECTIONS,
  canChangePayout,
  canManagerAct,
  canOwnerAct,
  canRepSubmit,
  canSubmitToOwner,
  effectiveDueDate,
  payoutChangeProblem,
  previousWeekGate,
  reportDueDate,
  type CompanyReportStatus,
  type RepReportStatus
} from "../lib/weekly-report-workflow.js";
import { reviewBonusesForWeek } from "../lib/customer-reviews.js";
import { finePauseMessage, finePauseOn, lagosToday } from "../lib/fine-pause.js";
import { attachExplanations, saveExplanation, type FlagExplanation } from "../lib/flag-explanations.js";

// Weekly Report approvals (Bright, 1 Oct 2026). See migration 269 and
// lib/weekly-report-workflow.ts for the rules.
//
// ⚠️ THE FIGURES ARE WORKED OUT IN THE BROWSER, the same maths as the Manager
// Dashboard's bonus table (buildManagerBonusRepRows). This route freezes what
// the rep submitted; the review pages recompute live and flag any difference.
// Bright chose that over moving the bonus maths to the server (1 Oct 2026).
const router = Router();
router.use(requireAuth);

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const REVIEWERS = ["Manager", "Admin"] as const;
const LEADERSHIP = ["Owner", "Manager", "Admin"] as const;
// A snapshot is a few hundred orders at most. Anything bigger is a mistake.
const MAX_SNAPSHOT_CHARS = 600_000;

const lagosDayStartIso = (dateKey: string) => new Date(`${dateKey}T00:00:00+01:00`).toISOString();
const lagosDayEndIso = (dateKey: string) => new Date(`${dateKey}T23:59:59.999+01:00`).toISOString();

const weekStartSchema = z.string().regex(DATE_KEY).refine(
  (value) => sundayWeekStartForDateKey(value) === value,
  { message: "The week must start on a Sunday." }
);

const snapshotSchema = z.record(z.string(), z.unknown()).refine(
  (value) => JSON.stringify(value).length <= MAX_SNAPSHOT_CHARS,
  { message: "The report is too large to save." }
);

const correctionBodySchema = z.object({
  weekStart: weekStartSchema,
  section: z.enum(CORRECTION_SECTIONS as [string, ...string[]]),
  problem: z.string().trim().min(3, "Say what the problem is.").max(300),
  comment: z.string().trim().min(3, "Add a comment.").max(2000),
  orderRef: z.string().trim().max(60).optional(),
  // The owner can return the week over one Funds & Expenses entry.
  fundTransactionId: z.string().uuid().optional(),
  // The owner's return can name the reps whose bonus needs correcting. Only
  // those go back for the manager to approve again; the rest stay approved.
  repIds: z.array(z.string().uuid()).max(200).optional()
});

/** Every manager wallet's money side for the week (only the ones with anything in them). */
async function fundsForWeek(orgId: string, branchId: string, weekStart: string) {
  const managers = await branchFundManagers(orgId, branchId);
  const weeks = await Promise.all(managers.map(async (manager) => ({ manager, fund: await loadFundWeek(orgId, branchId, manager.id, weekStart) })));
  return weeks.filter((item) => item.fund.hasActivity);
}

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

const requireBranch = (req: Request) => {
  const branchId = req.user!.branchId;
  if (!branchId) throw httpError(400, "Open a branch first.");
  return branchId;
};

async function audit(req: Request, entry: {
  branchId: string;
  weekStart: string;
  action: string;
  repReportId?: string | null;
  companyReportId?: string | null;
  repId?: string | null;
  detail?: Record<string, unknown> | null;
}) {
  const { error } = await supabase.from("weekly_report_audit").insert({
    org_id: req.user!.orgId,
    branch_id: entry.branchId,
    week_start: entry.weekStart,
    rep_report_id: entry.repReportId ?? null,
    company_report_id: entry.companyReportId ?? null,
    rep_id: entry.repId ?? null,
    actor_id: req.user!.id,
    actor_name: req.user!.name ?? null,
    actor_role: req.user!.role,
    action: entry.action,
    detail: entry.detail ?? null
  });
  if (error) throw error;
}

const REP_COLUMNS = "id, rep_id, week_start, status, snapshot, rep_note, submit_count, submitted_at, manager_reviewed_by, manager_reviewed_at, owner_approved_by, owner_approved_at, locked_at, created_at, updated_at";
const COMPANY_COLUMNS = "id, week_start, status, manager_note, owner_note, company_snapshot, manager_bonus_snapshot, submit_count, submitted_by, submitted_at, locked_by, locked_at, reopened_by, reopened_at, reopen_reason, created_at, updated_at";
const CORRECTION_COLUMNS = "id, week_start, rep_report_id, company_report_id, fund_transaction_id, kind, section, problem, comment, order_ref, raised_by, raised_by_name, raised_by_role, status, response, resolved_by, resolved_at, created_at";
const AUDIT_COLUMNS = "id, week_start, rep_report_id, company_report_id, rep_id, actor_id, actor_name, actor_role, action, detail, created_at";

const BONUS_QUERY_COLUMNS = "id, rep_id, week_start, order_refs, rep_message, check_verdict, check_result, sent_despite_accurate, status, manager_response, correction_amount, correction_week_start, resolved_by, resolved_by_name, resolved_at, created_at";

const mapBonusQuery = (row: any) => ({
  id: row.id,
  repId: row.rep_id,
  weekStart: row.week_start,
  orderRefs: row.order_refs ?? [],
  repMessage: row.rep_message ?? null,
  checkVerdict: row.check_verdict,
  checkResult: row.check_result ?? {},
  sentDespiteAccurate: !!row.sent_despite_accurate,
  status: row.status,
  managerResponse: row.manager_response ?? null,
  correctionAmount: Number(row.correction_amount ?? 0),
  correctionWeekStart: row.correction_week_start ?? null,
  resolvedBy: row.resolved_by ?? null,
  resolvedByName: row.resolved_by_name ?? null,
  resolvedAt: row.resolved_at ?? null,
  createdAt: row.created_at
});

const mapRep = (row: any) => row ? ({
  id: row.id,
  repId: row.rep_id,
  weekStart: row.week_start,
  status: row.status as RepReportStatus,
  snapshot: row.snapshot ?? null,
  repNote: row.rep_note ?? null,
  submitCount: Number(row.submit_count ?? 0),
  submittedAt: row.submitted_at ?? null,
  managerReviewedBy: row.manager_reviewed_by ?? null,
  managerReviewedAt: row.manager_reviewed_at ?? null,
  ownerApprovedBy: row.owner_approved_by ?? null,
  ownerApprovedAt: row.owner_approved_at ?? null,
  lockedAt: row.locked_at ?? null,
  updatedAt: row.updated_at ?? null
}) : null;

const mapCompany = (row: any) => row ? ({
  id: row.id,
  weekStart: row.week_start,
  status: row.status as CompanyReportStatus,
  managerNote: row.manager_note ?? null,
  ownerNote: row.owner_note ?? null,
  companySnapshot: row.company_snapshot ?? null,
  managerBonusSnapshot: row.manager_bonus_snapshot ?? null,
  submitCount: Number(row.submit_count ?? 0),
  submittedBy: row.submitted_by ?? null,
  submittedAt: row.submitted_at ?? null,
  lockedBy: row.locked_by ?? null,
  lockedAt: row.locked_at ?? null,
  reopenedBy: row.reopened_by ?? null,
  reopenedAt: row.reopened_at ?? null,
  reopenReason: row.reopen_reason ?? null
}) : null;

const mapCorrection = (row: any) => ({
  id: row.id,
  weekStart: row.week_start,
  repReportId: row.rep_report_id ?? null,
  companyReportId: row.company_report_id ?? null,
  kind: row.kind,
  section: row.fund_transaction_id ? "funds" : row.section,
  fundTransactionId: row.fund_transaction_id ?? null,
  problem: row.problem,
  comment: row.comment,
  orderRef: row.order_ref ?? null,
  raisedBy: row.raised_by ?? null,
  raisedByName: row.raised_by_name ?? null,
  raisedByRole: row.raised_by_role ?? null,
  status: row.status,
  response: row.response ?? null,
  resolvedBy: row.resolved_by ?? null,
  resolvedAt: row.resolved_at ?? null,
  createdAt: row.created_at
});

const mapAudit = (row: any) => ({
  id: row.id,
  weekStart: row.week_start,
  repReportId: row.rep_report_id ?? null,
  companyReportId: row.company_report_id ?? null,
  repId: row.rep_id ?? null,
  actorId: row.actor_id ?? null,
  actorName: row.actor_name ?? null,
  actorRole: row.actor_role ?? null,
  action: row.action,
  detail: row.detail ?? null,
  createdAt: row.created_at
});

async function loadRepReport(orgId: string, branchId: string, repId: string, weekStart: string) {
  const { data, error } = await supabase
    .from("rep_weekly_reports")
    .select(REP_COLUMNS)
    .eq("org_id", orgId)
    .eq("branch_id", branchId)
    .eq("rep_id", repId)
    .eq("week_start", weekStart)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function loadCompanyReport(orgId: string, branchId: string, weekStart: string) {
  const { data, error } = await supabase
    .from("company_weekly_reports")
    .select(COMPANY_COLUMNS)
    .eq("org_id", orgId)
    .eq("branch_id", branchId)
    .eq("week_start", weekStart)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function ensureCompanyReport(orgId: string, branchId: string, weekStart: string) {
  const existing = await loadCompanyReport(orgId, branchId, weekStart);
  if (existing) return existing;
  const { data, error } = await supabase
    .from("company_weekly_reports")
    .upsert({ org_id: orgId, branch_id: branchId, week_start: weekStart }, { onConflict: "branch_id,week_start", ignoreDuplicates: true })
    .select(COMPANY_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data ?? await loadCompanyReport(orgId, branchId, weekStart);
}

async function ensureRepReport(orgId: string, branchId: string, repId: string, weekStart: string) {
  const existing = await loadRepReport(orgId, branchId, repId, weekStart);
  if (existing) return existing;
  const { data, error } = await supabase
    .from("rep_weekly_reports")
    .upsert({ org_id: orgId, branch_id: branchId, rep_id: repId, week_start: weekStart }, { onConflict: "branch_id,rep_id,week_start", ignoreDuplicates: true })
    .select(REP_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data ?? await loadRepReport(orgId, branchId, repId, weekStart);
}

/**
 * Orders changed after the rep submitted. The owner's red flags list these:
 * a figure frozen at submit can be wrong if an order moved afterwards.
 */
async function ordersEditedAfterSubmit(orgId: string, reports: any[]) {
  const results: Array<{ repId: string; orderId: string; editedAt: string; what: string; by: string | null }> = [];
  // ⚠️ All reports and chunks at once (12 Oct 2026). This ran one report after
  // another, and each database call costs ~175 ms from the server, so a week of
  // four reports spent well over a second here before the page could load.
  const jobs: Array<Promise<void>> = [];
  for (const report of reports) {
    if (!report.submitted_at) continue;
    const orderIds: string[] = Array.isArray(report.snapshot?.orderIds)
      ? report.snapshot.orderIds.map((id: unknown) => String(id)).slice(0, 2000)
      : [];
    for (let index = 0; index < orderIds.length; index += 150) {
      const chunk = orderIds.slice(index, index + 150);
      jobs.push((async () => {
        const [{ data: edits, error: editsError }, { data: statusChanges, error: statusError }] = await Promise.all([
          supabase.from("order_field_edits").select("order_id, field_name, changed_by_name, created_at")
            .eq("org_id", orgId).in("order_id", chunk).gt("created_at", report.submitted_at).limit(1000),
          supabase.from("order_audit").select("order_id, from_status, to_status, created_at")
            .eq("org_id", orgId).in("order_id", chunk).gt("created_at", report.submitted_at).limit(1000)
        ]);
        if (editsError) throw editsError;
        if (statusError) throw statusError;
        for (const row of edits ?? []) {
          results.push({ repId: report.rep_id, orderId: row.order_id, editedAt: row.created_at, what: `${row.field_name} changed`, by: row.changed_by_name ?? null });
        }
        for (const row of statusChanges ?? []) {
          if (row.from_status === row.to_status) continue;
          results.push({ repId: report.rep_id, orderId: row.order_id, editedAt: row.created_at, what: `Status ${row.from_status ?? "?"} → ${row.to_status ?? "?"}`, by: null });
        }
      })());
    }
  }
  await Promise.all(jobs);
  return results.sort((a, b) => b.editedAt.localeCompare(a.editedAt));
}

/**
 * Fines for the week: by the week they were charged for when the fine says
 * (week_start), else by the day they were logged. Served from here because the browser only loads penalties for admins - a
 * rep's own report would otherwise show no deduction and then disagree with
 * the manager's view of the same week.
 */
async function finesForWeek(orgId: string, repIds: string[] | null, weekStart: string) {
  // A fine that says which week it is for (late send / no fee, charged at the
  // review AFTER the week) counts in that week; others by the day logged.
  // Without this the charge missed its own week and hit the next one instead.
  const [forWeek, loggedInWeek] = await Promise.all([
    finesQuery(orgId, repIds).eq("week_start", weekStart),
    finesQuery(orgId, repIds).is("week_start", null)
      .gte("created_at", lagosDayStartIso(weekStart))
      .lte("created_at", lagosDayEndIso(weekEndFromStart(weekStart)))
  ]);
  if (forWeek.error) throw forWeek.error;
  if (loggedInWeek.error) throw loggedInWeek.error;
  const data = [...(forWeek.data ?? []), ...(loggedInWeek.data ?? [])]
    .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
  return finesOut(orgId, data);
}

function finesQuery(orgId: string, repIds: string[] | null) {
  let query = supabase.from("rep_penalties")
    .select("id, rep_id, type, amount, reason, remove_all_bonuses, created_at")
    .eq("org_id", orgId)
    // Missed follow-up fines are counted by the day they were MISSED (from
    // follow_up_misses), not the day the Owner approved them - so their
    // rep_penalties rows are left out here or they would count twice.
    .neq("type", "follow_up_miss")
    // The old automatic missing delivery fee charges (stopped 23 Oct 2026)
    // stay out of the rep's fines so the reports they were on do not change.
    .neq("type", MISSING_FEE_TYPE)
    .order("created_at", { ascending: true })
    .limit(2000);
  if (repIds) query = query.in("rep_id", repIds);
  return query;
}

async function finesOut(orgId: string, data: any[]) {
  // A fine under appeal is not deducted until it is decided (Bright, 4 Nov 2026).
  const held = await heldPenaltyIds(orgId, (data ?? []).map((row: any) => String(row.id)));
  return (data ?? []).filter((row: any) => !held.has(String(row.id))).map((row: any) => ({
    id: row.id,
    repId: row.rep_id,
    label: [row.type === LATE_SEND_FINE_TYPE ? "Late order send" : row.type === NO_FEE_CHARGE_TYPE ? "No delivery fee" : row.type === "call_recorder_off" ? "Call recorder off" : row.type, row.reason].filter(Boolean).join(" - ") + (row.remove_all_bonuses ? " (removes all bonuses at payroll)" : ""),
    amount: Number(row.amount ?? 0),
    date: String(row.created_at ?? "").slice(0, 10)
  }));
}

/**
 * Reading "my report": a Sales Rep, or the Owner/Admin using View As on one.
 * requireRole checks the REAL role, so with it the Owner previewing a rep got
 * "Requires one of: Sales Rep" (Bright, 1 Oct 2026). Reads go through
 * scopeOf(req), the same effective user every other rep screen uses. Writes
 * stay real-rep only: a preview is read-only.
 */
export function requireScopedRep(req: Request, res: any, next: () => void) {
  if (scopeOf(req).role !== "Sales Rep") {
    res.status(403).json({ error: "Only a sales rep has a weekly report." });
    return;
  }
  next();
}

/**
 * Fines still owed from last week: the previous week's report froze how much
 * was left over after the bonus hit N0 (Bright: "carry the rest to next week").
 * Read from what the rep submitted, so a figure the manager approved never moves.
 */
async function carriedFinesFor(orgId: string, branchId: string, repIds: string[] | null, weekStart: string) {
  let query = supabase.from("rep_weekly_reports").select("rep_id, status, snapshot")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", addDaysToDateKey(weekStart, -7)).neq("status", "draft");
  if (repIds) query = query.in("rep_id", repIds);
  const { data, error } = await query;
  if (error) throw error;
  const out: Record<string, number> = {};
  for (const row of data ?? []) {
    const unpaid = Number((row.snapshot as any)?.totals?.unpaidFines ?? 0);
    if (unpaid > 0) out[row.rep_id] = unpaid;
  }
  return out;
}

/** Bonus corrections paid IN this week (from resolved bonus queries). */
async function adjustmentsForWeek(orgId: string, branchId: string, repIds: string[] | null, weekStart: string) {
  let query = supabase.from("weekly_bonus_queries")
    .select("id, rep_id, week_start, correction_amount, manager_response")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("status", "corrected").eq("correction_week_start", weekStart)
    .order("resolved_at", { ascending: true });
  if (repIds) query = query.in("rep_id", repIds);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map((row: any) => ({
    id: row.id,
    repId: row.rep_id,
    label: `Bonus correction for week of ${row.week_start}${row.manager_response ? ` - ${row.manager_response}` : ""}`,
    amount: Number(row.correction_amount ?? 0)
  }));
}

// ── The manager's change to a rep's payout (Bright, 11 Oct 2026) ───────────
// See migration 299. The rep's submitted figure stays as it is; the change
// sits beside it. system_amount is read from the report on the SERVER, never
// taken from the browser.

const PAYOUT_COLUMNS = "id, rep_id, rep_report_id, week_start, system_amount, amount, reason, changed_by, changed_by_name, changed_by_role, created_at, updated_at";

const mapPayoutChange = (row: any) => ({
  id: row.id,
  repId: row.rep_id,
  repReportId: row.rep_report_id,
  weekStart: row.week_start,
  systemAmount: Number(row.system_amount ?? 0),
  amount: Number(row.amount ?? 0),
  reason: row.reason ?? "",
  changedBy: row.changed_by ?? null,
  changedByName: row.changed_by_name ?? null,
  changedByRole: row.changed_by_role ?? null,
  changedAt: row.updated_at ?? row.created_at
});

async function payoutChangesForWeek(orgId: string, branchId: string, repIds: string[] | null, weekStart: string) {
  let query = supabase.from("weekly_report_payout_changes").select(PAYOUT_COLUMNS)
    .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart);
  if (repIds) query = query.in("rep_id", repIds);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(mapPayoutChange);
}

/**
 * Whether a rep may send this week's report yet, and the day it is due.
 * Last week must have been sent to the owner first; a rep who had to wait for
 * that gets until the end of the next day (see previousWeekGate, effectiveDueDate).
 */
async function sendGateFor(orgId: string, branchId: string, weekStart: string) {
  const previousStart = addDaysToDateKey(weekStart, -7);
  if (previousStart < FIRST_REPORT_WEEK) return { blocked: false, message: null as string | null, dueDate: reportDueDate(weekStart) };
  const [previous, expected, firstSent] = await Promise.all([
    loadCompanyReport(orgId, branchId, previousStart),
    expectedRepIdsForWeek(orgId, branchId, previousStart),
    supabase.from("weekly_report_audit").select("created_at")
      .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", previousStart).eq("action", "company_submitted")
      .order("created_at", { ascending: true }).limit(1)
  ]);
  if (firstSent.error) throw firstSent.error;
  const verdict = previousWeekGate({
    weekStart,
    previousExpectedReps: expected.length,
    previousSubmitCount: Number(previous?.submit_count ?? 0)
  });
  const sentAt = firstSent.data?.[0]?.created_at ?? previous?.submitted_at ?? null;
  return {
    blocked: !verdict.ok,
    message: verdict.ok ? null : verdict.error,
    dueDate: effectiveDueDate(weekStart, verdict.ok && sentAt ? lagosDateKey(sentAt) : null)
  };
}

/**
 * Weeks whose reps have sent their reports but which have not gone to the
 * owner yet (Bright, 12 Oct 2026). The review page opens on the most recent
 * week, so an Admin sat on a week nobody had submitted - no Approve anywhere -
 * while four reports waited in the week before. The page now says which weeks
 * are waiting, whichever week is on screen.
 */
async function waitingWeeksFor(orgId: string, branchId: string) {
  const [{ data: reports, error: reportsError }, { data: companies, error: companiesError }] = await Promise.all([
    supabase.from("rep_weekly_reports").select("week_start, status")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("week_start", FIRST_REPORT_WEEK)
      .in("status", ["submitted", "returned", "manager_approved"]).limit(2000),
    supabase.from("company_weekly_reports").select("week_start, status")
      .eq("org_id", orgId).eq("branch_id", branchId).gte("week_start", FIRST_REPORT_WEEK).limit(500)
  ]);
  if (reportsError) throw reportsError;
  if (companiesError) throw companiesError;
  const sent = new Set((companies ?? []).filter((row: any) => row.status === "submitted_to_owner" || row.status === "locked").map((row: any) => row.week_start as string));
  const byWeek = new Map<string, { weekStart: string; toApprove: number; approved: number; returned: number }>();
  for (const row of reports ?? []) {
    if (sent.has(row.week_start)) continue;
    const entry = byWeek.get(row.week_start) ?? { weekStart: row.week_start as string, toApprove: 0, approved: 0, returned: 0 };
    if (row.status === "submitted") entry.toApprove += 1;
    else if (row.status === "manager_approved") entry.approved += 1;
    else entry.returned += 1;
    byWeek.set(row.week_start, entry);
  }
  return Array.from(byWeek.values()).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

const sendError = (res: any, error: any, fallback: string) => {
  res.status(error?.status ?? 500).json({ error: error?.message ?? fallback });
};

// ── The rep's flagged orders (Bright, 28 Dec 2026) ─────────────────────────
// Late-send and no-fee orders are charged at the manager's review, after the
// rep sends the report. The rep sees them during the week and can explain each
// one before sending. Orders the manager chose not to charge are left out,
// as the review window promises.

export type RepFlaggedOrder = {
  kind: "late_send" | "missing_fee";
  orderId: string;
  customer: string;
  product: string;
  /** Late send: when it reached the rep. No fee: the delivery day. */
  when: string;
  detail: string;
  charged: number | null;
  explanation: FlagExplanation | null;
};

async function flaggedOrdersFor(orgId: string, repId: string, weekStart: string): Promise<RepFlaggedOrder[]> {
  const [missingFees, lateSends] = await Promise.all([missingFeesFor(orgId, weekStart), lateSendsFor(orgId, weekStart)]);
  const fees = missingFees[repId] ? { [repId]: missingFees[repId] } : {};
  const late = lateSends[repId] ? { [repId]: lateSends[repId] } : {};
  await attachDecisions(orgId, fees as any, late as any);
  await attachExplanations(orgId, fees as any, late as any);
  const out: RepFlaggedOrder[] = [];
  for (const order of (late[repId]?.orders ?? []) as any[]) {
    if (order.decision?.decision === "skipped") continue;
    const minutes = Math.round(Number(order.workingMinutesLate ?? order.minutesLate ?? 0));
    out.push({
      kind: "late_send", orderId: String(order.orderId), customer: String(order.customer ?? ""), product: String(order.product ?? ""),
      when: String(order.arrivedAt ?? ""),
      detail: order.sentAt ? `Sent out ${minutes} min late (working time)` : "Not sent out yet",
      charged: order.decision?.decision === "charged" ? Number(order.decision.amount ?? 0) : null,
      explanation: order.repExplanation ?? null
    });
  }
  for (const order of (fees[repId]?.orders ?? []) as any[]) {
    if (order.decision?.decision === "skipped") continue;
    out.push({
      kind: "missing_fee", orderId: String(order.orderId), customer: String(order.customer ?? ""), product: String(order.product ?? ""),
      when: String(order.deliveredDate ?? ""),
      detail: "Delivered with no delivery fee recorded",
      charged: order.decision?.decision === "charged" ? Number(order.decision.amount ?? 0) : null,
      explanation: order.repExplanation ?? null
    });
  }
  return out;
}

// ── Sales Rep: my report ─────────────────────────────────────────────────────

router.get("/mine", requireScopedRep, async (req, res) => {
  const parsed = z.object({ weekStart: weekStartSchema.optional() }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = scopeOf(req).id;
    const weekStart = parsed.data.weekStart ?? sundayWeekStartForDateKey(lagosDateKey());
    const [report, company, fines, previousFines, adjustments, previousAdjustments, bonusQueries, payoutChanges, gate] = await Promise.all([
      loadRepReport(orgId, branchId, repId, weekStart),
      loadCompanyReport(orgId, branchId, weekStart),
      finesForWeek(orgId, [repId], weekStart),
      finesForWeek(orgId, [repId], addDaysToDateKey(weekStart, -7)),
      adjustmentsForWeek(orgId, branchId, [repId], weekStart),
      adjustmentsForWeek(orgId, branchId, [repId], addDaysToDateKey(weekStart, -7)),
      supabase.from("weekly_bonus_queries").select(BONUS_QUERY_COLUMNS)
        .eq("org_id", orgId).eq("branch_id", branchId).eq("rep_id", repId)
        .order("created_at", { ascending: false }).limit(50),
      payoutChangesForWeek(orgId, branchId, [repId], weekStart),
      sendGateFor(orgId, branchId, weekStart)
    ]);
    if (bonusQueries.error) throw bonusQueries.error;
    const [logMisses, previousLogMisses, logMissDisputes, carried, lateDeliveries, fineAppeals, reviewBonuses, previousReviewBonuses, flaggedOrders] = await Promise.all([
      logMissesForWeek(orgId, [repId], weekStart),
      logMissesForWeek(orgId, [repId], addDaysToDateKey(weekStart, -7)),
      disputesForWeek(orgId, branchId, [repId], weekStart),
      carriedFinesFor(orgId, branchId, [repId], weekStart),
      lateDeliveriesFor(orgId, branchId, weekStart, repId),
      appealsForWeek(orgId, branchId, [repId], weekStart),
      // Customer review bonus, paid in the week the review was approved (migration 329).
      reviewBonusesForWeek(orgId, branchId, [repId], weekStart),
      reviewBonusesForWeek(orgId, branchId, [repId], addDaysToDateKey(weekStart, -7)),
      flaggedOrdersFor(orgId, repId, weekStart)
    ]);
    // New bonus rules (step 3): this rep's money for the week, when the week is paid on them.
    const newRulesWeek = await newRulesWeekFor(orgId, branchId, weekStart, repId);
    const [corrections, auditRows] = report
      ? await Promise.all([
          supabase.from("weekly_report_corrections").select(CORRECTION_COLUMNS)
            .eq("org_id", orgId).eq("rep_report_id", report.id).order("created_at", { ascending: true }),
          supabase.from("weekly_report_audit").select(AUDIT_COLUMNS)
            .eq("org_id", orgId).eq("rep_report_id", report.id).order("created_at", { ascending: true })
        ])
      : [{ data: [], error: null }, { data: [], error: null }];
    if (corrections.error) throw corrections.error;
    if (auditRows.error) throw auditRows.error;
    res.json({
      weekStart,
      weekEnd: weekEndFromStart(weekStart),
      report: mapRep(report),
      companyStatus: (company?.status ?? "open") as CompanyReportStatus,
      fines,
      previousFines,
      adjustments,
      previousAdjustments,
      reviewBonuses,
      previousReviewBonuses,
      bonusQueries: (bonusQueries.data ?? []).map(mapBonusQuery),
      logMisses,
      previousLogMisses,
      logMissDisputes,
      fineAppeals,
      carriedFines: carried[repId] ?? 0,
      // The manager's change to this rep's payout, if any. Shown to the rep
      // with its reason, so the amount on their report is the amount they get.
      payoutChange: payoutChanges[0] ?? null,
      // Delivered too late for their own week's sent report: paid in this one.
      lateDeliveries,
      // Orders that may be charged at the review, so the rep can explain them first.
      flaggedOrders,
      // Paid on the new bonus rules (weeks from 3 Jan 2027, Owner switch on): this rep's money only.
      newRules: newRulesWeek ? { reps: newRulesWeek.reps.filter((row) => row.repId === repId) } : null,
      // Last week must reach the owner before this one can be sent.
      gate,
      // Flags are for the owner. The rep sees returns, not flags.
      corrections: (corrections.data ?? []).filter((row: any) => row.kind === "return").map(mapCorrection),
      audit: (auditRows.data ?? []).filter((row: any) => row.action !== "rep_flagged").map(mapAudit)
    });
  } catch (error: any) {
    sendError(res, error, "Could not load your weekly report.");
  }
});

router.post("/mine/flag-explanation", requireRole("Sales Rep"), async (req, res) => {
  const parsed = z.object({
    weekStart: weekStartSchema,
    kind: z.enum(["late_send", "missing_fee"]),
    orderId: z.string().trim().min(1).max(40),
    explanation: z.string().trim().min(5, "Say what happened, in at least 5 letters.").max(1000)
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, kind, orderId, explanation } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = req.user!.id;
    const company = await loadCompanyReport(orgId, branchId, weekStart);
    if (company?.status === "submitted_to_owner" || company?.status === "locked") throw httpError(409, "This week is already with the owner, so it can no longer be explained here.");
    const listed = (await flaggedOrdersFor(orgId, repId, weekStart)).find((order) => order.kind === kind && order.orderId === orderId);
    if (!listed) throw httpError(404, `Order #${orderId} is not on your list for this week. Reload the page.`);
    if (listed.charged !== null) throw httpError(409, "Your manager already charged this order. Appeal the fine under My Fines instead.");
    await saveExplanation({ orgId, branchId, weekStart, repId, kind, orderId, text: explanation });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not save your explanation.");
  }
});

router.get("/mine/history", requireScopedRep, async (req, res) => {
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = scopeOf(req).id;
    const { data, error } = await supabase
      .from("rep_weekly_reports")
      .select(REP_COLUMNS)
      .eq("org_id", orgId)
      .eq("branch_id", branchId)
      .eq("rep_id", repId)
      .order("week_start", { ascending: false })
      .limit(104);
    if (error) throw error;
    const ids = (data ?? []).map((row: any) => row.id);
    const { data: openReturns, error: returnsError } = ids.length > 0
      ? await supabase.from("weekly_report_corrections").select("rep_report_id")
          .eq("org_id", orgId).in("rep_report_id", ids).eq("kind", "return").eq("status", "open")
      : { data: [], error: null };
    if (returnsError) throw returnsError;
    const openByReport = new Map<string, number>();
    for (const row of openReturns ?? []) openByReport.set(row.rep_report_id, (openByReport.get(row.rep_report_id) ?? 0) + 1);
    const { data: changes, error: changesError } = ids.length > 0
      ? await supabase.from("weekly_report_payout_changes").select(PAYOUT_COLUMNS).eq("org_id", orgId).eq("rep_id", repId).in("rep_report_id", ids)
      : { data: [], error: null };
    if (changesError) throw changesError;
    const changeByReport = new Map((changes ?? []).map((row: any) => [row.rep_report_id, mapPayoutChange(row)]));
    res.json({
      rows: (data ?? []).map((row: any) => ({ ...mapRep(row), openReturns: openByReport.get(row.id) ?? 0, payoutChange: changeByReport.get(row.id) ?? null }))
    });
  } catch (error: any) {
    sendError(res, error, "Could not load your report history.");
  }
});

const SubmitMineSchema = z.object({
  weekStart: weekStartSchema,
  snapshot: snapshotSchema,
  note: z.string().trim().max(500).optional(),
  responses: z.array(z.object({ correctionId: z.string().uuid(), response: z.string().trim().min(2).max(2000) })).optional()
});

router.post("/mine/submit", requireRole("Sales Rep"), async (req, res) => {
  const parsed = SubmitMineSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, snapshot, note, responses = [] } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const today = lagosDateKey();
    // Reports open on the TUESDAY after the week (Bright, 1 Oct 2026), so the
    // weekend's orders are attended to before the week is reported. Due by
    // the end of that Tuesday; later is allowed but recorded as late.
    const existing = await loadRepReport(orgId, branchId, req.user!.id, weekStart);
    if (weekStart < FIRST_REPORT_WEEK && existing?.status !== "returned") {
      throw httpError(400, "Weekly reports start with the week of 27 Sept - 3 Oct 2026. Earlier weeks are already settled, so there is nothing to submit.");
    }
    const opensOn = reportDueDate(weekStart);
    if (today < opensOn) throw httpError(400, `This week's report opens on Tuesday ${opensOn}. Submit it that day.`);
    // Last week must be with the owner first (Bright, 11 Oct 2026). Answering
    // a report the manager returned is not a new report, so it is not held.
    const gate = await sendGateFor(orgId, branchId, weekStart);
    if (gate.blocked && existing?.status !== "returned") throw httpError(409, gate.message ?? "Last week's report has not been sent to the owner yet.");
    // A rep who had to wait for that gets until the end of the next day.
    const dueDate = gate.dueDate;
    const late = today > dueDate;

    const company = await loadCompanyReport(orgId, branchId, weekStart);
    const report = await ensureRepReport(orgId, branchId, req.user!.id, weekStart);
    if (!report) throw httpError(500, "Could not start your report.");
    const verdict = canRepSubmit(report.status, company?.status ?? null);
    if (!verdict.ok) throw httpError(409, verdict.error);

    // A returned report needs an answer to every open return before it goes back.
    const { data: openReturns, error: openError } = await supabase
      .from("weekly_report_corrections").select("id")
      .eq("org_id", orgId).eq("rep_report_id", report.id).eq("kind", "return").eq("status", "open");
    if (openError) throw openError;
    const responseById = new Map(responses.map((item) => [item.correctionId, item.response]));
    const unanswered = (openReturns ?? []).filter((row: any) => !responseById.get(row.id));
    if (unanswered.length > 0) {
      throw httpError(400, `Answer the manager's ${unanswered.length === 1 ? "comment" : `${unanswered.length} comments`} before you resubmit.`);
    }

    // A report built before the rep's orders had loaded goes out as all zeros
    // (Esther, week of 6 Dec 2026: 52 orders, sent with none). Refuse it.
    if ((snapshot as any)?.repId && (snapshot as any).repId !== req.user!.id) throw httpError(400, "These figures are for another rep. Refresh and send again.");
    if ((snapshot as any)?.weekStart && (snapshot as any).weekStart !== weekStart) throw httpError(400, "These figures are for another week. Refresh and send again.");
    const sentOrders = Number((snapshot as any)?.totals?.orders ?? 0) + (Array.isArray((snapshot as any)?.orders) ? (snapshot as any).orders.length : 0);
    if (sentOrders === 0) {
      const { count, error: countError } = await supabase.from("orders").select("id", { count: "exact", head: true })
        .eq("org_id", orgId).eq("branch_id", branchId).eq("assigned_rep_id", req.user!.id).eq("review_hold", false)
        .gte("created_at", lagosDayStartIso(weekStart))
        .lte("created_at", lagosDayEndIso(weekEndFromStart(weekStart)));
      if (countError) throw countError;
      if ((count ?? 0) > 0) {
        throw httpError(409, `Your report shows no orders, but you have ${count} order${count === 1 ? "" : "s"} this week. Your orders had not finished loading. Refresh the page, wait a moment, and send again.`);
      }
    }

    // Weeks paid on the new bonus rules: the server works out the bonus
    // itself and freezes that, whatever the browser sent (step 3, 2 Jan 2027).
    const payWeek = await newRulesPayWeek(orgId, branchId, weekStart, req.user!.id);
    const money = payWeek ? payWeek.reps.find((row) => row.repId === req.user!.id) ?? emptyRepWeek(req.user!.id, String((snapshot as any)?.repName ?? "")) : null;
    const frozenSnapshot = money && (snapshot as any)?.totals ? withNewRulesPay(snapshot as any, money) : snapshot;

    const now = new Date().toISOString();
    const isResubmit = report.status === "returned";
    const { data: updated, error: updateError } = await supabase
      .from("rep_weekly_reports")
      .update({
        status: "submitted",
        snapshot: frozenSnapshot,
        rep_note: note ?? null,
        submit_count: Number(report.submit_count ?? 0) + 1,
        submitted_at: now,
        manager_reviewed_by: null,
        manager_reviewed_at: null,
        updated_at: now
      })
      .eq("id", report.id)
      .eq("status", report.status)
      .select("id");
    if (updateError) throw updateError;
    if (!updated || updated.length === 0) throw httpError(409, "Your report changed while you were submitting. Reload and try again.");

    for (const row of openReturns ?? []) {
      const { error: resolveError } = await supabase.from("weekly_report_corrections")
        .update({ status: "resolved", response: responseById.get(row.id), resolved_by: req.user!.id, resolved_at: now })
        .eq("id", row.id).eq("status", "open");
      if (resolveError) throw resolveError;
    }
    // A payout change was made against the figures the rep sent before. New
    // figures need a fresh look, so the old change does not carry over.
    if (isResubmit) {
      const { data: dropped, error: dropError } = await supabase.from("weekly_report_payout_changes")
        .delete().eq("org_id", orgId).eq("rep_report_id", report.id).select("amount, system_amount, reason");
      if (dropError) throw dropError;
      for (const row of dropped ?? []) {
        await audit(req, {
          branchId, weekStart, action: "payout_change_removed", repReportId: report.id, repId: req.user!.id,
          detail: { systemAmount: Number(row.system_amount), amount: Number(row.amount), reason: row.reason, why: "The rep resubmitted the report, so the change must be made again on the new figures." }
        });
      }
    }

    const totals = (frozenSnapshot as any)?.totals ?? {};
    await audit(req, {
      branchId, weekStart, action: isResubmit ? "rep_resubmitted" : "rep_submitted",
      repReportId: report.id, repId: req.user!.id,
      detail: {
        orders: totals.orders ?? null,
        delivered: totals.delivered ?? null,
        deliveryRate: totals.deliveryRate ?? null,
        finalBonus: totals.finalBonus ?? null,
        note: note ?? null,
        answered: (openReturns ?? []).length,
        dueDate,
        late: isResubmit ? false : late
      }
    });
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "rep_submitted", repId: req.user!.id, repName: req.user!.name ?? "A sales rep", resubmitted: isResubmit, late: !isResubmit && late });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not submit your weekly report.");
  }
});

// ── Bonus queries (Bright, 1 Oct 2026) ─────────────────────────────────────
// The rep's "Check My Bonus" runs in the browser (the bonus maths lives
// there, see the header note). Its result is posted here:
// - verdict "issues"                 -> a query goes to the manager
// - verdict "accurate"               -> recorded in the audit trail only...
// - "accurate" + sendDespiteAccurate -> ...unless the rep still disagrees and
//                                       gives a reason; the query is marked so.

const CheckFindingSchema = z.object({
  level: z.enum(["issue", "info", "ok"]),
  text: z.string().max(400),
  orderId: z.string().max(60).optional()
});

const BonusQuerySchema = z.object({
  weekStart: weekStartSchema,
  orderRefs: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  message: z.string().trim().max(1000).optional(),
  check: z.object({
    verdict: z.enum(["accurate", "issues"]),
    findings: z.array(CheckFindingSchema).max(200),
    checkedFinalBonus: z.number().optional()
  }),
  sendDespiteAccurate: z.boolean().optional()
});

router.post("/mine/bonus-queries", requireRole("Sales Rep"), async (req, res) => {
  const parsed = BonusQuerySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, orderRefs, message, check, sendDespiteAccurate } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const checkResult = { ...check, checkedAt: new Date().toISOString() };

    if (check.verdict === "accurate" && !sendDespiteAccurate) {
      await audit(req, { branchId, weekStart, action: "bonus_check_accurate", repId: req.user!.id, detail: { orderRefs, findings: check.findings.length } });
      res.json({ sent: false });
      return;
    }
    if (check.verdict === "accurate" && (!message || message.length < 5)) {
      throw httpError(400, "Say why you still think your bonus is wrong.");
    }

    const { data: row, error } = await supabase.from("weekly_bonus_queries").insert({
      org_id: orgId,
      branch_id: branchId,
      rep_id: req.user!.id,
      week_start: weekStart,
      order_refs: orderRefs,
      rep_message: message || null,
      check_verdict: check.verdict,
      check_result: checkResult,
      sent_despite_accurate: check.verdict === "accurate"
    }).select("id").single();
    if (error) throw error;
    await audit(req, {
      branchId, weekStart, action: "bonus_query_opened", repId: req.user!.id,
      detail: { queryId: row.id, verdict: check.verdict, orderRefs, note: message || null, issues: check.findings.filter((f) => f.level === "issue").length }
    });
    void notifyWeeklyReport(orgId, branchId, weekStart, {
      kind: "bonus_query_opened",
      repName: req.user!.name ?? "A sales rep",
      despiteAccurate: check.verdict === "accurate",
      findings: check.findings.filter((f) => f.level === "issue").length
    });
    res.status(201).json({ sent: true, id: row.id });
  } catch (error: any) {
    sendError(res, error, "Could not send your bonus query.");
  }
});

const ResolveQuerySchema = z.object({
  outcome: z.enum(["corrected", "no_change"]),
  response: z.string().trim().min(3, "Tell the rep what you found.").max(1000),
  amount: z.number().positive().max(10_000_000).optional()
}).refine((value) => value.outcome !== "corrected" || (value.amount ?? 0) > 0, { message: "Enter the amount to add." });

router.post("/bonus-queries/:id/resolve", requireRole("Manager", "Admin", "Owner"), async (req, res) => {
  const parsed = ResolveQuerySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { outcome, response, amount } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const { data: query, error: loadError } = await supabase.from("weekly_bonus_queries").select(BONUS_QUERY_COLUMNS)
      .eq("id", String(req.params.id)).eq("org_id", orgId).eq("branch_id", branchId).maybeSingle();
    if (loadError) throw loadError;
    if (!query) throw httpError(404, "That bonus query was not found.");
    if (query.status !== "open") throw httpError(409, "This bonus query has already been answered.");

    // A correction is never written into a locked week: it is paid with the
    // week that is running now, and shows on that week's report.
    const paidWeekStart = outcome === "corrected" ? sundayWeekStartForDateKey(lagosDateKey()) : null;
    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("weekly_bonus_queries").update({
      status: outcome,
      manager_response: response,
      correction_amount: outcome === "corrected" ? amount : 0,
      correction_week_start: paidWeekStart,
      resolved_by: req.user!.id,
      resolved_by_name: req.user!.name ?? null,
      resolved_at: now,
      updated_at: now
    }).eq("id", query.id).eq("status", "open").select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This bonus query changed while you were answering it. Reload and try again.");

    await audit(req, {
      branchId, weekStart: query.week_start, action: "bonus_query_resolved", repId: query.rep_id,
      detail: { queryId: query.id, outcome, amount: outcome === "corrected" ? amount : 0, paidWeekStart, note: response }
    });
    void notifyWeeklyReport(orgId, branchId, query.week_start, {
      kind: "bonus_query_resolved", repId: query.rep_id, corrected: outcome === "corrected", amount: amount ?? 0, paidWeekStart
    });
    res.json({ ok: true, paidWeekStart });
  } catch (error: any) {
    sendError(res, error, "Could not answer this bonus query.");
  }
});

// ── Manager / Admin / Owner: the week ────────────────────────────────────────

// Orders paid in another week than the pay rule gives (carried by a sent
// report, or waiting for the next unsent one): { orderId: weekStart }. The
// Manager Dashboard and Bonus Coach apply it so their weeks equal the reports.
router.get("/pay-weeks", requireRole(...LEADERSHIP), async (req, res) => {
  try {
    res.json(await payWeeksFor(req.user!.orgId, requireBranch(req)));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load which week pays each order." });
  }
});
router.get("/mine/pay-weeks", requireScopedRep, async (req, res) => {
  try {
    res.json(await payWeeksFor(req.user!.orgId, requireBranch(req), scopeOf(req).id));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load which week pays each order." });
  }
});

router.get("/week", requireRole(...LEADERSHIP), async (req, res) => {
  const parsed = z.object({ weekStart: weekStartSchema.optional() }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const weekStart = parsed.data.weekStart ?? sundayWeekStartForDateKey(lagosDateKey());
    // ⚠️ EVERYTHING AT ONCE (12 Oct 2026). Half of this used to run one call
    // after another once the first batch finished - missed logs for two weeks,
    // disputes, carried fines, funds, waiting weeks, edits after submit - and
    // the page took 7-8 seconds to answer. They do not depend on each other.
    const repReportsQuery = supabase.from("rep_weekly_reports").select(REP_COLUMNS).eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart);
    const [company, repReports, corrections, auditRows, expectedRepIds, fines, previousFines, adjustments, previousAdjustments, bonusQueries, payoutChanges, gate,
      editedAfterSubmit, waitingWeeks, logMisses, previousLogMisses, logMissDisputes, carriedFines, funds, missingFees, lateSends] = await Promise.all([
      loadCompanyReport(orgId, branchId, weekStart),
      repReportsQuery,
      supabase.from("weekly_report_corrections").select(CORRECTION_COLUMNS).eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).order("created_at", { ascending: true }),
      supabase.from("weekly_report_audit").select(AUDIT_COLUMNS).eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).order("created_at", { ascending: true }),
      expectedRepIdsForWeek(orgId, branchId, weekStart),
      finesForWeek(orgId, null, weekStart),
      finesForWeek(orgId, null, addDaysToDateKey(weekStart, -7)),
      adjustmentsForWeek(orgId, branchId, null, weekStart),
      adjustmentsForWeek(orgId, branchId, null, addDaysToDateKey(weekStart, -7)),
      // Every open query, plus this week's answered ones.
      supabase.from("weekly_bonus_queries").select(BONUS_QUERY_COLUMNS)
        .eq("org_id", orgId).eq("branch_id", branchId)
        .or(`status.eq.open,week_start.eq.${weekStart},correction_week_start.eq.${weekStart}`)
        .order("created_at", { ascending: false }).limit(200),
      payoutChangesForWeek(orgId, branchId, null, weekStart),
      sendGateFor(orgId, branchId, weekStart),
      // Needs the reports, so it reads them itself rather than wait for the batch.
      supabase.from("rep_weekly_reports").select("rep_id, submitted_at, snapshot").eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart)
        .then(({ data, error }) => { if (error) throw error; return ordersEditedAfterSubmit(orgId, data ?? []); }),
      waitingWeeksFor(orgId, branchId),
      logMissesForWeek(orgId, null, weekStart),
      logMissesForWeek(orgId, null, addDaysToDateKey(weekStart, -7)),
      disputesForWeek(orgId, branchId, null, weekStart),
      carriedFinesFor(orgId, branchId, null, weekStart),
      fundsForWeek(orgId, branchId, weekStart),
      missingFeesFor(orgId, weekStart),
      lateSendsFor(orgId, weekStart)
    ]);
    if (repReports.error) throw repReports.error;
    if (bonusQueries.error) throw bonusQueries.error;
    if (corrections.error) throw corrections.error;
    if (auditRows.error) throw auditRows.error;
    // Each listed order's charge / skip (or null = still to decide).
    const orderDecisionsReady = await attachDecisions(orgId, missingFees, lateSends);
    // What each rep wrote about the order, shown beside Charge / Don't charge.
    await attachExplanations(orgId, missingFees as any, lateSends as any);
    // Questions to the manager (29 Oct 2026). Protohub raises its own while the
    // week is with the manager; null = the table is not on this database yet.
    if (!company || company.status === "open" || company.status === "returned_to_manager") {
      await syncAutoQuestions(orgId, branchId, weekStart, (repReports.data ?? []) as any[], payoutChanges);
    }
    const [questions, lateDeliveries, fineAppeals, reviewBonuses, previousReviewBonuses] = await Promise.all([
      questionsForWeek(orgId, branchId, weekStart),
      // Delivered too late for their own week's sent report: paid in this one.
      lateDeliveriesFor(orgId, branchId, weekStart),
      appealsForWeek(orgId, branchId, null, weekStart),
      reviewBonusesForWeek(orgId, branchId, null, weekStart),
      reviewBonusesForWeek(orgId, branchId, null, addDaysToDateKey(weekStart, -7))
    ]);
    res.json({
      weekStart,
      weekEnd: weekEndFromStart(weekStart),
      company: mapCompany(company),
      repReports: (repReports.data ?? []).map(mapRep),
      corrections: (corrections.data ?? []).map(mapCorrection),
      audit: (auditRows.data ?? []).map(mapAudit),
      expectedRepIds,
      editedAfterSubmit,
      fines,
      previousFines,
      adjustments,
      previousAdjustments,
      reviewBonuses,
      previousReviewBonuses,
      bonusQueries: (bonusQueries.data ?? []).map(mapBonusQuery),
      payoutChanges,
      gate,
      waitingWeeks,
      logMisses,
      previousLogMisses,
      logMissDisputes,
      fineAppeals,
      carriedFines,
      // Leadership only - never sent on /mine. A list to act on, not a charge.
      missingFees,
      // Orders not sent out in 15 working minutes, and any fine already added for them.
      lateSends,
      orderDecisionsReady,
      questions: questions ?? [],
      questionsReady: questions !== null,
      lateDeliveries,
      // Paid on the new bonus rules (weeks from 3 Jan 2027, Owner switch on): every rep's money.
      newRules: await newRulesWeekFor(orgId, branchId, weekStart),
      funds: funds.map(({ manager, fund }) => ({
        managerId: manager.id,
        managerName: manager.name,
        totals: fund.totals,
        readiness: fund.readiness,
        locked: fund.locked,
        varianceExplanation: fund.week?.variance_explanation ?? null,
        notes: fund.week?.notes ?? null,
        returned: fund.rows.filter((row: any) => row.status === "returned").length
      }))
    });
  } catch (error: any) {
    sendError(res, error, "Could not load this week's reports.");
  }
});

router.get("/history", requireRole(...LEADERSHIP), async (req, res) => {
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const [{ data: companies, error: companyError }, { data: reps, error: repError }] = await Promise.all([
      supabase.from("company_weekly_reports").select(COMPANY_COLUMNS).eq("org_id", orgId).eq("branch_id", branchId)
        .order("week_start", { ascending: false }).limit(104),
      supabase.from("rep_weekly_reports").select("week_start, status").eq("org_id", orgId).eq("branch_id", branchId)
        .order("week_start", { ascending: false }).limit(2000)
    ]);
    if (companyError) throw companyError;
    if (repError) throw repError;
    const byWeek = new Map<string, Record<string, number>>();
    for (const row of reps ?? []) {
      const counts = byWeek.get(row.week_start) ?? {};
      counts[row.status] = (counts[row.status] ?? 0) + 1;
      byWeek.set(row.week_start, counts);
    }
    const weeks = new Set<string>([...(companies ?? []).map((row: any) => row.week_start), ...byWeek.keys()]);
    const companyByWeek = new Map((companies ?? []).map((row: any) => [row.week_start, row]));
    res.json({
      rows: Array.from(weeks).sort((a, b) => b.localeCompare(a)).map((week) => ({
        weekStart: week,
        weekEnd: weekEndFromStart(week),
        company: mapCompany(companyByWeek.get(week) ?? null),
        repStatusCounts: byWeek.get(week) ?? {}
      }))
    });
  } catch (error: any) {
    sendError(res, error, "Could not load the report history.");
  }
});

const RepActionSchema = z.object({ weekStart: weekStartSchema, note: z.string().trim().max(1000).optional() });

// ── Re-work sent figures for the new delivery-rate rule (Bright, 14 Oct 2026)
// The weekly rate rule was brought back to the week of 4 Oct after reps had
// sent that week. Bright chose to update those reports rather than make each
// rep resend: the browser works the report out again under the new rule and
// sends it here, once per report. Only for that week, only while the week is
// still with the manager, and only for a report not yet worked out under the
// rule (no bonusBeforeRateCut). The old figures stay in the audit trail.
//
// Same route, week of 18 Oct (Bright, 29 Oct 2026): the upgrade ladder paid
// every step on top of the steps below (2 upgrades = ₦800 + ₦1,600). Bright
// chose to correct last week only. A report counts as re-worked once its
// figures carry upgradeLadder "highest_step".
const REWORK_WEEKS: Record<string, { done: (snapshot: any) => boolean; label: string; why: string; keepRepIds?: string[] }> = {
  "2026-10-04": {
    done: (snapshot) => snapshot?.totals?.bonusBeforeRateCut !== undefined && snapshot?.totals?.bonusBeforeRateCut !== null,
    label: "the new delivery-rate rule",
    why: "New weekly delivery-rate rule brought back to this week (Bright, 14 Oct 2026)"
  },
  "2026-10-18": {
    // Re-worked once for the upgrade ladder (29 Oct) and again for the weekly
    // delivery bonus, which Bright started from this week (30 Oct 2026).
    done: (snapshot) => snapshot?.upgradeLadder === "highest_step" && snapshot?.deliveryBonusRule === 2,
    label: "the corrected upgrade ladder and the weekly delivery bonus",
    why: "Upgrade ladder paid only the highest step (29 Oct 2026); weekly delivery bonus ₦400 / ₦300 per delivered order from this week (Bright, 30 Oct 2026)",
    // Bright, 29 Oct 2026: leave this rep's week as sent; the corrected
    // ladder counts for her from the week of 25 Oct.
    keepRepIds: ["def73b93-5e07-47f6-b935-f7590f820aa4"]
  }
};
const ReworkSchema = z.object({ weekStart: weekStartSchema, snapshot: snapshotSchema });
router.post("/rep/:repId/rework-figures", requireRole("Owner", ...REVIEWERS), async (req, res) => {
  const parsed = ReworkSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, snapshot } = parsed.data;
  try {
    const rework = REWORK_WEEKS[weekStart];
    if (!rework) throw httpError(400, "Only the weeks of 4 Oct and 18 Oct are re-worked.");
    if (rework.keepRepIds?.includes(String(req.params.repId))) { res.json({ ok: true, already: true }); return; }
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = String(req.params.repId);
    const [report, company] = await Promise.all([loadRepReport(orgId, branchId, repId, weekStart), loadCompanyReport(orgId, branchId, weekStart)]);
    if (!report || (report.status !== "submitted" && report.status !== "manager_approved")) throw httpError(409, "This report is not waiting with the manager.");
    if (company && company.status !== "open" && company.status !== "returned_to_manager") throw httpError(409, "This week is already with the owner.");
    const oldTotals = ((report.snapshot as any)?.totals ?? {}) as Record<string, unknown>;
    const newTotals = ((snapshot as any)?.totals ?? {}) as Record<string, unknown>;
    if (rework.done(report.snapshot)) { res.json({ ok: true, already: true }); return; }
    if (!rework.done(snapshot)) throw httpError(400, `These figures were not worked out under ${rework.label}.`);
    if ((snapshot as any)?.repId !== repId || (snapshot as any)?.weekStart !== weekStart) throw httpError(400, "These figures are for another rep or week.");

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("rep_weekly_reports")
      .update({ snapshot, updated_at: now })
      .eq("id", report.id).in("status", ["submitted", "manager_approved"]).select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This report changed. Reload and try again.");
    // A payout change was made on the old figures; like a resend, it does not carry over.
    const { data: dropped, error: dropError } = await supabase.from("weekly_report_payout_changes")
      .delete().eq("org_id", orgId).eq("rep_report_id", report.id).select("amount, system_amount, reason");
    if (dropError) throw dropError;
    for (const row of dropped ?? []) {
      await audit(req, {
        branchId, weekStart, action: "payout_change_removed", repReportId: report.id, repId,
        detail: { systemAmount: Number(row.system_amount), amount: Number(row.amount), reason: row.reason, why: `The figures were re-worked for ${rework.label}, so the change must be made again.` }
      });
    }
    await audit(req, {
      branchId, weekStart, action: "figures_reworked", repReportId: report.id, repId,
      detail: {
        why: rework.why,
        before: { baseBonus: oldTotals.baseBonus ?? null, upsellBonus: oldTotals.upsellBonus ?? null, crossSellBonus: oldTotals.crossSellBonus ?? null, finalBonus: oldTotals.finalBonus ?? null },
        after: { baseBonus: newTotals.baseBonus ?? null, upsellBonus: newTotals.upsellBonus ?? null, crossSellBonus: newTotals.crossSellBonus ?? null, finalBonus: newTotals.finalBonus ?? null, rateCut: newTotals.rateCut ?? null }
      }
    });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not re-work these figures.");
  }
});

router.post("/rep/:repId/approve", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = RepActionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, note } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = String(req.params.repId);
    const [report, company] = await Promise.all([
      loadRepReport(orgId, branchId, repId, weekStart),
      loadCompanyReport(orgId, branchId, weekStart)
    ]);
    const verdict = canManagerAct("approve", report?.status ?? null, company?.status ?? null);
    if (!verdict.ok || !report) throw httpError(409, verdict.ok ? "The rep has not submitted this report yet." : verdict.error);
    // Every "No fee" and "Late send" order must be charged or skipped first (Bright, 28 Oct 2026).
    const [missingFees, lateSends] = await Promise.all([missingFeesFor(orgId, weekStart), lateSendsFor(orgId, weekStart)]);
    const ready = await attachDecisions(orgId, missingFees, lateSends);
    const undecided = ready ? undecidedFor(repId, missingFees, lateSends) : [];
    if (undecided.length > 0) {
      throw httpError(409, `${undecided.length} order${undecided.length === 1 ? " needs" : "s need"} your decision first (charge or don't charge): ${undecided.map((item) => `#${item.orderId}`).join(", ")}.`);
    }

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("rep_weekly_reports")
      .update({ status: "manager_approved", manager_reviewed_by: req.user!.id, manager_reviewed_at: now, updated_at: now })
      .eq("id", report.id).eq("status", "submitted").select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This report changed while you were approving it. Reload and try again.");
    await audit(req, { branchId, weekStart, action: "manager_approved", repReportId: report.id, repId, detail: { note: note ?? null } });
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "manager_approved", repId });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not approve this report.");
  }
});

router.post("/rep/:repId/return", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = correctionBodySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, section, problem, comment, orderRef } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = String(req.params.repId);
    const [report, company] = await Promise.all([
      loadRepReport(orgId, branchId, repId, weekStart),
      loadCompanyReport(orgId, branchId, weekStart)
    ]);
    const verdict = canManagerAct("return", report?.status ?? null, company?.status ?? null);
    if (!verdict.ok || !report) throw httpError(409, verdict.ok ? "The rep has not submitted this report yet." : verdict.error);

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("rep_weekly_reports")
      .update({ status: "returned", manager_reviewed_by: req.user!.id, manager_reviewed_at: now, updated_at: now })
      .eq("id", report.id).eq("status", report.status).select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This report changed while you were returning it. Reload and try again.");

    const { data: correction, error: correctionError } = await supabase.from("weekly_report_corrections").insert({
      org_id: orgId, branch_id: branchId, week_start: weekStart, rep_report_id: report.id,
      kind: "return", section, problem, comment, order_ref: orderRef || null,
      raised_by: req.user!.id, raised_by_name: req.user!.name ?? null, raised_by_role: req.user!.role
    }).select("id").single();
    if (correctionError) throw correctionError;
    await audit(req, {
      branchId, weekStart, action: "manager_returned", repReportId: report.id, repId,
      detail: { correctionId: correction.id, section, problem, comment, orderRef: orderRef || null, previousStatus: report.status }
    });
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "manager_returned", repId, problem, orderRef: orderRef || null });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not return this report.");
  }
});

router.post("/rep/:repId/flag", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = correctionBodySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, section, problem, comment, orderRef } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = String(req.params.repId);
    const company = await loadCompanyReport(orgId, branchId, weekStart);
    const existing = await loadRepReport(orgId, branchId, repId, weekStart);
    const verdict = canManagerAct("flag", existing?.status ?? null, company?.status ?? null);
    if (!verdict.ok) throw httpError(409, verdict.error);
    const report = existing ?? await ensureRepReport(orgId, branchId, repId, weekStart);
    if (!report) throw httpError(500, "Could not open this rep's report.");

    const { data: correction, error } = await supabase.from("weekly_report_corrections").insert({
      org_id: orgId, branch_id: branchId, week_start: weekStart, rep_report_id: report.id,
      kind: "flag", section, problem, comment, order_ref: orderRef || null,
      raised_by: req.user!.id, raised_by_name: req.user!.name ?? null, raised_by_role: req.user!.role
    }).select("id").single();
    if (error) throw error;
    await audit(req, {
      branchId, weekStart, action: "rep_flagged", repReportId: report.id, repId,
      detail: { correctionId: correction.id, section, problem, comment, orderRef: orderRef || null }
    });
    const { data: flaggedRep } = await supabase.from("users").select("name").eq("id", repId).eq("org_id", orgId).maybeSingle();
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "rep_flagged", repName: flaggedRep?.name ?? "a rep", problem });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not flag this report.");
  }
});

const CompanySubmitSchema = z.object({
  weekStart: weekStartSchema,
  managerNote: z.string().trim().max(500).optional(),
  companySnapshot: snapshotSchema,
  managerBonusSnapshot: snapshotSchema.nullable().optional(),
  responses: z.array(z.object({ correctionId: z.string().uuid(), response: z.string().trim().min(2).max(2000) })).optional()
});

// ── Payout change: the manager corrects a rep's final payout ───────────────

// ── Lump fines for late orders (Bright, 23 Oct 2026) ───────────────────────
// Replaced on 28 Oct 2026 by a charge or skip on EACH order (below). Fines
// added the old way can still be removed.

// ── Charge or skip each flagged order (Bright, 28 Oct 2026) ─────────────────
// "No fee" and "Late send" orders need a decision each before the rep's report
// can be approved: charge (an amount typed by leadership, saved as a fine the
// rep sees) or skip (a reason, seen by leadership only).
const OrderDecisionSchema = z.object({
  weekStart: weekStartSchema,
  kind: z.enum(["missing_fee", "late_send"]),
  orderId: z.string().trim().min(1).max(100),
  decision: z.enum(["charged", "skipped"]),
  amount: z.number().int("Use whole naira.").positive("Enter an amount above 0.").max(10_000_000, "That amount is too large.").optional(),
  reason: z.string().trim().max(600).optional()
}).superRefine((body, ctx) => {
  if (body.decision === "charged" && !body.amount) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["amount"], message: "Enter the amount to charge." });
  if (body.decision === "skipped" && (body.reason ?? "").length < 3) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "Say why you are not charging for this order." });
});

router.post("/rep/:repId/order-decision", requireRole(...LEADERSHIP), async (req, res) => {
  const parsed = OrderDecisionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const body = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const repId = String(req.params.repId);
    const [rep, company, missingFees, lateSends] = await Promise.all([
      supabase.from("users").select("id, name").eq("id", repId).eq("org_id", orgId).maybeSingle(),
      loadCompanyReport(orgId, branchId, body.weekStart),
      body.kind === "missing_fee" ? missingFeesFor(orgId, body.weekStart) : Promise.resolve(null),
      body.kind === "late_send" ? lateSendsFor(orgId, body.weekStart) : Promise.resolve(null)
    ]);
    if (rep.error) throw rep.error;
    if (!rep.data) throw httpError(404, "That sales rep was not found.");
    if (company?.status === "submitted_to_owner" || company?.status === "locked") {
      throw httpError(409, company.status === "locked" ? "This week is approved and locked." : "This week is with the owner. Nothing can change until the owner returns it.");
    }
    // Only an order the system really lists against this rep for this week.
    const fee = missingFees?.[repId]?.orders.find((order) => order.orderId === body.orderId);
    const late = lateSends?.[repId]?.orders.find((order) => order.orderId === body.orderId);
    if (!fee && !late) throw httpError(404, `Order #${body.orderId} is not on ${rep.data.name ?? "this rep"}'s list for this week. Reload the page.`);
    // Fines paused (lib/fine-pause.ts): judged by the day it happened. Skipping still works.
    const slipDay = fee?.deliveredDate ?? (late?.arrivedAt ? lagosToday(Date.parse(late.arrivedAt)) : null);
    const pause = body.decision === "charged" && slipDay ? await finePauseOn(orgId, body.kind === "missing_fee" ? "no_fee" : "late_send", slipDay) : null;
    if (pause) throw httpError(400, finePauseMessage(pause));
    await saveDecision({
      orgId, branchId, weekStart: body.weekStart, repId, repName: rep.data.name ?? "Sales rep",
      kind: body.kind, orderId: body.orderId, decision: body.decision, amount: body.amount, reason: body.reason,
      chargeLine: chargeReason(body.kind, body.orderId, { deliveredDate: fee?.deliveredDate, workingMinutesLate: late?.workingMinutesLate }, body.reason),
      user: { id: req.user!.id, name: req.user!.name ?? null, role: req.user!.role }
    });
    await audit(req, { branchId, weekStart: body.weekStart, action: `order_${body.decision}`, repId,
      detail: { kind: body.kind, orderId: body.orderId, amount: body.amount ?? null, reason: body.reason ?? null } });
    res.json({ ok: true });
  } catch (error: any) {
    if (error?.code === "23505") { sendError(res, httpError(409, "Someone already decided on this order. Reload the page."), "Could not save this decision."); return; }
    sendError(res, error, "Could not save this decision.");
  }
});

router.delete("/order-decision/:id", requireRole(...LEADERSHIP), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const { data: row, error } = await supabase.from("weekly_review_order_decisions").select("week_start, branch_id, rep_id, kind, order_id, decision")
      .eq("org_id", orgId).eq("id", String(req.params.id)).maybeSingle();
    if (error) throw error;
    if (!row) throw httpError(404, "This decision was already undone. Reload the page.");
    const [report, company] = await Promise.all([
      loadRepReport(orgId, String(row.branch_id), String(row.rep_id), String(row.week_start)),
      loadCompanyReport(orgId, String(row.branch_id), String(row.week_start))
    ]);
    if (company?.status === "submitted_to_owner" || company?.status === "locked") throw httpError(409, "This week is with the owner or locked. Nothing can change.");
    if (report && ["manager_approved", "owner_approved", "locked"].includes(String(report.status))) {
      throw httpError(409, "This rep's report is already approved, so its decisions are final.");
    }
    await removeDecision(orgId, String(req.params.id));
    await audit(req, { branchId: String(row.branch_id), weekStart: String(row.week_start), action: "order_decision_undone", repId: String(row.rep_id),
      detail: { kind: row.kind, orderId: row.order_id, was: row.decision } });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not undo this decision.");
  }
});

router.delete("/late-send-fine/:id", requireRole(...LEADERSHIP), async (req, res) => {
  try {
    const { error } = await supabase.from("rep_penalties").delete()
      .eq("id", String(req.params.id)).eq("org_id", req.user!.orgId).eq("type", LATE_SEND_FINE_TYPE);
    if (error) throw error;
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not remove this fine.");
  }
});

const PayoutChangeSchema = z.object({
  weekStart: weekStartSchema,
  // Signed: a plus adds to the payout, a minus takes off.
  amount: z.number().int("Use whole naira.").refine((value) => value !== 0, { message: "Enter the amount to add or take off." })
    .refine((value) => Math.abs(value) <= 100_000_000, { message: "That amount is too large." }),
  reason: z.string().trim().min(3, "Say why the payout is being changed.").max(600)
});

async function payoutChangeContext(req: Request, weekStart: string) {
  const branchId = requireBranch(req);
  const orgId = req.user!.orgId;
  const repId = String(req.params.repId);
  const [report, company] = await Promise.all([
    loadRepReport(orgId, branchId, repId, weekStart),
    loadCompanyReport(orgId, branchId, weekStart)
  ]);
  const verdict = canChangePayout((report?.status ?? null) as RepReportStatus | null, (company?.status ?? null) as CompanyReportStatus | null);
  if (!verdict.ok || !report) throw httpError(409, verdict.ok ? "The rep has not submitted this report yet." : verdict.error);
  return { branchId, orgId, repId, report };
}

// ── Questions to the manager on a rep's figures (Bright, 29 Oct 2026) ────────
// The Owner asks; Protohub asks by itself (lib/review-questions.ts). The
// manager answers; the Owner accepts or asks again. Open questions hold the
// week: no Submit to Owner, no lock.
const QuestionTextSchema = z.object({ text: z.string().trim().min(5, "Write a little more.").max(1500) });
const AskSchema = QuestionTextSchema.extend({ weekStart: weekStartSchema });

const messageFrom = (req: Request, kind: QuestionMessage["kind"], text: string): QuestionMessage => ({
  kind, text, byId: req.user!.id, byName: req.user!.name ?? req.user!.role, byRole: req.user!.role, at: new Date().toISOString()
});

async function loadQuestion(req: Request) {
  const branchId = requireBranch(req);
  const orgId = req.user!.orgId;
  const { data, error } = await supabase.from("weekly_report_questions").select(QUESTION_COLUMNS)
    .eq("org_id", orgId).eq("branch_id", branchId).eq("id", String(req.params.id)).maybeSingle();
  if (error) throw error;
  if (!data) throw httpError(404, "This question was not found.");
  const company = await loadCompanyReport(orgId, branchId, String(data.week_start));
  if (company?.status === "locked") throw httpError(409, "This week is locked.");
  return { orgId, branchId, row: data as any };
}

async function saveQuestion(id: string, fromStatus: string, status: string, messages: QuestionMessage[]) {
  const now = new Date().toISOString();
  const { data, error } = await supabase.from("weekly_report_questions")
    .update({ status, messages, updated_at: now, closed_at: status === "accepted" ? now : null })
    .eq("id", id).eq("status", fromStatus).select(QUESTION_COLUMNS);
  if (error) throw error;
  if (!data || data.length === 0) throw httpError(409, "This question changed. Reload and try again.");
  return mapQuestion(data[0]);
}

router.post("/rep/:repId/questions", requireRole("Owner"), async (req, res) => {
  const parsed = AskSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const company = await loadCompanyReport(orgId, branchId, parsed.data.weekStart);
    if (company?.status === "locked") throw httpError(409, "This week is locked.");
    const { data, error } = await supabase.from("weekly_report_questions").insert({
      org_id: orgId, branch_id: branchId, week_start: parsed.data.weekStart, rep_id: String(req.params.repId),
      source: "owner", status: "open", messages: [messageFrom(req, "question", parsed.data.text)], created_by: req.user!.id
    }).select(QUESTION_COLUMNS).single();
    if (error) throw error;
    await audit(req, { branchId, weekStart: parsed.data.weekStart, action: "question_asked", repId: String(req.params.repId), detail: { text: parsed.data.text } });
    await notifyManagers(orgId, branchId, parsed.data.weekStart, 1, req.user!.name ?? "The owner");
    res.status(201).json(mapQuestion(data));
  } catch (error: any) {
    sendError(res, error, "Could not send the question.");
  }
});

router.post("/questions/:id/answer", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = QuestionTextSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const { orgId, branchId, row } = await loadQuestion(req);
    if (row.status !== "open") throw httpError(409, "This question is not waiting for an answer.");
    const question = await saveQuestion(row.id, "open", "answered", [...(row.messages ?? []), messageFrom(req, "answer", parsed.data.text)]);
    await audit(req, { branchId, weekStart: row.week_start, action: "question_answered", repId: row.rep_id, detail: { text: parsed.data.text } });
    await notifyOwner(orgId, branchId, row.week_start, req.user!.name ?? "The manager");
    res.json(question);
  } catch (error: any) {
    sendError(res, error, "Could not send the answer.");
  }
});

router.post("/questions/:id/accept", requireRole("Owner"), async (req, res) => {
  try {
    const { branchId, row } = await loadQuestion(req);
    if (row.status !== "answered") throw httpError(409, "Only an answered question can be accepted.");
    const question = await saveQuestion(row.id, "answered", "accepted", [...(row.messages ?? []), messageFrom(req, "accepted", "Answer accepted.")]);
    await audit(req, { branchId, weekStart: row.week_start, action: "question_accepted", repId: row.rep_id });
    res.json(question);
  } catch (error: any) {
    sendError(res, error, "Could not accept the answer.");
  }
});

router.post("/questions/:id/follow-up", requireRole("Owner"), async (req, res) => {
  const parsed = QuestionTextSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const { orgId, branchId, row } = await loadQuestion(req);
    if (row.status !== "answered") throw httpError(409, "Only an answered question can be asked again.");
    const question = await saveQuestion(row.id, "answered", "open", [...(row.messages ?? []), messageFrom(req, "follow_up", parsed.data.text)]);
    await audit(req, { branchId, weekStart: row.week_start, action: "question_asked_again", repId: row.rep_id, detail: { text: parsed.data.text } });
    await notifyManagers(orgId, branchId, row.week_start, 1, req.user!.name ?? "The owner");
    res.json(question);
  } catch (error: any) {
    sendError(res, error, "Could not send the question.");
  }
});

router.put("/rep/:repId/payout-change", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = PayoutChangeSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, amount, reason } = parsed.data;
  try {
    const { branchId, orgId, repId, report } = await payoutChangeContext(req, weekStart);
    const systemAmount = Math.max(0, Math.round(Number((report.snapshot as any)?.totals?.finalBonus ?? 0)));
    const problem = payoutChangeProblem(systemAmount, amount);
    if (problem) throw httpError(400, problem);

    const { data: before, error: beforeError } = await supabase.from("weekly_report_payout_changes")
      .select("amount, reason").eq("org_id", orgId).eq("rep_report_id", report.id).maybeSingle();
    if (beforeError) throw beforeError;
    const now = new Date().toISOString();
    const { error } = await supabase.from("weekly_report_payout_changes").upsert({
      org_id: orgId, branch_id: branchId, week_start: weekStart, rep_report_id: report.id, rep_id: repId,
      system_amount: systemAmount, amount, reason,
      changed_by: req.user!.id, changed_by_name: req.user!.name ?? null, changed_by_role: req.user!.role,
      updated_at: now
    }, { onConflict: "rep_report_id" });
    if (error) throw error;
    await audit(req, {
      branchId, weekStart, action: "payout_changed", repReportId: report.id, repId,
      detail: {
        systemAmount, amount, newAmount: systemAmount + amount, reason,
        previousAmount: before ? Number(before.amount) : null,
        previousReason: before?.reason ?? null
      }
    });
    // Tell the rep and the Owner, unless the same figure was only saved again.
    if (!before || Number(before.amount) !== amount) {
      const { data: person } = await supabase.from("users").select("name").eq("id", repId).eq("org_id", orgId).maybeSingle();
      void notifyWeeklyReport(orgId, branchId, weekStart, {
        kind: "payout_changed", repId, repName: String(person?.name ?? "A sales rep"), byName: req.user!.name ?? "the manager", systemAmount, amount, reason
      });
    }
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not change this payout.");
  }
});

router.delete("/rep/:repId/payout-change", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = z.object({ weekStart: weekStartSchema }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart } = parsed.data;
  try {
    const { branchId, orgId, repId, report } = await payoutChangeContext(req, weekStart);
    const { data: removed, error } = await supabase.from("weekly_report_payout_changes")
      .delete().eq("org_id", orgId).eq("rep_report_id", report.id).select("amount, system_amount, reason");
    if (error) throw error;
    if (!removed || removed.length === 0) throw httpError(404, "There is no payout change on this report.");
    await audit(req, {
      branchId, weekStart, action: "payout_change_removed", repReportId: report.id, repId,
      detail: { systemAmount: Number(removed[0].system_amount), amount: Number(removed[0].amount), reason: removed[0].reason }
    });
    const { data: person } = await supabase.from("users").select("name").eq("id", repId).eq("org_id", orgId).maybeSingle();
    void notifyWeeklyReport(orgId, branchId, weekStart, {
      kind: "payout_changed", repId, repName: String(person?.name ?? "A sales rep"), byName: req.user!.name ?? "the manager",
      systemAmount: Number(removed[0].system_amount), amount: 0, reason: String(removed[0].reason ?? ""), removed: true
    });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not remove this payout change.");
  }
});

/**
 * Payout changes the Owner has approved (the week is locked), for the pages
 * that count bonus as a cost. Each is dated on the last day of its week, so a
 * page adds the ones that fall inside the period it is showing.
 * A rep sees only their own; roles that never see bonus money get none.
 */
router.get("/payout-changes/approved", async (req, res) => {
  const parsed = z.object({ from: z.string().regex(DATE_KEY).optional(), to: z.string().regex(DATE_KEY).optional() }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const scoped = scopeOf(req);
    const seesAll = scoped.role === "Owner" || scoped.role === "Admin" || scoped.role === "Manager";
    if (!seesAll && scoped.role !== "Sales Rep") { res.json({ rows: [] }); return; }
    res.json({ rows: await approvedPayoutChanges(req.user!.orgId, { from: parsed.data.from, to: parsed.data.to, repId: seesAll ? null : scoped.id }) });
  } catch (error: any) {
    sendError(res, error, "Could not load the approved payout changes.");
  }
});

router.post("/company/submit", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = CompanySubmitSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, managerNote, companySnapshot, managerBonusSnapshot, responses = [] } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const company = await ensureCompanyReport(orgId, branchId, weekStart);
    if (!company) throw httpError(500, "Could not open this week.");
    const [expectedRepIds, { data: reports, error: reportsError }] = await Promise.all([
      expectedRepIdsForWeek(orgId, branchId, weekStart),
      supabase.from("rep_weekly_reports").select("rep_id, status").eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart)
    ]);
    if (reportsError) throw reportsError;
    const verdict = canSubmitToOwner(company.status, expectedRepIds, (reports ?? []).map((row: any) => ({ repId: row.rep_id, status: row.status })));
    if (!verdict.ok) throw httpError(409, verdict.error);
    // The money side must be ready too: counted balance, any variance
    // explained, every required proof attached, nothing still returned.
    const funds = await fundsForWeek(orgId, branchId, weekStart);
    const fundProblems = funds.filter(({ fund }) => fund.readiness.length > 0)
      .map(({ manager, fund }) => `${manager.name}: ${fund.readiness.join(" ")}`);
    if (fundProblems.length > 0) throw httpError(409, `Funds & Expenses is not ready. ${fundProblems.join(" ")}`);

    const { data: openReturns, error: openError } = await supabase.from("weekly_report_corrections").select("id")
      .eq("org_id", orgId).eq("company_report_id", company.id).eq("kind", "return").eq("status", "open");
    if (openError) throw openError;
    const responseById = new Map(responses.map((item) => [item.correctionId, item.response]));
    const unanswered = (openReturns ?? []).filter((row: any) => !responseById.get(row.id));
    if (unanswered.length > 0) throw httpError(400, "Answer the owner's comments before you resubmit.");
    const openQuestions = await openQuestionCount(orgId, branchId, weekStart);
    if (openQuestions > 0) throw httpError(409, `${openQuestions} question${openQuestions === 1 ? "" : "s"} on the reps' figures need${openQuestions === 1 ? "s" : ""} your answer before you submit.`);
    // Every fine appeal of the week must be decided first (Bright, 4 Nov 2026).
    const openAppeals = await undecidedAppealCount(orgId, branchId, weekStart);
    if (openAppeals > 0) throw httpError(409, `${openAppeals} fine appeal${openAppeals === 1 ? " is" : "s are"} still undecided. Keep or cancel ${openAppeals === 1 ? "it" : "them"} first (a fine the owner charged waits for the owner).`);

    // Weeks paid on the new bonus rules: the manager's bonus is worked out
    // here from every rep's money and their sent report rates (step 3).
    let managerSnapshot: unknown = managerBonusSnapshot;
    const payWeek = await newRulesPayWeek(orgId, branchId, weekStart);
    if (payWeek) {
      const { data: sent, error: sentError } = await supabase.from("rep_weekly_reports").select("rep_id, snapshot")
        .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart);
      if (sentError) throw sentError;
      const repRates: Record<string, number> = {};
      for (const row of sent ?? []) {
        const rate = Number((row as any).snapshot?.totals?.deliveryRate);
        if (Number.isFinite(rate)) repRates[String((row as any).rep_id)] = rate;
      }
      const teamRate = Number((managerBonusSnapshot as any)?.deliveryRate ?? (companySnapshot as any)?.totals?.deliveryRate ?? 0);
      managerSnapshot = managerNewRulesSnapshot({
        teamRate: Number.isFinite(teamRate) ? teamRate : 0,
        reps: payWeek.reps,
        repRates,
        previousAddOnProfit: payWeek.previousAddOnProfit
      });
    }

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("company_weekly_reports")
      .update({
        status: "submitted_to_owner",
        manager_note: managerNote ?? null,
        // The money side is worked out on the server, so it is frozen from there.
        company_snapshot: {
          ...companySnapshot,
          funds: funds.map(({ manager, fund }) => ({ managerId: manager.id, managerName: manager.name, totals: fund.totals, varianceExplanation: fund.week?.variance_explanation ?? null }))
        },
        manager_bonus_snapshot: managerSnapshot ?? null,
        submit_count: Number(company.submit_count ?? 0) + 1,
        submitted_by: req.user!.id,
        submitted_at: now,
        updated_at: now
      })
      .eq("id", company.id).eq("status", company.status).select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This week changed while you were submitting. Reload and try again.");

    for (const row of openReturns ?? []) {
      const { error: resolveError } = await supabase.from("weekly_report_corrections")
        .update({ status: "resolved", response: responseById.get(row.id), resolved_by: req.user!.id, resolved_at: now })
        .eq("id", row.id).eq("status", "open");
      if (resolveError) throw resolveError;
    }
    const totals = (companySnapshot as any)?.totals ?? {};
    await audit(req, {
      branchId, weekStart, action: company.status === "returned_to_manager" ? "company_resubmitted" : "company_submitted",
      companyReportId: company.id,
      detail: { orders: totals.orders ?? null, delivered: totals.delivered ?? null, totalBonus: totals.totalBonus ?? null, note: managerNote ?? null }
    });
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "company_submitted", resubmitted: company.status === "returned_to_manager" });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not submit this week to the owner.");
  }
});

router.post("/company/approve-lock", requireRole("Owner"), async (req, res) => {
  const parsed = RepActionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, note } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const company = await loadCompanyReport(orgId, branchId, weekStart);
    const verdict = canOwnerAct("approve_lock", company?.status ?? null);
    if (!verdict.ok || !company) throw httpError(409, verdict.ok ? "The manager has not submitted this week yet." : verdict.error);
    const openQuestions = await openQuestionCount(orgId, branchId, weekStart);
    if (openQuestions > 0) throw httpError(409, `${openQuestions} question${openQuestions === 1 ? " is" : "s are"} still waiting for the manager's answer.`);

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("company_weekly_reports")
      .update({ status: "locked", owner_note: note ?? null, locked_by: req.user!.id, locked_at: now, updated_at: now })
      .eq("id", company.id).eq("status", "submitted_to_owner").select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This week changed while you were approving it. Reload and try again.");

    const { data: lockedReps, error: repError } = await supabase.from("rep_weekly_reports")
      .update({ status: "locked", owner_approved_by: req.user!.id, owner_approved_at: now, locked_at: now, updated_at: now })
      .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).eq("status", "manager_approved")
      .select("id, rep_id");
    if (repError) throw repError;
    await audit(req, {
      branchId, weekStart, action: "owner_approved_locked", companyReportId: company.id,
      detail: { note: note ?? null, repReportsLocked: (lockedReps ?? []).length }
    });
    // Freeze each wallet's week. Its counted closing opens next week.
    for (const { manager, fund } of await fundsForWeek(orgId, branchId, weekStart)) {
      if (!fund.wallet) continue;
      const { error: fundError } = await supabase.from("manager_fund_weeks").upsert({
        org_id: orgId, branch_id: branchId, manager_id: manager.id, wallet_account_id: fund.wallet.id, week_start: weekStart,
        opening_balance: fund.totals.opening, opening_source: fund.openingSource,
        actual_closing: fund.totals.actual, closing_snapshot: fund.totals, locked_at: now, updated_at: now
      }, { onConflict: "branch_id,manager_id,week_start" });
      if (fundError) throw fundError;
    }
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "owner_locked", repIds: (lockedReps ?? []).map((row: any) => row.rep_id as string) });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not approve and lock this week.");
  }
});

router.post("/company/return", requireRole("Owner"), async (req, res) => {
  const parsed = correctionBodySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, section, problem, comment, orderRef } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const company = await loadCompanyReport(orgId, branchId, weekStart);
    const verdict = canOwnerAct("return", company?.status ?? null);
    if (!verdict.ok || !company) throw httpError(409, verdict.ok ? "The manager has not submitted this week yet." : verdict.error);

    // ── Only these reps (Bright, 13 Oct 2026) ──────────────────────────────
    // "Instead of returning the whole for correction we can also select the
    // sale rep needs to be corrected and send it back to admin to put actually
    // bonus to be paid." A named rep's report goes back to Submitted, so the
    // manager has to approve it again - and Approve asks for the actual bonus
    // to be paid. Reports not named stay approved. Checked before anything is
    // changed, so a bad pick returns nothing.
    const repIds = Array.from(new Set(parsed.data.repIds ?? []));
    let sentBack: Array<{ id: string; rep_id: string }> = [];
    if (repIds.length > 0) {
      const { data: picked, error: pickedError } = await supabase.from("rep_weekly_reports").select("id, rep_id, status")
        .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).in("rep_id", repIds);
      if (pickedError) throw pickedError;
      sentBack = ((picked ?? []) as any[]).filter((row) => row.status === "manager_approved").map((row) => ({ id: row.id as string, rep_id: row.rep_id as string }));
      if (sentBack.length !== repIds.length) throw httpError(400, "One of the sales reps you picked has no approved report this week. Reload and pick again.");
    }

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("company_weekly_reports")
      .update({ status: "returned_to_manager", updated_at: now })
      .eq("id", company.id).eq("status", "submitted_to_owner").select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This week changed while you were returning it. Reload and try again.");
    const fundTransactionId = parsed.data.fundTransactionId;
    if (fundTransactionId) {
      const { data: txn, error: txnError } = await supabase.from("manager_fund_transactions").update({
        status: "returned", return_reason: comment, updated_at: new Date().toISOString()
      }).eq("id", fundTransactionId).eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).neq("status", "voided").select("id");
      if (txnError) throw txnError;
      if (!txn || txn.length === 0) throw httpError(404, "That Funds & Expenses entry is not in this week.");
    }
    const { data: correction, error: correctionError } = await supabase.from("weekly_report_corrections").insert({
      org_id: orgId, branch_id: branchId, week_start: weekStart, company_report_id: company.id,
      // The table's section list predates Funds; the link is what marks it.
      kind: "return", section: section === "funds" ? "other" : section, problem, comment, order_ref: orderRef || null,
      fund_transaction_id: fundTransactionId ?? null,
      raised_by: req.user!.id, raised_by_name: req.user!.name ?? null, raised_by_role: req.user!.role
    }).select("id").single();
    if (correctionError) throw correctionError;
    if (sentBack.length > 0) {
      const { error: repError } = await supabase.from("rep_weekly_reports")
        .update({ status: "submitted", updated_at: now })
        .in("id", sentBack.map((row) => row.id)).eq("status", "manager_approved");
      if (repError) throw repError;
      for (const row of sentBack) {
        await audit(req, {
          branchId, weekStart, action: "owner_sent_back_rep", companyReportId: company.id, repReportId: row.id, repId: row.rep_id,
          detail: { correctionId: correction.id, problem, comment }
        });
      }
    }
    await audit(req, {
      branchId, weekStart, action: "owner_returned", companyReportId: company.id,
      detail: { correctionId: correction.id, section, problem, comment, orderRef: orderRef || null, repIds: sentBack.map((row) => row.rep_id) }
    });
    let repNames: string[] = [];
    if (sentBack.length > 0) {
      const { data: people } = await supabase.from("users").select("id, name").eq("org_id", orgId).in("id", sentBack.map((row) => row.rep_id));
      repNames = (people ?? []).map((row: any) => String(row.name ?? "A sales rep"));
    }
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "owner_returned", problem, comment, repNames });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not return this week to the manager.");
  }
});

router.post("/company/reopen", requireRole("Owner"), async (req, res) => {
  const parsed = z.object({ weekStart: weekStartSchema, reason: z.string().trim().min(5, "Say why the week is being reopened.").max(1000) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const { weekStart, reason } = parsed.data;
  try {
    const branchId = requireBranch(req);
    const orgId = req.user!.orgId;
    const company = await loadCompanyReport(orgId, branchId, weekStart);
    const verdict = canOwnerAct("reopen", company?.status ?? null);
    if (!verdict.ok || !company) throw httpError(409, verdict.ok ? "Only a locked week can be reopened." : verdict.error);

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from("company_weekly_reports")
      .update({ status: "open", reopened_by: req.user!.id, reopened_at: now, reopen_reason: reason, updated_at: now })
      .eq("id", company.id).eq("status", "locked").select("id");
    if (error) throw error;
    if (!updated || updated.length === 0) throw httpError(409, "This week changed while you were reopening it. Reload and try again.");
    // Back to "approved by the manager", so the manager can return just the
    // report that needs fixing without every rep starting again.
    const { error: repError } = await supabase.from("rep_weekly_reports")
      .update({ status: "manager_approved", locked_at: null, owner_approved_by: null, owner_approved_at: null, updated_at: now })
      .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart).eq("status", "locked");
    if (repError) throw repError;
    const { error: fundError } = await supabase.from("manager_fund_weeks").update({ locked_at: null, updated_at: now })
      .eq("org_id", orgId).eq("branch_id", branchId).eq("week_start", weekStart);
    if (fundError) throw fundError;
    await audit(req, { branchId, weekStart, action: "owner_reopened", companyReportId: company.id, detail: { reason } });
    void notifyWeeklyReport(orgId, branchId, weekStart, { kind: "owner_reopened", reason });
    res.json({ ok: true });
  } catch (error: any) {
    sendError(res, error, "Could not reopen this week.");
  }
});

export default router;
