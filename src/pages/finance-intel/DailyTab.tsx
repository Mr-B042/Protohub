import { useMemo, useState, type ComponentType, type MutableRefObject, type ReactNode } from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, Bell, Boxes, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight,
  Crown, Info, Layers, Megaphone, Package, PackageCheck, PackagePlus, RefreshCw, Search, Sparkles, Target, Truck, Undo2, Wallet, X
} from "lucide-react";
import { Bar as ChartBar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { FinanceIntelStock } from "../../lib/api";
import { Donut, Empty, Modal, downloadCsv, select, td as tdBase, th as thBase } from "../expense-intel/ui";
import { PURPLE, type FiCtx } from "./context";
import PeriodBar, { type SetView, type View } from "./PeriodBar";
import {
  AD, PRESETS, adSpendIn, addDays, alerts as buildAlerts, cohort, comparePeriod, counted, daysBetween, daysOf, deliveredFor, dayLabel,
  inRange, insights as buildInsights, isDelivered, matches, pct, periodLabel, presetOf, presetPeriod, recovery, shiftPeriod, shortDay,
  agentSnapshot, agentSnapshotByProduct, agentStockAtEnd, stockAtEnd, sum, sundayOf, weekday, agentTable, type AgentRow, type Basis, type FiFilter, type Period, type ProductRow
} from "./model";

/** "486 + 56 on the way": pieces with agents, and what is travelling to them. */
function StockCell({ left, onTheWay }: { left: number; onTheWay: number | null }) {
  return (
    <>
      {left.toLocaleString("en-NG")}
      {onTheWay ? <span className="ml-1 text-[12px] font-semibold text-sky-700 dark:text-sky-300">+ {onTheWay.toLocaleString("en-NG")} on the way</span> : null}
    </>
  );
}

/** Plain names for the app's expense types. */
const EXPENSE_LABEL: Record<string, string> = {
  "Failed Delivery": "Failed delivery fees", Salary: "Salaries", "Bonuses & Incentives": "Bonuses & incentives (logged)",
  "Clearing & Shipping": "Clearing & shipping", Waybill: "Waybill", "Airtime & Data": "Airtime & data", "Stock Loss": "Stock loss", Other: "Other expenses"
};

/** Tab 1 of Finance & Accounting (Bright's design + spec §4, 6 Dec 2026). */

import { Change, CopyButton, FitText, Panel, RatePill, Stat, StockState, card, compact, linkBtn, n0, p1, rateTone, td, th, type Icon } from "./kit";
type Explain = { title: string; lines: Array<[string, string]>; note: string };

export default function DailyTab({ ctx, stock, stockError, stockLoading, reloadStock, exporter, view, setView }: {
  ctx: FiCtx; stock: FinanceIntelStock | null; stockError: string; stockLoading: boolean; reloadStock: () => void;
  exporter: MutableRefObject<(() => void) | null>; view: View; setView: SetView;
}) {
  const { today, money } = ctx;
  const { period, basis, filter } = view;
  const setPeriod = (p: Period) => setView({ period: p });
  const setFilter = (fn: (f: FiFilter) => FiFilter) => setView((v) => ({ filter: fn(v.filter) }));
  const [explain, setExplain] = useState<Explain | null>(null);
  const [daysOpen, setDaysOpen] = useState(false);
  const [productsOpen, setProductsOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [stockRowsOpen, setStockRowsOpen] = useState(false);
  const [giftsOpen, setGiftsOpen] = useState(false);
  const [recoveryPick, setRecoveryPick] = useState("");

  const cp = counted(period, today);
  const future = period.from > today;
  const peopleFilter = Boolean(filter.agentId || filter.state);
  const productName = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.name])), [ctx.products]);
  const agentName = useMemo(() => new Map(ctx.agents.map((a) => [a.id, a.name])), [ctx.agents]);

  // ── Headline figures (the app's own profit helper) ──
  const head = useMemo(() => {
    const now = ctx.profit({ period: cp, basis, filter });
    const cmp = comparePeriod(period, today);
    const before = ctx.profit({ period: cmp.period, basis, filter });
    const coh = cohort(ctx.orders, cp, filter);
    const delivered = deliveredFor(ctx.orders, cp, basis, filter);
    const ad = peopleFilter ? 0 : adSpendIn(ctx.expenses, cp, filter);
    const totalCost = now.revenue - now.netProfit;
    const other = Math.max(0, totalCost - now.cogs - ad);
    // What "other costs" is made of (Bright, 7 Dec 2026: one lump "Other
    // Operating Expenses" was no use). Same rows the profit helper counted:
    // expenses dated in the period (product filter only; none when an agent or
    // state filter is on), delivery fees, and bonuses.
    const byType = new Map<string, number>();
    if (!now.sharedCostsLeftOut) {
      for (const e of ctx.expenses) {
        if (e.type === AD || e.type === "Delivery" || !inRange(e.date, cp.from, cp.to)) continue;
        if (filter.productId && e.productId !== filter.productId) continue;
        byType.set(e.type || "Other", (byType.get(e.type || "Other") ?? 0) + e.amount);
      }
    }
    const parts: Array<{ label: string; value: number; hint: string }> = [
      { label: "Delivery fees", value: now.recognizedLogistics, hint: "Agent delivery fees on the delivered orders (an estimate where the fee is not recorded yet)." },
      ...[...byType].map(([type, value]) => ({ label: EXPENSE_LABEL[type] ?? type, value, hint: `"${type}" expenses dated in these dates.` })),
      { label: "Sales rep bonuses", value: now.totalBonusExpense - now.managerBonusExpense, hint: "Bonuses the reps earned on these delivered orders." },
      { label: "Manager bonus", value: now.managerBonusExpense, hint: "The manager's weekly bonus for the Sunday weeks these dates own." }
    ].filter((x) => Math.round(x.value) !== 0).sort((a, b) => b.value - a.value);
    const rest = other - sum(parts, (x) => x.value);
    if (Math.abs(rest) >= 1) parts.push({ label: "Other costs", value: rest, hint: "Anything else counted in net profit." });
    return {
      now, before, cmpLabel: cmp.label, coh, delivered: delivered.length, units: sum(delivered, (o) => o.units), ad,
      totalCost, other, parts
    };
  }, [ctx, cp.from, cp.to, cp.kind, basis, filter, period, today, peopleFilter]);

  // ── The week around the chosen day ──
  const trend = useMemo(() => {
    const s = sundayOf(cp.to);
    return daysOf(s, addDays(s, 6)).map((day) => {
      if (day > today) return { day, label: weekday(day), date: shortDay(day), revenue: null, net: null, delivered: null };
      const p: Period = { kind: "day", from: day, to: day };
      const r = ctx.profit({ period: p, basis: "calendar", filter });
      return { day, label: weekday(day), date: shortDay(day), revenue: r.revenue, net: r.netProfit, delivered: deliveredFor(ctx.orders, p, "calendar", filter).length };
    });
  }, [ctx, cp.to, filter, today]);

  // ── Products ──
  // Stock with agents only (not the warehouse), + on the way when the dates end today.
  const stockEnd = useMemo(() => (stock ? agentStockAtEnd(stock, cp.to > stock.today ? stock.today : cp.to, filter.agentId || undefined) : null), [stock, cp.to, filter.agentId]);
  const productRows = useMemo<ProductRow[]>(() => {
    const ids = new Set<string>();
    for (const o of ctx.orders) {
      if (!o.productId || !matches(o, filter)) continue;
      if (inRange(o.createdKey, cp.from, cp.to) || (isDelivered(o) && inRange(o.deliveredKey, cp.from, cp.to))) ids.add(o.productId);
    }
    return [...ids].map((productId) => {
      const f = { ...filter, productId };
      const r = ctx.profit({ period: cp, basis, filter: f });
      const c = cohort(ctx.orders, cp, f);
      const d = deliveredFor(ctx.orders, cp, basis, f);
      return {
        productId, name: productName.get(productId) ?? d[0]?.productName ?? "Product", placed: c.placed, delivered: d.length, rate: c.rate,
        units: sum(d, (o) => o.units), revenue: r.revenue, cogs: r.cogs, adSpend: peopleFilter ? 0 : adSpendIn(ctx.expenses, cp, f),
        net: r.netProfit, margin: pct(r.netProfit, r.revenue), stockLeft: stockEnd ? Math.max(0, stockEnd.get(productId)?.withAgents ?? 0) : null,
        onTheWay: stockEnd ? (stockEnd.get(productId)?.onTheWay ?? (cp.to >= today ? 0 : null)) : null
      };
    }).sort((a, b) => b.revenue - a.revenue || b.placed - a.placed);
  }, [ctx, cp.from, cp.to, cp.kind, basis, filter, productName, stockEnd, peopleFilter]);

  // ── Agents (shared with Agent Money & Stock) ──
  const agentRows = useMemo<AgentRow[]>(() => agentTable({ orders: ctx.orders, agents: ctx.agents, stock, period: cp, filter, today, unitCost: ctx.unitCost }),
    [ctx.orders, ctx.agents, ctx.unitCost, stock, cp.from, cp.to, filter, today]);
  const cashIn = sum(agentRows, (a) => a.remitted);

  // ── Stock and money put into it ──
  const snap = useMemo(() => (stock ? agentSnapshot(stock, cp, filter.productId, filter.agentId || undefined) : null), [stock, cp.from, cp.to, filter.productId, filter.agentId]);
  // The same figures per product; gift-only products folded into one line.
  const snapRows = useMemo(() => {
    if (!stock || filter.productId) return null;
    const gift = new Set(ctx.products.filter((p) => p.giftOnly).map((p) => p.id));
    return agentSnapshotByProduct(stock, cp, (id) => gift.has(id), filter.agentId || undefined);
  }, [stock, cp.from, cp.to, filter.productId, filter.agentId, ctx.products]);
  const overall = useMemo(() => (stock ? recovery(stock, ctx.orders, ctx.unitCost, filter.productId ?? null) : null), [stock, ctx.orders, ctx.unitCost, filter.productId]);
  const perProduct = useMemo(() => (stock ? ctx.products.filter((p) => p.onForm).map((p) => ({ p, r: recovery(stock, ctx.orders, ctx.unitCost, p.id) }))
    .filter((x) => x.r.investment > 0).sort((a, b) => b.r.investment - a.r.investment) : []), [stock, ctx.orders, ctx.unitCost, ctx.products]);
  const recoveryId = filter.productId ?? (recoveryPick || perProduct[0]?.p.id || "");
  const timeline = useMemo(() => (stock && recoveryId ? recovery(stock, ctx.orders, ctx.unitCost, recoveryId) : null), [stock, ctx.orders, ctx.unitCost, recoveryId]);
  const lowStock = useMemo(() => {
    if (!stock) return [];
    const now = stockAtEnd(stock, stock.today);
    return ctx.products.filter((p) => p.onForm).map((p) => ({ name: p.name, left: Math.max(0, now.get(p.id) ?? 0) })).filter((x) => x.left <= 20).sort((a, b) => a.left - b.left);
  }, [stock, ctx.products]);
  const deliveredPieces = sum(deliveredFor(ctx.orders, cp, "calendar", { productId: filter.productId, agentId: filter.agentId }), (o) => sum(o.lines.filter((l) => !filter.productId || l.productId === filter.productId), (l) => l.qty));

  const ins = useMemo(() => buildInsights(productRows, agentRows, money), [productRows, agentRows, money]);
  const alertRows = buildAlerts({ agents: agentRows, lowStock, netProfit: head.now.netProfit, sharedCostsLeftOut: head.now.sharedCostsLeftOut, money });

  const { now, before } = head;
  const shortLabel = cp.kind === "day" ? dayLabel(cp.from) : periodLabel(period, today);
  const roas = head.ad > 0 ? now.revenue / head.ad : null;
  const cohortDelivered = head.coh.delivered;

  // ── Explanations (every figure opens its sum) ──
  const basisNote = basis === "calendar" ? "Counted by delivery date: an order counts on the day it was delivered." : "Counted by order date: orders placed in this period, with whatever they have become since.";
  const sharedNote = now.sharedCostsLeftOut ? " An agent or state filter is on: ad spend and shared costs cannot be split by agent or state, so they are left out here." : "";
  const open = (key: string) => {
    const L = (a: string, v: number) => [a, money(v)] as [string, string];
    const map: Record<string, Explain> = {
      revenue: { title: "Revenue (Delivered)", lines: [L("Delivered revenue", now.revenue), L(`Same figure, ${head.cmpLabel}`, before.revenue)], note: `${basisNote} Cancelled and undelivered orders are not counted. Discounts are already off each order's amount.` },
      gross: { title: "Gross Profit", lines: [L("Delivered revenue", now.revenue), L("− Product cost (COGS)", now.cogs), L("− Delivery fees", now.recognizedLogistics), L("= Gross profit", now.grossProfit)], note: "Same meaning as the Dashboard and Profit & Loss: delivery fees come off gross profit." },
      net: { title: "Net Profit", lines: [L("Gross profit", now.grossProfit), L("− Expenses (ads, waybill, salaries, other)", now.recordedOperatingExpense), L("− Sales and manager bonuses", now.totalBonusExpense), L("= Net profit", now.netProfit)], note: `The same sum the Dashboard and Profit & Loss use.${cp.kind === "day" ? " A single day carries no manager bonus (he is paid by the week)." : now.managerBonusExpense ? ` Includes the manager bonus for the Sunday weeks these dates own (${money(now.managerBonusExpense)}).` : ""}${sharedNote}` },
      ad: { title: "Ad Spend", lines: [L("Ad spend in these dates", head.ad), ["Share of revenue", p1(pct(head.ad, now.revenue))]], note: `Ad Spend expenses dated in this period (Meta and TikTok fill in by themselves).${sharedNote}` },
      cost: { title: "Total Cost (COGS + Ops)", lines: [L("Product cost (COGS)", now.cogs), L("Ad spend", head.ad), ...head.parts.map((x) => L(x.label, x.value)), L("= Total cost", head.totalCost)], note: "Everything taken off revenue to reach net profit." },
      delivered: { title: "Delivered Orders", lines: [["Delivered in these dates", n0(head.delivered)], ["Orders placed in these dates", n0(head.coh.placed)], ["…delivered so far", n0(head.coh.delivered)], ["…failed or cancelled", n0(head.coh.failed)], ["…still pending", n0(head.coh.pending)], ["Delivery rate", p1(head.coh.rate)]], note: "Delivery rate is for the orders PLACED in these dates (delivered ÷ placed). Pending orders are kept apart from failed ones." },
      units: { title: "Goods Sold (Units)", lines: [["Pieces in delivered orders", n0(head.units)], ["Delivered orders", n0(head.delivered)]], note: "Every piece in a delivered order: main product, bundle pieces, add-ons and gifts. One order of five pieces = 1 order, 5 units." }
    };
    setExplain(map[key]);
  };

  const pickDay = (day: string) => setPeriod({ kind: "day", from: day, to: day });

  // ── Day-by-day table ──
  const dayRows = useMemo(() => {
    if (!daysOpen) return [];
    const days = daysOf(cp.from, cp.to).slice(-62);
    return days.map((day) => {
      const p: Period = { kind: "day", from: day, to: day };
      const r = ctx.profit({ period: p, basis: "calendar", filter });
      const d = deliveredFor(ctx.orders, p, "calendar", filter);
      const ad = peopleFilter ? 0 : adSpendIn(ctx.expenses, p, filter);
      const cash = stock && !filter.productId && !filter.state ? sum(stock.remitted.filter((m) => m.date === day && (!filter.agentId || m.agentId === filter.agentId)), (m) => m.amount) : null;
      return { day, placed: cohort(ctx.orders, p, filter).placed, delivered: d.length, units: sum(d, (o) => o.units), revenue: r.revenue, cogs: r.cogs, ad, delivery: r.recognizedLogistics, other: Math.max(0, r.revenue - r.netProfit - r.cogs - ad - r.recognizedLogistics), net: r.netProfit, cash };
    }).reverse();
  }, [daysOpen, ctx, cp.from, cp.to, filter, stock, peopleFilter]);

  const summaryBars: Array<{ label: string; value: number; color: string; hint?: string }> = [
    { label: "Revenue (Delivered)", value: now.revenue, color: "#10B981" },
    { label: "Goods Cost (COGS)", value: now.cogs, color: "#8B5CF6" },
    { label: "Ad Spend", value: head.ad, color: "#C4B5FD" },
    ...head.parts.map((x) => ({ label: x.label, value: x.value, color: "#DDD6FE", hint: x.hint }))
  ];
  const barMax = Math.max(1, ...summaryBars.map((b) => b.value));
  const totals = {
    placed: sum(productRows, (r) => r.placed), delivered: sum(productRows, (r) => r.delivered), units: sum(productRows, (r) => r.units),
    revenue: sum(productRows, (r) => r.revenue), cogs: sum(productRows, (r) => r.cogs), ad: sum(productRows, (r) => r.adSpend), net: sum(productRows, (r) => r.net),
    stock: productRows.some((r) => r.stockLeft !== null) ? sum(productRows, (r) => r.stockLeft ?? 0) : null,
    onTheWay: productRows.some((r) => r.onTheWay != null) ? sum(productRows, (r) => r.onTheWay ?? 0) : null
  };
  const productsShown = productsOpen ? productRows : productRows.slice(0, 6);
  const agentsShown = agentsOpen ? agentRows : agentRows.slice(0, 5);
  const INS: Record<string, { icon: Icon; box: string; ic: string }> = {
    scale: { icon: CheckCircle2, box: "bg-emerald-50 border-emerald-100 dark:bg-emerald-500/10 dark:border-emerald-500/20", ic: "text-emerald-600" },
    keep: { icon: RefreshCw, box: "bg-amber-50 border-amber-100 dark:bg-amber-500/10 dark:border-amber-500/20", ic: "text-amber-600" },
    investigate: { icon: Search, box: "bg-rose-50 border-rose-100 dark:bg-rose-500/10 dark:border-rose-500/20", ic: "text-rose-600" },
    follow: { icon: Target, box: "bg-blue-50 border-blue-100 dark:bg-blue-500/10 dark:border-blue-500/20", ic: "text-blue-600" }
  };
  const RECOVERY_STATUS = {
    done: { text: "Recovered", cls: "border-emerald-300 bg-emerald-50 text-emerald-700" },
    on_track: { text: "On Track", cls: "border-emerald-300 bg-emerald-50 text-emerald-700" },
    slow: { text: "Slow", cls: "border-amber-300 bg-amber-50 text-amber-700" },
    at_risk: { text: "At Risk", cls: "border-rose-300 bg-rose-50 text-rose-700" },
    no_sales: { text: "No Sales", cls: "border-rose-300 bg-rose-50 text-rose-700" }
  } as const;

  exporter.current = () => {
    const r = (v: number) => Math.round(v);
    downloadCsv(`daily-financial-intelligence-${cp.from}${cp.to !== cp.from ? `-to-${cp.to}` : ""}.csv`, [
      ["Daily Financial Intelligence", `${cp.from} to ${cp.to}`, basis === "calendar" ? "by delivery date" : "by order date",
        [filter.productId && productName.get(filter.productId), filter.agentId && agentName.get(filter.agentId), filter.state].filter(Boolean).join(" · ") || "all products, agents and states"],
      [], ["Figure", "Amount"],
      ["Revenue (delivered)", r(now.revenue)], ["Product cost (COGS)", r(now.cogs)], ["Delivery fees", r(now.recognizedLogistics)], ["Gross profit", r(now.grossProfit)],
      ["Ad spend", r(head.ad)], ["Other operating expenses", r(head.other)], [now.sharedCostsLeftOut ? "Net (before shared costs)" : "Net profit", r(now.netProfit)],
      ["Total cost", r(head.totalCost)], ["Orders placed", head.coh.placed], ["Delivered orders", head.delivered], ["Delivery rate % (orders placed)", head.coh.rate?.toFixed(1)], ["Goods sold (units)", head.units],
      ["Cash remitted by agents", stock ? r(cashIn) : ""],
      [], ["Product", "Orders", "Delivered", "DR %", "Units", "Revenue", "COGS", "Ad spend", "Net profit", "Margin %", "Stock with agents", "On the way to agents"],
      ...productRows.map((x) => [x.name, x.placed, x.delivered, x.rate?.toFixed(1), x.units, r(x.revenue), r(x.cogs), r(x.adSpend), r(x.net), x.margin?.toFixed(1), x.stockLeft ?? "", x.onTheWay ?? ""]),
      [], ["Agent", "Orders", "Delivered", "DR %", "Revenue", "Cash remitted", "Holding now"],
      ...agentRows.map((a) => [a.name, a.placed, a.delivered, a.rate?.toFixed(1), r(a.revenue), r(a.remitted), r(a.holding)]),
      ...(snap?.known ? [[], ["Stock with agents (pieces)", ""], ["Opening", snap.opening], ["Received by agents", snap.received], ["Taken off for deliveries", snap.delivered], ["Sent back or moved on", snap.sentOut], ["Corrections & put-backs", snap.adjust], ["Stock with agents", snap.closing], ...(snap.onTheWay !== null ? [["On the way to agents", snap.onTheWay]] : [])] : []),
      ...(snap?.known && snapRows ? [[], ["Product (stock with agents, pieces)", "Opening", "Received", "Taken off for deliveries", "Sent back or moved on", "Corrections", "Stock with agents", "On the way"],
        ...snapRows.products.map((x) => [productName.get(x.productId) ?? "Product no longer listed", x.opening, x.received, x.delivered, x.sentOut, x.adjust, x.closing, x.onTheWay ?? ""]),
        ...(snapRows.gifts ? [["Free gifts (total)", snapRows.gifts.total.opening, snapRows.gifts.total.received, snapRows.gifts.total.delivered, snapRows.gifts.total.sentOut, snapRows.gifts.total.adjust, snapRows.gifts.total.closing, snapRows.gifts.total.onTheWay ?? ""],
          ...snapRows.gifts.items.map((x) => [`  Free gift: ${productName.get(x.productId) ?? "Product no longer listed"}`, x.opening, x.received, x.delivered, x.sentOut, x.adjust, x.closing, x.onTheWay ?? ""])] : [])] : [])
    ]);
  };


  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: true, states: true, basis: true }} />

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 min-[1500px]:grid-cols-7">
        <Stat icon={Wallet} tone="#10B981" label="Revenue (Delivered)" value={money(now.revenue)} sub={<Change now={now.revenue} before={before.revenue} label={head.cmpLabel} />} onClick={() => open("revenue")} />
        <Stat icon={Layers} tone="#6366F1" label="Gross Profit" value={money(now.grossProfit)} sub={`${p1(pct(now.grossProfit, now.revenue))} margin`} onClick={() => open("gross")} />
        <Stat icon={Target} tone="#16A34A" label={now.sharedCostsLeftOut ? "Net (before shared costs)" : "Net Profit"} value={money(now.netProfit)} sub={<span className={now.netProfit < 0 ? "text-rose-600" : ""}>{p1(pct(now.netProfit, now.revenue))} margin</span>} onClick={() => open("net")} />
        <Stat icon={Megaphone} tone={PURPLE} label="Ad Spend" value={now.sharedCostsLeftOut ? "—" : money(head.ad)} sub={now.sharedCostsLeftOut ? "not split by agent/state" : `${p1(pct(head.ad, now.revenue))} of revenue`} onClick={() => open("ad")} />
        <Stat icon={Package} tone="#EF4444" label="Total Cost (COGS + Ops)" value={money(head.totalCost)} sub={`${p1(pct(head.totalCost, now.revenue))} of revenue`} onClick={() => open("cost")} />
        <Stat icon={Truck} tone="#0EA5E9" label="Delivered Orders" value={n0(head.delivered)} sub={<span className={`inline-block rounded-md px-1.5 py-0.5 font-bold ${rateTone(head.coh.rate)}`}>DR: {p1(head.coh.rate)}</span>} onClick={() => open("delivered")} />
        <Stat icon={Boxes} tone="#8B5CF6" label="Goods Sold (Units)" value={n0(head.units)} sub="pieces delivered" onClick={() => open("units")} />
      </div>

      {/* Row 2 */}
      <div className="grid gap-3 lg:grid-cols-2 min-[1900px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.95fr)_minmax(0,1fr)]">
        <Panel title={<>Daily Financial Summary <span className="font-semibold text-gray-500">– {shortLabel}</span></>} sub="Complete money flow and performance for the selected dates.">
          <div className="space-y-2.5">
            {summaryBars.map((b) => (
              <div key={b.label} title={b.hint} className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
                <span className="break-words leading-tight text-gray-700 dark:text-slate-300">{b.label}</span>
                <span className="block h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="block h-full rounded-full" style={{ width: `${(b.value / barMax) * 100}%`, background: b.color }} /></span>
                <b className="text-right text-gray-900 dark:text-slate-50">{money(b.value)}</b>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => open("net")} className={`!min-h-0 mt-3 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left ${now.netProfit >= 0 ? "bg-emerald-50 dark:bg-emerald-500/10" : "bg-rose-50 dark:bg-rose-500/10"}`}>
            <span className="inline-flex items-center gap-2 text-[14px] font-extrabold text-gray-900 dark:text-slate-50"><Crown className="h-5 w-5 text-amber-500" />{now.sharedCostsLeftOut ? "Net (before shared costs)" : "Net Profit"}</span>
            <span className="text-right"><b className={`block text-[17px] font-black ${now.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"}`}>{money(now.netProfit)}</b><span className="text-[11.5px] text-gray-500">{p1(pct(now.netProfit, now.revenue))} margin</span></span>
          </button>
        </Panel>

        <Panel title={<>Daily Trend <span className="font-semibold text-gray-500">({shortDay(trend[0].day)} – {shortDay(trend[6].day)})</span></>} sub="Tap a day to open it." action={<button type="button" className={linkBtn} onClick={() => setDaysOpen(true)}>Day by day<ArrowRight className="h-3.5 w-3.5" /></button>}>
          <div className="h-[210px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trend} margin={{ top: 6, right: 4, left: -8, bottom: 0 }} onClick={(e: any) => { const d = trend[e?.activeTooltipIndex ?? -1]; if (d && d.day <= today) pickDay(d.day); }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E7EB" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis yAxisId="m" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={compact} width={48} />
                <YAxis yAxisId="o" orientation="right" hide />
                <Tooltip formatter={(v: number, k: string) => (k === "Delivered orders" ? n0(v) : money(v))} labelFormatter={(_l, p: any) => (p?.[0]?.payload ? dayLabel(p[0].payload.day) : "")} />
                <ChartBar yAxisId="o" dataKey="delivered" name="Delivered orders" fill="#A7F3D0" radius={[4, 4, 0, 0]} />
                <Line yAxisId="m" dataKey="revenue" name="Revenue" stroke={PURPLE} strokeWidth={2.2} dot={{ r: 3 }} connectNulls={false} />
                <Line yAxisId="m" dataKey="net" name="Net profit" stroke="#10B981" strokeWidth={2} dot={{ r: 2.5 }} connectNulls={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-1 flex flex-wrap gap-3 text-[11.5px] text-gray-600">
            {[["Revenue", PURPLE], ["Net profit", "#10B981"], ["Delivered orders", "#A7F3D0"]].map(([l, c]) => <span key={l} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />{l}</span>)}
          </div>
        </Panel>

        <Panel title={<>Money Recovery <span className="font-semibold text-gray-500">(Overall)</span></>} sub={stock ? `Money put into stock since ${dayLabel(stock.start)}${filter.productId ? ` · ${productName.get(filter.productId)}` : ""}` : undefined}>
          {overall ? (
            <div className="flex flex-col items-center gap-3 sm:flex-row lg:flex-col min-[1500px]:flex-row">
              <Donut size={150} center={p1(overall.recoveredPct)} sub="Recovered" data={[{ name: "Recovered", value: overall.recovered, color: "#10B981" }, { name: "Not yet recovered", value: overall.unrecovered, color: "#E5E7EB" }]} />
              <div className="w-full min-w-0 space-y-2 text-[12.5px]">
                {([["Total stock investment", overall.investment, "text-gray-900 dark:text-slate-50"], ["Recovered (from delivered)", overall.recovered, "text-emerald-700"], ["Unrecovered balance", overall.unrecovered, "text-rose-600"]] as const).map(([l, v, c]) => (
                  <div key={l} className="flex justify-between gap-2"><span className="text-gray-600 dark:text-slate-400">{l}</span><b className={c}>{money(v)}</b></div>
                ))}
                <p className="m-0 text-[11px] leading-snug text-gray-500">Investment = stock at cost on {shortDay(stock!.start)} + goods received since + buys on the way. Recovered = product cost of pieces delivered. Not cash: cash is below.</p>
              </div>
            </div>
          ) : <StockState loading={stockLoading} error={stockError} retry={reloadStock} />}
        </Panel>

        <section className={`${card} min-w-0 overflow-hidden`}>
          <div className="flex items-center gap-3 px-4 py-3 text-white" style={{ background: PURPLE }}>
            <Sparkles className="h-6 w-6 shrink-0" />
            <div><h3 className="m-0 text-[15.5px] font-extrabold">Financial Intelligence</h3><p className="m-0 text-[12px] opacity-90">Plain-English reading of these dates.</p></div>
          </div>
          <div className="space-y-2 p-3">
            {ins.length === 0 && <Empty>Not enough delivered orders in these dates to say more.</Empty>}
            {ins.map((x) => {
              const s = INS[x.kind]; const I = s.icon;
              return (
                <div key={x.kind} className={`flex gap-2.5 rounded-xl border p-2.5 ${s.box}`}>
                  <I className={`mt-0.5 h-5 w-5 shrink-0 ${s.ic}`} />
                  <div className="min-w-0"><b className="block text-[13px] text-gray-900 dark:text-slate-50">{x.title}</b><span className="text-[12px] leading-snug text-gray-700 dark:text-slate-300">{x.text}</span></div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Row 3 */}
      <div className="grid gap-3 lg:grid-cols-2 min-[1900px]:grid-cols-[minmax(0,2.45fr)_minmax(0,0.9fr)_minmax(0,0.9fr)]">
        <Panel className="lg:col-span-2 min-[1900px]:col-span-1" title={<>Product Performance <span className="font-semibold text-gray-500">– {shortLabel}</span></>} sub="Sales, delivery, cost, profitability and stock position by product."
          action={productRows.length > 6 ? <button type="button" className={linkBtn} onClick={() => setProductsOpen((v) => !v)}>{productsOpen ? "Show fewer" : `All ${productRows.length}`}<ArrowRight className="h-3.5 w-3.5" /></button> : undefined}>
          {productRows.length === 0 ? <Empty>No orders in these dates.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse">
                <thead><tr className="border-b border-gray-100 dark:border-slate-800">{["Product", "Orders", "Delivered", "DR", "Units", "Revenue", "COGS", "Ad Spend", "Net Profit", "Margin", "Stock with Agents"].map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {productsShown.map((r) => (
                    <tr key={r.productId} className="cursor-pointer border-b border-gray-50 hover:bg-violet-50/40 dark:border-slate-800" onClick={() => setFilter((f) => ({ ...f, productId: r.productId }))} title="Show only this product">
                      <td className={`${td} font-bold`}>{r.name}</td>
                      <td className={`${td} text-right`}>{n0(r.placed)}</td>
                      <td className={`${td} text-right`}>{n0(r.delivered)}</td>
                      <td className={`${td} text-right`}><RatePill rate={r.rate} /></td>
                      <td className={`${td} text-right`}>{n0(r.units)}</td>
                      <td className={`${td} text-right`}>{money(r.revenue)}</td>
                      <td className={`${td} text-right`}>{money(r.cogs)}</td>
                      <td className={`${td} text-right`}>{money(r.adSpend)}</td>
                      <td className={`${td} text-right font-bold ${r.net >= 0 ? "!text-emerald-700" : "!text-rose-600"}`}>{money(r.net)}</td>
                      <td className={`${td} text-right`}>{p1(r.margin)}</td>
                      <td className={`${td} whitespace-nowrap text-right`}>{r.stockLeft === null ? "…" : <StockCell left={r.stockLeft} onTheWay={r.onTheWay ?? null} />}</td>
                    </tr>
                  ))}
                  <tr className="bg-violet-50 font-black dark:bg-violet-500/10">
                    <td className={`${td} font-black`}>Total</td>
                    <td className={`${td} text-right font-black`}>{n0(totals.placed)}</td>
                    <td className={`${td} text-right font-black`}>{n0(totals.delivered)}</td>
                    <td className={`${td} text-right font-black`}>{p1(head.coh.rate)}</td>
                    <td className={`${td} text-right font-black`}>{n0(totals.units)}</td>
                    <td className={`${td} text-right font-black`}>{money(totals.revenue)}</td>
                    <td className={`${td} text-right font-black`}>{money(totals.cogs)}</td>
                    <td className={`${td} text-right font-black`}>{money(totals.ad)}</td>
                    <td className={`${td} text-right font-black !text-emerald-700`}>{money(totals.net)}</td>
                    <td className={`${td} text-right font-black`}>{p1(pct(totals.net, totals.revenue))}</td>
                    <td className={`${td} whitespace-nowrap text-right font-black`}>{totals.stock === null ? "…" : <StockCell left={totals.stock} onTheWay={totals.onTheWay} />}</td>
                  </tr>
                </tbody>
              </table>
              <p className="m-0 mt-2 text-[11px] text-gray-500">A product's net profit is after its own product cost, delivery fees, bonuses and product-linked expenses. Shared costs (salaries, general expenses, manager bonus) come off only in the company Net Profit above. Stock with Agents is the pieces at agents' hubs at the end of these dates (warehouse stock not included), plus what is on the way to them when the dates end today. Tap a product to look at it alone.</p>
            </div>
          )}
        </Panel>

        <Panel title="Inventory Snapshot" sub={`${filter.productId ? productName.get(filter.productId) : "All products"} · stock with agents (warehouse not included)`}>
          {snap ? !snap.known ? <Empty>The stock log is exact from {dayLabel(stock!.start)}. Pick dates from then on.</Empty> : (
            <div className="space-y-1.5">
              {([
                [Boxes, "Opening stock with agents", snap.opening, ""], [PackagePlus, "Received by agents", snap.received, "from the warehouse and other agents"],
                [PackageCheck, "Taken off for deliveries", snap.delivered, "when the stock check closes them"], [Truck, "Sent back or moved on", snap.sentOut, "to the warehouse or another agent"],
                [Undo2, "Corrections & put-backs", snap.adjust, "+ / −"], [Layers, "Stock with agents", snap.closing, ""]
              ] as Array<[Icon, string, number, string]>).map(([I, l, v, hint], i) => (
                <div key={l} className={`flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 ${i === 5 ? "bg-violet-50 dark:bg-violet-500/10" : ""}`}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-500/15"><I className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1"><span className="block text-[13px] text-gray-800 dark:text-slate-200">{l}</span>{hint && <span className="block text-[10.5px] text-gray-500">{hint}</span>}</span>
                  <b className="whitespace-nowrap text-[14px] text-gray-900 dark:text-slate-50">{i === 4 && v > 0 ? "+" : ""}{i === 3 && v > 0 ? "−" : ""}{v < 0 ? `−${n0(-v)}` : n0(v)} pcs{i === 5 && snap.onTheWay ? <span className="font-bold text-sky-600"> + {n0(snap.onTheWay)} on the way</span> : null}</b>
                </div>
              ))}
              <p className="m-0 pt-1 text-[11px] text-gray-500">Delivered in these dates: <b>{n0(deliveredPieces)} pcs</b>. Pieces come off stock when the stock check closes a delivery, which can be a day or two later. Warehouse stock is not counted here.</p>
              {snapRows && (snapRows.products.length > 0 || snapRows.gifts) && (() => {
                const shown = stockRowsOpen ? snapRows.products : snapRows.products.slice(0, 6);
                const name = (id: string) => productName.get(id) ?? "Product no longer listed";
                const c = "!px-1.5 !py-1.5 text-right text-[12px] tabular-nums whitespace-nowrap";
                const cells = (x: { opening: number; received: number; delivered: number; sentOut: number; adjust: number; closing: number; onTheWay: number | null }, strong = false) => (
                  <>
                    <td className={c}>{n0(x.opening)}</td>
                    <td className={c}>{x.received ? `+${n0(x.received)}` : "0"}</td>
                    <td className={c}>{x.delivered ? `−${n0(x.delivered)}` : "0"}</td>
                    <td className={c}>{x.sentOut ? `−${n0(x.sentOut)}` : "0"}</td>
                    <td className={c}>{x.adjust > 0 ? "+" : x.adjust < 0 ? "−" : ""}{n0(Math.abs(x.adjust))}</td>
                    <td className={`${c} ${strong ? "font-black" : "font-bold"}`}>{n0(x.closing)}{x.onTheWay ? <span className="block text-[10.5px] font-semibold text-sky-600 dark:text-sky-300">+{n0(x.onTheWay)} on the way</span> : null}</td>
                  </>
                );
                return (
                  <div className="pt-3">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-gray-900 dark:text-slate-50">By product</span>
                      {snapRows.products.length > 6 && (
                        <button type="button" className={linkBtn} onClick={() => setStockRowsOpen((v) => !v)}>{stockRowsOpen ? "Show fewer" : `All ${snapRows.products.length}`}<ArrowRight className="h-3.5 w-3.5" /></button>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full !min-w-0 border-collapse">
                        <thead><tr className="border-b border-gray-100 dark:border-slate-800">{[["Product", ""], ["Opening", ""], ["Received", ""], ["Delivered", "Taken off for deliveries"], ["Sent back", "Sent back or moved on"], ["Fixes", "Corrections & put-backs"], ["Now", "Stock with agents now"]].map(([h, tip], i) => <th key={h} title={tip || undefined} className={`${th} !px-1.5 !text-[10.5px] ${i ? "!text-right" : ""}`}>{h}</th>)}</tr></thead>
                        <tbody>
                          {shown.map((x) => (
                            <tr key={x.productId} className="cursor-pointer border-b border-gray-50 hover:bg-violet-50/40 dark:border-slate-800" onClick={() => setFilter((f) => ({ ...f, productId: x.productId }))} title={`${name(x.productId)}: show only this product`}>
                              <td className="max-w-[8.5rem] !px-1.5 !py-1.5 truncate text-[12px] font-bold text-gray-900 dark:text-slate-100">{name(x.productId)}</td>
                              {cells(x)}
                            </tr>
                          ))}
                          {snapRows.gifts && (
                            <>
                              <tr className="cursor-pointer border-b border-gray-50 bg-gray-50/70 dark:border-slate-800 dark:bg-slate-800/40" onClick={() => setGiftsOpen((v) => !v)} title={giftsOpen ? "Hide the gift items" : "Show the gift items"}>
                                <td className="max-w-[8.5rem] !px-1.5 !py-1.5 truncate text-[12px] font-bold text-gray-600 dark:text-slate-300">
                                  <ChevronRight className={`mr-0.5 inline h-3.5 w-3.5 transition-transform ${giftsOpen ? "rotate-90" : ""}`} />Free gifts <span className="font-semibold text-gray-500">({snapRows.gifts.items.length})</span>
                                </td>
                                {cells(snapRows.gifts.total)}
                              </tr>
                              {giftsOpen && snapRows.gifts.items.map((x) => (
                                <tr key={x.productId} className="border-b border-gray-50 text-gray-500 dark:border-slate-800" title={name(x.productId)}>
                                  <td className="max-w-[8.5rem] !py-1.5 !pl-6 !pr-1.5 truncate text-[11.5px] text-gray-500">{name(x.productId)}</td>
                                  {cells(x)}
                                </tr>
                              ))}
                            </>
                          )}
                          <tr className="bg-violet-50 dark:bg-violet-500/10">
                            <td className="!px-1.5 !py-1.5 text-[12px] font-black">Total</td>
                            {cells(snap, true)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <p className="m-0 mt-1.5 text-[11px] text-gray-500">Free gifts are products only ever given away with orders, never sold on their own. They are counted in every total above, in one line here. Tap a product to look at it alone.</p>
                  </div>
                );
              })()}
            </div>
          ) : <StockState loading={stockLoading} error={stockError} retry={reloadStock} />}
        </Panel>

        <Panel title={<span className="inline-flex items-center gap-2"><Bell className="h-4 w-4 text-rose-500" />Today's Alerts ({alertRows.length})</span>}>
          {alertRows.length === 0 ? <Empty>Nothing needs attention.</Empty> : (
            <ul className="m-0 list-none space-y-2 p-0">
              {alertRows.map((a, i) => (
                <li key={i} className="flex gap-2 text-[12.5px]">
                  {a.tone === "blue" ? <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" /> : <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${a.tone === "red" ? "text-rose-500" : "text-amber-500"}`} />}
                  <span><b className="text-gray-900 dark:text-slate-50">{a.who}:</b> <span className={a.tone === "red" ? "text-rose-600" : a.tone === "amber" ? "text-amber-700" : "text-gray-700 dark:text-slate-300"}>{a.text}</span></span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Row 4 */}
      <div className="grid gap-3 lg:grid-cols-2 min-[1900px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)_minmax(0,0.95fr)]">
        <Panel className="lg:col-span-2 min-[1900px]:col-span-1" title={<>Agent Performance <span className="font-semibold text-gray-500">– {shortLabel}</span></>}
          action={agentRows.length > 5 ? <button type="button" className={linkBtn} onClick={() => setAgentsOpen((v) => !v)}>{agentsOpen ? "Show fewer" : `View All (${agentRows.length})`}<ArrowRight className="h-3.5 w-3.5" /></button> : undefined}>
          {agentRows.length === 0 ? <Empty>No agent activity in these dates.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead><tr className="border-b border-gray-100 dark:border-slate-800">{["Agent", "Orders", "Delivered", "DR", "Revenue", "Cash Remitted", "Balance (Holding)"].map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {agentsShown.map((a) => (
                    <tr key={a.agentId} className="cursor-pointer border-b border-gray-50 hover:bg-violet-50/40 dark:border-slate-800" onClick={() => setFilter((f) => ({ ...f, agentId: a.agentId }))} title="Show only this agent">
                      <td className={`${td} font-bold`}>{a.name}</td>
                      <td className={`${td} text-right`}>{n0(a.placed)}</td>
                      <td className={`${td} text-right`}>{n0(a.delivered)}</td>
                      <td className={`${td} text-right`}><RatePill rate={a.rate} /></td>
                      <td className={`${td} text-right`}>{money(a.revenue)}</td>
                      <td className={`${td} text-right`}>{stock ? money(a.remitted) : "…"}</td>
                      <td className={`${td} text-right font-bold ${a.holding > 0 ? "!text-rose-600" : ""}`}>{money(a.holding)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="m-0 mt-2 text-[11px] text-gray-500">Orders and DR = orders placed in these dates. Delivered and revenue = delivered in these dates. Cash remitted = handed over in these dates ({money(cashIn)} in all). Balance = what the agent holds right now from delivered orders, after their own delivery fee.</p>
            </div>
          )}
        </Panel>

        <Panel title={<>Ad Spend &amp; Returns <span className="font-semibold text-gray-500">– {shortLabel}</span></>}>
          {now.sharedCostsLeftOut ? <Empty>Ad spend cannot be split by agent or state. Clear those filters to see it.</Empty> : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {([
                [Megaphone, "Ad Spend", money(head.ad), "Ad Spend expenses dated in these dates."],
                [Wallet, "Delivered Revenue", money(now.revenue), "Revenue of orders delivered in these dates."],
                [ArrowUpRight, "ROAS", roas === null ? "—" : `${roas.toFixed(2)}x`, "Delivered revenue ÷ ad spend."],
                [Truck, "CPP (Delivered)", head.delivered ? money(head.ad / head.delivered) : "—", "Ad spend ÷ orders delivered in these dates."],
                [Package, "Cost per Order", head.coh.placed ? money(head.ad / head.coh.placed) : "—", "Ad spend ÷ orders placed in these dates."],
                [PackageCheck, "Cost per Delivered", cohortDelivered ? money(head.ad / cohortDelivered) : "—", "Ad spend ÷ orders placed in these dates that were delivered (by order date)."]
              ] as Array<[Icon, string, string, string]>).map(([I, l, v, tip]) => (
                <div key={l} title={tip} className="group select-text rounded-xl border border-gray-100 p-2.5 dark:border-slate-800">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-gray-600 dark:text-slate-400"><I className="h-3.5 w-3.5 shrink-0 text-violet-500" /><span className="min-w-0 flex-1">{l}</span><CopyButton value={v} label={l} className="!h-6 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100" /></span>
                  <FitText max={16} className={`mt-0.5 font-black ${l === "ROAS" ? "text-emerald-600" : "text-gray-900 dark:text-slate-50"}`}>{v}</FitText>
                </div>
              ))}
              <p className="col-span-full m-0 text-[11px] text-gray-500">Hover a box to see how it is worked out.</p>
            </div>
          )}
        </Panel>

        <Panel title={<>Cost Recovery Timeline {timeline && <span className="font-semibold text-gray-500">– {productName.get(recoveryId)}</span>}</>}
          action={!filter.productId && perProduct.length > 1 ? (
            <select aria-label="Product" className={`${select} !h-8 !text-[12px]`} value={recoveryId} onChange={(e) => setRecoveryPick(e.target.value)}>
              {perProduct.map(({ p }) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : undefined}>
          {timeline ? (
            <div className="space-y-2 text-[13px]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div>Investment: <b>{money(timeline.investment)}</b></div>
                  <div>Recovered: <b>{money(timeline.recovered)}</b> ({p1(timeline.recoveredPct)})</div>
                </div>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-bold ${RECOVERY_STATUS[timeline.status].cls}`}><CheckCircle2 className="h-4 w-4" />{RECOVERY_STATUS[timeline.status].text}</span>
              </div>
              <span className="block h-3 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, timeline.recoveredPct ?? 0)}%` }} /></span>
              <div>Remaining to recover: <b className="text-rose-600">{money(timeline.unrecovered)}</b></div>
              <p className="m-0 text-[11px] text-gray-500">
                {timeline.weeksToRecover === null ? "Nothing delivered in the last 4 weeks, so no pace to go by." : timeline.unrecovered <= 0 ? "Every naira put into this product's stock has come back as delivered goods." : `At the last 4 weeks' pace (${money(timeline.last28)} recovered), about ${Math.ceil(timeline.weeksToRecover)} week${Math.ceil(timeline.weeksToRecover) === 1 ? "" : "s"} to go. On Track ≤ 8 weeks, Slow ≤ 16, At Risk beyond.`}
                {" "}Since {shortDay(stock!.start)}: opening {money(timeline.openingValue)} + received {money(timeline.receivedValue)}{timeline.onTheWayValue ? ` + on the way ${money(timeline.onTheWayValue)}` : ""}.
              </p>
            </div>
          ) : stock ? <Empty>No money in stock for this product since {shortDay(stock.start)}.</Empty> : <StockState loading={stockLoading} error={stockError} retry={reloadStock} />}
        </Panel>
      </div>

      {explain && (
        <Modal title={explain.title} sub={`${dayLabel(cp.from)}${cp.to !== cp.from ? ` – ${dayLabel(cp.to)}` : ""}${period.to > today ? " (so far)" : ""}`} onClose={() => setExplain(null)}>
          <div className="space-y-1.5">
            {explain.lines.map(([l, v]) => <div key={l} className="flex justify-between gap-3 border-b border-gray-50 py-1 text-[13.5px] dark:border-slate-800"><span className="text-gray-700 dark:text-slate-300">{l}</span><b className="text-gray-900 dark:text-slate-50">{v}</b></div>)}
          </div>
          <p className="m-0 mt-3 text-[12.5px] leading-relaxed text-gray-600 dark:text-slate-400">{explain.note}</p>
        </Modal>
      )}

      {daysOpen && (
        <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-4" onClick={() => setDaysOpen(false)}>
          <div className={`${card} mt-10 w-full max-w-6xl`} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Day by day">
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3 dark:border-slate-800">
              <div><h3 className="m-0 text-[17px] font-black text-gray-900 dark:text-slate-50">Day by day</h3><p className="m-0 text-[12px] text-gray-500">By delivery date · tap a day to open it{daysBetween(cp.from, cp.to) > 62 ? " · last 62 days of the range" : ""}</p></div>
              <button type="button" aria-label="Close" onClick={() => setDaysOpen(false)} className="!min-h-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"><X className="h-5 w-5" /></button>
            </div>
            <div className="overflow-x-auto p-3">
              <table className="w-full min-w-[1000px] border-collapse">
                <thead><tr className="border-b border-gray-100">{["Date", "Orders Placed", "Delivered", "Units", "Revenue", "COGS", "Ad Spend", "Delivery Costs", "Other Expenses", "Net Profit", "Cash Received"].map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {dayRows.map((r) => (
                    <tr key={r.day} className="cursor-pointer border-b border-gray-50 hover:bg-violet-50/40" onClick={() => { pickDay(r.day); setDaysOpen(false); }}>
                      <td className={`${td} font-bold`}>{dayLabel(r.day)}</td>
                      <td className={`${td} text-right`}>{n0(r.placed)}</td><td className={`${td} text-right`}>{n0(r.delivered)}</td><td className={`${td} text-right`}>{n0(r.units)}</td>
                      <td className={`${td} text-right`}>{money(r.revenue)}</td><td className={`${td} text-right`}>{money(r.cogs)}</td><td className={`${td} text-right`}>{money(r.ad)}</td>
                      <td className={`${td} text-right`}>{money(r.delivery)}</td><td className={`${td} text-right`}>{money(r.other)}</td>
                      <td className={`${td} text-right font-bold ${r.net >= 0 ? "!text-emerald-700" : "!text-rose-600"}`}>{money(r.net)}</td>
                      <td className={`${td} text-right`}>{r.cash === null ? "—" : money(r.cash)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="m-0 mt-2 text-[11px] text-gray-500">A day carries no manager bonus (he is paid by the week), so days can add up to slightly more than the week's net profit. Cash received = cash agents handed over that day.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
