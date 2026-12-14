import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BookOpen, CheckCircle2, ClipboardCheck, Layers, ListTodo, TrendingUp, Clock, Coins, Info, ListChecks, Loader2, PackageCheck, PiggyBank, Receipt, RefreshCw, SearchX, Settings, TrendingDown, Wallet, X } from "lucide-react";
import { logisticsBonusApi, stockCheckApi, waybillFollowUpApi, type LbCharge, type LbPage, type LbToLog, type ScBoard, type WfDashboard } from "../../lib/api";
import { waybillCheckText } from "../../components/InventoryWeeklyReviewCard";
import { CountdownStrip } from "../../components/FineCountdown";
import { logsCountdown, stockCheckCountdown, waybillNoticeCountdown, waybillSessionCountdown } from "../../lib/inventory-deadlines";
import { useLiveNow } from "../waybill-follow-up/Timers";
import { Banner, Chips, Empty, ErrorCard, Kpi, PageHeader, RangeBar, TabBar, SearchBox, Select, addDays, countdown, dayLabel, lagosToday, naira, sundayOf, surface, timeAt, type DateWindow } from "../stock-check/dash-ui";
import { popProblem } from "../../lib/problem-popup";

/**
 * Logistics Weekly Bonus (Bright, 2 Dec 2026), as a clean dashboard:
 * a week picker, four summary cards (A bonus, B taken off, C paid or owed,
 * still owed), then tabs: what to log now, every charge (filter by type and
 * day, totals under), week by week, how it works, and the Owner's settings.
 */

type Tab = "log" | "charges" | "weeks" | "how" | "settings";
type Kind = "all" | "late" | "stock" | "waybill" | "check";
type ChargeRow = { key: string; kind: Exclude<Kind, "all">; date: string; what: string; detail: string; amount: number; state: "charged" | "not_charged" | "cancelled"; decidedByName?: string | null; note?: string | null; charge: (LbCharge & { kind?: "stock_check" | "waybill_check" }) | null };

const TAB_ICON: Record<Tab, typeof Info> = { log: ListTodo, charges: Layers, weeks: TrendingUp, how: Info, settings: Settings };
const hourText = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`;
const KIND_LABEL: Record<Exclude<Kind, "all">, string> = { late: "Late delivery log", stock: "Daily stock check", waybill: "Waybill follow-up", check: "Waybill check" };
const KIND_DOT: Record<Exclude<Kind, "all">, string> = { late: "bg-rose-500", stock: "bg-violet-500", waybill: "bg-sky-500", check: "bg-amber-500" };
const REVIEW_TEXT: Record<string, string> = { waiting: "Waiting for the manager's scores", scored: "Scored · waiting for the Owner to lock", returned: "Returned to the manager", locked: "Locked" };

export default function LogisticsBonusPage({ onToast, onOpenReconciliation, onOpenStockCheck, onOpenWaybills }: { onToast: (message: string) => void; onOpenReconciliation: () => void; onOpenStockCheck?: () => void; onOpenWaybills?: () => void }) {
  // Every live deadline side by side (Bright, 3 Dec 2026: no fine as a surprise).
  const [board, setBoard] = useState<ScBoard | null>(null);
  const [wf, setWf] = useState<WfDashboard | null>(null);
  useEffect(() => {
    const pull = () => { stockCheckApi.board().then(setBoard).catch(() => setBoard(null)); waybillFollowUpApi.dashboard().then(setWf).catch(() => setWf(null)); };
    pull(); const t = window.setInterval(pull, 2 * 60_000); return () => window.clearInterval(t);
  }, []);
  const todayKey = lagosToday();
  // This Week by default; any range from the date bar (Bright, 2 Dec 2026).
  const [win, setWin] = useState<DateWindow>({ start: sundayOf(todayKey), end: addDays(sundayOf(todayKey), 6) });
  const isOneWeek = sundayOf(win.start) === win.start && win.end === addDays(win.start, 6);
  const week = isOneWeek ? win.start : "";
  const setWeek = (start: string) => setWin({ start, end: addDays(start, 6) });
  const [data, setData] = useState<LbPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("log");
  const nowMs = useLiveNow(data?.nowMs);

  const load = useCallback(async (target = week) => {
    setLoading(true);
    try { setData(await logisticsBonusApi.page(target || undefined, target ? undefined : { from: win.start, to: win.end })); setError(""); }
    catch (loadError: any) { setError(String(loadError?.message ?? "Could not load the bonus. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, [week, win.start, win.end]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = window.setInterval(() => { void load(); }, 5 * 60_000); return () => window.clearInterval(t); }, [load]);

  const charges: ChargeRow[] = useMemo(() => !data ? [] : [
    ...data.charges.map((row) => ({ key: `c-${row.id}`, kind: "late" as const, date: row.date, what: KIND_LABEL.late, detail: `#${row.orderId} · ${row.product} × ${row.pieces}`, amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note, charge: row })),
    ...(data.stockCheckCharges ?? []).map((row) => ({
      key: `s-${row.id}`, kind: "stock" as const, date: row.date, what: row.kind === "missed" ? "Stock check missed" : row.kind === "copied_count" ? "Stock count changed to match the system" : "Stock count not fixed", detail: row.hub, amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note,
      charge: { id: row.id, orderId: "", product: row.hub, pieces: 0, date: row.date, deliveredAt: "", amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note, kind: "stock_check" as const }
    })),
    ...data.waybillFines.map((row) => ({ key: `w-${row.id}`, kind: "waybill" as const, date: row.date, what: KIND_LABEL.waybill, detail: `Waybill ${row.waybillId}`, amount: row.amount, state: "charged" as const, charge: null })),
    ...(data.waybillChecks ?? []).map((row) => {
      const t = waybillCheckText(row);
      return {
        key: `k-${row.id}`, kind: "check" as const, date: row.date, what: t.title, detail: `${row.waybillId ? `${row.waybillId} · ` : ""}${t.text}`, amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note,
        charge: { id: row.id, orderId: "", product: row.label, pieces: 0, date: row.date, deliveredAt: "", amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note, kind: "waybill_check" as const }
      };
    })
  ].sort((a, b) => b.date.localeCompare(a.date)), [data]);

  if (!data) {
    return <div className="w-full p-4 sm:p-6">{error ? <ErrorCard message={error} onRetry={() => load()} /> : <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the bonus…</div>}</div>;
  }

  const w = data.week;
  const thisWeek = sundayOf(data.today);
  const weekCount = data.weekCount ?? 1;
  const multi = !isOneWeek;
  const isThisWeek = !multi && w.weekStart === thisWeek;
  const stockCheck = w.stockCheckCharges ?? 0;
  const waybillChecks = w.waybillCheckFines ?? 0;
  const reviewOff = w.reviewDeduction ?? 0;
  const takenOff = w.broughtForward + w.lateLogCharges + w.waybillFines + stockCheck + waybillChecks + reviewOff;
  const review = data.review ?? null;
  const reviewState = review?.status ?? "waiting";
  const kept = w.bonus > 0 ? Math.max(0, Math.min(1, Math.max(0, w.net) / w.bonus)) : 0;
  const s = data.settings;
  const lateNow = data.toLog.filter((row) => row.late || nowMs >= row.nextChargeMs);
  const overdueNow = data.toLog.filter((row) => !row.late && nowMs >= row.deadlineMs && nowMs < row.nextChargeMs);
  const beforeStart = w.weekEnd < s.chargesFrom;

  const tabs: Array<{ key: Tab; label: string; count?: number; show: boolean }> = [
    { key: "log", label: "Log these now", count: isThisWeek ? data.toLog.length : undefined, show: isThisWeek },
    { key: "charges", label: "Charges", count: charges.filter((row) => row.state === "charged").length, show: true },
    { key: "weeks", label: "Week by week", show: true },
    { key: "how", label: "How it works", show: true },
    { key: "settings", label: "Settings", show: data.canManage }
  ];
  const activeTab = tabs.find((t) => t.key === tab && t.show) ? tab : "charges";

  return (
    <div className="w-full space-y-4 p-4 sm:p-6">
      <PageHeader
        title="Weekly Bonus"
        subtitle={<>{data.person ? <b className="font-semibold text-gray-700 dark:text-slate-200">{data.person.name}</b> : "Nobody on the bonus yet"} · {naira(data.settings.weeklyAmount)} a week, less what comes off</>}
        right={<>
          <button type="button" onClick={() => load()} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Refresh">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>
        </>}
      />

      <RangeBar value={win} onChange={setWin} todayKey={todayKey} />
      {multi && <Banner tone="purple" icon={Info}>The bonus is paid by the week, so the cards add up the <b>{weekCount} week{weekCount === 1 ? "" : "s"}</b> that touch these dates ({dayLabel(w.weekStart)} – {dayLabel(w.weekEnd)}). The Charges tab shows only what is dated {dayLabel(win.start)} – {dayLabel(win.end)}.</Banner>}
      {error && <ErrorCard message={error} onRetry={() => load()} />}
      {!data.person && <Banner tone="amber" icon={AlertTriangle}>Nobody is on this bonus: there must be exactly one active Inventory &amp; Logistics user. Late logs are recorded but not charged.</Banner>}
      {!data.started && <Banner tone="purple" icon={Info}><b>Starts {dayLabel(s.chargesFrom, true)}.</b> Until then nothing is charged. Deliveries before that day never count.</Banner>}
      {isThisWeek && overdueNow.length > 0 && (
        <Banner tone="amber" icon={Clock}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span><b>{overdueNow.length} delivered order{overdueNow.length === 1 ? " was" : "s were"} due at {hourText(s.deadlineHour)}.</b> Log {overdueNow.length === 1 ? "it" : "them"} before {hourText(s.chargeHour)} ({countdown(Math.min(...overdueNow.map((row) => row.nextChargeMs)) - nowMs)} left) or the charge starts.</span>
            <button type="button" onClick={onOpenReconciliation} className="rounded-lg bg-amber-600 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-amber-700">Log them now</button>
          </div>
        </Banner>
      )}
      {isThisWeek && lateNow.length > 0 && (
        <Banner tone="red" icon={AlertTriangle}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span><b>{lateNow.length} delivered order{lateNow.length === 1 ? " is" : "s are"} late.</b> Each costs more every working morning until logged.</span>
            <button type="button" onClick={onOpenReconciliation} className="rounded-lg bg-rose-600 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-rose-700">Log them now</button>
          </div>
        </Banner>
      )}

      {isThisWeek && (
        <CountdownStrip nowMs={nowMs} items={[
          logsCountdown(data, nowMs, onOpenReconciliation),
          ...(board ? [stockCheckCountdown(board, nowMs, onOpenStockCheck)] : []),
          ...(wf ? [waybillSessionCountdown(wf, onOpenWaybills), ...(() => { const n = waybillNoticeCountdown(wf, onOpenWaybills); return n ? [n] : []; })()] : [])
        ]} />
      )}

      {/* A · B · C · owed */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Wallet} tone="purple" label={multi ? `A · Bonus (${weekCount} week${weekCount === 1 ? "" : "s"})` : "A · Bonus this week"} value={naira(w.bonus)} sub={multi ? `${naira(s.weeklyAmount)} a week` : "If every delivery is logged on time"} />
        <Kpi icon={TrendingDown} tone={takenOff ? "red" : "slate"} label="B · Taken off" value={takenOff ? `−${naira(takenOff)}` : naira(0)}>
          <div className="mt-2 space-y-1 text-[12px]">
            {[["Late logs", w.lateLogCharges, "bg-rose-500"], ["Stock checks", stockCheck, "bg-violet-500"], ["Waybill fines", w.waybillFines, "bg-sky-500"], ["Waybill checks", waybillChecks, "bg-amber-500"], ["Weekly review", reviewOff, "bg-fuchsia-500"], ["Owed from before", w.broughtForward, "bg-slate-400"]].map(([label, value, dot]) => (
              <div key={String(label)} className="flex items-center justify-between gap-2 text-gray-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${dot}`} />{label}</span>
                <span className={Number(value) ? "font-semibold text-rose-600" : "text-gray-400"}>{Number(value) ? `−${naira(Number(value))}` : "₦0"}</span>
              </div>
            ))}
          </div>
        </Kpi>
        <Kpi icon={PiggyBank} tone={w.net < 0 ? "red" : "green"} label={w.net < 0 ? "C · You owe" : isThisWeek ? "C · You get (so far)" : multi ? "C · Paid in these weeks" : "C · Paid"} value={naira(w.net)}
          sub={w.net < 0 ? "Comes off next week" : `${Math.round(kept * 100)}% of the bonus kept`}>
          {w.net >= 0 && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${kept * 100}%` }} /></div>}
        </Kpi>
        <Kpi icon={Coins} tone={data.owedNow ? "red" : "slate"} label="Still owed overall" value={naira(data.owedNow)} sub={data.owedNow ? "Taken from the coming weeks" : "Nothing owed"} />
      </div>

      {/* Weekly review (Bright, 11 Dec 2026): the bonus passes through the weekly report. */}
      {!multi && data.reviewNeeded && (
        <div className={`${surface} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
          <div className="flex min-w-0 items-center gap-3">
            <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${reviewState === "locked" ? "bg-emerald-50 text-emerald-600" : "bg-[#EEEBFC] text-[#5B3FD9]"}`}><ClipboardCheck className="h-5 w-5" /></span>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-gray-900 dark:text-white">Weekly review · {REVIEW_TEXT[reviewState]}</div>
              <div className="text-[12.5px] text-gray-500 dark:text-slate-400">
                {review
                  ? <>Accuracy <b className={review.accuracy < 100 ? "text-rose-600" : "text-emerald-700"}>{review.accuracy}/100</b>{review.accuracyNote ? ` (${review.accuracyNote})` : ""} · Speed <b className={review.speed < 100 ? "text-rose-600" : "text-emerald-700"}>{review.speed}/100</b>{review.speedNote ? ` (${review.speedNote})` : ""}</>
                  : <>After the week ends, the manager scores Accuracy and Speed out of 100. Each below 100 takes {naira(s.reviewDeduction ?? 1000)} off. This week is paid once the Owner locks it.</>}
              </div>
            </div>
          </div>
          {review && <span className={`text-[16px] font-bold tabular-nums ${review.deduction ? "text-rose-600" : "text-emerald-700"}`}>{review.deduction ? `−${naira(review.deduction)}` : "Nothing off"}</span>}
        </div>
      )}

      {/* Tabs */}
      <div className={`${surface} overflow-hidden`}>
        <TabBar value={activeTab} onChange={setTab} items={tabs.filter((t) => t.show).map((t) => ({ key: t.key, label: t.label, icon: TAB_ICON[t.key], count: t.count }))} />
        {activeTab === "log" && <LogNow rows={data.toLog} nowMs={nowMs} perPiece={s.perPiece} onOpenReconciliation={onOpenReconciliation} flagged={data.flagged} />}
        {activeTab === "charges" && <Charges rows={charges} weekStart={w.weekStart} canManage={data.canManage} beforeStart={beforeStart} onToast={onToast} onChanged={() => load()} />}
        {activeTab === "weeks" && <Weeks data={data} thisWeek={thisWeek} onPick={(d) => { setWeek(d); setTab("charges"); }} />}
        {activeTab === "how" && <How data={data} />}
        {activeTab === "settings" && data.canManage && <SettingsForm data={data} onSaved={() => { onToast("Bonus settings saved."); void load(); }} />}
      </div>
    </div>
  );
}

// ── Log these now ────────────────────────────────────────────────────────────

function LogNow({ rows, nowMs, perPiece, onOpenReconciliation, flagged }: { rows: LbToLog[]; nowMs: number; perPiece: number; onOpenReconciliation: () => void; flagged: LbPage["flagged"] }) {
  const [filter, setFilter] = useState<"all" | "late" | "soon">("all");
  const [search, setSearch] = useState("");
  // Due at 9 AM, charged at 10 AM: "late" = the charge has started.
  const late = (row: LbToLog) => row.late || nowMs >= row.nextChargeMs;
  const overdue = (row: LbToLog) => !late(row) && nowMs >= row.deadlineMs;
  const soon = (row: LbToLog) => !late(row) && (overdue(row) || row.deadlineMs - nowMs < 3 * 3600_000);
  const shown = rows.filter((row) => (filter === "all" || (filter === "late" ? late(row) : soon(row)))
    && (!search.trim() || `${row.orderId} ${row.product} ${row.agent} ${row.state}`.toLowerCase().includes(search.trim().toLowerCase())));
  const tomorrow = shown.filter(late).reduce((sum, row) => sum + row.nextChargeAmount, 0);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3 sm:p-4 dark:border-slate-800">
        <Chips value={filter} onChange={setFilter} items={[
          { key: "all", label: "All", count: rows.length },
          { key: "late", label: "Late", count: rows.filter(late).length, dot: "bg-rose-500" },
          { key: "soon", label: "Due soon", count: rows.filter(soon).length, dot: "bg-amber-500" }
        ]} />
        <SearchBox value={search} onChange={setSearch} placeholder="Search order, product or agent" />
        <button type="button" onClick={onOpenReconciliation} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5B3FD9] px-4 text-[13.5px] font-semibold text-white hover:bg-[#4a31c4]"><PackageCheck className="h-4 w-4" /> Open Delivered Stock Reconciliation</button>
      </div>
      {rows.length === 0
        ? <Empty icon={ClipboardCheck} happy title="All delivered orders are logged" text="Nothing is costing money right now." />
        : shown.length === 0 ? <Empty icon={SearchX} title="Nothing fits these filters" />
          : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full !min-w-[760px] text-left text-[13.5px]">
                  <thead className="bg-gray-50/80 text-[11.5px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-slate-800/50 dark:text-slate-400">
                    <tr><th className="px-4 py-2.5">Order</th><th className="px-4 py-2.5">Product</th><th className="px-4 py-2.5 text-right">Pieces</th><th className="px-4 py-2.5">Delivered</th><th className="px-4 py-2.5">Log by</th><th className="px-4 py-2.5 text-right">Cost so far</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
                    {shown.map((row) => {
                      const isLate = late(row);
                      const leftMs = row.deadlineMs - nowMs;
                      return (
                        <tr key={row.lineId} className={isLate ? "bg-rose-50/50 dark:bg-rose-500/5" : ""}>
                          <td className="px-4 py-3"><div className="font-semibold text-gray-900 dark:text-white">#{row.orderId}</div><div className="text-[12px] text-gray-500">{[row.agent, row.state].filter(Boolean).join(" · ")}</div></td>
                          <td className="px-4 py-3">{row.product}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{row.pieces}</td>
                          <td className="px-4 py-3 text-gray-600 dark:text-slate-300">{dayLabel(new Date(Date.parse(row.deliveredAt) + 3600_000).toISOString().slice(0, 10))}, {timeAt(Date.parse(row.deliveredAt))}</td>
                          <td className="px-4 py-3">
                            {isLate
                              ? <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-rose-50 px-2.5 py-1 text-[12px] font-semibold text-rose-600 dark:bg-rose-500/10">Late · next −{naira(row.nextChargeAmount)} {timeAt(row.nextChargeMs)}</span>
                              : overdue(row)
                              ? <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-orange-50 px-2.5 py-1 text-[12px] font-semibold text-orange-700 dark:bg-orange-500/10"><Clock className="h-3 w-3" />Overdue · −{naira(row.nextChargeAmount)} at {timeAt(row.nextChargeMs)} · {countdown(row.nextChargeMs - nowMs)}</span>
                              : <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold ${leftMs < 3 * 3600_000 ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}><Clock className="h-3 w-3" />{timeAt(row.deadlineMs)} · {countdown(leftMs)} left</span>}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">{row.chargedSoFar ? <span className="text-rose-600">−{naira(row.chargedSoFar)}</span> : <span className="text-gray-300">₦0</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <TotalsBar items={[
                { label: "Orders", value: String(shown.length) },
                { label: "Pieces", value: String(shown.reduce((sum, row) => sum + row.pieces, 0)) },
                { label: "Cost so far", value: `−${naira(shown.reduce((sum, row) => sum + row.chargedSoFar, 0))}`, tone: "red" },
                { label: "Next morning if not logged", value: `−${naira(tomorrow)}`, tone: "red" }
              ]} note={`${naira(perPiece)} a piece, every working morning`} />
            </>
          )}
      {flagged.length > 0 && (
        <div className="border-t border-gray-100 p-4 dark:border-slate-800">
          <div className="mb-1 flex items-center gap-2 text-[13.5px] font-semibold text-gray-800 dark:text-slate-100"><AlertTriangle className="h-4 w-4 text-amber-500" /> Flagged with a problem ({flagged.length}) · not charged</div>
          <ul className="space-y-1 text-[13px] text-gray-600 dark:text-slate-300">{flagged.map((row) => <li key={row.lineId}><b>#{row.orderId}</b> · {row.product} × {row.pieces}{row.note ? ` · “${row.note}”` : ""}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

// ── Charges ─────────────────────────────────────────────────────────────────

function Charges({ rows, weekStart, canManage, beforeStart, onToast, onChanged }: { rows: ChargeRow[]; weekStart: string; canManage: boolean; beforeStart: boolean; onToast: (m: string) => void; onChanged: () => void }) {
  const [kind, setKind] = useState<Kind>("all");
  const [day, setDay] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [search, setSearch] = useState("");
  const [cancelling, setCancelling] = useState<ChargeRow | null>(null);
  // Days that have a charge (works for a week, a month or a year).
  void weekStart;
  const days = [...new Set(rows.map((row) => row.date))].sort().reverse().map((d) => ({ value: d, label: dayLabel(d) }));
  const live = rows.filter((row) => showCancelled || row.state === "charged");
  const shown = live.filter((row) => (kind === "all" || row.kind === kind) && (!day || row.date === day)
    && (!search.trim() || `${row.what} ${row.detail}`.toLowerCase().includes(search.trim().toLowerCase())));
  const sumOf = (list: ChargeRow[]) => list.filter((row) => row.state === "charged").reduce((sum, row) => sum + row.amount, 0);
  const countKind = (k: Exclude<Kind, "all">) => live.filter((row) => row.kind === k).length;
  if (rows.length === 0) return <Empty icon={Receipt} happy={!beforeStart} title={beforeStart ? "Before the start: nothing is charged" : "Nothing came off this week"} text={beforeStart ? undefined : "Every delivery was logged on time and every stock check matched."} />;
  return (
    <div>
      <div className="space-y-3 border-b border-gray-100 p-3 sm:p-4 dark:border-slate-800">
        <Chips value={kind} onChange={setKind} items={[
          { key: "all", label: "All", count: live.length },
          { key: "late", label: "Late logs", count: countKind("late"), dot: KIND_DOT.late },
          { key: "stock", label: "Stock checks", count: countKind("stock"), dot: KIND_DOT.stock },
          { key: "waybill", label: "Waybill fines", count: countKind("waybill"), dot: KIND_DOT.waybill },
          { key: "check", label: "Waybill checks", count: countKind("check"), dot: KIND_DOT.check }
        ]} />
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox value={search} onChange={setSearch} placeholder="Search order, product, agent or waybill" />
          <Select label="Day" value={day} onChange={setDay} options={[{ value: "", label: "All days" }, ...days]} />
          <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 text-[13px] font-medium text-gray-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} className="h-4 w-4 accent-[#5B3FD9]" /> Show cancelled
          </label>
        </div>
      </div>
      {shown.length === 0 ? <Empty icon={SearchX} title="Nothing fits these filters" /> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full !min-w-[680px] text-left text-[13.5px]">
              <thead className="bg-gray-50/80 text-[11.5px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-slate-800/50 dark:text-slate-400">
                <tr><th className="px-4 py-2.5">Day</th><th className="px-4 py-2.5">Type</th><th className="px-4 py-2.5">Details</th><th className="px-4 py-2.5 text-right">Amount</th>{canManage && <th className="w-24 px-4 py-2.5" />}</tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
                {shown.map((row) => {
                  const off = row.state !== "charged";
                  return (
                    <tr key={row.key} className={off ? "text-gray-400" : ""}>
                      <td className="whitespace-nowrap px-4 py-3">{dayLabel(row.date)}</td>
                      <td className="px-4 py-3"><span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className={`h-2 w-2 rounded-full ${KIND_DOT[row.kind]}`} />{row.what}</span></td>
                      <td className="px-4 py-3">{row.detail}{row.state === "cancelled" && <div className="text-[12px]">Cancelled by {row.decidedByName}{row.note ? `: ${row.note}` : ""}</div>}{row.state === "not_charged" && <div className="text-[12px]">Not charged: nobody was on the bonus</div>}</td>
                      <td className={`px-4 py-3 text-right font-semibold tabular-nums ${off ? "line-through" : "text-rose-600"}`}>−{naira(row.amount)}</td>
                      {canManage && <td className="px-4 py-3 text-right">{row.charge && row.state === "charged" && <button type="button" onClick={() => setCancelling(row)} className="rounded-lg px-2 py-1 text-[12.5px] font-semibold text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-slate-800">Cancel</button>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <TotalsBar items={[
            { label: "Charges", value: String(shown.filter((row) => row.state === "charged").length) },
            { label: "Late logs", value: `−${naira(sumOf(shown.filter((row) => row.kind === "late")))}`, tone: "red" },
            { label: "Stock checks", value: `−${naira(sumOf(shown.filter((row) => row.kind === "stock")))}`, tone: "red" },
            { label: "Waybill fines", value: `−${naira(sumOf(shown.filter((row) => row.kind === "waybill")))}`, tone: "red" },
            { label: "Waybill checks", value: `−${naira(sumOf(shown.filter((row) => row.kind === "check")))}`, tone: "red" },
            { label: "Total", value: `−${naira(sumOf(shown))}`, tone: "red", big: true }
          ]} />
        </>
      )}
      {cancelling?.charge && <CancelModal row={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); onToast("Charge cancelled."); onChanged(); }} />}
    </div>
  );
}

function TotalsBar({ items, note }: { items: Array<{ label: string; value: string; tone?: "red"; big?: boolean }>; note?: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-t border-gray-200 bg-gray-50/80 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/40">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {items.map((item) => (
          <div key={item.label}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">{item.label}</div>
            <div className={`${item.big ? "text-[18px]" : "text-[15px]"} font-bold tabular-nums ${item.tone === "red" ? "text-rose-600" : "text-gray-900 dark:text-white"}`}>{item.value}</div>
          </div>
        ))}
      </div>
      {note && <div className="text-[12px] text-gray-500">{note}</div>}
    </div>
  );
}

function CancelModal({ row, onClose, onDone }: { row: ChargeRow; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setSaving(true);
    try { await logisticsBonusApi.cancelCharge(row.charge!.id, note.trim(), row.charge!.kind); onDone(); }
    catch (saveError: any) { setError(popProblem(String(saveError?.message ?? "Could not cancel the charge. Try again."))); }
    finally { setSaving(false); }
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between"><h3 className="text-[17px] font-semibold text-gray-900 dark:text-white">Cancel this charge?</h3><button type="button" onClick={onClose} aria-label="Close"><X className="h-5 w-5 text-gray-400" /></button></div>
        <p className="mb-3 text-[13.5px] text-gray-600 dark:text-slate-300">{row.what} · {row.detail} · {dayLabel(row.date)} · {naira(row.amount)}</p>
        {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[13px] text-rose-700">{error}</div>}
        <label className="mb-1 block text-[13px] font-semibold text-gray-700 dark:text-slate-200">Why?</label>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="w-full rounded-xl border border-gray-200 p-2.5 text-[14px] dark:border-slate-700 dark:bg-slate-800" placeholder="e.g. The agent was unreachable all day" />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[14px] font-semibold text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800">Keep it</button>
          <button type="button" disabled={saving || note.trim().length < 3} onClick={submit} className="h-10 rounded-xl bg-rose-600 px-4 text-[14px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{saving ? "Cancelling…" : "Cancel charge"}</button>
        </div>
      </div>
    </div>
  );
}

// ── Week by week ────────────────────────────────────────────────────────────

function Weeks({ data, thisWeek, onPick }: { data: LbPage; thisWeek: string; onPick: (week: string) => void }) {
  if (data.weeks.length === 0) return <Empty icon={ListChecks} title="No weeks yet" text={`The first week starts ${dayLabel(data.startsOn, true)}.`} />;
  const total = (key: "payout" | "lateLogCharges" | "waybillFines" | "stockCheckCharges" | "waybillCheckFines" | "reviewDeduction") => data.weeks.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full !min-w-[980px] text-left text-[13.5px]">
          <thead className="bg-gray-50/80 text-[11.5px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-slate-800/50 dark:text-slate-400">
            <tr><th className="px-4 py-2.5">Week</th><th className="px-4 py-2.5 text-right">Bonus</th><th className="px-4 py-2.5 text-right">Owed before</th><th className="px-4 py-2.5 text-right">Late logs</th><th className="px-4 py-2.5 text-right">Stock checks</th><th className="px-4 py-2.5 text-right">Waybill</th><th className="px-4 py-2.5 text-right">Waybill checks</th><th className="px-4 py-2.5 text-right">Review</th><th className="px-4 py-2.5 text-right">Paid</th><th className="px-4 py-2.5 text-right">Owed after</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
            {data.weeks.map((row) => {
              const neg = (n: number) => n ? `−${naira(n)}` : "–";
              return (
                <tr key={row.weekStart} onClick={() => onPick(row.weekStart)} className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800/40 ${row.weekStart === data.week.weekStart ? "bg-[#F6F4FE] dark:bg-violet-500/10" : ""}`}>
                  <td className="whitespace-nowrap px-4 py-3 font-medium text-gray-900 dark:text-white">{dayLabel(row.weekStart)} – {dayLabel(row.weekEnd)}{row.weekStart === thisWeek && <span className="ml-2 rounded-full bg-[#EEEBFC] px-2 py-0.5 text-[11px] font-semibold text-[#5B3FD9]">This week</span>}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{naira(row.bonus)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-rose-600">{neg(row.broughtForward)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-rose-600">{neg(row.lateLogCharges)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-rose-600">{neg(row.stockCheckCharges ?? 0)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-rose-600">{neg(row.waybillFines)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-rose-600">{neg(row.waybillCheckFines ?? 0)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {row.needsReview ? (
                      <span className="inline-flex flex-col items-end">
                        <span className="text-rose-600">{neg(row.reviewDeduction ?? 0)}</span>
                        <span className={`text-[11px] font-semibold ${row.reviewStatus === "locked" ? "text-emerald-700" : "text-amber-700"}`}>{row.reviewStatus === "locked" ? "Locked" : row.reviewStatus === "waiting" ? "Not scored" : row.reviewStatus === "returned" ? "Returned" : "Not locked"}</span>
                      </span>
                    ) : <span className="text-gray-400">–</span>}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{naira(row.payout)}{row.needsReview && row.reviewStatus !== "locked" && row.weekEnd < data.today && <span className="block text-[11px] font-semibold text-amber-700">Held until locked</span>}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums text-rose-600">{row.carriedForward ? naira(row.carriedForward) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <TotalsBar items={[
        { label: "Weeks", value: String(data.weeks.length) },
        { label: "Late logs", value: `−${naira(total("lateLogCharges"))}`, tone: "red" },
        { label: "Stock checks", value: `−${naira(total("stockCheckCharges"))}`, tone: "red" },
        { label: "Waybill fines", value: `−${naira(total("waybillFines"))}`, tone: "red" },
        { label: "Waybill checks", value: `−${naira(total("waybillCheckFines"))}`, tone: "red" },
        { label: "Weekly review", value: `−${naira(total("reviewDeduction"))}`, tone: "red" },
        { label: "Paid in all", value: naira(total("payout")), big: true }
      ]} />
    </>
  );
}

// ── How it works ────────────────────────────────────────────────────────────

function How({ data }: { data: LbPage }) {
  const s = data.settings;
  const steps = [
    { letter: "A", tone: "bg-[#EEEBFC] text-[#5B3FD9]", title: `${naira(s.weeklyAmount)} every week`, text: "Each week runs Sunday to Saturday and starts with the full bonus." },
    { letter: "B", tone: "bg-rose-50 text-rose-600", title: "What comes off", text: `A delivered order is due by ${hourText(s.deadlineHour)} the next working day. Still not logged at ${hourText(s.chargeHour)}: ${naira(s.perPiece)} a piece, and again at ${hourText(s.chargeHour)} every working morning until it's logged. A Daily Stock Check missed by ${s.stockCheckHour % 12 || 12}:00 or not fixed within ${s.stockCheckFixMinutes} minutes: ${naira(s.stockCheckAmount)} an agent. Waybill follow-up fines too. From ${dayLabel(s.waybillChecksFrom ?? "2026-12-13")}: ${naira(s.waybillCheckAmount ?? 200)} for a waybill marked received sooner than the trip can take (at least 1 hour, longer for far states), a waybill saved a day or more after it was sent, and each hub sent stock with no waybill that day.` },
    { letter: "C", tone: "bg-emerald-50 text-emerald-700", title: "Weekly review, then paid", text: `After each week the manager scores Accuracy and Speed out of 100; each below 100 takes ${naira(s.reviewDeduction ?? 1000)} off. The week is paid once the Owner locks it. Below zero, the difference is owed and comes off next week. Sundays and days off never count.` }
  ];
  return (
    <div className="grid gap-3 p-4 md:grid-cols-3">
      {steps.map((step) => (
        <div key={step.letter} className="rounded-2xl border border-gray-200 p-4 dark:border-slate-700">
          <span className={`inline-flex h-8 w-8 items-center justify-center rounded-lg text-[14px] font-bold ${step.tone}`}>{step.letter}</span>
          <div className="mt-2 text-[15px] font-semibold text-gray-900 dark:text-white">{step.title}</div>
          <p className="mt-1 text-[13.5px] leading-relaxed text-gray-600 dark:text-slate-300">{step.text}</p>
        </div>
      ))}
      <div className="flex items-center gap-2 text-[12.5px] text-gray-500 md:col-span-3"><BookOpen className="h-4 w-4" /> Days off: {s.daysOff.map((d) => dayLabel(d)).join(", ") || "none"}</div>
    </div>
  );
}

// ── Settings (Owner) ────────────────────────────────────────────────────────

function SettingsForm({ data, onSaved }: { data: LbPage; onSaved: () => void }) {
  const s = data.settings;
  const [form, setForm] = useState({ due: String(s.deadlineHour), charge: String(s.chargeHour), weekly: String(s.weeklyAmount), perPiece: String(s.perPiece), stockAmount: String(s.stockCheckAmount), stockHour: String(s.stockCheckHour), fix: String(s.stockCheckFixMinutes), daysOff: s.daysOff.join(", "), review: String(s.reviewDeduction ?? 1000), check: String(s.waybillCheckAmount ?? 200) });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const num = (v: string) => Number(v.replace(/[,\s₦]/g, ""));
  const save = async () => {
    const off = form.daysOff.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean);
    const bad = off.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d));
    if (bad) { setError(popProblem(`"${bad}" is not a date. Write days off like 2026-12-25.`)); return; }
    const values = [num(form.weekly), num(form.perPiece), num(form.stockAmount), num(form.stockHour), num(form.fix), num(form.review), num(form.check)];
    if (values.some((v) => !Number.isFinite(v) || v < 0)) { setError(popProblem("Amounts and hours must be numbers.")); return; }
    if (num(form.due) > 23 || num(form.charge) > 23 || !Number.isFinite(num(form.due)) || !Number.isFinite(num(form.charge))) { setError(popProblem("Hours must be 0 to 23 (9 = 9 AM).")); return; }
    if (num(form.charge) < num(form.due)) { setError(popProblem("The charge hour can't be before the due hour.")); return; }
    if (num(form.stockHour) > 23) { setError(popProblem("The stock check hour must be 0 to 23 (12 = noon).")); return; }
    if (num(form.fix) < 5 || num(form.fix) > 240) { setError(popProblem("Minutes to fix must be between 5 and 240.")); return; }
    setSaving(true); setError("");
    try {
      await logisticsBonusApi.saveSettings({ deadlineHour: Math.round(num(form.due)), chargeHour: Math.round(num(form.charge)), weeklyAmount: Math.round(values[0]), perPiece: Math.round(values[1]), stockCheckAmount: Math.round(values[2]), stockCheckHour: Math.round(values[3]), stockCheckFixMinutes: Math.round(values[4]), reviewDeduction: Math.round(values[5]), waybillCheckAmount: Math.round(values[6]), daysOff: off });
      onSaved();
    } catch (saveError: any) { setError(popProblem(String(saveError?.message ?? "Could not save. Try again."))); }
    finally { setSaving(false); }
  };
  const field = "mt-1 h-10 w-full rounded-xl border border-gray-200 px-3 text-[14px] font-normal dark:border-slate-700 dark:bg-slate-800";
  const label = "text-[13px] font-semibold text-gray-700 dark:text-slate-200";
  return (
    <div className="space-y-4 p-4">
      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700">{error}</div>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={label}>Bonus a week (₦)<input className={field} inputMode="numeric" value={form.weekly} onChange={(e) => setForm({ ...form, weekly: e.target.value })} /></label>
        <label className={label}>Delivery log due at (hour, 9 = 9 AM)<input className={field} inputMode="numeric" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></label>
        <label className={label}>Charged at (hour, 10 = 10 AM)<input className={field} inputMode="numeric" value={form.charge} onChange={(e) => setForm({ ...form, charge: e.target.value })} /></label>
        <label className={label}>Late log: ₦ a piece, each morning<input className={field} inputMode="numeric" value={form.perPiece} onChange={(e) => setForm({ ...form, perPiece: e.target.value })} /></label>
        <label className={label}>Stock check: ₦ an agent<input className={field} inputMode="numeric" value={form.stockAmount} onChange={(e) => setForm({ ...form, stockAmount: e.target.value })} /></label>
        <label className={label}>Stock check due at (hour, 12 = noon)<input className={field} inputMode="numeric" value={form.stockHour} onChange={(e) => setForm({ ...form, stockHour: e.target.value })} /></label>
        <label className={label}>Minutes to fix a count<input className={field} inputMode="numeric" value={form.fix} onChange={(e) => setForm({ ...form, fix: e.target.value })} /></label>
        <label className={label}>Weekly review: ₦ off for each score below 100<input className={field} inputMode="numeric" value={form.review} onChange={(e) => setForm({ ...form, review: e.target.value })} /></label>
        <label className={label}>Waybill check: ₦ each<input className={field} inputMode="numeric" value={form.check} onChange={(e) => setForm({ ...form, check: e.target.value })} /></label>
        <label className={label}>Days off (never count)<input className={field} value={form.daysOff} onChange={(e) => setForm({ ...form, daysOff: e.target.value })} placeholder="2026-12-25, 2026-12-26" /></label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-gray-500">Started {dayLabel(s.chargesFrom, true)}. Changes apply from now on; charges already made stay as they are.</p>
        <button type="button" disabled={saving} onClick={save} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5B3FD9] px-5 text-[14px] font-semibold text-white hover:bg-[#4a31c4] disabled:opacity-50"><Settings className="h-4 w-4" />{saving ? "Saving…" : "Save settings"}</button>
      </div>
    </div>
  );
}
