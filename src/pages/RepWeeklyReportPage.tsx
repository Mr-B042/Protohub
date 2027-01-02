import { DeliveryBonusCard } from "../components/DeliveryBonusCard";
import MonthlyIncentiveSection from "./MonthlyIncentiveSection";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, Box, Download, FileSpreadsheet, MoreVertical, Search, Send, ShoppingCart, Target, Wallet } from "lucide-react";
import {
  ChartLegend, KpiCard, NoteBox, NumberedHeader, OrderStatusPill, OrderTypePill, OrdersRateChart, Panel, RateBar,
  RepStatusPill, StepBadge, WeekPicker, WorkflowSteps, dailyChartRows, dateTimeText, deltaPct, downloadCsv, longDate, nf,
  pctText, shortDateTime, topProductsWithOthers, type WorkflowStep
} from "../components/WeeklyReportParts";
import { CORRECTION_SECTION_LABEL, isNewRulesSnapshot, signedMoney, withPayoutChange, type BonusCheckFinding, type WeeklyReportSnapshot } from "./weekly-report-model";
import type { FineAppeal, RepFlaggedOrder, WeeklyPayoutChange, LogMissDispute, WeeklyLogMissRow, WeeklyBonusQuery, WeeklyReportCorrection, WeeklyRepReport, WeeklyCompanyReportStatus, WeeklyReportResponseInput } from "../lib/api";
import { Modal } from "../components/WeeklyReportParts";
import { MyMissedLogsPanel } from "../components/LogMissParts";
import { FlaggedOrdersPanel, MyFinesPanel } from "../components/FineAppealParts";
import { HeadOfSalesBadge } from "../components/HeadOfSalesParts";
import { CheckCircle2, Info, SearchCheck } from "lucide-react";
import { currencySymbol, paySymbol } from "../lib/money-privacy";
import { useProblemPopup } from "../lib/problem-popup";
import { writeClipboard } from "../lib/clipboard";

/**
 * Sales Rep -> Send Weekly Report (Bright's image 1, 1 Oct 2026).
 *
 * The rep reviews and submits; they never type a figure. Before submitting
 * (and after a return) the page shows the figures worked out NOW. Once
 * submitted it shows the frozen copy the manager is reviewing, so the rep
 * and the manager look at the same numbers.
 */
export default function RepWeeklyReportPage({
  weekStart, weekEnd, onShiftWeek, onPickWeek, canGoNext,
  live, report, companyStatus, corrections, loading, error, canSubmitNow, beforeStart = false, dueDate, todayKey, submittedLate, productImageByKey,
  bonusQueries, onRunBonusCheck, onSendBonusQuery,
  logMisses = [], logMissDisputes = [], canDispute = true, onCheckLogMiss, onEscalateLogMiss, onLogMissChecked,
  myFines = [], fineAppeals = [], canAppealFines = false, appealClosedNote = null, onAppealFine,
  flaggedOrders = [], onExplainFlag,
  isHeadOfSales = false, renderHeadOfSales, payoutChange = null, blockedMessage = null, opensOn,
  onSubmit, onOpenOrder, onBack
}: {
  /** The manager's change to this rep's final payout, with its reason. */
  payoutChange?: WeeklyPayoutChange | null;
  /** Set while last week has not been sent to the owner: this report cannot be sent yet. */
  blockedMessage?: string | null;
  /** The Tuesday the report opens. The due date can be later for a rep who had to wait. */
  opensOn?: string;
  /** Missed follow-up / cart log charges this week, and the rep's disputes. */
  logMisses?: WeeklyLogMissRow[];
  logMissDisputes?: LogMissDispute[];
  /** This week's fines (not under appeal) and the rep's appeals (Bright, 4 Nov 2026). */
  /** Orders the manager may charge at the review; the rep explains them first. */
  flaggedOrders?: RepFlaggedOrder[];
  onExplainFlag?: (order: RepFlaggedOrder, text: string) => Promise<void>;
  myFines?: Array<{ id: string; label: string; amount: number; date: string }>;
  fineAppeals?: FineAppeal[];
  canAppealFines?: boolean;
  appealClosedNote?: string | null;
  onAppealFine?: (penaltyId: string, reason: string) => Promise<void>;
  canDispute?: boolean;
  onCheckLogMiss?: (kind: WeeklyLogMissRow["kind"], ref: string) => Promise<{ verdict: "miss_confirmed" | "miss_wrong"; findings: Array<{ level: "issue" | "info" | "ok"; text: string }>; disputeId: string | null }>;
  onEscalateLogMiss?: (kind: WeeklyLogMissRow["kind"], ref: string, reason: string) => Promise<void>;
  onLogMissChecked?: () => void;
  /** This rep is Head of Sales: lilac badge, and her Head of Sales bonus card. */
  isHeadOfSales?: boolean;
  renderHeadOfSales?: () => ReactNode;
  /** This rep's bonus queries (any week). */
  bonusQueries: WeeklyBonusQuery[];
  /** Runs the system check for this week. Null while figures are loading. */
  onRunBonusCheck: (orderRefs: string[]) => { verdict: "accurate" | "issues"; findings: BonusCheckFinding[] } | null;
  onSendBonusQuery: (body: { orderRefs: string[]; message?: string; check: { verdict: "accurate" | "issues"; findings: BonusCheckFinding[]; checkedFinalBonus?: number }; sendDespiteAccurate?: boolean }) => Promise<{ sent: boolean }>;
  weekStart: string;
  weekEnd: string;
  onShiftWeek: (weeks: number) => void;
  onPickWeek: (dateKey: string) => void;
  canGoNext: boolean;
  live: WeeklyReportSnapshot | null;
  report: WeeklyRepReport | null;
  companyStatus: WeeklyCompanyReportStatus;
  corrections: WeeklyReportCorrection[];
  loading: boolean;
  error: string;
  /** False until the Tuesday after the week (the due date). */
  canSubmitNow: boolean;
  /** A week before reports started: settled, nothing to submit (a returned report can still be answered). */
  beforeStart?: boolean;
  /** The day it is due: the Tuesday after the week, or a day later for a rep who had to wait for last week. Later is allowed but marked Late. */
  dueDate: string;
  todayKey: string;
  submittedLate: boolean;
  productImageByKey: Record<string, string | undefined>;
  onSubmit: (note: string, responses: WeeklyReportResponseInput[]) => Promise<void>;
  onOpenOrder?: (orderId: string) => void;
  onBack: () => void;
}) {
  const status = report?.status ?? "draft";
  const showingFrozen = status !== "draft" && status !== "returned" && !!report?.snapshot;
  // The manager changes the figure the rep SUBMITTED, so the change only shows on the submitted copy.
  const snap: WeeklyReportSnapshot | null = showingFrozen ? withPayoutChange(report!.snapshot as WeeklyReportSnapshot, payoutChange) : live;
  const openDay = opensOn ?? dueDate;
  const blocked = !!blockedMessage && status === "draft";
  const openReturns = corrections.filter((row) => row.kind === "return" && row.status === "open");
  const [note, setNote] = useState(report?.repNote ?? "");
  const [responses, setResponses] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  useProblemPopup(submitError);
  const [search, setSearch] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [menuFor, setMenuFor] = useState<{ id: string; x: number; y: number; up?: boolean } | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [orderPage, setOrderPage] = useState(0);
  const PAGE_SIZE = 10;

  useEffect(() => { setNote(report?.repNote ?? ""); setResponses({}); setSubmitError(""); }, [report?.id, report?.status, weekStart]);
  useEffect(() => { setOrderPage(0); }, [search, productFilter, statusFilter, typeFilter, weekStart]);

  const canSubmit = (status === "draft" || status === "returned")
    && companyStatus !== "submitted_to_owner" && companyStatus !== "locked"
    && canSubmitNow && !blocked && !!live && !loading && !(beforeStart && status === "draft")
    && openReturns.every((row) => (responses[row.id] ?? "").trim().length >= 2);
  // Why "Submit" is greyed, said in the popup when it is tapped (Bright, 31 Dec 2026:
  // "a step before it isn't finished" looked like a bug). First line: what's
  // wrong. Second line: how to fix it. Empty = only busy, say nothing.
  const whyNotSubmit = submitting || canSubmit ? ""
    : status !== "draft" && status !== "returned" ? "This report is already sent.\nYour manager has it now. Nothing more to do here."
    : companyStatus === "submitted_to_owner" || companyStatus === "locked" ? "This week is already with the owner.\nNothing can be sent for it now."
    : beforeStart && status === "draft" ? "This week is already settled.\nWeekly reports start with the week of 27 Sept - 3 Oct 2026."
    : !canSubmitNow ? `This report is not open yet.\nIt opens on Tuesday, ${longDate(openDay)}. Send it that day.`
    : blocked ? `${String(blockedMessage).split(/(?<=\.)\s/)[0]}\nYour manager must approve last week's reports and send that week to the owner. Then you can send this one. You will not be marked late for the wait.`
    : loading || !live ? "Your figures are still loading.\nWait a moment for your orders to load, then tap Submit again."
    : "Your manager left comments on this report.\nAnswer each comment above, then tap Resubmit.";

  const steps: WorkflowStep[] = [
    { title: "Fill & Review", detail: status === "draft" ? "Your data is ready" : "Reviewed", state: "done" },
    {
      title: "Submit to Manager",
      detail: status === "returned" ? "Returned. Fix what was asked, answer, then resubmit" : "Manager will review and provide feedback",
      state: status === "draft" || status === "returned" ? "current" : "done"
    },
    {
      title: "Manager Approval",
      detail: "Once approved, it goes to the owner",
      state: status === "manager_approved" || status === "owner_approved" || status === "locked" ? "done" : status === "submitted" ? "current" : "pending"
    },
    {
      title: "Owner Final Approval",
      detail: "Final confirmation and bonus lock",
      state: status === "locked" || status === "owner_approved" ? "done" : status === "manager_approved" ? "current" : "pending"
    }
  ];

  const orders = snap?.orders ?? [];
  const productOptions = useMemo(() => Array.from(new Set(orders.map((row) => row.product.split(" – ")[0]))).sort(), [orders]);
  const filteredOrders = orders.filter((row) => {
    const q = search.trim().toLowerCase();
    if (q && !`${row.id} ${row.customer}`.toLowerCase().includes(q)) return false;
    if (productFilter && row.product.split(" – ")[0] !== productFilter) return false;
    if (statusFilter && row.status !== statusFilter) return false;
    if (typeFilter && row.type !== typeFilter) return false;
    return true;
  });

  const totals = snap?.totals;
  const prev = snap?.previous ?? null;
  const productRows = snap ? topProductsWithOthers(snap.products) : [];
  const sym = currencySymbol();
  const paySym = paySymbol();

  return (
    <div className="space-y-5">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div>
          <button type="button" onClick={onBack} className="!min-h-0 inline-flex items-center gap-2 text-[13px] font-medium text-gray-700 hover:text-gray-900 dark:text-slate-300">
            <ArrowLeft className="h-4 w-4 text-[#1F8FE0]" /> Send Weekly Report
          </button>
          <div className="mt-3 flex items-start gap-3">
            <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-slate-300">
              <FileSpreadsheet className="h-7 w-7" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="m-0 text-2xl font-black tracking-tight text-gray-900 dark:text-slate-50">My Weekly Report</h1>
                <RepStatusPill status={status} />
                {isHeadOfSales && <HeadOfSalesBadge />}
                {submittedLate && <span className="inline-flex items-center rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-inset ring-rose-200">Late</span>}
              </div>
              <p className="m-0 mt-1 text-[13px] text-gray-500 dark:text-slate-400">Select the week, review your data, confirm and submit for manager review.</p>
            </div>
          </div>
        </div>
        <WeekPicker weekStart={weekStart} weekEnd={weekEnd} onShift={onShiftWeek} canGoNext={canGoNext} onPick={onPickWeek} />
      </div>

      {error && <p className="m-0 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-[13px] font-semibold text-rose-700">{error}</p>}

      {/* Returned: the exact issue, and a box to answer each one. */}
      {status === "returned" && openReturns.length > 0 && (
        <section className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-500/30 dark:bg-rose-500/10">
          <p className="m-0 flex items-center gap-2 text-[14px] font-bold text-rose-800 dark:text-rose-200">
            <AlertTriangle className="h-4 w-4" /> Returned by {openReturns[0].raisedByRole ?? "Manager"}
          </p>
          <ul className="m-0 mt-3 list-none space-y-3 p-0">
            {openReturns.map((row) => (
              <li key={row.id} className="rounded-xl bg-white p-3 dark:bg-slate-900">
                <p className="m-0 text-[13px] font-semibold text-gray-900 dark:text-slate-100">
                  {CORRECTION_SECTION_LABEL[row.section] ?? row.section} — {row.problem}{row.orderRef ? ` (${row.orderRef})` : ""}
                </p>
                <p className="m-0 mt-1 text-[12px] text-gray-600 dark:text-slate-300">"{row.comment}" — {row.raisedByName ?? "Manager"}, {shortDateTime(row.createdAt)}</p>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={responses[row.id] ?? ""}
                  onChange={(event) => setResponses({ ...responses, [row.id]: event.target.value })}
                  placeholder="Say what you corrected, or explain the figure"
                  className="mt-2 w-full resize-none rounded-lg border border-gray-200 px-3 py-2 text-[13px] outline-none focus:border-[#1F8FE0] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </li>
            ))}
          </ul>
          <p className="m-0 mt-2 text-[12px] text-rose-700 dark:text-rose-300">Fix the order record if you are allowed to, then answer each comment and resubmit. The figures below update by themselves.</p>
        </section>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          {/* ── KPI cards ───────────────────────────────────────── */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-4">
            <KpiCard tone="blue" icon={ShoppingCart} label="Total Orders" value={nf(totals?.orders ?? 0)} delta={deltaPct(totals?.orders ?? 0, prev?.orders)} sub={`vs previous week (${nf(prev?.orders ?? 0)})`} />
            <KpiCard tone="green" icon={Box} label="Delivered Orders" value={nf(totals?.delivered ?? 0)} delta={deltaPct(totals?.delivered ?? 0, prev?.delivered)} sub={`vs previous week (${nf(prev?.delivered ?? 0)})`} />
            <KpiCard tone="orange" icon={Target} label="Delivery Rate" value={pctText(totals?.deliveryRate ?? 0)} delta={prev ? Math.round(((totals?.deliveryRate ?? 0) - prev.deliveryRate) * 10) / 10 : null} sub={`vs previous week (${pctText(prev?.deliveryRate ?? 0)})`} />
            <KpiCard tone="purple" icon={Wallet} label="Total Bonus Earned" labelTone="text-violet-700 dark:text-violet-300" value={`${paySym}${nf(totals?.finalBonus ?? 0)}`} delta={null} sub={snap?.payoutChangeDetail ? `Changed by your manager (${signedMoney(snap.payoutChangeDetail.amount, paySym)})` : "Calculated automatically"} />
          </div>

          <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {/* ── 1 Product Breakdown ─────────────────────────────── */}
            <Panel>
              <NumberedHeader n={1} title="Product Breakdown" subtitle="Your orders and delivery rate per product." />
              <div className="overflow-x-auto px-3 pb-4 pt-3">
                <table className="!min-w-0 w-full table-fixed text-left text-[12px]">
                  <colgroup><col /><col className="w-14" /><col className="w-[72px]" /><col className="w-14" /><col className="w-[72px]" /></colgroup>
                  <thead className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-slate-400 [&_th]:[color:inherit]">
                    <tr className="bg-gray-50 dark:bg-slate-800/60 [&>th]:bg-transparent [&>th]:[color:inherit]">
                      <th className="px-2 py-2.5 font-bold">Product</th>
                      <th className="px-2 py-2.5 text-center font-bold">Orders</th>
                      <th className="px-2 py-2.5 text-center font-bold">Delivered</th>
                      <th className="px-2 py-2.5 font-bold" colSpan={2}>Delivery Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productRows.map((row) => (
                      <tr key={row.key} className="border-t border-gray-100 dark:border-slate-800">
                        <td className="px-2 py-2.5">
                          <span className="flex min-w-0 items-center gap-2.5 text-gray-800 dark:text-slate-200">
                            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                              {productImageByKey[row.key]
                                ? <img src={productImageByKey[row.key]} alt="" className="h-full w-full object-cover" />
                                : <Box className="h-4 w-4 text-gray-400" />}
                            </span>
                            <span className="truncate" title={row.name}>{row.name}</span>
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-center text-gray-800 dark:text-slate-200">{nf(row.orders)}</td>
                        <td className="px-2 py-2.5 text-center text-gray-800 dark:text-slate-200">{nf(row.delivered)}</td>
                        <td className="px-2 py-2.5 text-right text-gray-800 dark:text-slate-200">{pctText(row.deliveryRate)}</td>
                        <td className="py-2.5 pr-2"><RateBar value={row.deliveryRate} tone={row.deliveryRate >= 75 ? "green" : "blue"} /></td>
                      </tr>
                    ))}
                    {productRows.length === 0 && (
                      <tr><td colSpan={5} className="px-2 py-6 text-center text-gray-500">No orders this week.</td></tr>
                    )}
                    <tr className="border-t border-gray-200 font-bold text-gray-900 dark:border-slate-700 dark:text-slate-50 [&>td]:[color:inherit]">
                      <td className="px-2 py-2.5">Total</td>
                      <td className="px-2 py-2.5 text-center">{nf(totals?.orders ?? 0)}</td>
                      <td className="px-2 py-2.5 text-center">{nf(totals?.delivered ?? 0)}</td>
                      <td className="px-2 py-2.5 text-right">{pctText(totals?.deliveryRate ?? 0)}</td>
                      <td className="py-2.5 pr-2"><RateBar value={totals?.deliveryRate ?? 0} tone="blue" /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Panel>

            {/* ── 2 Order Trend ──────────────────────────────────── */}
            <Panel>
              <NumberedHeader n={2} title="Order Trend" subtitle="Your daily orders and delivery rate for the week." />
              <ChartLegend items={[{ label: "Orders", color: "#10b981" }, { label: "Delivered", color: "#3b82f6" }, { label: "Delivery Rate", color: "#f97316" }]} />
              <div className="px-3 pb-4 pt-2">
                <OrdersRateChart rows={dailyChartRows(snap?.daily ?? [])} ordersColor="#10b981" deliveredColor="#3b82f6" height={240} />
              </div>
            </Panel>

            {/* ── 3 Upsell & Cross-Sell Summary ───────────────────── */}
            <Panel>
              <NumberedHeader n={3} title="Upsell & Cross-Sell Summary" subtitle="Orders where you successfully upsold or cross-sold." />
              <div className="overflow-x-auto px-3 pb-4 pt-3">
                <table className="!min-w-0 w-full table-fixed text-left text-[12px]">
                  <colgroup><col /><col className="w-14" /><col className="w-[72px]" /><col className="w-12" /><col className="w-14" /><col className="w-[72px]" /></colgroup>
                  <thead className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-slate-400 [&_th]:[color:inherit]">
                    <tr className="bg-gray-50 dark:bg-slate-800/60 [&>th]:bg-transparent [&>th]:[color:inherit]">
                      <th className="px-2 py-2.5 font-bold">Type</th>
                      <th className="px-2 py-2.5 text-center font-bold">Orders</th>
                      <th className="px-2 py-2.5 text-center font-bold">Delivered</th>
                      <th className="px-2 py-2.5 font-bold" colSpan={2}>Delivery Rate</th>
                      <th className="whitespace-nowrap px-2 py-2.5 text-right font-bold">Bonus ({paySym})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap && ([["Cross-Sell", snap.expansion.crossSell], ["Upsell", snap.expansion.upsell]] as const).map(([label, row]) => (
                      <tr key={label} className="border-t border-gray-100 dark:border-slate-800">
                        <td className="whitespace-nowrap px-2 py-3 font-semibold text-gray-900 dark:text-slate-100">{label}</td>
                        <td className="px-2 py-3 text-center text-gray-800 dark:text-slate-200">{nf(row.orders)}</td>
                        <td className="px-2 py-3 text-center text-gray-800 dark:text-slate-200">{nf(row.delivered)}</td>
                        <td className="px-2 py-3 text-gray-800 dark:text-slate-200">{pctText(row.deliveryRate, 0)}</td>
                        <td className="py-3 pr-2"><RateBar value={row.deliveryRate} tone="green" /></td>
                        <td className="px-2 py-3 text-right text-gray-800 dark:text-slate-200">{nf(row.bonus)}</td>
                      </tr>
                    ))}
                    {snap && (() => {
                      const orders = snap.expansion.crossSell.orders + snap.expansion.upsell.orders;
                      const delivered = snap.expansion.crossSell.delivered + snap.expansion.upsell.delivered;
                      const rate = orders > 0 ? (delivered / orders) * 100 : 0;
                      return (
                        <tr className="border-t border-gray-200 font-bold text-gray-900 dark:border-slate-700 dark:text-slate-50 [&>td]:[color:inherit]">
                          <td className="px-2 py-3">Total</td>
                          <td className="px-2 py-3 text-center">{nf(orders)}</td>
                          <td className="px-2 py-3 text-center">{nf(delivered)}</td>
                          <td className="px-2 py-3" colSpan={2}>{pctText(rate, 0)}</td>
                          <td className="px-2 py-3 text-right">{nf(snap.expansion.crossSell.bonus + snap.expansion.upsell.bonus)}</td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
            </Panel>

            {/* ── Weekly delivery bonus (Bright, 30 Oct 2026): progress while the
                week runs and before sending; the result once sent. ────────── */}
            {snap?.deliveryBonus ? (
              <DeliveryBonusCard bonus={snap.deliveryBonus} mode={showingFrozen ? "result" : "progress"} sym={paySym} orders={snap.totals.orders} delivered={snap.totals.delivered} />
            ) : null}

            {/* ── 4 Bonus Breakdown ──────────────────────────────── */}
            <Panel>
              <NumberedHeader n={4} title="Bonus Breakdown" subtitle={isNewRulesSnapshot(snap) ? "Paid on the new bonus rules: a share of your profit after ads, plus a share of your add-on profit." : "Calculated from your orders, upsells and cross-sells."} right={
                <button type="button" onClick={() => setCheckOpen(true)} disabled={!live}
                  className="!min-h-0 mr-5 mt-4 inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[12px] font-bold text-violet-700 hover:bg-violet-100 disabled:opacity-40 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-200">
                  <SearchCheck className="h-4 w-4" /> Check My Bonus
                </button>
              } />
              <div className="px-3 pb-4 pt-3">
                <table className="!min-w-0 w-full text-left text-[12px]">
                  <thead className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-slate-400 [&_th]:[color:inherit]">
                    <tr className="bg-gray-50 dark:bg-slate-800/60 [&>th]:bg-transparent [&>th]:[color:inherit]">
                      <th className="px-3 py-2.5 font-bold">Detail</th>
                      <th className="px-3 py-2.5 text-right font-bold">Amount ({paySym})</th>
                    </tr>
                  </thead>
                  <tbody className="text-gray-800 dark:text-slate-200 [&_td]:[color:inherit]">
                    <tr className="border-t border-gray-100 dark:border-slate-800"><td className="px-3 py-2">{isNewRulesSnapshot(snap) ? "Profit share (your delivered orders' profit after ads)" : "Base Bonus"}</td><td className="px-3 py-2 text-right">{nf(totals?.baseBonus ?? 0)}</td></tr>
                    <tr className="border-t border-gray-100 dark:border-slate-800"><td className="px-3 py-2">{isNewRulesSnapshot(snap) ? "Add-on share" : "Cross-Sell Bonus"} ({nf(totals?.crossSellOrders ?? 0)} order{totals?.crossSellOrders === 1 ? "" : "s"})</td><td className="px-3 py-2 text-right">{nf(totals?.crossSellBonus ?? 0)}</td></tr>
                    {!isNewRulesSnapshot(snap) && (<tr className="border-t border-gray-100 dark:border-slate-800"><td className="px-3 py-2">Upsell Bonus ({nf(totals?.upsellOrders ?? 0)} order{totals?.upsellOrders === 1 ? "" : "s"})</td><td className="px-3 py-2 text-right">{nf(totals?.upsellBonus ?? 0)}</td></tr>)}
                    {(totals?.carryOverOrders ?? 0) > 0 && (
                      <tr className="border-t border-gray-100 bg-blue-50/50 text-[11px] dark:border-slate-800 dark:bg-blue-500/10 [&>td]:[color:inherit]">
                        <td className="px-3 py-1.5 italic text-blue-800 dark:text-blue-200">of which carried over from earlier weeks ({nf(totals?.carryOverOrders ?? 0)} order{totals?.carryOverOrders === 1 ? "" : "s"} placed before {longDate(weekStart)}, delivered this week)</td>
                        <td className="px-3 py-1.5 text-right italic text-blue-800 dark:text-blue-200">{nf(totals?.carryOverBonus ?? 0)}</td>
                      </tr>
                    )}
                    {(totals?.adjustments ?? 0) > 0 && (
                      <tr className="border-t border-gray-100 dark:border-slate-800">
                        <td className="px-3 py-2">Bonus corrections{snap?.adjustments?.length ? <span className="block text-[11px] text-gray-500">{snap.adjustments.map((item) => item.label).join("; ")}</span> : null}</td>
                        <td className="px-3 py-2 text-right text-emerald-700 dark:text-emerald-300">+{nf(totals?.adjustments ?? 0)}</td>
                      </tr>
                    )}
                    {(totals?.reviewBonus ?? 0) !== 0 && (
                      <tr className="border-t border-gray-100 dark:border-slate-800">
                        <td className="px-3 py-2">Customer review bonus{snap?.reviewBonuses?.length ? <span className="block text-[11px] text-gray-500">{snap.reviewBonuses.map((item) => item.label).join("; ")}</span> : null}</td>
                        <td className="px-3 py-2 text-right text-emerald-700 dark:text-emerald-300">{(totals?.reviewBonus ?? 0) < 0 ? "-" : "+"}{nf(Math.abs(totals?.reviewBonus ?? 0))}</td>
                      </tr>
                    )}
                    <tr className="border-t border-gray-100 dark:border-slate-800">
                      <td className="px-3 py-2">Fines / Deductions{snap?.fines?.length ? <span className="block text-[11px] text-gray-500">{snap.fines.map((fine) => fine.label).join("; ")}</span> : null}</td>
                      <td className="px-3 py-2 text-right">{nf(totals?.fines ?? 0)}</td>
                    </tr>
                    {(totals?.carriedFines ?? 0) > 0 && (
                      <tr className="border-t border-gray-100 dark:border-slate-800">
                        <td className="px-3 py-2">Fines carried from last week<span className="block text-[11px] text-gray-500">Last week's bonus could not cover them</span></td>
                        <td className="px-3 py-2 text-right text-rose-600">-{nf(totals?.carriedFines ?? 0)}</td>
                      </tr>
                    )}
                    {(totals?.pendingLogMisses ?? 0) > 0 && (
                      <tr className="border-t border-gray-100 bg-amber-50/50 text-[11px] dark:border-slate-800 dark:bg-amber-500/10 [&>td]:[color:inherit]">
                        <td className="px-3 py-1.5 italic text-amber-800 dark:text-amber-200">Missed logs waiting for owner approval (not deducted yet)</td>
                        <td className="px-3 py-1.5 text-right italic text-amber-800 dark:text-amber-200">{nf(totals?.pendingLogMisses ?? 0)}</td>
                      </tr>
                    )}
                    {snap?.payoutChangeDetail && (
                      <>
                        <tr className="border-t border-gray-100 dark:border-slate-800">
                          <td className="px-3 py-2">System figure<span className="block text-[11px] text-gray-500">What the system worked out</span></td>
                          <td className="px-3 py-2 text-right">{nf(totals?.systemFinalBonus ?? 0)}</td>
                        </tr>
                        <tr className="border-t border-gray-100 bg-amber-50/60 dark:border-slate-800 dark:bg-amber-500/10 [&>td]:[color:inherit]">
                          <td className="px-3 py-2 text-amber-900 dark:text-amber-100">
                            Changed by {snap.payoutChangeDetail.changedByName ?? "your manager"}
                            <span className="block text-[11px] font-normal text-amber-800 dark:text-amber-200">Reason: {snap.payoutChangeDetail.reason}</span>
                          </td>
                          <td className={`px-3 py-2 text-right font-semibold ${snap.payoutChangeDetail.amount < 0 ? "text-rose-600" : "text-emerald-700"}`}>{signedMoney(snap.payoutChangeDetail.amount, paySym)}</td>
                        </tr>
                      </>
                    )}
                    <tr className="bg-emerald-50 font-bold text-gray-900 dark:bg-emerald-500/10 dark:text-slate-50 [&>td]:[color:inherit]">
                      <td className="px-3 py-2.5">Final Bonus Payable</td>
                      <td className="px-3 py-2.5 text-right text-[15px] text-emerald-700 dark:text-emerald-300">{paySym}{nf(totals?.finalBonus ?? 0)}</td>
                    </tr>
                  </tbody>
                </table>
                {(totals?.unpaidFines ?? 0) > 0 && (
                  <p className="m-0 mt-2 rounded-lg bg-rose-50 px-2 py-1.5 text-[11px] font-semibold text-rose-700">₦{nf(totals?.unpaidFines ?? 0)} of fines is more than this week's bonus. It will come off next week's bonus.</p>
                )}
                <p className="m-0 mt-2 px-1 text-[11px] text-gray-500 dark:text-slate-400">
                  Bonus is paid on the {nf(totals?.deliveredForBonus ?? 0)} orders delivered between {longDate(weekStart)} and {longDate(weekEnd)}.
                </p>
              </div>
            </Panel>
            {snap?.monthlyIncentive ? <MonthlyIncentiveSection report={snap.monthlyIncentive} sym={paySym} mine /> : null}
          </div>
        </div>

        {/* ── Right column: Report Submission ─────────────────────── */}
        <div className="space-y-4">
          <Panel className="p-5">
            <h2 className="m-0 text-[15px] font-bold text-gray-900 dark:text-slate-50">Report Submission</h2>
            <p className="m-0 mt-1 text-[12px] text-gray-500 dark:text-slate-400">Review your report and submit to your manager.</p>
            <div className="mt-5"><WorkflowSteps steps={steps} /></div>
            <button
              type="button"
              disabled={!canSubmit || submitting}
              data-why={whyNotSubmit}
              onClick={async () => {
                setSubmitting(true);
                setSubmitError("");
                try {
                  await onSubmit(note.trim(), openReturns.map((row) => ({ correctionId: row.id, response: (responses[row.id] ?? "").trim() })));
                } catch (err: any) {
                  setSubmitError(err?.message ?? "Could not submit.");
                } finally {
                  setSubmitting(false);
                }
              }}
              className="!min-h-0 mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-[13px] font-bold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-4 w-4" /> {submitting ? "Submitting…" : status === "returned" ? "Resubmit to Manager" : "Submit to Manager"}
            </button>
            {(status === "draft" || status === "returned") && (
              <p className={`m-0 mt-2 text-[11px] ${!canSubmitNow ? "text-gray-500" : blocked ? "font-semibold text-amber-700 dark:text-amber-300" : todayKey > dueDate && status === "draft" ? "font-semibold text-rose-600" : "text-gray-600 dark:text-slate-300"}`}>
                {beforeStart && status === "draft"
                  ? "Weekly reports start with the week of 27 Sept - 3 Oct 2026. This week is already settled, so there is nothing to submit."
                  : !canSubmitNow
                  ? `Opens on Tuesday, ${longDate(openDay)}. Submit it that day, after the weekend's orders are attended to.`
                  : blocked
                  ? `${blockedMessage} You will not be marked late for the wait.`
                  : todayKey > dueDate && status === "draft"
                    ? `Late: this was due by the end of ${longDate(dueDate)}. You can still submit; it will be marked late.`
                    : status === "draft" ? (todayKey === dueDate ? `Due today, by the end of ${longDate(dueDate)}.` : `Due by the end of ${longDate(dueDate)}.`) : "Answer each comment, then resubmit."}
              </p>
            )}
            {status === "returned" && openReturns.some((row) => !(responses[row.id] ?? "").trim()) && (
              <p className="m-0 mt-2 text-[11px] text-rose-600">Answer each comment above before you resubmit.</p>
            )}
            {submitError && <p className="m-0 mt-2 rounded-lg bg-rose-50 px-3 py-2 text-[12px] font-semibold text-rose-700">{submitError}</p>}
          </Panel>

          <Panel className="p-5">
            <h3 className="m-0 text-[14px] font-bold text-gray-900 dark:text-slate-50">Current Status</h3>
            <div className="mt-2.5"><StepBadge tone={status === "returned" ? "gray" : "green"}><RepStatusPill status={status} /></StepBadge></div>
            <p className="m-0 mt-2 text-[12px] text-gray-500 dark:text-slate-400">
              {report?.submittedAt
                ? `Last submitted: ${dateTimeText(report.submittedAt)}`
                : snap ? `Figures worked out: ${dateTimeText(snap.generatedAt)}` : loading ? "Working out your figures…" : ""}
            </p>
            <div className="mt-4">
              <NoteBox
                label="Add a Note (Optional)"
                value={note}
                onChange={setNote}
                disabled={!(status === "draft" || status === "returned")}
                placeholder="Write a note for your manager..."
              />
            </div>
          </Panel>

          {bonusQueries.length > 0 && (
            <Panel className="p-5">
              <h3 className="m-0 text-[14px] font-bold text-gray-900 dark:text-slate-50">My Bonus Queries</h3>
              <ul className="m-0 mt-3 list-none space-y-3 p-0">
                {bonusQueries.slice(0, 6).map((query) => (
                  <li key={query.id} className="rounded-xl border border-gray-100 p-3 text-[12px] dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-gray-900 dark:text-slate-100">Week of {longDate(query.weekStart)}</span>
                      <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${query.status === "open" ? "bg-amber-50 text-amber-700" : query.status === "corrected" ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>
                        {query.status === "open" ? "With manager" : query.status === "corrected" ? "Corrected" : "No change"}
                      </span>
                    </div>
                    {query.orderRefs.length > 0 && <p className="m-0 mt-1 text-gray-500">Orders: {query.orderRefs.map((ref) => `#${ref}`).join(", ")}</p>}
                    {query.managerResponse && <p className="m-0 mt-1 text-gray-700 dark:text-slate-300">"{query.managerResponse}" — {query.resolvedByName ?? "Manager"}</p>}
                    {query.status === "corrected" && query.correctionWeekStart && (
                      <p className="m-0 mt-1 font-semibold text-emerald-700 dark:text-emerald-300">+{nf(query.correctionAmount)} added to your bonus for the week of {longDate(query.correctionWeekStart)}.</p>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      {isHeadOfSales && renderHeadOfSales ? renderHeadOfSales() : null}

      {onCheckLogMiss && onEscalateLogMiss && (
        <MyMissedLogsPanel misses={logMisses} disputes={logMissDisputes} canDispute={canDispute}
          onCheck={onCheckLogMiss} onEscalate={onEscalateLogMiss} onChecked={() => onLogMissChecked?.()} />
      )}

      {onExplainFlag && (
        <FlaggedOrdersPanel orders={flaggedOrders} canExplain={canAppealFines} onExplain={onExplainFlag} />
      )}

      {onAppealFine && (
        <MyFinesPanel fines={myFines} appeals={fineAppeals} canAppeal={canAppealFines} closedNote={appealClosedNote} onAppeal={onAppealFine} />
      )}

      {/* ── 5 Order Details ───────────────────────────────────────── */}
      <Panel>
        <div className="flex flex-col gap-3 pb-1 xl:flex-row xl:items-start xl:justify-between">
          <NumberedHeader n={5} title="Order Details" subtitle="All your orders for this week. Filter, search and verify." />
          <div className="flex flex-wrap items-center gap-2 px-5 pt-4 xl:pl-0">
            <label className="flex h-10 min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-gray-200 px-3 dark:border-slate-700">
              <Search className="h-4 w-4 text-gray-400" />
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search order ID, customer name or phone..." className="w-full border-0 bg-transparent text-[12px] outline-none dark:text-slate-100" />
            </label>
            <select value={productFilter} onChange={(event) => setProductFilter(event.target.value)} className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-[12px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              <option value="">All Products</option>
              {productOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-[12px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              <option value="">All Status</option>
              {Array.from(new Set(orders.map((row) => row.status))).sort().map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-[12px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              <option value="">All Types</option>
              {["Upsell", "Cross-Sell", "Upsell + Cross-Sell", "Standard"].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <button
              type="button"
              onClick={() => downloadCsv(`weekly-report-${weekStart}.csv`,
                ["#", "Order ID", "Date", "Customer", "Product", "Type", "Amount", "Status", "Bonus"],
                filteredOrders.map((row, index) => [index + 1, row.id, row.date, row.customer, row.product, row.type, row.amount, row.status, row.bonus]))}
              className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl border border-gray-200 px-4 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-100"
            >
              <Download className="h-4 w-4" /> Export
            </button>
          </div>
        </div>
        <div className="overflow-x-auto px-3 pb-4 pt-3">
          <table className="w-full !min-w-[960px] text-left text-[12px]">
            <thead className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-slate-400 [&_th]:[color:inherit]">
              <tr className="bg-gray-50 dark:bg-slate-800/60 [&>th]:bg-transparent [&>th]:[color:inherit]">
                <th className="px-3 py-2.5 font-bold">#</th>
                <th className="px-3 py-2.5 font-bold">Order ID</th>
                <th className="px-3 py-2.5 font-bold">Date</th>
                <th className="px-3 py-2.5 font-bold">Customer</th>
                <th className="px-3 py-2.5 font-bold">Product</th>
                <th className="px-3 py-2.5 font-bold">Type</th>
                <th className="px-3 py-2.5 font-bold">Amount ({sym})</th>
                <th className="px-3 py-2.5 font-bold">Status</th>
                <th className="px-3 py-2.5 font-bold">Bonus ({paySym})</th>
                <th className="w-8 px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {filteredOrders.slice(orderPage * PAGE_SIZE, orderPage * PAGE_SIZE + PAGE_SIZE).map((row, rowIndex) => { const index = orderPage * PAGE_SIZE + rowIndex; return (
                <tr key={row.id} className="border-t border-gray-100 dark:border-slate-800">
                  <td className="px-3 py-2.5 text-gray-600 dark:text-slate-300">{index + 1}</td>
                  <td className="px-3 py-2.5 font-bold text-gray-900 dark:text-slate-100">#{row.id}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-gray-700 dark:text-slate-300">
                    {longDate(row.date)}
                    {!row.placedThisWeek && <span className="mt-0.5 block text-[10px] font-bold text-blue-700 dark:text-blue-300">Carried over · delivered {row.deliveredDate ? longDate(row.deliveredDate) : ""}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-gray-800 dark:text-slate-200">{row.customer}</td>
                  <td className="px-3 py-2.5 text-gray-800 dark:text-slate-200">{row.product}</td>
                  <td className="px-3 py-2.5"><OrderTypePill type={row.type} /></td>
                  <td className="px-3 py-2.5 text-gray-800 dark:text-slate-200">{nf(row.amount)}</td>
                  <td className="px-3 py-2.5"><OrderStatusPill status={row.status} /></td>
                  <td className="px-3 py-2.5 text-gray-800 dark:text-slate-200">
                    {row.bonus > 0 ? nf(row.bonus) : "-"}
                    {row.bonusNote ? <span className="mt-0.5 block max-w-[220px] text-[10px] font-semibold leading-snug text-amber-700 dark:text-amber-300">{row.bonusNote}</span> : null}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      aria-label={`More for order ${row.id}`}
                      onClick={(event) => {
                        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                        // Near the bottom of the screen the menu opens upward, or it runs off the edge.
                        const up = window.innerHeight - rect.bottom < 120 && rect.top > 120;
                        setMenuFor(menuFor?.id === row.id ? null : { id: row.id, x: rect.right, y: up ? window.innerHeight - rect.top : rect.bottom, up });
                      }}
                      className="!min-h-0 rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-800"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ); })}
              {filteredOrders.length === 0 && (
                <tr><td colSpan={10} className="px-3 py-8 text-center text-gray-500">{loading ? "Loading your orders…" : "No orders match."}</td></tr>
              )}
            </tbody>
          </table>
          {filteredOrders.length > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-3 px-3 pt-3 text-[12px] text-gray-600 dark:text-slate-300">
              <span>Showing {orderPage * PAGE_SIZE + 1}–{Math.min(filteredOrders.length, (orderPage + 1) * PAGE_SIZE)} of {filteredOrders.length} orders</span>
              <span className="flex gap-1">
                <button type="button" disabled={orderPage === 0} onClick={() => setOrderPage(orderPage - 1)} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1.5 font-semibold disabled:opacity-40 dark:border-slate-700">Previous</button>
                <button type="button" disabled={(orderPage + 1) * PAGE_SIZE >= filteredOrders.length} onClick={() => setOrderPage(orderPage + 1)} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1.5 font-semibold disabled:opacity-40 dark:border-slate-700">Next</button>
              </span>
            </div>
          )}
        </div>
      </Panel>

      {checkOpen && (
        <BonusCheckModal
          weekStart={weekStart}
          weekEnd={weekEnd}
          onClose={() => setCheckOpen(false)}
          onRun={onRunBonusCheck}
          onSend={onSendBonusQuery}
          finalBonus={totals?.systemFinalBonus ?? totals?.finalBonus ?? 0}
        />
      )}

      {menuFor && createPortal(
        <div className="fixed inset-0 z-[70]" onClick={() => setMenuFor(null)}>
          <div
            className="absolute w-44 rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
            style={menuFor.up ? { bottom: menuFor.y + 4, left: Math.max(8, menuFor.x - 176) } : { top: menuFor.y + 4, left: Math.max(8, menuFor.x - 176) }}
            onClick={(event) => event.stopPropagation()}
          >
            {onOpenOrder && (
              <button type="button" className="!min-h-0 block w-full px-4 py-2 text-left text-[13px] hover:bg-gray-50 dark:text-slate-100 dark:hover:bg-slate-800" onClick={() => { onOpenOrder(menuFor.id); setMenuFor(null); }}>
                Open order
              </button>
            )}
            <button type="button" className="!min-h-0 block w-full px-4 py-2 text-left text-[13px] hover:bg-gray-50 dark:text-slate-100 dark:hover:bg-slate-800" onClick={() => { void writeClipboard(menuFor.id, { label: "the order ID" }); setMenuFor(null); }}>
              Copy order ID
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

/**
 * Check My Bonus (Bright, 1 Oct 2026): the system checks first. Problems go
 * to the manager automatically; if it finds none, the rep sees why and can
 * still send it with a reason.
 */
function BonusCheckModal({ weekStart, weekEnd, finalBonus, onClose, onRun, onSend }: {
  weekStart: string;
  weekEnd: string;
  finalBonus: number;
  onClose: () => void;
  onRun: (orderRefs: string[]) => { verdict: "accurate" | "issues"; findings: BonusCheckFinding[] } | null;
  onSend: (body: { orderRefs: string[]; message?: string; check: { verdict: "accurate" | "issues"; findings: BonusCheckFinding[]; checkedFinalBonus?: number }; sendDespiteAccurate?: boolean }) => Promise<{ sent: boolean }>;
}) {
  const [refsText, setRefsText] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ verdict: "accurate" | "issues"; findings: BonusCheckFinding[] } | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useProblemPopup(error);
  const [disagree, setDisagree] = useState("");
  const refs = refsText.split(/[\s,]+/).map((ref) => ref.replace(/^#/, "").trim()).filter(Boolean).slice(0, 20);
  const field = "w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-[13px] text-gray-800 outline-none focus:border-[#1F8FE0] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100";

  const run = async () => {
    setError("");
    const check = onRun(refs);
    if (!check) { setError("Your figures are still loading. Try again in a moment."); return; }
    setResult(check);
    setBusy(true);
    try {
      // Problems go straight to the manager; an "accurate" result is only recorded.
      const response = await onSend({ orderRefs: refs, message: note.trim() || undefined, check: { ...check, checkedFinalBonus: finalBonus } });
      setSent(response.sent);
    } catch (err: any) {
      setError(err?.message ?? "Could not record the check.");
    } finally {
      setBusy(false);
    }
  };

  const sendAnyway = async () => {
    if (!result) return;
    setBusy(true);
    setError("");
    try {
      const response = await onSend({ orderRefs: refs, message: disagree.trim(), check: { ...result, checkedFinalBonus: finalBonus }, sendDespiteAccurate: true });
      setSent(response.sent);
    } catch (err: any) {
      setError(err?.message ?? "Could not send it.");
    } finally {
      setBusy(false);
    }
  };

  const icon = (level: BonusCheckFinding["level"]) => level === "issue"
    ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
    : level === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />;

  return (
    <Modal title="Check My Bonus" subtitle={`Week ${longDate(weekStart)} – ${longDate(weekEnd)}. The system checks your bonus first.`} onClose={onClose}>
      <div className="space-y-4 px-6 py-5">
        {!result ? (
          <>
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-bold text-gray-700 dark:text-slate-300">Which orders do you think were underpaid? (optional)</span>
              <input className={field} value={refsText} onChange={(event) => setRefsText(event.target.value)} placeholder="e.g. 4307, 4312 — leave empty to check the whole week" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-bold text-gray-700 dark:text-slate-300">What do you think is wrong? (optional)</span>
              <textarea className={`${field} resize-none`} rows={3} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. I sold an Edge Brusher add-on on #4307 but got no cross-sell bonus" />
            </label>
            {error && <p className="m-0 rounded-lg bg-rose-50 px-3 py-2 text-[12px] font-semibold text-rose-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="!min-h-0 rounded-xl border border-gray-200 px-4 py-2 text-[13px] font-semibold text-gray-700 dark:border-slate-700 dark:text-slate-200">Cancel</button>
              <button type="button" onClick={run} disabled={busy} className="!min-h-0 inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-[13px] font-bold text-white hover:bg-violet-700 disabled:opacity-50"><SearchCheck className="h-4 w-4" /> Run the check</button>
            </div>
          </>
        ) : (
          <>
            {result.verdict === "accurate" ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                <p className="m-0 flex items-center gap-2 text-[14px] font-bold text-emerald-800 dark:text-emerald-200"><CheckCircle2 className="h-5 w-5" /> Accurate — nothing is missing</p>
                <p className="m-0 mt-1 text-[12px] text-emerald-800 dark:text-emerald-200">Your bonus of ₦{nf(finalBonus)} matches your orders. Here is what was checked:</p>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                <p className="m-0 flex items-center gap-2 text-[14px] font-bold text-amber-800 dark:text-amber-200"><AlertTriangle className="h-5 w-5" /> The check found {result.findings.filter((f) => f.level === "issue").length} problem{result.findings.filter((f) => f.level === "issue").length === 1 ? "" : "s"}</p>
                <p className="m-0 mt-1 text-[12px] text-amber-800 dark:text-amber-200">{busy ? "Sending it to your manager…" : sent ? "Sent to your manager to review and correct. You'll get a notification when they answer." : "It could not be sent yet."}</p>
              </div>
            )}
            <ul className="m-0 max-h-[40vh] list-none space-y-2 overflow-y-auto p-0">
              {result.findings.map((finding, index) => (
                <li key={index} className="flex items-start gap-2 text-[13px] text-gray-800 dark:text-slate-200">{icon(finding.level)}<span>{finding.text}</span></li>
              ))}
              {result.findings.length === 0 && <li className="text-[13px] text-gray-500">No delivered orders this week, so there is nothing to pay yet.</li>}
            </ul>
            {result.verdict === "accurate" && !sent && (
              <div className="space-y-2 border-t border-gray-100 pt-4 dark:border-slate-800">
                <p className="m-0 text-[12px] font-bold text-gray-700 dark:text-slate-300">Still think something is wrong?</p>
                <textarea className={`${field} resize-none`} rows={3} maxLength={1000} value={disagree} onChange={(event) => setDisagree(event.target.value)} placeholder="Explain what the system missed, e.g. order #4307 is mine but shows under another rep" />
                <div className="flex justify-end">
                  <button type="button" disabled={busy || disagree.trim().length < 5} data-why={busy ? "" : "Your reason is too short. Type at least 5 letters saying what you disagree with, then send."} onClick={sendAnyway} className="!min-h-0 rounded-xl border border-amber-300 px-4 py-2 text-[13px] font-bold text-amber-700 hover:bg-amber-50 disabled:opacity-40 dark:text-amber-200">Send to my manager anyway</button>
                </div>
              </div>
            )}
            {result.verdict === "accurate" && sent && (
              <p className="m-0 rounded-lg bg-blue-50 px-3 py-2 text-[12px] font-semibold text-blue-800">Sent to your manager, marked "system says accurate". You'll get a notification when they answer.</p>
            )}
            {error && <p className="m-0 rounded-lg bg-rose-50 px-3 py-2 text-[12px] font-semibold text-rose-700">{error}</p>}
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="!min-h-0 rounded-xl bg-gray-900 px-4 py-2 text-[13px] font-bold text-white dark:bg-slate-700">Done</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
