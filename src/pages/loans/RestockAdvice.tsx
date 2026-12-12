import type { ReactNode } from "react";
import type { LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { FitText, Say } from "../finance-intel/kit";
import { addDaysKey, IconAlarm, IconPayback, IconProfit, IconShield, IconStock, IconTurn, shortDay, signedMoney, type JourneyIcon } from "./loan-ui";

// Repay or restock (Bright, 12 Dec 2026): what to do with the cash in the loan
// pot. The server projects cash day by day up to every payment and suggests
// the biggest restock that still meets each one with 10% to spare.

const VERDICT = {
  restock: { tone: "#10b981", tag: "Restock" },
  not_yet: { tone: "#2563eb", tag: "Not yet" },
  hold: { tone: "#f59e0b", tag: "Keep it" },
  short: { tone: "#e11d48", tag: "Short" },
  no_sales: { tone: "#64748b", tag: "Wait" },
  paid_off: { tone: "#7c3aed", tag: "Paid off" },
  empty_pot: { tone: "#64748b", tag: "Pot empty" }
} as const;

export function RestockAdvice({ entry, today, onTick }: { entry: LoanEntry; today: string; onTick: () => void }) {
  const s = entry.summary;
  const a = s.advice;
  const v = VERDICT[a.verdict];
  const next = s.next;
  const lender = entry.loan.lender;

  const headline =
    a.verdict === "restock" ? (a.keep > 0 ? `Restock ${money(a.restock)} now, keep ${money(a.keep)} for ${lender}` : `Put all ${money(a.restock)} back into stock`)
    : a.verdict === "not_yet" ? `Not yet: restock around ${shortDay(addDaysKey(today, a.restockFromDay))}, keep the ${money(a.pot)} until then`
    : a.verdict === "hold" ? `Keep the ${money(a.pot)} for ${lender}${a.restock > 0 ? `; at most ${money(a.restock)} for stock` : ""}`
    : a.verdict === "short" ? `Don't restock: you are ${money(a.shortBy)} short for payment ${a.shortAt?.position}`
    : a.verdict === "no_sales" ? "Wait for the first loan sales"
    : a.verdict === "paid_off" ? `Loan paid off: the ${money(a.pot)} is yours${a.restock > 0 ? `; ${money(a.restock)} is a sensible next restock` : ""}`
    : "Nothing in the loan pot yet";

  const why: Array<{ tone: "good" | "warn" | "bad" | "info"; text: ReactNode }> = [];
  if (next) why.push({ tone: next.daysAway <= 7 ? "warn" : "info", text: <>Payment {next.position} of {money(next.left)} is due {shortDay(next.dueOn)}, in {Math.max(0, next.daysAway)} day{next.daysAway === 1 ? "" : "s"}.</> });
  if (a.verdict !== "no_sales" && a.verdict !== "paid_off") why.push({ tone: "info", text: <>The loan stock already with agents sells for about {a.daysCurrentStock} more day{a.daysCurrentStock === 1 ? "" : "s"}. New stock only starts selling after that (and after ~{a.leadDays} days on the road), so from about day {a.restockStartsSelling}.</> });
  if (a.backPerNaira) why.push({ tone: a.backPerNaira >= 1.3 ? "good" : "warn", text: <>Each ₦1 of loan stock has brought back ₦{a.backPerNaira.toFixed(2)} after delivery fees.</> });
  if (a.verdict === "not_yet") why.push({ tone: "info", text: <>Buying now would leave new stock sitting with agents for weeks. Around {shortDay(addDaysKey(today, a.restockFromDay))}, restock about {money(a.laterRestock)} (≈{a.coverDays} days of sales). Until then the pot can wait for {lender}, or pay part of the next payment early.</> });
  if (a.restock > 0 && (a.verdict === "restock" || a.verdict === "hold")) why.push({ tone: "info", text: <>A restock is never more than about {a.coverDays} days of sales, so loan money does not get stuck in stock.</> });
  if (a.restock > 0 && a.verdict !== "paid_off") why.push({ tone: "good", text: <>{money(a.restock)} of stock should bring back about {money(a.restockBack)} ({money(a.restockProfit)} more than it costs) over roughly {a.restockSellDays ?? "—"} days of sales.</> });
  if (a.tightest && a.verdict === "restock") why.push({ tone: "info", text: <>The tightest point is payment {a.tightest.position} on {shortDay(a.tightest.dueOn)}: you still have {money(a.tightest.spare)} spare there, on top of the 10% safety.</> });
  if (a.verdict === "short") why.push({ tone: "bad", text: <>Even keeping the whole pot and every loan sale, payment {a.shortAt?.position} on {shortDay(a.shortAt?.dueOn)} needs {money(a.shortBy)} more. Plan it from other money, collect from agents, or ask {lender} for more time.</> });
  if (a.verdict === "no_sales") why.push({ tone: "info", text: <>The adviser needs some loan sales to know how fast stock turns into money. Until then keep the pot for the lender.</> });

  return (
    <section className="overflow-hidden rounded-2xl border bg-white dark:bg-slate-900" style={{ borderColor: `${v.tone}55` }}>
      <div className="flex flex-wrap items-start gap-3 p-5" style={{ background: `linear-gradient(135deg, ${v.tone}14, transparent 55%)` }}>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-md" style={{ background: v.tone }}><IconTurn className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="text-[11.5px] font-black uppercase tracking-wider" style={{ color: v.tone }}>Repay or restock</span>
            <span className="rounded-full px-2 py-0.5 text-[11px] font-black text-white" style={{ background: v.tone }}>{v.tag}</span>
          </span>
          <h3 className="m-0 mt-0.5 text-[19px] font-black leading-tight text-gray-900 dark:text-slate-50">{headline}</h3>
          <p className="m-0 mt-1 text-[12.5px] text-gray-600 dark:text-slate-400">
            Worked out from your payment dates, the cash in the loan pot ({signedMoney(s.pot)}), money still with agents and how fast loan stock sells. Every payment keeps 10% spare.
          </p>
        </div>
        {(a.verdict === "restock" || a.verdict === "paid_off") && a.restock > 0 && (
          <button type="button" onClick={onTick} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-bold text-white shadow-sm" style={{ background: v.tone }}>
            <IconStock className="h-4 w-4" />Tick the restock waybills
          </button>
        )}
      </div>

      {a.pot > 0 && a.verdict !== "no_sales" && (
        <div className="px-5">
          <div className="flex h-9 overflow-hidden rounded-xl text-[12px] font-black text-white">
            {a.keep > 0 && <span className="flex items-center justify-center bg-rose-500" style={{ width: `${(a.keep / a.pot) * 100}%` }}>{a.keep / a.pot > 0.12 ? `Keep ${Math.round(a.keepPct)}%` : ""}</span>}
            {a.restock > 0 && <span className="flex items-center justify-center bg-emerald-500" style={{ width: `${(a.restock / a.pot) * 100}%` }}>{a.restock / a.pot > 0.12 ? `Restock ${Math.round(100 - a.keepPct)}%` : ""}</span>}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Fig icon={IconPayback} tone="#e11d48" label={`Keep for ${lender}`} value={money(a.keep)} />
            <Fig icon={IconStock} tone="#10b981" label="Safe to restock now" value={money(a.restock)} />
            <Fig icon={IconProfit} tone="#7c3aed" label="That restock brings back" value={money(a.restockBack)} note={a.restockProfit > 0 ? `${money(a.restockProfit)} more than it costs` : undefined} />
            <Fig icon={IconShield} tone="#2563eb" label="Then from every loan sale keep" value={s.keepPercent === null ? "—" : `${Math.min(100, Math.round(s.keepPercent))}%`} note="for the next payment" />
          </div>
        </div>
      )}

      <div className="grid gap-4 p-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <ul className="m-0 space-y-2 p-0">{why.map((w, i) => <Say key={i} tone={w.tone}>{w.text}</Say>)}</ul>
        {a.series.length > 1 && a.verdict !== "no_sales" && a.verdict !== "paid_off" && <CashChart entry={entry} today={today} />}
      </div>
    </section>
  );
}

function Fig({ icon: I, tone, label, value, note }: { icon: JourneyIcon; tone: string; label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-gray-100 p-2.5 dark:border-slate-800">
      <span className="flex items-center gap-1.5 text-[11.5px] font-bold text-gray-500"><span className="shrink-0" style={{ color: tone }}><I className="h-4 w-4" /></span>{label}</span>
      <FitText max={18} className="mt-0.5 font-black" style={{ color: tone }}>{value}</FitText>
      {note && <span className="block truncate text-[11px] text-gray-500">{note}</span>}
    </div>
  );
}

/** Spare cash after each payment, day by day: with the suggested restock vs keeping everything. Below zero = a payment is not covered. */
function CashChart({ entry, today }: { entry: LoanEntry; today: string }) {
  const a = entry.summary.advice;
  const W = 600, H = 190, P = { l: 8, r: 8, t: 14, b: 26 };
  const vals = a.series.flatMap((p) => [p.withRestock, p.keepAll]);
  const max = Math.max(1, ...vals), min = Math.min(0, ...vals);
  const x = (d: number) => P.l + (d / Math.max(1, a.series[a.series.length - 1].day)) * (W - P.l - P.r);
  const y = (v: number) => P.t + ((max - v) / (max - min || 1)) * (H - P.t - P.b);
  const line = (k: "withRestock" | "keepAll") => a.series.map((p, i) => `${i ? "L" : "M"}${x(p.day).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const dues = entry.summary.installments.filter((i) => i.left > 0);
  const ticks = [0, Math.round(a.series.length / 3), Math.round((a.series.length * 2) / 3), a.series.length - 1].map((i) => a.series[Math.min(i, a.series.length - 1)].day);
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] font-semibold text-gray-600">
        <b className="text-[12.5px] text-gray-900 dark:text-slate-50">Spare cash after payments</b>
        <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-emerald-500" />with the suggested restock</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed border-gray-400" />keeping everything</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" preserveAspectRatio="none">
        {min < 0 && <rect x={P.l} y={y(0)} width={W - P.l - P.r} height={H - P.b - y(0)} fill="#fee2e2" opacity={0.6} />}
        <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} stroke="#cbd5e1" strokeWidth={1} />
        {dues.map((d) => (
          <g key={d.position}>
            <line x1={x(Math.max(0, d.daysAway))} x2={x(Math.max(0, d.daysAway))} y1={P.t} y2={H - P.b} stroke="#e11d48" strokeDasharray="3 4" strokeWidth={1} />
            <text x={x(Math.max(0, d.daysAway)) + 3} y={P.t + 8} fontSize={10} fill="#e11d48" fontWeight={700}>Pay {d.position}</text>
          </g>
        ))}
        <path d={line("keepAll")} fill="none" stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
        <path d={line("withRestock")} fill="none" stroke="#10b981" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
        {ticks.map((d, i) => <text key={i} x={x(d)} y={H - 8} fontSize={10} fill="#64748b" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>{shortDay(addDaysKey(today, d))}</text>)}
      </svg>
      <p className="m-0 text-[11px] text-gray-500">The green line dips first (cash goes into stock) and climbs once that stock sells. It must stay above zero at every payment line.</p>
    </div>
  );
}
