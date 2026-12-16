import { useState } from "react";
import { loansApi, type LoanEntry, type LoanSentOn } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { Panel } from "../finance-intel/kit";
import { Bar, pcs, shortDay } from "./loan-ui";

// "Are we on track?" (Bright, 16 Dec 2026: "the rack is 6 pcs... we can't tell
// if we did well or not"). The loan's sales next to what these hubs normally
// sell, what repaying needs, and the orders already waiting.

const VERDICT: Record<string, { tone: string; title: string; say: string }> = {
  ahead: { tone: "#059669", title: "Ahead", say: "Selling faster than these hubs usually do." },
  on_track: { tone: "#0891b2", title: "On track", say: "Selling about as fast as these hubs usually do." },
  behind: { tone: "#d97706", title: "Behind", say: "Selling slower than these hubs usually do." },
  far_behind: { tone: "#e11d48", title: "Far behind", say: "Selling much slower than these hubs usually do." },
  too_early: { tone: "#64748b", title: "Too early to tell", say: "Give it a day or two more." },
  no_history: { tone: "#64748b", title: "No usual pace yet", say: "These hubs sold none of these products in the 4 weeks before, so there is nothing to compare with." },
  sold_out: { tone: "#059669", title: "All sold", say: "Every loan piece has sold." }
};

export function OnTrackCard({ entry }: { entry: LoanEntry }) {
  const t = entry.track;
  if (!t) return null;
  const v = VERDICT[t.verdict] ?? VERDICT.too_early;
  const unsure = (entry.sentOn ?? []).filter((w) => w.choice === null);
  const soldPct = t.pieces > 0 ? (t.sold / t.pieces) * 100 : 0;
  const expPct = t.pieces > 0 && t.expectedByNow !== null ? (t.expectedByNow / t.pieces) * 100 : null;
  const repayPct = t.piecesToRepay ? Math.min(100, (t.sold / t.piecesToRepay) * 100) : 0;
  return (
    <section className="overflow-hidden rounded-2xl border bg-white shadow-sm dark:bg-[#0c1722]" style={{ borderColor: `${v.tone}55` }}>
      <div className="flex flex-wrap items-center gap-4 p-5" style={{ background: `linear-gradient(135deg, ${v.tone}14, transparent 65%)` }}>
        <div className="flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-2xl text-white shadow-md" style={{ background: v.tone }}>
          <span className="text-[22px] font-black leading-none">{t.pacePct === null ? "—" : `${t.pacePct}%`}</span>
          <span className="mt-0.5 text-[9.5px] font-bold uppercase tracking-wide opacity-90">of usual</span>
        </div>
        <div className="min-w-[220px] flex-1">
          <span className="text-[11.5px] font-black uppercase tracking-wider" style={{ color: v.tone }}>Are we on track? · day {t.daysSince}</span>
          <h3 className="m-0 mt-0.5 text-[20px] font-black leading-tight text-gray-900 dark:text-slate-50">
            {v.title}{t.expectedByNow !== null && t.verdict !== "sold_out" ? `: ${pcs(t.sold)} sold, about ${pcs(t.expectedByNow)} by now is usual` : ""}
          </h3>
          <p className="m-0 mt-1 text-[12.5px] text-gray-600 dark:text-slate-400">
            {v.say}{t.normalPerDay > 0 ? ` Usual pace: ${t.normalPerDay} a day at these hubs (the ${t.normalDays} days before this stock came)${t.normalDaysToSellAll ? `, so all ${t.pieces} would sell in about ${t.normalDaysToSellAll} days${t.normalSellOutOn ? `, by ${shortDay(t.normalSellOutOn)}` : ""}` : ""}.` : ""}
          </p>
        </div>
      </div>

      {unsure.length > 0 && (
        <div className="mx-5 mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <b>This count is partly a guess.</b> {unsure.length} waybill{unsure.length === 1 ? "" : "s"} sent on from a loan hub {unsure.length === 1 ? "is" : "are"} not marked as loan stock or old stock, so the page assumed loan stock went first. Mark them below to make the numbers exact.
        </div>
      )}

      <div className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
        <Box title="Sold vs usual" value={`${pcs(t.sold)} / ${t.expectedByNow === null ? "—" : pcs(t.expectedByNow)}`} note={`of ${pcs(t.pieces)} loan pieces`}>
          <span className="relative mt-2 block">
            <Bar pct={soldPct} color={v.tone} className="!h-3" />
            {expPct !== null && <span title="Usual by now" className="absolute -top-1 h-5 w-0.5 rounded bg-gray-900 dark:bg-slate-100" style={{ left: `${Math.min(100, expPct)}%` }} />}
          </span>
          <span className="mt-1 block text-[10.5px] text-gray-500">Black line = usual by today</span>
        </Box>
        <Box title="To pay the loan back" value={t.piecesToRepay === null ? "—" : `${pcs(t.sold)} / ${pcs(t.piecesToRepay)}`}
          note={t.piecesToRepay === null ? "Needs a sale or a usual price first" : t.repayCoveredByStock === false ? `Even all ${pcs(t.pieces)} won't cover ${money(t.owed)}` : `pieces needed for ${money(t.owed)} at about ${money(t.netPerPiece ?? 0)} each`}>
          <Bar pct={repayPct} color={repayPct >= 100 ? "#059669" : "#7c3aed"} className="mt-2 !h-3" />
          {t.needPerDayToRepay !== null && t.daysLeft !== null && <span className="mt-1 block text-[10.5px] text-gray-500">{t.stillToSellForRepay ? `${pcs(t.stillToSellForRepay)} more in ${t.daysLeft} days = ${t.needPerDayToRepay} a day` : "Enough sold to repay"}</span>}
        </Box>
        <Box title="Orders waiting" value={`${t.waitingOrders} order${t.waitingOrders === 1 ? "" : "s"}`} note={`${pcs(t.waitingPieces)} about to sell at these hubs`}>
          <span className="mt-2 flex flex-wrap gap-1">
            {t.waitingByStatus.slice(0, 4).map((x) => <span key={x.status} className="rounded-full bg-gray-100 px-2 py-0.5 text-[10.5px] font-bold text-gray-700 dark:bg-slate-800 dark:text-slate-300">{x.count} {x.status}</span>)}
          </span>
        </Box>
        <Box title="Daily pace needed" value={t.targetNeedPiecesPerDay === null ? "—" : `${t.targetNeedPiecesPerDay} a day`} note={`to turn the money ${entry.summary.targetTurnovers}× by the last payment`}>
          <span className="mt-2 block text-[11px] text-gray-600 dark:text-slate-400">
            Now: <b>{entry.summary.piecesPerDay.toLocaleString("en-NG", { maximumFractionDigits: 1 })} a day</b> · usual: <b>{t.normalPerDay} a day</b>
          </span>
        </Box>
      </div>

      {t.newOrders.total > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-100 px-5 py-3 text-[12px] text-gray-600 dark:border-slate-800 dark:text-slate-400">
          <span className="font-bold text-gray-800 dark:text-slate-200">Orders for these products at these hubs since the stock came: {t.newOrders.total}</span>
          <span className="text-emerald-700">{t.newOrders.delivered} delivered</span>
          <span className="text-rose-700">{t.newOrders.lost} failed or cancelled</span>
          <span>{t.newOrders.open} still open</span>
        </div>
      )}
    </section>
  );
}

function Box({ title, value, note, children }: { title: string; value: string; note: string; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-gray-100 p-3 dark:border-slate-800">
      <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-500">{title}</span>
      <span className="mt-0.5 block text-[20px] font-black text-gray-900 dark:text-slate-50">{value}</span>
      <span className="block text-[11.5px] text-gray-500">{note}</span>
      {children}
    </div>
  );
}

/** Hub-to-hub waybills since the loan stock came: loan stock, old stock, or not sure. */
export function SentOnPanel({ entry, onChanged }: { entry: LoanEntry; onChanged: (message: string) => void }) {
  const rows = entry.sentOn ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const unsure = rows.filter((r) => r.choice === null).length;
  const set = async (r: LoanSentOn, choice: "loan" | "old" | null) => {
    if (r.choice === choice) return;
    setBusy(r.waybillId);
    try { await loansApi.markTransfer(r.waybillId, choice); onChanged(choice === "old" ? `${r.waybillId} marked old stock.` : choice === "loan" ? `${r.waybillId} marked loan stock.` : `${r.waybillId} back to not sure.`); }
    catch (err) { onChanged((err as Error).message || "That did not save. Try again."); }
    finally { setBusy(null); }
  };
  const total = rows.reduce((t, r) => t + r.mainPieces, 0);
  return (
    <Panel title="Stock sent on from loan hubs: loan or old?"
      sub={`${rows.length} waybill${rows.length === 1 ? "" : "s"} · ${pcs(total)} sent on since the loan stock came.${unsure ? ` ${unsure} not marked yet: the page guesses loan stock went first.` : " All marked."}`}>
      <div className="grid gap-2 lg:grid-cols-2">
        {rows.map((r) => (
          <div key={r.waybillId} className={`flex flex-wrap items-center gap-3 rounded-2xl border p-3 ${r.choice === null ? "border-amber-200 bg-amber-50/40 dark:border-amber-900/40 dark:bg-amber-950/10" : "border-gray-100 dark:border-slate-800"}`}>
            <div className="min-w-[160px] flex-1">
              <span className="block text-[13px] font-extrabold text-gray-900 dark:text-slate-50">{r.waybillId}</span>
              <span className="block text-[11.5px] text-gray-500">{shortDay(r.sentOn)} · {r.from.split(" · ")[0]} → {r.to}{r.receivedOn ? "" : " · on the road"}</span>
              <span className="block text-[11.5px] font-semibold text-gray-700 dark:text-slate-300">{r.mainPieces} piece{r.mainPieces === 1 ? "" : "s"} on board{r.choice !== "old" ? ` · ${r.loanPieces} counted as loan stock` : " · none counted as loan stock"}</span>
            </div>
            <div role="group" aria-label={`Loan or old stock on ${r.waybillId}`} className="flex overflow-hidden rounded-xl border border-gray-200 text-[11.5px] font-bold dark:border-slate-700">
              {([["loan", "Loan stock"], ["old", "Old stock"], [null, "Not sure"]] as const).map(([value, label]) => {
                const on = r.choice === value;
                const tone = value === "loan" ? "bg-violet-600 text-white" : value === "old" ? "bg-slate-700 text-white" : "bg-amber-500 text-white";
                return <button key={label} type="button" disabled={busy === r.waybillId} onClick={() => void set(r, value)}
                  className={`!min-h-0 px-2.5 py-1.5 ${on ? tone : "bg-white text-gray-600 hover:bg-gray-50 dark:bg-slate-900 dark:text-slate-300"}`}>{label}</button>;
              })}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
