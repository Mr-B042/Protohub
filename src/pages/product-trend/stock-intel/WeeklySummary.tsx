import { useEffect, useMemo, useState } from "react";
import { CalendarRange, ChevronDown, ChevronRight, Loader2, TrendingDown, TrendingUp } from "lucide-react";
import { stockIntelApi, type StockSoldData } from "../../../lib/api";
import { nf } from "../parts";
import { one, place, type IntelCtx } from "./shared";
import { forecast, productNeeds, shift, weekStarts, weeklyRows } from "./weekly-model";

/**
 * Pieces Sold › Week by week (Bright, 2 Dec 2026): every week's delivered
 * pieces and orders at a glance (no stepping week to week), a forecast for
 * this week and next, and what stock to have. Uses the tab's own product,
 * state and agent filters. Click a week to open it in the tab above.
 */

const WEEK_OPTIONS = [8, 12, 26];
const shortDay = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100)}%`;

export function WeeklySummary({ ctx, todayKey, pickProducts, pickStates, pickAgents, onPickWeek }: {
  ctx: IntelCtx; todayKey: string; pickProducts: string[]; pickStates: string[]; pickAgents: string[]; onPickWeek: (weekStart: string) => void;
}) {
  const [count, setCount] = useState(12);
  const [data, setData] = useState<StockSoldData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [showNeeds, setShowNeeds] = useState(true);
  const weeks = useMemo(() => weekStarts(todayKey, count), [todayKey, count]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError("");
    stockIntelApi.sold({ start: weeks[0], end: todayKey, productId: ctx.productId })
      .then((r) => { if (!cancelled) setData(r); })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? "Could not load the weeks."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [weeks, todayKey, ctx.productId]);

  const view = useMemo(() => {
    if (!data) return null;
    const p = new Set(pickProducts), st = new Set(pickStates), a = new Set(pickAgents);
    const fits = (r: { productId?: string; state: string; agentId: string }) => (!r.productId || !p.size || p.has(r.productId)) && (!st.size || st.has(r.state)) && (!a.size || a.has(r.agentId));
    const lines = data.lines.filter(fits);
    // Like for like with "Pieces sold": only products sold as a main product.
    const mains = new Set(data.lines.map((l) => l.productId));
    const restock = (data.restock ?? []).filter((r) => mains.has(r.productId) && fits(r));
    const stock = (data.stock ?? []).filter((s) => mains.has(s.productId) && fits(s));
    const cells = (data.orderCells ?? []).filter((c) => (!st.size || st.has(c.state)) && (!a.size || a.has(c.agentId)));
    const rows = weeklyRows({ today: todayKey, weeks, lines, cells, restock, ordersFromLines: p.size > 0 || Boolean(ctx.productId) });
    return { rows, f: forecast(rows), needs: productNeeds({ rows, lines, stock }), stock, hasStock: Boolean(data.stock) };
  }, [data, pickProducts, pickStates, pickAgents, todayKey, weeks, ctx.productId]);

  const maxPieces = Math.max(1, ...(view?.rows ?? []).map((r) => r.pieces));
  const full = (view?.rows ?? []).filter((r) => !r.partial);
  const left = (view?.stock ?? []).reduce((s, r) => s + Math.max(0, r.left), 0);
  const onTheWay = (view?.stock ?? []).reduce((s, r) => s + Math.max(0, r.onTheWay), 0);
  const f = view?.f ?? null;
  const toSend = (view?.needs ?? []).reduce((s, n) => s + n.toSend, 0);
  const filterNote = [pickProducts.length ? pickProducts.map((id) => ctx.productName(id)).join(", ") : "", pickStates.map(place).join(", "), pickAgents.length ? `${pickAgents.length} agent${pickAgents.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");

  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[15px] font-bold text-gray-900 dark:text-slate-50"><CalendarRange className="h-4 w-4 text-[#2F6BFF]" />Week by week{loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" />}</div>
          <div className="text-[12px] text-gray-500">Pieces and orders delivered each week (Sunday – Saturday){filterNote ? ` · ${filterNote}` : ""}. Click a week to open it above.</div>
        </div>
        <label className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 text-[12.5px] font-semibold text-gray-600 dark:border-slate-700 dark:bg-slate-900">
          Show
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="border-0 bg-transparent font-bold text-gray-900 outline-none dark:text-white">
            {WEEK_OPTIONS.map((n) => <option key={n} value={n}>{n} weeks</option>)}
          </select>
        </label>
      </div>

      {error ? <div className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-800">{error}</div> : !view ? <div className="px-4 py-8 text-center text-[13px] text-gray-500">Loading the weeks…</div> : (
        <>
          {/* Forecast */}
          <div className="grid grid-cols-2 gap-px bg-gray-100 md:grid-cols-4 dark:bg-slate-800">
            <Tile label="This week so far" value={`${nf(f?.thisWeekSoFar ?? 0)} pcs`}
              sub={f && f.daysLeft > 0 ? `Heading for about ${nf(Math.round(f.thisWeekExpected))} (${f.daysLeft} day${f.daysLeft === 1 ? "" : "s"} left)` : "Week complete"} />
            <Tile label="Next week (forecast)" value={f ? `≈ ${nf(Math.round(f.perWeek))} pcs` : "—"} tone="blue"
              sub={f ? `${nf(f.low)} – ${nf(f.high)} · average of the last ${f.basedOn} full week${f.basedOn === 1 ? "" : "s"}` : "Needs one full week of sales"} />
            <Tile label="Trend" value={f?.trend != null ? pct(f.trend) : "—"} tone={f?.trend == null ? undefined : f.trend >= 0 ? "green" : "red"}
              sub={f?.trend != null ? "Last 4 weeks vs the 4 before" : "Needs 8 full weeks"} icon={f?.trend == null ? undefined : f.trend >= 0 ? TrendingUp : TrendingDown} />
            <Tile label="Stock now" value={view.hasStock ? `${nf(left)} pcs` : "—"} tone={f && f.perWeek > 0 && (left + onTheWay) / f.perWeek < 1 ? "red" : undefined}
              sub={view.hasStock ? `${onTheWay ? `+${nf(onTheWay)} on the way · ` : ""}${f && f.perWeek > 0 ? `lasts about ${one((left + onTheWay) / f.perWeek)} week${(left + onTheWay) / f.perWeek === 1 ? "" : "s"}` : "not selling lately"}` : "Not loaded"} />
          </div>

          {/* The weeks */}
          <div className="overflow-x-auto">
            <table className="w-full !min-w-[760px] text-left text-[13px]">
              <thead className="bg-gray-50 text-[12px] font-semibold text-gray-600 dark:bg-slate-800/60 dark:text-slate-300">
                <tr><th className="px-4 py-2.5">Week</th><th className="px-3 py-2.5">Pieces delivered</th><th className="px-3 py-2.5 text-right">Orders</th><th className="px-3 py-2.5 text-right">Pcs / order</th><th className="px-3 py-2.5 text-right">vs week before</th><th className="px-3 py-2.5 text-right">Restocked</th><th className="px-3 py-2.5 text-right">Sold − sent</th><th className="w-6" /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
                {[...view.rows].reverse().map((r) => {
                  const gap = r.pieces - r.restocked;
                  return (
                    <tr key={r.weekStart} onClick={() => onPickWeek(r.weekStart)} className={`cursor-pointer hover:bg-blue-50/50 dark:hover:bg-slate-800/40 ${r.partial ? "bg-blue-50/40 dark:bg-blue-500/5" : ""}`}>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <div className="font-semibold text-gray-900 dark:text-slate-100">{shortDay(r.weekStart)} – {shortDay(r.weekEnd)}</div>
                        {r.partial && <div className="text-[11.5px] font-semibold text-[#2F6BFF]">This week · {r.days} of 7 days</div>}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="w-10 text-right font-bold tabular-nums text-gray-900 dark:text-white">{nf(r.pieces)}</span>
                          <span className="h-2 w-32 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className={`block h-full rounded-full ${r.partial ? "bg-blue-300" : "bg-[#2F6BFF]"}`} style={{ width: `${(r.pieces / maxPieces) * 100}%` }} /></span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{nf(r.orders)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-gray-600">{r.orders ? one(r.pieces / r.orders) : "–"}</td>
                      <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${r.change == null ? "text-gray-300" : r.change >= 0 ? "text-emerald-600" : "text-rose-600"}`}>{r.change == null ? "–" : `${r.change >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(r.change * 100))}%`}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.restocked ? nf(r.restocked) : <span className="text-gray-300">–</span>}</td>
                      <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${gap > 0 ? "text-rose-600" : gap < 0 ? "text-emerald-600" : "text-gray-400"}`} title={gap > 0 ? "Sold more than was sent: stock is going down" : gap < 0 ? "Sent more than was sold: stock is going up" : "Balanced"}>{gap > 0 ? `+${nf(gap)}` : gap < 0 ? `−${nf(-gap)}` : "0"}</td>
                      <td className="px-2 py-2.5"><ChevronRight className="h-4 w-4 text-gray-300" /></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-gray-200 bg-gray-50 text-[12.5px] font-semibold text-gray-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
                <tr>
                  <td className="px-4 py-2.5">Average full week</td>
                  <td className="px-3 py-2.5"><span className="inline-block w-10 text-right tabular-nums">{full.length ? nf(Math.round(full.reduce((s, r) => s + r.pieces, 0) / full.length)) : "–"}</span></td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{full.length ? nf(Math.round(full.reduce((s, r) => s + r.orders, 0) / full.length)) : "–"}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{(() => { const o = full.reduce((s, r) => s + r.orders, 0); return o ? one(full.reduce((s, r) => s + r.pieces, 0) / o) : "–"; })()}</td>
                  <td />
                  <td className="px-3 py-2.5 text-right tabular-nums">{full.length ? nf(Math.round(full.reduce((s, r) => s + r.restocked, 0) / full.length)) : "–"}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* What to have */}
          {view.hasStock && view.needs.length > 0 && (
            <div className="border-t border-gray-100 dark:border-slate-800">
              <button type="button" onClick={() => setShowNeeds((v) => !v)} className="!min-h-0 flex w-full items-center justify-between gap-2 px-4 py-3 text-left">
                <span>
                  <span className="text-[14px] font-bold text-gray-900 dark:text-slate-50">Stock to have for next week</span>
                  <span className="ml-2 text-[12px] text-gray-500">Forecast for the rest of this week + next week, against stock now and on the way{pickStates.length ? "" : " · all states together: pick a state for one state's needs"}</span>
                </span>
                <span className="inline-flex items-center gap-2 text-[13px] font-bold">{toSend > 0 ? <span className="text-rose-600">Send {nf(toSend)} pcs</span> : <span className="text-emerald-600">Enough stock</span>}<ChevronDown className={`h-4 w-4 text-gray-400 transition ${showNeeds ? "rotate-180" : ""}`} /></span>
              </button>
              {showNeeds && (
                <div className="overflow-x-auto pb-1">
                  <table className="w-full !min-w-[640px] text-left text-[13px]">
                    <thead className="bg-gray-50 text-[12px] font-semibold text-gray-600 dark:bg-slate-800/60 dark:text-slate-300">
                      <tr><th className="px-4 py-2">Product</th><th className="px-3 py-2 text-right">Sells a week</th><th className="px-3 py-2 text-right">Left now</th><th className="px-3 py-2 text-right">On the way</th><th className="px-3 py-2 text-right">Lasts</th><th className="px-3 py-2 text-right">To send</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                      {view.needs.slice(0, 12).map((n) => (
                        <tr key={n.productId}>
                          <td className="px-4 py-2 font-semibold text-gray-900 dark:text-slate-100">{ctx.productName(n.productId)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{n.perWeek ? one(n.perWeek) : "–"}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{nf(n.left)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-600">{n.onTheWay ? nf(n.onTheWay) : "–"}</td>
                          <td className={`px-3 py-2 text-right font-semibold tabular-nums ${n.weeksCover != null && n.weeksCover < 1.5 ? "text-rose-600" : n.weeksCover != null && n.weeksCover < 3 ? "text-amber-600" : "text-emerald-700"}`}>{n.weeksCover == null ? "not selling" : `${one(n.weeksCover)} wk`}</td>
                          <td className="px-3 py-2 text-right font-bold tabular-nums">{n.toSend ? <span className="text-rose-600">{nf(n.toSend)}</span> : <span className="text-emerald-600">0</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {view.needs.length > 12 && <div className="px-4 py-2 text-[12px] text-gray-500">+ {view.needs.length - 12} more products</div>}
                  <p className="px-4 pb-3 pt-1 text-[11.5px] text-gray-500">A forecast, not a promise: it follows the last 4 full weeks, so a promo, a new ad or a stock-out can move it.</p>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub, tone, icon: Icon }: { label: string; value: string; sub: string; tone?: "blue" | "green" | "red"; icon?: typeof TrendingUp }) {
  const color = tone === "blue" ? "text-[#2F6BFF]" : tone === "green" ? "text-emerald-600" : tone === "red" ? "text-rose-600" : "text-gray-900 dark:text-white";
  return (
    <div className="min-w-0 bg-white px-4 py-3 dark:bg-slate-900">
      <div className="text-[11.5px] font-semibold text-gray-500">{label}</div>
      <div className={`flex items-center gap-1 truncate text-[19px] font-black tracking-tight ${color}`}>{Icon && <Icon className="h-4 w-4" />}{value}</div>
      <div className="text-[11.5px] leading-4 text-gray-500">{sub}</div>
    </div>
  );
}

export { shift };
