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

/** "Bright Abuja Delivery · Abuja" → "Abuja": the place, which tells hubs apart. */
const place = (label: string, state?: string | null) => { const parts = label.split(" · "); return parts.length > 1 ? parts[parts.length - 1] : state || label; };

/** How loan stock moved between hubs (16 Dec 2026). Worked out by itself: a hub
 * sends loan stock on first. Only waybills that carried loan pieces are listed,
 * folded away, with a quiet "Change" for the rare case the boxes were old stock. */
export function SentOnPanel({ entry, onChanged }: { entry: LoanEntry; onChanged: (message: string) => void }) {
  const rows = entry.sentOn ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const set = async (r: LoanSentOn, choice: "loan" | "old" | null) => {
    setBusy(r.waybillId);
    try {
      await loansApi.markTransfer(r.waybillId, choice);
      setEditing(null);
      onChanged(choice === "old" ? `${r.waybillId}: counted as old stock now.` : choice === "loan" ? `${r.waybillId}: counted as loan stock.` : `${r.waybillId}: back to automatic.`);
    } catch (err) { onChanged((err as Error).message || "That did not save. Try again."); }
    finally { setBusy(null); }
  };
  const loanTotal = rows.reduce((t, r) => t + (r.choice === "old" ? 0 : r.loanPieces), 0);
  const changed = rows.filter((r) => r.choice !== null).length;
  return (
    <details className="group rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-slate-800 dark:bg-[#0c1722]">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-[17px] dark:bg-violet-950/50">🚚</span>
        <span className="min-w-[200px] flex-1">
          <span className="block text-[14px] font-extrabold text-gray-900 dark:text-slate-50">Where the loan stock went next</span>
          <span className="block text-[12px] text-gray-500">{pcs(loanTotal)} loan pieces moved on to other hubs, on {rows.length} waybill{rows.length === 1 ? "" : "s"} · worked out for you{changed ? ` · ${changed} changed by hand` : ""}</span>
        </span>
        <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">✓ Automatic</span>
        <span className="text-[12px] font-bold text-violet-700 group-open:hidden dark:text-violet-300">Show ▾</span>
        <span className="hidden text-[12px] font-bold text-violet-700 group-open:inline dark:text-violet-300">Hide ▴</span>
      </summary>
      <div className="border-t border-gray-100 px-4 pb-4 pt-3 dark:border-slate-800">
        <p className="m-0 mb-3 text-[12px] text-gray-500">A hub sends its loan stock on first, so these pieces follow the loan to the next hub and their sales count for it. You don't need to do anything. Only tap <b>Change</b> if you know the boxes on a waybill were old stock.</p>
        <div className="grid gap-2 lg:grid-cols-2">
          {rows.map((r) => {
            const old = r.choice === "old";
            return (
              <div key={r.waybillId} className="rounded-xl border border-gray-100 p-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-[150px] flex-1">
                    <span className="block text-[13px] font-extrabold text-gray-900 dark:text-slate-50">{place(r.from)} → {place(r.to, r.toState)}</span>
                    <span className="block text-[11.5px] text-gray-500">{r.waybillId} · {shortDay(r.sentOn)}{r.receivedOn ? "" : " · on the road"}</span>
                  </span>
                  <span className={`rounded-full px-2.5 py-1 text-[11.5px] font-bold ${old ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" : "bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"}`}>
                    {old ? `${r.mainPieces} old stock` : `${r.loanPieces} of ${r.mainPieces} loan stock`}
                  </span>
                  <button type="button" onClick={() => setEditing(editing === r.waybillId ? null : r.waybillId)}
                    className="!min-h-0 rounded-lg px-2 py-1 text-[11.5px] font-bold text-gray-500 hover:bg-gray-50 hover:text-gray-800 dark:hover:bg-slate-800">{editing === r.waybillId ? "Close" : "Change"}</button>
                </div>
                {r.choice !== null && editing !== r.waybillId && (
                  <span className="mt-1 block text-[11px] text-gray-400">Changed by {r.choiceBy || "someone"}{r.choiceAt ? ` · ${shortDay(r.choiceAt.slice(0, 10))}` : ""}</span>
                )}
                {editing === r.waybillId && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {old
                      ? <button type="button" disabled={busy === r.waybillId} onClick={() => void set(r, null)} className="!min-h-0 rounded-lg bg-violet-600 px-3 py-1.5 text-[12px] font-bold text-white">Go back to automatic</button>
                      : <button type="button" disabled={busy === r.waybillId} onClick={() => void set(r, "old")} className="!min-h-0 rounded-lg bg-slate-700 px-3 py-1.5 text-[12px] font-bold text-white">These boxes were old stock</button>}
                    {r.choice === "loan" && <button type="button" disabled={busy === r.waybillId} onClick={() => void set(r, null)} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1.5 text-[12px] font-bold text-gray-600 dark:border-slate-700 dark:text-slate-300">Go back to automatic</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}
