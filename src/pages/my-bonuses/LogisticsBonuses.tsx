import type { ReactNode } from "react";
import { AlertCircle, Bell, ChevronDown, Info, MinusCircle } from "lucide-react";
import type { LbPage } from "../../lib/api";
import { Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, card, td, th, weekLabel, type PeriodKey } from "./kit";

/**
 * My Bonuses · Logistics (Bright's design, 7 Dec 2026). Every figure is the
 * Logistics Bonus page's own statement (logisticsBonusApi.page): weekly bonus,
 * late delivery logs, stock checks, waybill fines and what is carried over.
 */

type Props = {
  money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  weekText: string; thisWeek: string;
  /** The weeks the period covers (Sunday dates). */
  periodWeeks: string[];
  data: LbPage | null;
  loading: boolean; error: string; onRetry: () => void;
  onOpenOrder: (orderId: string) => void;
};

const hourText = (h: number) => `${h % 12 || 12}${h === 12 ? ":00 noon" : ` ${h < 12 ? "AM" : "PM"}`}`;
const dayText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function Ring({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, value));
  const r = 52, c = 2 * Math.PI * r;
  const color = v >= 80 ? "#16A34A" : v >= 50 ? "#F59E0B" : "#DC2626";
  return (
    <svg viewBox="0 0 128 128" className="h-32 w-32 shrink-0" role="img" aria-label={`${v}% kept`}>
      <circle cx="64" cy="64" r={r} fill="none" stroke="#E5E7EB" strokeWidth="12" />
      <circle cx="64" cy="64" r={r} fill="none" stroke={color} strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 64 64)" />
      <text x="64" y="62" textAnchor="middle" className="fill-gray-900 text-[24px] font-black">{v}%</text>
      <text x="64" y="82" textAnchor="middle" style={{ fill: color }} className="text-[13px] font-bold">Kept</text>
    </svg>
  );
}

export default function LogisticsBonuses(p: Props) {
  const { money, data } = p;
  const w = data?.week ?? null;
  const s = data?.settings ?? null;
  const taken = w ? w.lateLogCharges + w.stockCheckCharges + w.waybillFines : 0;
  const kept = w && w.bonus > 0 ? Math.round((Math.max(0, w.payout) / w.bonus) * 100) : 0;
  const due = (data?.toLog ?? []).filter((row) => !row.late);
  const late = (data?.toLog ?? []).filter((row) => row.late);
  const cameOff = !data ? [] : [
    ...data.charges.filter((c) => c.state === "charged").map((c) => ({ key: `c-${c.id}`, date: c.date, text: <>Order <button type="button" onClick={() => p.onOpenOrder(c.orderId)} className="!min-h-0 font-bold text-[#7C3AED] hover:underline">#{c.orderId}</button> · {c.product} {c.pieces} pc{c.pieces === 1 ? "" : "s"}</>, sub: `Logged late · charged ${dayText(c.date)}`, amount: c.amount })),
    ...(data.stockCheckCharges ?? []).filter((c) => c.state === "charged").map((c) => ({ key: `s-${c.id}`, date: c.date, text: <>{c.kind === "missed" ? "Daily stock check" : "Wrong count not fixed in time"} · {dayText(c.date)}</>, sub: c.hub, amount: c.amount })),
    ...data.waybillFines.map((f) => ({ key: `w-${f.id}`, date: f.date, text: <>Waybill follow-up · {dayText(f.date)}</>, sub: `Waybill ${f.waybillId}${f.session ? ` · ${f.session}` : ""}`, amount: f.amount }))
  ].sort((a, b) => b.date.localeCompare(a.date));
  const allWeeks = data?.weeks ?? [];
  const shown = p.periodWeeks.length > 1 ? allWeeks.filter((row) => p.periodWeeks.includes(row.weekStart)) : allWeeks.slice(0, 8);

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> Logistics</>} sub="Your weekly bonus, what came off and why." />
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "last_4", "this_month", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading && !data} error={p.error} onRetry={p.onRetry} />
      {data && !data.started ? <Empty>The logistics bonus starts on {dayText(data.startsOn)}. Your weeks show here from then.</Empty> : null}

      {w ? (
        <section className={`${card} flex flex-wrap items-center gap-6 p-5`}>
          <Ring value={kept} />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="m-0 text-[16px] font-bold text-gray-800 dark:text-slate-200">
              {p.weekText}: {money(w.bonus)} weekly bonus − {money(taken)} taken off{w.broughtForward ? <> − {money(w.broughtForward)} owed from before</> : null} =
            </p>
            <p className="m-0 text-[30px] font-black text-emerald-700">{money(Math.max(0, w.net))} <span className="text-[16px] font-bold">({kept}% kept)</span></p>
            {w.net < 0 ? <p className="m-0 text-[13px] font-bold text-rose-700">{money(-w.net)} is owed and comes off the next weeks.</p> : null}
            <div className={`flex items-center gap-2 rounded-xl px-3 py-2 text-[14px] font-bold ${w.broughtForward ? "bg-rose-50 text-rose-700" : "bg-gray-50 text-gray-600"}`}>
              <AlertCircle className="h-4 w-4" /> Owed from last week: {money(w.broughtForward)}
            </div>
          </div>
        </section>
      ) : null}

      {s ? (
        <div className="flex items-start gap-3 rounded-2xl border border-violet-200 bg-violet-50 px-4 py-3 text-[13.5px] text-violet-950">
          <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-600 text-white"><Info className="h-3.5 w-3.5" /></span>
          <p className="m-0">
            <b>Rules:</b> Log every delivered order by {hourText(s.deadlineHour)} the next working day · late = {money(s.perPiece)} per piece, charged at {hourText(s.chargeHour)} each working day until logged
            {" · "}stock check by {hourText(s.stockCheckHour)} or {money(s.stockCheckAmount)} · wrong count not fixed in {s.stockCheckFixMinutes} min = {money(s.stockCheckAmount)}
            {s.workingDays?.length ? <> · {DAY[Math.min(...s.workingDays)]} – {DAY[Math.max(...s.workingDays)]}</> : null}.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`${card} border-amber-200 bg-amber-50/40 p-4`}>
          <p className="m-0 flex items-center gap-2 text-[16px] font-extrabold text-amber-800"><Bell className="h-5 w-5" /> Due today</p>
          {late.length ? <p className="m-0 mt-1 text-[13px] font-bold text-rose-700">{late.length} late: being charged {money(s?.perPiece ?? 0)} a piece each working day until logged.</p> : null}
          <p className="m-0 mt-1 text-[13px] font-semibold text-amber-800">{due.length ? `${due.length} delivered order${due.length === 1 ? "" : "s"} to log before ${hourText(s?.deadlineHour ?? 9)} the next working day` : "Nothing waiting to be logged."}</p>
          <div className="mt-3 space-y-1.5">
            {[...late, ...due].slice(0, 8).map((row) => (
              <button key={row.lineId} type="button" onClick={() => p.onOpenOrder(row.orderId)}
                className={`!min-h-0 flex w-full items-center gap-2 rounded-xl border bg-white px-3 py-2 text-left text-[13.5px] font-semibold ${row.late ? "border-rose-200 text-rose-800" : "border-amber-100 text-gray-800"}`}>
                <ChevronDown className="h-4 w-4 shrink-0 text-gray-400" /> #{row.orderId} · {row.product} × {row.pieces}
                {row.late ? <span className="ml-auto text-[12px] font-bold text-rose-600">−{money(row.chargedSoFar)} so far</span> : null}
              </button>
            ))}
          </div>
        </section>
        <section className={`${card} border-rose-200 bg-rose-50/30 p-4`}>
          <p className="m-0 flex items-center gap-2 text-[16px] font-extrabold text-rose-700"><MinusCircle className="h-5 w-5" /> What came off</p>
          <div className="mt-3 space-y-1.5">
            {cameOff.length ? cameOff.map((row) => (
              <div key={row.key} className="flex items-center gap-3 rounded-xl border border-rose-100 bg-white px-3 py-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-[13px] font-semibold text-gray-800">{row.text}</p>
                  <p className="m-0 text-[12px] text-gray-500">{row.sub}</p>
                </div>
                <span className="shrink-0 text-[14px] font-black text-rose-600">−{money(row.amount)}</span>
              </div>
            )) : <Empty>Nothing came off {p.weekText.toLowerCase()}.</Empty>}
          </div>
        </section>
      </div>

      <Panel title="Your weeks">
        {shown.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr>
                  <th className={th}>Week</th><th className={`${th} text-right`}>Weekly bonus</th><th className={`${th} text-right`}>Late logs</th><th className={`${th} text-right`}>Stock checks</th>
                  <th className={`${th} text-right`}>Waybill fines</th><th className={`${th} text-right`}>Carried over</th><th className={`${th} text-right`}>Paid</th><th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const neg = (v: number) => <span className={v ? "font-semibold text-rose-600" : "text-gray-500"}>{v ? `−${money(v)}` : money(0)}</span>;
                  return (
                    <tr key={row.weekStart} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={`${td} whitespace-nowrap font-semibold`}>{weekLabel(row.weekStart, row.weekEnd)}</td>
                      <td className={`${td} text-right`}>{money(row.bonus)}</td>
                      <td className={`${td} text-right`}>{neg(row.lateLogCharges)}</td>
                      <td className={`${td} text-right`}>{neg(row.stockCheckCharges)}</td>
                      <td className={`${td} text-right`}>{neg(row.waybillFines)}</td>
                      <td className={`${td} text-right`}>{neg(row.broughtForward)}</td>
                      <td className={`${td} text-right font-bold`}>{money(row.payout)}</td>
                      <td className={td}>{row.weekStart >= p.thisWeek ? <StatusPill status="earning" label="Still running" /> : row.carriedForward ? <StatusPill status="withheld" label={`${money(row.carriedForward)} owed`} /> : <StatusPill status="approved" label="Final" />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>No weeks yet.</Empty>}
      </Panel>
    </div>
  );
}
