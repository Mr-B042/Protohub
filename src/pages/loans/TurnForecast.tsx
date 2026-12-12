import type { LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { Say } from "../finance-intel/kit";
import { IconAlarm, IconTurn, pcs, shortDay } from "./loan-ui";

// Turnover forecast (Bright, 13 Dec 2026): "if we choose 2 turnovers but sales
// are slow, tell us there won't be 2, 3 or 4". At today's selling pace, up to
// the last payment date.

const STATUS = {
  reached: { tone: "#10b981", tag: "Reached" },
  on_track: { tone: "#10b981", tag: "On track" },
  behind: { tone: "#e11d48", tag: "Behind" },
  no_sales: { tone: "#64748b", tag: "Not selling yet" },
  no_end: { tone: "#64748b", tag: "No payment dates" }
} as const;

export function turnForecastLine(entry: LoanEntry) {
  const f = entry.summary.turnForecast;
  if (f.status === "behind") return `At this pace: about ${f.byEnd?.toFixed(1)}× by ${shortDay(f.endOn)}, not ${f.target}×`;
  if (f.status === "on_track") return `On track for ${f.target}× by ${shortDay(f.targetDate)}`;
  if (f.status === "reached") return `${f.target}× reached`;
  return null;
}

export function TurnForecast({ entry }: { entry: LoanEntry }) {
  const f = entry.summary.turnForecast;
  const st = STATUS[f.status];
  const headline =
    f.status === "behind" ? `At this pace you reach about ${f.byEnd?.toFixed(1)}× by the last payment (${shortDay(f.endOn)}), not ${f.target}×`
    : f.status === "on_track" ? `On track: ${f.target}× around ${shortDay(f.targetDate)}, before the last payment (${shortDay(f.endOn)})`
    : f.status === "reached" ? `Done: the money has gone round ${f.now.toFixed(1)}×, your aim was ${f.target}×`
    : f.status === "no_sales" ? "No loan sales yet, so the pace is not known"
    : "Add payment dates to see the forecast";

  return (
    <section className="overflow-hidden rounded-2xl border bg-white dark:bg-slate-900" style={{ borderColor: `${st.tone}55` }}>
      <div className="flex items-start gap-3 p-4" style={{ background: `linear-gradient(135deg, ${st.tone}14, transparent 60%)` }}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-md" style={{ background: st.tone }}><IconTurn className="h-5 w-5" /></span>
        <div className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="text-[11.5px] font-black uppercase tracking-wider" style={{ color: st.tone }}>Will you reach {f.target}×?</span>
            <span className="rounded-full px-2 py-0.5 text-[11px] font-black text-white" style={{ background: st.tone }}>{st.tag}</span>
          </span>
          <h3 className="m-0 mt-0.5 text-[16.5px] font-black leading-snug text-gray-900 dark:text-slate-50">{headline}</h3>
        </div>
      </div>

      {/* 1× 2× 3× 4× ladder */}
      <div className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-4">
        {f.levels.map((l) => {
          const tone = l.done ? "#10b981" : l.inTime ? "#10b981" : l.date ? "#f59e0b" : "#94a3b8";
          const text = l.done ? "Done" : l.inTime ? `by ${shortDay(l.date)}` : l.date ? `${shortDay(l.date)}, after the last payment` : "not at this pace";
          return (
            <div key={l.turns} className={`rounded-xl border p-2.5 ${l.turns === f.target ? "ring-2 ring-violet-200" : ""}`} style={{ borderColor: `${tone}55`, background: `${tone}0D` }}>
              <span className="flex items-center justify-between">
                <b className="text-[18px] font-black" style={{ color: tone }}>{l.turns}×</b>
                {l.turns === f.target && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-violet-700">your aim</span>}
              </span>
              <span className="block text-[11.5px] font-semibold leading-snug text-gray-600 dark:text-slate-400">{text}</span>
            </div>
          );
        })}
      </div>

      <ul className="m-0 space-y-2 p-4">
        {f.status !== "no_sales" && f.status !== "no_end" && (
          <Say tone="info">Now: {f.now.toFixed(2)}×. Selling about {money(f.costPerDay)} of loan stock a day{f.piecesPerDay !== null ? ` (≈${pcs(f.piecesPerDay)} pcs)` : ""}, average of the last 14 days.</Say>
        )}
        {f.status === "behind" && f.needCostPerDay !== null && (
          <Say tone="bad">To reach {f.target}× by {shortDay(f.endOn)} you need to sell {money(f.needCostPerDay)} of stock a day{f.needPiecesPerDay !== null ? ` (≈${pcs(f.needPiecesPerDay)} pcs)` : ""}{f.speedUpPct !== null ? `: ${f.speedUpPct}% faster than now` : ""}.</Say>
        )}
        {f.status === "behind" && (
          <Say tone="warn">Options: push these agents and reps on the loan products, restock only the fast-selling hubs, lower your aim to {Math.max(1, f.reachable)}×{f.targetDate ? `, or ask the lender for a later last payment (${f.target}× comes around ${shortDay(f.targetDate)} at this pace)` : ""}.</Say>
        )}
        {f.status === "on_track" && f.levels.some((l) => l.turns > f.target && l.inTime) && (
          <Say tone="good">You could even reach {f.reachable}× before the last payment if you keep restocking.</Say>
        )}
        {(f.status === "behind" || f.status === "on_track") && (
          <li className="flex gap-2 text-[11.5px] text-gray-500"><IconAlarm className="h-4 w-4 shrink-0" />Assumes you keep restocking so loan stock never runs out. {f.daysLeft} day{f.daysLeft === 1 ? "" : "s"} to the last payment.</li>
        )}
      </ul>
    </section>
  );
}
