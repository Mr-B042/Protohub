import { useState } from "react";
import type { LoanEntry, LoanPrediction as Prediction, LoanScenario } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { Say } from "../finance-intel/kit";
import { IconCash, IconHub, IconProfit, IconShield, IconTurn, IconAlarm, pcs, shortDay, signedMoney } from "./loan-ui";

// Loan prediction (Bright, 13 Dec 2026): "estimate revenue and profit we will
// get using the real data of last months". Every figure comes from what the
// same hubs really delivered in the last 8 full weeks; the server works it out
// (loan-predict.ts). Slow / usual / good = their slower, middle and better weeks.

const CASES: Array<{ id: LoanScenario; label: string; hint: string; tone: string }> = [
  { id: "slow", label: "Slow weeks", hint: "if sales go like their slower weeks", tone: "#f59e0b" },
  { id: "usual", label: "Usual weeks", hint: "their middle week", tone: "#7c3aed" },
  { id: "good", label: "Good weeks", hint: "if sales go like their better weeks", tone: "#10b981" }
];

const SURE = {
  good: { label: "Sure", chip: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  fair: { label: "Fairly sure", chip: "bg-amber-50 text-amber-700 ring-amber-200" },
  low: { label: "Rough guess", chip: "bg-rose-50 text-rose-700 ring-rose-200" }
} as const;

const STYLE = `
@keyframes lp-rise { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
@keyframes lp-grow { from { transform: scaleY(0) } to { transform: scaleY(1) } }
.lp-rise { animation: lp-rise .35s cubic-bezier(.2,.8,.2,1) both }
.lp-bar { transform-origin: bottom; animation: lp-grow .5s cubic-bezier(.2,.8,.2,1) both }
`;

const basisText = (r: Prediction["rows"][number]) =>
  r.basis === "hub" ? `${pcs(r.soldBefore)} pcs sold here in ${r.weeksSeen} week${r.weeksSeen === 1 ? "" : "s"}${r.relayShare > 0 ? `, ${Math.round(r.relayShare * 100)}% of them at hubs it sends on to` : ""}`
  : r.basis === "agent" ? `This hub sold few; from all this agent's hubs (${pcs(r.soldBefore)} pcs)`
  : r.basis === "product" ? "Never sold here; from a usual hub for this product"
  : "Never sold anywhere in 8 weeks: no prediction";

export function LoanPrediction({ entry }: { entry: LoanEntry }) {
  const p = entry.prediction;
  const [c, setC] = useState<LoanScenario>("usual");
  if (!p) {
    return (
      <section className="rounded-2xl border border-gray-200 bg-white p-6 text-center text-[13.5px] text-gray-500 dark:border-slate-700 dark:bg-slate-900">
        {entry.loan.status === "closed" ? "This loan is closed." : "No loan stock left to predict: tick a waybill to this loan first, or everything has sold."}
      </section>
    );
  }
  const t = p.totals[c];
  const tone = CASES.find((x) => x.id === c)!.tone;
  const target = entry.summary.targetTurnovers;
  const maxWeek = Math.max(1, ...p.weekly.map((w) => w.good));
  const acc = p.accuracy;

  return (
    <div className="space-y-4">
      <style>{STYLE}</style>
      {/* Header + case switch */}
      <section className="overflow-hidden rounded-2xl border border-violet-100 bg-white dark:border-violet-500/20 dark:bg-slate-900">
        <div className="flex flex-wrap items-start gap-3 bg-gradient-to-br from-violet-600 via-indigo-600 to-blue-600 p-5 text-white">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25"><IconProfit className="h-6 w-6" /></span>
          <div className="min-w-0 flex-1">
            <span className="text-[11.5px] font-black uppercase tracking-widest text-white/75">Prediction from real sales</span>
            <h3 className="m-0 text-[18px] font-black leading-snug">What the stock still to sell should bring in</h3>
            <p className="m-0 mt-0.5 text-[12.5px] text-white/80">From what these hubs really delivered {shortDay(p.from)} – {shortDay(p.to)} ({p.weeksUsed} weeks), after agents' delivery fees.</p>
          </div>
          <div className="flex rounded-2xl bg-white/15 p-1 ring-1 ring-white/20">
            {CASES.map((x) => (
              <button key={x.id} type="button" onClick={() => setC(x.id)} title={x.hint}
                className={`!min-h-0 rounded-xl px-3 py-1.5 text-[12.5px] font-black transition ${c === x.id ? "bg-white text-indigo-700 shadow" : "text-white/85 hover:bg-white/10"}`}>{x.label}</button>
            ))}
          </div>
        </div>

        {/* Headline figures */}
        <div key={c} className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            { icon: IconCash, label: "Money still to come in", value: money(t.moneyIn), note: `${pcs(p.rows.reduce((s, r) => s + r.left, 0))} pcs left to sell` },
            { icon: IconProfit, label: "Profit when it's all sold", value: signedMoney(t.profitEnd), note: `after stock cost, waybill fees, ads and the full interest · ${signedMoney(t.profitLeft)} still to make` },
            { icon: IconAlarm, label: "Sold out by", value: t.sellOutOn ? shortDay(t.sellOutOn) : "Not within a year", note: p.noHistory > 0 ? `${pcs(p.noHistory)} pcs have no sales to judge from` : "the last hub to finish" },
            {
              icon: IconTurn, label: "Turns by the last payment",
              value: t.byEnd?.turnsIfRestocked != null ? `${t.byEnd.turnsIfRestocked.toFixed(1)}×` : "—",
              note: t.byEnd ? `if you keep restocking at this pace (aim ${target}×). Stock bought so far: ${t.byEnd.turns?.toFixed(1) ?? "—"}×` : "Add payment dates to see this"
            }
          ].map((k, i) => (
            <div key={k.label} className="lp-rise rounded-2xl border border-gray-100 bg-gray-50/60 p-4 dark:border-slate-800 dark:bg-slate-800/40" style={{ animationDelay: `${i * 60}ms` }}>
              <span className="flex items-center gap-2 text-[11.5px] font-black uppercase tracking-wider text-gray-500"><span style={{ color: tone }}><k.icon className="h-4 w-4" /></span>{k.label}</span>
              <b className="mt-1 block text-[24px] font-black leading-tight" style={{ color: k.label.startsWith("Profit") && t.profitEnd < 0 ? "#e11d48" : undefined }}>{k.value}</b>
              <span className="mt-0.5 block text-[11.5px] leading-snug text-gray-500">{k.note}</span>
            </div>
          ))}
        </div>

        {/* How sure */}
        <div className="mx-4 mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-sky-100 bg-sky-50/70 px-4 py-3 dark:border-sky-900 dark:bg-sky-950/30">
          <IconShield className="h-5 w-5 shrink-0 text-sky-600" />
          {acc ? (
            <span className="min-w-0 flex-1 text-[12.5px] text-sky-900 dark:text-sky-100">
              <b>How sure?</b> Run a month back on the same hubs, this method expected {pcs(acc.expected)} pcs for the {acc.weeks} weeks from {shortDay(acc.from)}; {pcs(acc.actual)} really sold:{" "}
              <b>{acc.offPct}% {acc.actual > acc.expected ? "more than expected" : acc.actual < acc.expected ? "less than expected" : "off"}</b>.
              {acc.offPct <= 20 ? " Close: a fair guide." : acc.offPct <= 40 ? " Some way off: read it as a range." : " Far off: sales are changing, lean on the slow case."}
            </span>
          ) : (
            <span className="text-[12.5px] text-sky-900 dark:text-sky-100"><b>How sure?</b> Not enough sales a month back at these hubs to check the method.</span>
          )}
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        {/* Weekly money */}
        <section className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h4 className="m-0 text-[14.5px] font-black text-gray-900 dark:text-slate-50">Money coming in, week by week</h4>
          <p className="m-0 mt-0.5 text-[12px] text-gray-500">Bar = {CASES.find((x) => x.id === c)!.label.toLowerCase()}; the line shows slow to good.</p>
          <div className="mt-4 flex h-44 items-end gap-1.5 overflow-x-auto pb-1">
            {p.weekly.map((w, i) => (
              <div key={w.week} className="group relative flex h-full min-w-[34px] flex-1 flex-col items-center justify-end" title={`Week of ${shortDay(w.week)}: ${money(w.slow)} – ${money(w.good)} (usual ${money(w.usual)})`}>
                <div className="relative flex w-full flex-1 items-end justify-center">
                  <span className="absolute w-[2px] rounded bg-gray-300 dark:bg-slate-600" style={{ bottom: `${(w.slow / maxWeek) * 100}%`, height: `${Math.max(0, ((w.good - w.slow) / maxWeek) * 100)}%` }} />
                  <span className="lp-bar relative w-3/4 rounded-t-lg" style={{ height: `${Math.max(w[c] > 0 ? 2 : 0, (w[c] / maxWeek) * 100)}%`, background: `linear-gradient(to top, ${tone}, ${tone}aa)`, animationDelay: `${i * 30}ms` }} />
                </div>
                <span className="mt-1 text-[10.5px] font-bold text-gray-500">{shortDay(w.week)}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Payments */}
        <section className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h4 className="m-0 text-[14.5px] font-black text-gray-900 dark:text-slate-50">Will the money be there for each payment?</h4>
          <p className="m-0 mt-0.5 text-[12px] text-gray-500">Cash now + what agents still hold + sales paid in a week before each date.</p>
          <ul className="m-0 mt-3 space-y-2 p-0">
            {p.installments.length === 0 && <li className="list-none text-[12.5px] text-gray-500">Nothing left to pay.</li>}
            {p.installments.map((i) => (
              <li key={i.position} className="list-none rounded-xl border border-gray-100 p-3 dark:border-slate-800">
                <span className="flex items-center justify-between gap-2">
                  <b className="text-[13.5px] text-gray-900 dark:text-slate-50">{shortDay(i.dueOn)} · {money(i.left)}</b>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-black ${i.covered[c] ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>{i.covered[c] ? "Covered" : "Short"}</span>
                </span>
                <span className="mt-1 flex gap-1.5">
                  {CASES.map((x) => (
                    <span key={x.id} className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-bold ${i.covered[x.id] ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"} ${x.id === c ? "ring-2 ring-offset-1" : ""}`} style={x.id === c ? { ["--tw-ring-color" as string]: x.tone } : undefined}>
                      {x.label.split(" ")[0]}: {money(i.have[x.id])}
                    </span>
                  ))}
                </span>
                {!i.covered[c] && <span className="mt-1 block text-[11.5px] text-rose-700">Short by {money(i.dueSoFar - i.have[c])} for payments up to this one.</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Per hub and product */}
      <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-900">
        <div className="p-4 pb-2">
          <h4 className="m-0 text-[14.5px] font-black text-gray-900 dark:text-slate-50">Hub by hub</h4>
          <p className="m-0 mt-0.5 text-[12px] text-gray-500">Loan stock sells first at each hub. Pieces per week: slow · <b>usual</b> · good. Free gifts bring no money: they go out with the main product and their cost comes off the profit.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-[12.5px]">
            <thead className="bg-gray-50 text-[11px] font-black uppercase tracking-wider text-gray-500 dark:bg-slate-800/60">
              <tr><th className="px-4 py-2">Hub · product</th><th className="px-3 py-2 text-right">Left</th><th className="px-3 py-2 text-center">Per week</th><th className="px-3 py-2">Sold out</th><th className="px-3 py-2 text-right">Each brings</th><th className="px-3 py-2 text-right">Money in</th><th className="px-3 py-2 text-right">Profit</th><th className="px-4 py-2">How sure</th></tr>
            </thead>
            <tbody>
              {p.rows.map((r, i) => (
                <tr key={`${r.hubLabel}-${r.productId}`} className="lp-rise border-t border-gray-100 dark:border-slate-800" style={{ animationDelay: `${i * 30}ms` }}>
                  <td className="px-4 py-2.5"><span className="flex items-center gap-1.5 font-bold text-gray-900 dark:text-slate-50"><IconHub className="h-3.5 w-3.5 text-violet-500" />{r.hubLabel}</span><span className="text-gray-500">{r.productName}</span></td>
                  <td className="px-3 py-2.5 text-right font-bold">{pcs(r.left)}{r.onTheWay > 0 && <span className="block text-[11px] font-semibold text-amber-600">{pcs(r.onTheWay)} on the way · from {shortDay(r.readyOn)}</span>}</td>
                  <td className="px-3 py-2.5 text-center tabular-nums text-gray-500">{r.perWeek.slow.toFixed(0)} · <b className="text-gray-900 dark:text-slate-50">{r.perWeek.usual.toFixed(0)}</b> · {r.perWeek.good.toFixed(0)}</td>
                  <td className="px-3 py-2.5 font-semibold">{r.sellOutOn[c] ? shortDay(r.sellOutOn[c]) : "—"}</td>
                  <td className="px-3 py-2.5 text-right">{r.netEach > 0 ? money(r.netEach) : <span className="inline-block rounded-full bg-pink-50 px-2 py-0.5 text-[11px] font-black text-pink-700 ring-1 ring-pink-200">Free gift</span>}<span className="block text-[11px] text-gray-400">cost {money(r.costEach)}</span></td>
                  <td className="px-3 py-2.5 text-right font-bold">{money(r.moneyIn[c])}</td>
                  <td className={`px-3 py-2.5 text-right font-bold ${r.profit[c] < 0 ? "text-rose-600" : "text-emerald-700"}`}>{signedMoney(r.profit[c])}</td>
                  <td className="px-4 py-2.5"><span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-black ring-1 ${SURE[r.confidence].chip}`}>{SURE[r.confidence].label}</span><span className="mt-0.5 block max-w-[16rem] text-[11px] leading-snug text-gray-500">{basisText(r)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h4 className="m-0 mb-2 text-[13.5px] font-black text-gray-900 dark:text-slate-50">How this is worked out</h4>
        <ul className="m-0 space-y-1.5 p-0">
          <Say tone="info">Speed: pieces of each product each hub really delivered per week. Slow, usual and good are its slower, middle and better weeks. Weeks before its first sale are left out (it likely had no stock).</Say>
          <Say tone="info">Hubs that send stock on (like Abuja to the north) also count their part of what those hubs sold, at the price there, a few days later.</Say>
          <Say tone="info">Money: what the orders brought after the agent's delivery fee, shared over the products the customer paid for, by cost. Free gifts get none. Profit takes off each piece's cost, the waybill fees and the full interest.</Say>
          <Say tone="warn">It is a guide, not a promise: a stock-out, a price change or a busy season moves it. It updates every time you open the page.</Say>
        </ul>
      </section>
    </div>
  );
}
