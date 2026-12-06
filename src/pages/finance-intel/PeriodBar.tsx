import { useState, type MutableRefObject } from "react";
import type { FinanceIntelStock } from "../../lib/api";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { select } from "../expense-intel/ui";
import { PURPLE, type FiCtx } from "./context";
import { card } from "./kit";
import { PRESETS, addDays, counted, dayLabel, daysBetween, periodLabel, presetOf, presetPeriod, shiftPeriod, type Basis, type FiFilter, type Period } from "./model";

/** The period + filters every tab shares (spec §3: global date controls, Lagos days, Sunday weeks). */
export type View = { period: Period; basis: Basis; filter: FiFilter };
export type SetView = (patch: Partial<View> | ((v: View) => Partial<View>)) => void;
/** What every tab gets from FinanceIntelPage. */
export type TabProps = {
  ctx: FiCtx; stock: FinanceIntelStock | null; stockError: string; stockLoading: boolean; reloadStock: () => void;
  exporter: MutableRefObject<(() => void) | null>; view: View; setView: SetView;
};

export default function PeriodBar({ ctx, view, setView, show, extra, note }: {
  ctx: FiCtx; view: View; setView: SetView;
  show: { agents?: boolean; states?: boolean; basis?: boolean; products?: boolean };
  extra?: React.ReactNode; note?: React.ReactNode;
}) {
  const { today } = ctx;
  const { period, basis, filter } = view;
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState({ from: addDays(today, -6), to: today });
  const cp = counted(period, today);
  const active = presetOf(period, today);
  const chip = (on: boolean) => `!min-h-0 h-9 shrink-0 rounded-full border px-3 text-[12.5px] font-semibold ${on ? "border-transparent text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`;
  const setFilter = (patch: Partial<FiFilter>) => setView((v) => ({ filter: { ...v.filter, ...patch } }));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Previous" onClick={() => setView((v) => ({ period: shiftPeriod(v.period, -1) }))} className={chip(false) + " !px-2.5"}><ChevronLeft className="h-4 w-4" /></button>
        <label className="relative">
          <span className={`${chip(false)} inline-flex items-center gap-2 font-bold`}><CalendarDays className="h-4 w-4 text-gray-500" />{periodLabel(period, today)}</span>
          <input type="date" aria-label="Pick a day" value={cp.to} max={today} onChange={(e) => e.target.value && setView({ period: { kind: "day", from: e.target.value, to: e.target.value } })} className="absolute inset-0 cursor-pointer opacity-0" />
        </label>
        <button type="button" aria-label="Next" disabled={period.to >= today} onClick={() => setView((v) => ({ period: shiftPeriod(v.period, 1) }))} className={chip(false) + " !px-2.5 disabled:opacity-40"}><ChevronRight className="h-4 w-4" /></button>
        <div className="flex max-w-full gap-1.5 overflow-x-auto no-scrollbar">
          {PRESETS.map((p) => <button key={p.key} type="button" onClick={() => { setView({ period: presetPeriod(p.key, today) }); setCustomOpen(false); }} className={chip(active === p.key)} style={active === p.key ? { background: PURPLE } : undefined}>{p.label}</button>)}
          <button type="button" onClick={() => setCustomOpen((v) => !v)} className={chip(period.kind === "custom")} style={period.kind === "custom" ? { background: PURPLE } : undefined}>Custom Range</button>
        </div>
        <div className="flex flex-wrap gap-2 min-[1500px]:ml-auto">
          {show.products !== false && (
            <select aria-label="Product" className={`${select} max-w-[11rem]`} value={filter.productId ?? ""} onChange={(e) => setFilter({ productId: e.target.value || undefined })}>
              <option value="">All Products</option>
              {ctx.products.filter((p) => p.onForm).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              <optgroup label="Not on the order form">{ctx.products.filter((p) => !p.onForm).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
            </select>
          )}
          {show.agents && (
            <select aria-label="Agent" className={`${select} max-w-[10rem]`} value={filter.agentId ?? ""} onChange={(e) => setFilter({ agentId: e.target.value || undefined })}>
              <option value="">All Agents</option>
              {ctx.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
          {show.states && (
            <select aria-label="State" className={`${select} max-w-[9rem]`} value={filter.state ?? ""} onChange={(e) => setFilter({ state: e.target.value || undefined })}>
              <option value="">All States</option>
              {ctx.states.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          )}
          {extra}
        </div>
      </div>
      {customOpen && (
        <div className={`${card} flex flex-wrap items-end gap-3 p-3`}>
          <label className="text-[12px] font-bold text-gray-600">From<input type="date" value={custom.from} max={today} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={`${select} mt-1 block`} /></label>
          <label className="text-[12px] font-bold text-gray-600">To<input type="date" value={custom.to} max={today} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={`${select} mt-1 block`} /></label>
          <button type="button" disabled={!custom.from || !custom.to || custom.from > custom.to || daysBetween(custom.from, custom.to) > 366} onClick={() => { setView({ period: { kind: "custom", ...custom } }); setCustomOpen(false); }} className="!min-h-0 h-10 rounded-xl px-4 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: PURPLE }}>Show these dates</button>
          <span className="text-[12px] text-gray-500">Up to one year.</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {show.basis && (
          <div className="inline-flex h-8 items-center rounded-lg border border-gray-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900" role="group" aria-label="Count by" title="Delivery date = money on the day it was delivered. Order date = orders placed in these dates and what became of them (best for judging ads).">
            {([["calendar", "By delivery date"], ["cohort", "By order date"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setView({ basis: k })} className={`!min-h-0 h-7 rounded-md px-2.5 text-[12px] font-bold ${basis === k ? "text-white" : "text-gray-600 dark:text-slate-300"}`} style={basis === k ? { background: PURPLE } : undefined}>{l}</button>
            ))}
          </div>
        )}
        <p className="m-0 text-[12px] text-gray-500 dark:text-slate-400">
          {dayLabel(cp.from)}{cp.to !== cp.from ? ` – ${dayLabel(cp.to)}` : ""} · Lagos time · weeks run Sunday to Saturday
          {show.basis ? ` · ${basis === "calendar" ? "money counted on the day it was delivered" : "orders placed in these dates and what became of them"}` : ""}
          {note}
          {!ctx.ordersComplete && <b className="text-amber-700"> · Older orders are still loading: totals can be short for a moment.</b>}
        </p>
      </div>
      {period.from > today && <p className="m-0 rounded-xl border border-dashed border-gray-200 px-4 py-3 text-center text-[13px] text-gray-500">These dates have not happened yet.</p>}
    </div>
  );
}
