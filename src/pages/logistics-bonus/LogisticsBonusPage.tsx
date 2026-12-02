import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, PackageCheck, RefreshCw, Settings, Wallet, X } from "lucide-react";
import { logisticsBonusApi, type LbCharge, type LbPage, type LbToLog, type LbWaybillFine } from "../../lib/api";
import { useLiveNow } from "../waybill-follow-up/Timers";
import { Card, Pill } from "../waybill-follow-up/wf-ui";

/**
 * Logistics weekly bonus (Bright, 2 Dec 2026): "very simple, ABC, neat".
 * A = the week's bonus, B = what came off it, C = what is paid (or owed).
 * Every delivered order must be logged in Delivered Stock Reconciliation by
 * 8 AM the next working day; each late one costs ₦50 per piece of its main
 * product every working morning until it is logged.
 */

const naira = (value: number) => `₦${Math.round(Math.abs(value)).toLocaleString("en-NG")}`;
const LAGOS_MS = 60 * 60_000;
const lagosDate = (ms: number) => new Date(ms + LAGOS_MS);
const dayLabel = (dateKey: string) => new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const timeAt = (ms: number) => {
  const d = lagosDate(ms);
  const h = d.getUTCHours(); const m = d.getUTCMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const dayAt = (ms: number) => dayLabel(lagosDate(ms).toISOString().slice(0, 10));
const addDays = (dateKey: string, days: number) => new Date(Date.parse(`${dateKey}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const leftText = (ms: number) => {
  if (ms <= 0) return "now";
  const total = Math.floor(ms / 60_000);
  const h = Math.floor(total / 60); const m = total % 60;
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m`;
};

export default function LogisticsBonusPage({ onToast, onOpenReconciliation }: { onToast: (message: string) => void; onOpenReconciliation: () => void }) {
  const [week, setWeek] = useState<string | undefined>(undefined);
  const [data, setData] = useState<LbPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const nowMs = useLiveNow(data?.nowMs);

  const load = useCallback(async (target = week) => {
    setLoading(true);
    try { setData(await logisticsBonusApi.page(target)); setError(""); }
    catch (loadError: any) { setError(String(loadError?.message ?? "Could not load the bonus. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, [week]);
  useEffect(() => { void load(); }, [load]);
  // Charges land at 8 AM: refresh every 5 minutes while the page is open.
  useEffect(() => { const t = window.setInterval(() => { void load(); }, 5 * 60_000); return () => window.clearInterval(t); }, [load]);

  if (!data) {
    return (
      <div className="mx-auto max-w-6xl p-4 sm:p-6">
        {error ? <ErrorCard message={error} onRetry={() => load()} /> : <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading your bonus…</div>}
      </div>
    );
  }

  const w = data.week;
  const thisWeek = addDays(data.today, -new Date(`${data.today}T12:00:00Z`).getUTCDay());
  const isThisWeek = w.weekStart === thisWeek;
  const takenOff = w.broughtForward + w.lateLogCharges + w.waybillFines + (w.stockCheckCharges ?? 0);
  const left = Math.max(0, w.net);
  const share = w.bonus > 0 ? Math.max(0, Math.min(1, left / w.bonus)) : 0;
  const s = data.settings;

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold tracking-tight text-gray-900 dark:text-white">Weekly Bonus</h1>
          <p className="mt-1 text-[14px] text-gray-500 dark:text-slate-400">
            {data.person ? <>{data.person.name} · </> : null}Log every delivered order by {s.deadlineHour % 12 || 12}:00 {s.deadlineHour < 12 ? "AM" : "PM"} the next working day to keep it all.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setWeek(addDays(w.weekStart, -7))} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <div className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl border border-gray-200 bg-white px-3 text-[13px] sm:text-[14px] font-semibold text-gray-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            <CalendarDays className="h-4 w-4 text-[#5B3FD9]" /> {dayLabel(w.weekStart)} – {dayLabel(w.weekEnd)}
          </div>
          <button type="button" disabled={isThisWeek} onClick={() => setWeek(addDays(w.weekStart, 7))} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
          {!isThisWeek && <button type="button" onClick={() => setWeek(undefined)} className="h-10 rounded-xl px-3 text-[13px] font-semibold text-[#5B3FD9] hover:bg-[#EEEBFC]">This week</button>}
          <button type="button" onClick={() => load()} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Refresh">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>
          {data.canManage && <button type="button" onClick={() => setShowSettings((v) => !v)} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Settings"><Settings className="h-4 w-4" /></button>}
        </div>
      </div>

      {error && <ErrorCard message={error} onRetry={() => load()} />}
      {!data.person && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[14px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          Nobody is on this bonus yet: there must be exactly one active Inventory &amp; Logistics user. Until then, late logs are recorded but not charged.
        </div>
      )}
      {!data.started && (
        <div className="flex items-start gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-[14px] text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200">
          <Clock className="mt-0.5 h-5 w-5 shrink-0" />
          <div>Starts <b>{dayLabel(data.startsOn)}</b>. Deliveries before then are never charged.</div>
        </div>
      )}
      {showSettings && data.canManage && <SettingsCard data={data} onSaved={() => { setShowSettings(false); onToast("Bonus settings saved."); void load(); }} />}

      {/* A · B · C */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="p-5">
          <StepLabel letter="A" text="Bonus this week" />
          <div className="mt-3 text-[34px] font-bold tracking-tight text-gray-900 dark:text-white">{naira(w.bonus)}</div>
          <p className="mt-1 text-[13px] text-gray-500 dark:text-slate-400">The full amount, if every delivery is logged on time.</p>
        </Card>
        <Card className="p-5">
          <StepLabel letter="B" text="Taken off" tone="red" />
          <div className="mt-3 text-[34px] font-bold tracking-tight text-rose-600">{takenOff ? `−${naira(takenOff)}` : naira(0)}</div>
          <div className="mt-2 space-y-1 text-[13px] text-gray-600 dark:text-slate-300">
            <Row label="Late delivery logs" value={w.lateLogCharges} />
            <Row label="Waybill follow-up fines" value={w.waybillFines} />
            <Row label="Daily stock checks" value={w.stockCheckCharges ?? 0} />
            <Row label="Owed from last week" value={w.broughtForward} />
          </div>
        </Card>
        <Card className={`p-5 ${w.net < 0 ? "ring-2 ring-rose-200 dark:ring-rose-500/30" : ""}`}>
          <StepLabel letter="C" text={w.net < 0 ? "You owe" : isThisWeek ? "You get (so far)" : "You got"} tone={w.net < 0 ? "red" : "green"} />
          <div className={`mt-3 text-[34px] font-bold tracking-tight ${w.net < 0 ? "text-rose-600" : "text-emerald-600"}`}>{naira(w.net)}</div>
          {w.net < 0
            ? <p className="mt-1 text-[13px] text-rose-700 dark:text-rose-300">Comes off next week's bonus.</p>
            : <>
              <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${share * 100}%` }} /></div>
              <p className="mt-1.5 text-[13px] text-gray-500 dark:text-slate-400">{Math.round(share * 100)}% of the bonus kept</p>
            </>}
        </Card>
      </div>

      {/* Log these now */}
      {isThisWeek && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-4 dark:border-slate-800">
            <div>
              <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">Log these now</h2>
              <p className="text-[13px] text-gray-500 dark:text-slate-400">Delivered orders not yet logged in Delivered Stock Reconciliation.</p>
            </div>
            <button type="button" onClick={onOpenReconciliation} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5B3FD9] px-4 text-[14px] font-semibold text-white hover:bg-[#4a31c4]">
              <PackageCheck className="h-4 w-4" /> Open Delivered Stock Reconciliation
            </button>
          </div>
          {data.toLog.length === 0
            ? <div className="flex items-center gap-2 p-6 text-[14px] text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-5 w-5" /> All delivered orders are logged. Nothing is costing you money.</div>
            : <ToLogTable rows={data.toLog} nowMs={nowMs} />}
        </Card>
      )}

      {/* Charges */}
      <Card>
        <div className="border-b border-gray-100 p-4 dark:border-slate-800">
          <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">What came off this week</h2>
          <p className="text-[13px] text-gray-500 dark:text-slate-400">{naira(s.perPiece)} per piece of the main product, each working morning a delivery is still not logged.</p>
        </div>
        <ChargesTable charges={data.charges} fines={data.waybillFines} stockChecks={data.stockCheckCharges ?? []} canManage={data.canManage} onToast={onToast} onChanged={() => load()} />
      </Card>

      {data.flagged.length > 0 && (
        <Card className="p-4">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-gray-900 dark:text-white"><AlertTriangle className="h-4 w-4 text-amber-500" /> Flagged with a problem ({data.flagged.length})</h2>
          <p className="mb-2 text-[13px] text-gray-500 dark:text-slate-400">Flagging stops the charge. Sort these out in Delivered Stock Reconciliation.</p>
          <ul className="divide-y divide-gray-100 text-[13.5px] dark:divide-slate-800">
            {data.flagged.map((row) => <li key={row.lineId} className="py-2"><b>#{row.orderId}</b> · {row.product} × {row.pieces}{row.note ? <span className="text-gray-500"> · “{row.note}”</span> : null}</li>)}
          </ul>
        </Card>
      )}

      {/* Past weeks */}
      <Card>
        <div className="border-b border-gray-100 p-4 dark:border-slate-800">
          <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">Week by week</h2>
          {data.owedNow > 0 && <p className="text-[13px] font-semibold text-rose-600">Still owed: {naira(data.owedNow)}</p>}
        </div>
        {data.weeks.length === 0
          ? <p className="p-6 text-[14px] text-gray-500">No weeks yet. The first week starts {dayLabel(data.startsOn)}.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[13.5px]">
                <thead className="bg-gray-50 text-[12px] uppercase tracking-wide text-gray-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr><th className="px-4 py-2.5">Week</th><th className="px-4 py-2.5 text-right">Bonus</th><th className="px-4 py-2.5 text-right">Owed from before</th><th className="px-4 py-2.5 text-right">Taken off</th><th className="px-4 py-2.5 text-right">Paid</th><th className="px-4 py-2.5 text-right">Owed after</th></tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                  {data.weeks.map((row) => (
                    <tr key={row.weekStart} className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800/40 ${row.weekStart === w.weekStart ? "bg-[#F6F4FE] dark:bg-violet-500/10" : ""}`} onClick={() => setWeek(row.weekStart)}>
                      <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{dayLabel(row.weekStart)} – {dayLabel(row.weekEnd)}{row.weekStart === thisWeek ? <Pill tone="purple" className="ml-2">This week</Pill> : null}</td>
                      <td className="px-4 py-2.5 text-right">{naira(row.bonus)}</td>
                      <td className="px-4 py-2.5 text-right text-rose-600">{row.broughtForward ? `−${naira(row.broughtForward)}` : "–"}</td>
                      <td className="px-4 py-2.5 text-right text-rose-600">{row.lateLogCharges + row.waybillFines + (row.stockCheckCharges ?? 0) ? `−${naira(row.lateLogCharges + row.waybillFines + (row.stockCheckCharges ?? 0))}` : "–"}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-emerald-700 dark:text-emerald-300">{naira(row.payout)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-rose-600">{row.carriedForward ? naira(row.carriedForward) : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      {/* How it works */}
      <Card className="p-4">
        <h2 className="mb-2 text-[15px] font-semibold text-gray-900 dark:text-white">How it works</h2>
        <ol className="grid gap-2 text-[13.5px] text-gray-600 sm:grid-cols-3 dark:text-slate-300">
          <li><b className="text-[#5B3FD9]">A.</b> You start each week (Sunday to Saturday) with {naira(s.weeklyAmount)}.</li>
          <li><b className="text-rose-600">B.</b> A delivered order not logged by {s.deadlineHour % 12 || 12} AM the next working day costs {naira(s.perPiece)} a piece, again every working morning until it's logged. Waybill follow-up fines and Daily Stock Check charges come off too.</li>
          <li><b className="text-emerald-600">C.</b> What's left is paid. If it goes below zero, you owe it and it comes off next week. Sundays and days off never count.</li>
        </ol>
      </Card>
    </div>
  );
}

function StepLabel({ letter, text, tone = "purple" }: { letter: string; text: string; tone?: "purple" | "red" | "green" }) {
  const look = tone === "red" ? "bg-rose-50 text-rose-600 dark:bg-rose-500/10" : tone === "green" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300" : "bg-[#EEEBFC] text-[#5B3FD9] dark:bg-violet-500/15 dark:text-violet-300";
  return (
    <div className="flex items-center gap-2">
      <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-[13px] font-bold ${look}`}>{letter}</span>
      <span className="text-[14px] font-semibold text-gray-700 dark:text-slate-200">{text}</span>
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return <div className="flex justify-between gap-2"><span>{label}</span><span className={value ? "font-semibold text-rose-600" : "text-gray-400"}>{value ? `−${naira(value)}` : "₦0"}</span></div>;
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-[14px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
      <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" /> {message}</span>
      <button type="button" onClick={onRetry} className="rounded-lg bg-white px-3 py-1.5 text-[13px] font-semibold text-rose-700 shadow-sm hover:bg-rose-100 dark:bg-slate-900">Try again</button>
    </div>
  );
}

function ToLogTable({ rows, nowMs }: { rows: LbToLog[]; nowMs: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-[13.5px]">
        <thead className="bg-gray-50 text-[12px] uppercase tracking-wide text-gray-500 dark:bg-slate-800/60 dark:text-slate-400">
          <tr><th className="px-4 py-2.5">Order</th><th className="px-4 py-2.5">Product</th><th className="px-4 py-2.5 text-right">Pieces</th><th className="px-4 py-2.5">Delivered</th><th className="px-4 py-2.5">Log by</th><th className="px-4 py-2.5 text-right">Cost</th></tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
          {rows.map((row) => {
            const late = row.late || nowMs >= row.deadlineMs;
            const leftMs = row.deadlineMs - nowMs;
            return (
              <tr key={row.lineId} className={late ? "bg-rose-50/60 dark:bg-rose-500/5" : ""}>
                <td className="px-4 py-2.5 font-semibold text-gray-900 dark:text-white">#{row.orderId}<div className="text-[12px] font-normal text-gray-500">{[row.agent, row.state].filter(Boolean).join(" · ")}</div></td>
                <td className="px-4 py-2.5">{row.product}</td>
                <td className="px-4 py-2.5 text-right">{row.pieces}</td>
                <td className="px-4 py-2.5 text-gray-600 dark:text-slate-300">{dayAt(Date.parse(row.deliveredAt))}, {timeAt(Date.parse(row.deliveredAt))}</td>
                <td className="px-4 py-2.5">
                  {late
                    ? <Pill tone="red">Late · next {naira(row.nextChargeAmount)} at {timeAt(row.nextChargeMs)} {dayAt(row.nextChargeMs)}</Pill>
                    : <Pill tone={leftMs < 3 * 3600_000 ? "amber" : "green"}><Clock className="h-3 w-3" /> {timeAt(row.deadlineMs)} {dayAt(row.deadlineMs)} · {leftText(leftMs)} left</Pill>}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold">{row.chargedSoFar ? <span className="text-rose-600">−{naira(row.chargedSoFar)}</span> : <span className="text-gray-400">₦0</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ChargesTable({ charges, fines, stockChecks, canManage, onToast, onChanged }: { charges: LbCharge[]; fines: LbWaybillFine[]; stockChecks: LbPage["stockCheckCharges"]; canManage: boolean; onToast: (m: string) => void; onChanged: () => void }) {
  const [cancelling, setCancelling] = useState<LbCharge | null>(null);
  if (charges.length === 0 && fines.length === 0 && stockChecks.length === 0) {
    return <div className="flex items-center gap-2 p-6 text-[14px] text-emerald-700 dark:text-emerald-300"><Wallet className="h-5 w-5" /> Nothing has come off this week.</div>;
  }
  const rows = [
    ...charges.map((row) => ({ key: `c-${row.id}`, date: row.date, what: "Late delivery log", detail: `#${row.orderId} · ${row.product} × ${row.pieces}`, amount: row.amount, charge: row })),
    ...fines.map((row) => ({ key: `w-${row.id}`, date: row.date, what: "Waybill follow-up", detail: `Waybill ${row.waybillId}`, amount: row.amount, charge: null as LbCharge | null })),
    // Daily Stock Check charges: shown as charges so the Owner can cancel them too.
    ...stockChecks.map((row) => ({
      key: `s-${row.id}`, date: row.date, what: row.kind === "missed" ? "Stock check missed" : "Stock count not fixed", detail: row.hub, amount: row.amount,
      charge: { id: row.id, orderId: "", product: row.hub, pieces: 0, date: row.date, deliveredAt: "", amount: row.amount, state: row.state, decidedByName: row.decidedByName, note: row.note, kind: "stock_check" } as LbCharge & { kind?: "stock_check" }
    }))
  ].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-[13.5px]">
          <thead className="bg-gray-50 text-[12px] uppercase tracking-wide text-gray-500 dark:bg-slate-800/60 dark:text-slate-400">
            <tr><th className="px-4 py-2.5">Morning</th><th className="px-4 py-2.5">For</th><th className="px-4 py-2.5">Details</th><th className="px-4 py-2.5 text-right">Amount</th>{canManage && <th className="px-4 py-2.5" />}</tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {rows.map((row) => {
              const off = row.charge && row.charge.state !== "charged";
              return (
                <tr key={row.key} className={`align-middle ${off ? "text-gray-400" : ""}`}>
                  <td className="px-4 py-2.5">{dayLabel(row.date)}</td>
                  <td className="px-4 py-2.5">{row.what}</td>
                  <td className="px-4 py-2.5">{row.detail}{row.charge?.state === "cancelled" && <div className="text-[12px]">Cancelled by {row.charge.decidedByName}{row.charge.note ? `: ${row.charge.note}` : ""}</div>}{row.charge?.state === "not_charged" && <div className="text-[12px]">Not charged: nobody was on the bonus</div>}</td>
                  <td className={`px-4 py-2.5 text-right font-semibold ${off ? "line-through" : "text-rose-600"}`}>−{naira(row.amount)}</td>
                  {canManage && <td className="px-4 py-2.5 text-right">{row.charge?.state === "charged" && <button type="button" onClick={() => setCancelling(row.charge)} className="-my-1 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-slate-800">Cancel</button>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {cancelling && <CancelModal charge={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); onToast("Charge cancelled."); onChanged(); }} />}
    </>
  );
}

function CancelModal({ charge, onClose, onDone }: { charge: LbCharge; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setSaving(true);
    try { await logisticsBonusApi.cancelCharge(charge.id, note.trim(), (charge as LbCharge & { kind?: "stock_check" }).kind); onDone(); }
    catch (saveError: any) { setError(String(saveError?.message ?? "Could not cancel the charge. Try again.")); }
    finally { setSaving(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between"><h3 className="text-[17px] font-semibold text-gray-900 dark:text-white">Cancel this charge?</h3><button type="button" onClick={onClose} aria-label="Close"><X className="h-5 w-5 text-gray-400" /></button></div>
        <p className="mb-3 text-[13.5px] text-gray-600 dark:text-slate-300">{charge.orderId ? `#${charge.orderId} · ${charge.product} × ${charge.pieces}` : charge.product} · {dayLabel(charge.date)} · {naira(charge.amount)}</p>
        {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[13px] text-rose-700">{error}</div>}
        <label className="mb-1 block text-[13px] font-semibold text-gray-700 dark:text-slate-200">Why?</label>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="w-full rounded-xl border border-gray-200 p-2.5 text-[14px] dark:border-slate-700 dark:bg-slate-800" placeholder="e.g. The order was marked Delivered by mistake" />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[14px] font-semibold text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800">Keep it</button>
          <button type="button" disabled={saving || note.trim().length < 3} onClick={submit} className="h-10 rounded-xl bg-rose-600 px-4 text-[14px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{saving ? "Cancelling…" : "Cancel charge"}</button>
        </div>
      </div>
    </div>
  );
}

function SettingsCard({ data, onSaved }: { data: LbPage; onSaved: () => void }) {
  const s = data.settings;
  const [weekly, setWeekly] = useState(String(s.weeklyAmount));
  const [perPiece, setPerPiece] = useState(String(s.perPiece));
  const [daysOff, setDaysOff] = useState(s.daysOff.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    const off = daysOff.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean);
    const bad = off.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d));
    if (bad) { setError(`"${bad}" is not a date. Write days off like 2026-12-25.`); return; }
    const weeklyAmount = Number(weekly.replace(/[,\s₦]/g, "")); const piece = Number(perPiece.replace(/[,\s₦]/g, ""));
    if (!Number.isFinite(weeklyAmount) || !Number.isFinite(piece) || weeklyAmount < 0 || piece < 0) { setError("Amounts must be numbers, like 7500 and 50."); return; }
    setSaving(true);
    try { await logisticsBonusApi.saveSettings({ weeklyAmount: Math.round(weeklyAmount), perPiece: Math.round(piece), daysOff: off }); onSaved(); }
    catch (saveError: any) { setError(String(saveError?.message ?? "Could not save. Try again.")); }
    finally { setSaving(false); }
  };
  const field = "h-10 w-full rounded-xl border border-gray-200 px-3 text-[14px] dark:border-slate-700 dark:bg-slate-800";
  return (
    <Card className="p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-gray-900 dark:text-white">Bonus settings (Owner)</h2>
      {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[13px] text-rose-700">{error}</div>}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-[13px] font-semibold text-gray-700 dark:text-slate-200">Bonus a week (₦)<input className={`${field} mt-1`} inputMode="numeric" value={weekly} onChange={(e) => setWeekly(e.target.value)} /></label>
        <label className="text-[13px] font-semibold text-gray-700 dark:text-slate-200">Charge per piece per morning (₦)<input className={`${field} mt-1`} inputMode="numeric" value={perPiece} onChange={(e) => setPerPiece(e.target.value)} /></label>
        <label className="text-[13px] font-semibold text-gray-700 dark:text-slate-200">Days off (never count)<input className={`${field} mt-1`} value={daysOff} onChange={(e) => setDaysOff(e.target.value)} placeholder="2026-12-25, 2026-12-26" /></label>
      </div>
      <p className="mt-2 text-[12.5px] text-gray-500">Started {dayLabel(s.chargesFrom)}. Changes apply to charges written from now on; charges already made stay as they are.</p>
      <div className="mt-3 flex justify-end"><button type="button" disabled={saving} onClick={save} className="h-10 rounded-xl bg-[#5B3FD9] px-4 text-[14px] font-semibold text-white hover:bg-[#4a31c4] disabled:opacity-50">{saving ? "Saving…" : "Save"}</button></div>
    </Card>
  );
}
