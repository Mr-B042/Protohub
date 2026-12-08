import { useEffect, useMemo, useState } from "react";
import { CalendarRange, ChevronDown, ChevronRight, Loader2, TrendingDown, TrendingUp } from "lucide-react";
import { stockIntelApi, type StockSoldData } from "../../../lib/api";
import { nf } from "../parts";
import { one, place, type IntelCtx } from "./shared";
import { forecast, monthSpans, periodForecast, periodGrid, periodRows, productNeeds, shift, weekGrid, weekStarts, weeklyRows } from "./weekly-model";

/**
 * Pieces Sold › Week by week (Bright, 2 Dec 2026): every week's delivered
 * pieces and orders at a glance (no stepping week to week), a forecast for
 * this week and next, and what stock to have. Uses the tab's own product,
 * state and agent filters. Click a week to open it in the tab above.
 */

const WEEK_OPTIONS = [8, 12, 26];
const MONTH_OPTIONS = [3, 6, 12];
/** Months: forecast and trend use the last 3 full months (weeks use 4). */
const MONTHS_OVER = 3;
const shortDay = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100)}%`;

const monthName = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

export function WeeklySummary({ ctx, todayKey, pickProducts, pickStates, pickAgents, onPickRange }: {
  ctx: IntelCtx; todayKey: string; pickProducts: string[]; pickStates: string[]; pickAgents: string[]; onPickRange: (start: string, end: string) => void;
}) {
  // Week by week, or month by month (Bright, 8 Dec 2026).
  const [unit, setUnit] = useState<"week" | "month">("week");
  const [count, setCount] = useState(12);
  const [monthCount, setMonthCount] = useState(6);
  const [data, setData] = useState<StockSoldData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [showNeeds, setShowNeeds] = useState(true);
  // Rows of the grid: agents when a state is picked, else states (Bright picked "by agent").
  const [dim, setDim] = useState<"agent" | "state" | "product" | "auto">("auto");
  const rowsBy: "agent" | "state" | "product" = dim !== "auto" ? dim : pickStates.length ? "agent" : "state";
  // Month view still keeps 12 weeks for "Stock to have for next week".
  const weeks = useMemo(() => weekStarts(todayKey, unit === "week" ? count : 12), [todayKey, count, unit]);
  const months = useMemo(() => monthSpans(todayKey, monthCount), [todayKey, monthCount]);
  const loadFrom = unit === "month" && months[0].start < weeks[0] ? months[0].start : weeks[0];

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError("");
    stockIntelApi.sold({ start: loadFrom, end: todayKey, productId: ctx.productId })
      .then((r) => { if (!cancelled) setData(r); })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? "Could not load the weeks."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadFrom, todayKey, ctx.productId]);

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
    const keyOf = rowsBy === "agent" ? (l: { agentId: string }) => l.agentId : rowsBy === "state" ? (l: { state: string }) => l.state : (l: { productId: string }) => l.productId;
    const grid = weekGrid({ today: todayKey, weeks, lines, keyOf: keyOf as (l: (typeof lines)[number]) => string });
    const stockOf = new Map<string, { left: number; onTheWay: number }>();
    for (const row of stock) {
      const key = rowsBy === "agent" ? row.agentId : rowsBy === "state" ? row.state : row.productId;
      const cur = stockOf.get(key) ?? { left: 0, onTheWay: 0 };
      cur.left += Math.max(0, row.left); cur.onTheWay += Math.max(0, row.onTheWay); stockOf.set(key, cur);
    }
    const needs = productNeeds({ rows, lines, stock });
    const typedKey = keyOf as (l: (typeof lines)[number]) => string;
    if (unit === "month") {
      const mRows = periodRows({ today: todayKey, spans: months, lines, cells, restock, ordersFromLines: p.size > 0 || Boolean(ctx.productId) });
      const mf = periodForecast(mRows, MONTHS_OVER);
      return {
        cols: months.map((m) => ({ start: m.start, end: m.end, partial: m.end >= todayKey, label: monthName(m.start), sub: m.end >= todayKey ? "so far" : "" })),
        foot: mRows, grid: periodGrid({ today: todayKey, spans: months, lines, keyOf: typedKey, over: MONTHS_OVER }),
        tiles: mf && { soFar: mf.soFar, expected: mf.expected, daysLeft: mf.daysLeft, per: mf.perPeriod, low: mf.low, high: mf.high, basedOn: mf.basedOn, trend: mf.trend },
        needs, stock, hasStock: Boolean(data.stock), stockOf
      };
    }
    const f = forecast(rows);
    return {
      cols: weeks.map((w) => ({ start: w, end: shift(w, 6), partial: shift(w, 6) >= todayKey, label: shortDay(w), sub: shift(w, 6) >= todayKey ? "so far" : `– ${shortDay(shift(w, 6))}` })),
      foot: rows, grid: grid.map((g) => ({ key: g.key, cells: g.cells, total: g.total, per: g.perWeek, trend: g.trend })),
      tiles: f && { soFar: f.thisWeekSoFar, expected: f.thisWeekExpected, daysLeft: f.daysLeft, per: f.perWeek, low: f.low, high: f.high, basedOn: f.basedOn, trend: f.trend },
      needs, stock, hasStock: Boolean(data.stock), stockOf
    };
  }, [data, pickProducts, pickStates, pickAgents, todayKey, weeks, months, unit, ctx.productId, rowsBy]);
  const word = unit === "month" ? "month" : "week";
  const over = unit === "month" ? MONTHS_OVER : 4;
  const agentName = useMemo(() => new Map((data?.agents ?? []).map((a) => [a.id, a.name])), [data]);
  const rowLabel = (key: string) => rowsBy === "agent" ? (key ? agentName.get(key) ?? "Delivery agent" : "No agent") : rowsBy === "state" ? place(key) : ctx.productName(key);

  const left = (view?.stock ?? []).reduce((s, r) => s + Math.max(0, r.left), 0);
  const onTheWay = (view?.stock ?? []).reduce((s, r) => s + Math.max(0, r.onTheWay), 0);
  const f = view?.tiles ?? null;
  const toSend = (view?.needs ?? []).reduce((s, n) => s + n.toSend, 0);
  const filterNote = [pickProducts.length ? pickProducts.map((id) => ctx.productName(id)).join(", ") : "", pickStates.map(place).join(", "), pickAgents.length ? `${pickAgents.length} agent${pickAgents.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");

  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[15px] font-bold text-gray-900 dark:text-slate-50"><CalendarRange className="h-4 w-4 text-[#2F6BFF]" />{unit === "month" ? "Month by month" : "Week by week"}{loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" />}</div>
          <div className="text-[12px] text-gray-500">{unit === "month" ? "Every month side by side (1st – last day)" : "Every week side by side (Sunday – Saturday)"}{filterNote ? ` · ${filterNote}` : ""}.</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl bg-gray-100 p-1 dark:bg-slate-800">
          {(["week", "month"] as const).map((u) => (
            <button key={u} type="button" onClick={() => setUnit(u)}
              className={`!min-h-0 rounded-lg px-3 py-1.5 text-[13px] font-semibold ${unit === u ? "bg-white text-gray-900 shadow-sm dark:bg-slate-900 dark:text-white" : "text-gray-500 hover:text-gray-800"}`}>{u === "week" ? "Weeks" : "Months"}</button>
          ))}
        </div>
        <label className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 text-[12.5px] font-semibold text-gray-600 dark:border-slate-700 dark:bg-slate-900">
          Show
          {unit === "month" ? (
            <select value={monthCount} onChange={(e) => setMonthCount(Number(e.target.value))} className="border-0 bg-transparent font-bold text-gray-900 outline-none dark:text-white">
              {MONTH_OPTIONS.map((n) => <option key={n} value={n}>{n} months</option>)}
            </select>
          ) : (
            <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="border-0 bg-transparent font-bold text-gray-900 outline-none dark:text-white">
              {WEEK_OPTIONS.map((n) => <option key={n} value={n}>{n} weeks</option>)}
            </select>
          )}
        </label>
        </div>
      </div>

      {error ? <div className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-800">{error}</div> : !view ? <div className="px-4 py-8 text-center text-[13px] text-gray-500">Loading…</div> : (
        <>
          {/* Forecast */}
          <div className="grid grid-cols-2 gap-px bg-gray-100 md:grid-cols-4 dark:bg-slate-800">
            <Tile label={`This ${word} so far`} value={`${nf(f?.soFar ?? 0)} pcs`}
              sub={f && f.daysLeft > 0 ? `Heading for about ${nf(Math.round(f.expected))} (${f.daysLeft} day${f.daysLeft === 1 ? "" : "s"} left)` : unit === "month" ? "Month complete" : "Week complete"} />
            <Tile label={`Next ${word} (forecast)`} value={f ? `≈ ${nf(Math.round(f.per))} pcs` : "—"} tone="blue"
              sub={f ? `${nf(f.low)} – ${nf(f.high)} · average of the last ${f.basedOn} full ${word}${f.basedOn === 1 ? "" : "s"}` : `Needs one full ${word} of sales`} />
            <Tile label="Trend" value={f?.trend != null ? pct(f.trend) : "—"} tone={f?.trend == null ? undefined : f.trend >= 0 ? "green" : "red"}
              sub={f?.trend != null ? `Last ${over} ${word}s vs the ${over} before` : `Needs ${over * 2} full ${word}s`} icon={f?.trend == null ? undefined : f.trend >= 0 ? TrendingUp : TrendingDown} />
            <Tile label="Stock now" value={view.hasStock ? `${nf(left)} pcs` : "—"} tone={f && f.per > 0 && (left + onTheWay) / f.per < 1 ? "red" : undefined}
              sub={view.hasStock ? `${onTheWay ? `+${nf(onTheWay)} on the way · ` : ""}${f && f.per > 0 ? `lasts about ${one((left + onTheWay) / f.per)} ${word}${(left + onTheWay) / f.per === 1 ? "" : "s"}` : "not selling lately"}` : "Not loaded"} />
          </div>

          {/* The week grid: a row per agent / state / product, a column per week */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-4 py-3 dark:border-slate-800">
            <span className="text-[14px] font-bold text-gray-900 dark:text-slate-50">Pieces delivered each {word}, by {rowsBy}</span>
            <div className="inline-flex rounded-xl bg-gray-100 p-1 dark:bg-slate-800">
              {(["agent", "state", "product"] as const).map((d) => (
                <button key={d} type="button" onClick={() => setDim(d)}
                  className={`!min-h-0 rounded-lg px-3 py-1.5 text-[13px] font-semibold capitalize ${rowsBy === d ? "bg-white text-gray-900 shadow-sm dark:bg-slate-900 dark:text-white" : "text-gray-500 hover:text-gray-800"}`}>By {d}</button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto" data-smart-sticky="off">
            <table className="w-full !min-w-[880px] border-separate border-spacing-0 text-[14px] [&_td]:align-middle">
              <thead>
                <tr className="text-[12px] font-semibold text-gray-600 dark:text-slate-300">
                  <th className="sticky left-0 z-[2] min-w-[190px] border-b border-gray-200 bg-gray-50 px-4 py-2.5 text-left capitalize dark:border-slate-700 dark:bg-slate-800">{rowsBy}</th>
                  {[...view.cols].reverse().map((c) => (
                    <th key={c.start} onClick={() => onPickRange(c.start, c.end)} title={`Open this ${word} above`} className={`cursor-pointer whitespace-nowrap border-b border-gray-200 px-2 py-2.5 text-center hover:text-[#2F6BFF] dark:border-slate-700 ${c.partial ? "bg-blue-50 text-[#2F6BFF] dark:bg-blue-500/10" : "bg-gray-50 dark:bg-slate-800"}`}>
                      <div>{c.label}</div>{c.sub && <div className="text-[10.5px] font-medium text-gray-400">{c.sub}</div>}
                    </th>
                  ))}
                  <th className="border-b border-l border-gray-200 bg-gray-50 px-3 py-2.5 text-right dark:border-slate-700 dark:bg-slate-800">Total</th>
                  <th className="border-b border-gray-200 bg-gray-50 px-3 py-2.5 text-right dark:border-slate-700 dark:bg-slate-800">A {word}</th>
                  <th className="border-b border-gray-200 bg-gray-50 px-3 py-2.5 text-right dark:border-slate-700 dark:bg-slate-800">Trend</th>
                  {view.hasStock && <th className="border-b border-gray-200 bg-gray-50 px-3 py-2.5 text-right dark:border-slate-700 dark:bg-slate-800">Left now</th>}
                </tr>
              </thead>
              <tbody>
                {view.grid.length === 0 && <tr><td colSpan={view.cols.length + 5} className="py-10 text-center text-gray-500">Nothing delivered in these {word}s for these filters.</td></tr>}
                {view.grid.map((row) => {
                  const max = Math.max(1, ...row.cells);
                  const st = view.stockOf.get(row.key);
                  return (
                    <tr key={row.key} className="group">
                      <td className="sticky left-0 z-[1] border-b border-gray-100 bg-white px-4 py-2.5 font-semibold text-gray-900 group-hover:bg-gray-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">{rowLabel(row.key)}</td>
                      {[...row.cells].reverse().map((n, i) => (
                        <td key={i} className="border-b border-gray-100 px-1 py-1.5 text-center dark:border-slate-800">
                          <span className={`inline-flex h-9 min-w-[2.6rem] items-center justify-center rounded-lg px-1.5 font-bold tabular-nums ${n ? "text-gray-900 dark:text-white" : "text-gray-300"}`}
                            style={n ? { background: `rgba(37,99,235,${0.1 + 0.8 * (n / max)})`, color: n / max > 0.55 ? "#fff" : "#0f172a" } : undefined}>{n || "·"}</span>
                        </td>
                      ))}
                      <td className="border-b border-l border-gray-100 px-3 py-2.5 text-right font-black tabular-nums dark:border-slate-800">{nf(row.total)}</td>
                      <td className="border-b border-gray-100 px-3 py-2.5 text-right tabular-nums text-gray-700 dark:border-slate-800 dark:text-slate-300">{row.per ? one(row.per) : "–"}</td>
                      <td className={`border-b border-gray-100 px-3 py-2.5 text-right font-semibold tabular-nums dark:border-slate-800 ${row.trend == null ? "text-gray-300" : row.trend >= 0 ? "text-emerald-600" : "text-rose-600"}`}>{row.trend == null ? "–" : `${row.trend >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(row.trend * 100))}%`}</td>
                      {view.hasStock && <td className={`border-b border-gray-100 px-3 py-2.5 text-right font-semibold tabular-nums dark:border-slate-800 ${st && row.per > 0 && (st.left + st.onTheWay) / row.per < (unit === "month" ? 0.25 : 1) ? "text-rose-600" : "text-gray-800 dark:text-slate-200"}`}>{st ? nf(st.left) : "0"}{st?.onTheWay ? <span className="block text-[11px] font-medium text-gray-500">+{nf(st.onTheWay)} coming</span> : null}</td>}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="text-[13.5px]">
                {[
                  { label: "All pieces", cells: view.foot.map((r) => r.pieces), bold: true },
                  { label: "Orders", cells: view.foot.map((r) => r.orders) },
                  { label: "Restocked", cells: view.foot.map((r) => r.restocked) },
                  { label: "Sold − sent", cells: view.foot.map((r) => r.pieces - r.restocked), signed: true }
                ].map((line) => (
                  <tr key={line.label} className={line.bold ? "bg-gray-50 dark:bg-slate-800/60" : ""}>
                    <td className={`sticky left-0 z-[1] border-b border-gray-100 px-4 py-2 dark:border-slate-800 ${line.bold ? "bg-gray-50 font-black text-gray-900 dark:bg-slate-800 dark:text-white" : "bg-white font-semibold text-gray-600 dark:bg-slate-900 dark:text-slate-300"}`}>{line.label}</td>
                    {[...line.cells].reverse().map((n, i) => (
                      <td key={i} className={`border-b border-gray-100 px-2 py-2 text-center tabular-nums dark:border-slate-800 ${line.bold ? "font-black text-gray-900 dark:text-white" : line.signed ? (n > 0 ? "font-semibold text-rose-600" : n < 0 ? "font-semibold text-emerald-600" : "text-gray-400") : "text-gray-700 dark:text-slate-300"}`}>
                        {line.signed ? (n > 0 ? `+${nf(n)}` : n < 0 ? `−${nf(-n)}` : "0") : nf(n)}
                      </td>
                    ))}
                    <td className={`border-b border-l border-gray-100 px-3 py-2 text-right tabular-nums dark:border-slate-800 ${line.bold ? "font-black" : "font-semibold text-gray-700 dark:text-slate-300"}`}>{line.signed ? "" : nf(line.cells.reduce((s, n) => s + n, 0))}</td>
                    <td className="border-b border-gray-100 dark:border-slate-800" colSpan={view.hasStock ? 3 : 2} />
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
          <p className="border-t border-gray-100 px-4 py-2 text-[11.5px] text-gray-500 dark:border-slate-800">Darker blue = more pieces in that {word} for that row. "A {word}" = average of the last {over} full {word}s. Sold − sent: red when more was sold than sent (stock going down). Click a {word} heading to open it in the Overview tab.{unit === "month" ? " Stock to have for next week, below, still works by the week." : ""}</p>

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
