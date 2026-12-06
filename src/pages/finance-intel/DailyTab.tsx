import { useMemo, useState, type ComponentType, type MutableRefObject, type ReactNode } from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, Bell, Boxes, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight,
  Crown, Info, Layers, Megaphone, Package, PackageCheck, PackagePlus, RefreshCw, Search, Sparkles, Target, Truck, Undo2, Wallet, X
} from "lucide-react";
import { Bar as ChartBar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { FinanceIntelStock } from "../../lib/api";
import { Donut, Empty, Modal, downloadCsv, select, td as tdBase, th as thBase } from "../expense-intel/ui";
import { PURPLE, type FiCtx } from "./context";
import {
  PRESETS, adSpendIn, addDays, alerts as buildAlerts, cohort, comparePeriod, counted, daysBetween, daysOf, deliveredFor, dayLabel,
  inRange, insights as buildInsights, isDelivered, matches, pct, periodLabel, presetOf, presetPeriod, recovery, shiftPeriod, shortDay,
  stockAtEnd, stockSnapshot, sum, sundayOf, weekday, type AgentRow, type Basis, type FiFilter, type Period, type ProductRow
} from "./model";

/** Tab 1 of Finance & Accounting (Bright's design + spec §4, 6 Dec 2026). */

type Icon = ComponentType<{ className?: string; style?: React.CSSProperties }>;
const td = `${tdBase} whitespace-nowrap !px-2`;
const th = `${thBase} whitespace-nowrap !px-2`;
const card = "rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900";
const linkBtn = "!min-h-0 inline-flex items-center gap-1 text-[12.5px] font-bold text-violet-700 hover:underline dark:text-violet-300";
const p1 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v.toFixed(1)}%`);
const n0 = (v: number) => Math.round(v).toLocaleString("en-NG");
const compact = (v: number) => (Math.abs(v) >= 1e6 ? `₦${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `₦${Math.round(v / 1e3)}K` : `₦${Math.round(v)}`);

function Panel({ title, sub, action, children, className = "" }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`${card} min-w-0 p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="m-0 text-[15.5px] font-extrabold text-gray-900 dark:text-slate-50">{title}</h3>
          {sub && <p className="m-0 mt-0.5 text-[12px] text-gray-500 dark:text-slate-400">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Stat({ icon: I, tone, label, value, sub, onClick }: { icon: Icon; tone: string; label: string; value: string; sub?: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title="How this is worked out" className={`${card} !min-h-0 flex min-w-0 items-start gap-2 p-3 text-left sm:gap-3 sm:p-3.5 hover:border-violet-300`}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl sm:h-11 sm:w-11" style={{ background: `${tone}1A`, color: tone }}><I className="h-5 w-5" /></span>
      <span className="min-w-0">
        <span className="block text-[12px] font-semibold text-gray-600 dark:text-slate-400">{label}</span>
        <b className="block truncate text-[16px] font-black leading-tight text-gray-900 sm:text-[20px] dark:text-slate-50">{value}</b>
        {sub && <span className="mt-0.5 block text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">{sub}</span>}
      </span>
    </button>
  );
}

function Change({ now, before, label, lowerIsBetter }: { now: number; before: number; label: string; lowerIsBetter?: boolean }) {
  if (!before) return <span>no figure for {label}</span>;
  const change = ((now - before) / Math.abs(before)) * 100;
  const good = Math.abs(change) < 0.05 ? null : (change > 0) !== Boolean(lowerIsBetter);
  return (
    <span className={`inline-flex items-center gap-0.5 ${good === null ? "text-gray-500" : good ? "text-emerald-600" : "text-rose-600"}`}>
      {change >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{change >= 0 ? "+" : ""}{change.toFixed(0)}% vs {label}
    </span>
  );
}

const rateTone = (r: number | null) => (r === null ? "bg-gray-100 text-gray-600" : r >= 70 ? "bg-emerald-50 text-emerald-700" : r >= 55 ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700");
function RatePill({ rate }: { rate: number | null }) {
  return <span className={`inline-block rounded-md px-1.5 py-0.5 text-[11.5px] font-bold ${rateTone(rate)}`}>{p1(rate)}</span>;
}

type Explain = { title: string; lines: Array<[string, string]>; note: string };

export default function DailyTab({ ctx, stock, stockError, stockLoading, reloadStock, exporter }: {
  ctx: FiCtx; stock: FinanceIntelStock | null; stockError: string; stockLoading: boolean; reloadStock: () => void;
  exporter: MutableRefObject<(() => void) | null>;
}) {
  const { today, money } = ctx;
  const [period, setPeriod] = useState<Period>(() => presetPeriod("today", today));
  const [basis, setBasis] = useState<Basis>("calendar");
  const [filter, setFilter] = useState<FiFilter>({});
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState({ from: addDays(today, -6), to: today });
  const [explain, setExplain] = useState<Explain | null>(null);
  const [daysOpen, setDaysOpen] = useState(false);
  const [productsOpen, setProductsOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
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
    return {
      now, before, cmpLabel: cmp.label, coh, delivered: delivered.length, units: sum(delivered, (o) => o.units), ad,
      totalCost, other: Math.max(0, totalCost - now.cogs - ad)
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
  const stockEnd = useMemo(() => (stock ? stockAtEnd(stock, cp.to > stock.today ? stock.today : cp.to) : null), [stock, cp.to]);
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
        net: r.netProfit, margin: pct(r.netProfit, r.revenue), stockLeft: stockEnd ? Math.max(0, stockEnd.get(productId) ?? 0) : null
      };
    }).sort((a, b) => b.revenue - a.revenue || b.placed - a.placed);
  }, [ctx, cp.from, cp.to, cp.kind, basis, filter, productName, stockEnd, peopleFilter]);

  // ── Agents ──
  const agentRows = useMemo<AgentRow[]>(() => {
    const rows = new Map<string, AgentRow>();
    const row = (id: string, name: string) => {
      const r = rows.get(id) ?? { agentId: id, name: agentName.get(id) || name || "Agent", placed: 0, delivered: 0, rate: null, revenue: 0, remitted: 0, holding: 0, holdingOrders: 0 };
      rows.set(id, r);
      return r;
    };
    const f = { ...filter, agentId: undefined };
    const placedDelivered = new Map<string, number>();
    for (const o of ctx.orders) {
      if (!o.agentId || !matches(o, f)) continue;
      if (inRange(o.createdKey, cp.from, cp.to)) {
        const r = row(o.agentId, o.agentName); r.placed += 1;
        if (isDelivered(o)) placedDelivered.set(o.agentId, (placedDelivered.get(o.agentId) ?? 0) + 1);
      }
      if (isDelivered(o) && inRange(o.deliveredKey, cp.from, cp.to)) { const r = row(o.agentId, o.agentName); r.delivered += 1; r.revenue += o.amount; }
      if (o.owed > 0) { const r = rows.get(o.agentId) ?? row(o.agentId, o.agentName); r.holding += o.owed; r.holdingOrders += 1; }
    }
    if (stock && !filter.productId && !filter.state) {
      for (const m of stock.remitted) if (m.agentId && inRange(m.date, cp.from, cp.to)) row(m.agentId, "").remitted += m.amount;
    }
    for (const r of rows.values()) r.rate = pct(placedDelivered.get(r.agentId) ?? 0, r.placed);
    return [...rows.values()].filter((r) => !filter.agentId || r.agentId === filter.agentId)
      .filter((r) => r.placed || r.delivered || r.remitted || r.holding)
      .sort((a, b) => b.placed - a.placed || b.holding - a.holding);
  }, [ctx.orders, cp.from, cp.to, filter, stock, agentName]);
  const cashIn = sum(agentRows, (a) => a.remitted);

  // ── Stock and money put into it ──
  const snap = useMemo(() => (stock ? stockSnapshot(stock, cp, filter.productId) : null), [stock, cp.from, cp.to, filter.productId]);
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
  const deliveredPieces = sum(deliveredFor(ctx.orders, cp, "calendar", { productId: filter.productId }), (o) => sum(o.lines.filter((l) => !filter.productId || l.productId === filter.productId), (l) => l.qty));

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
      cost: { title: "Total Cost (COGS + Ops)", lines: [L("Product cost (COGS)", now.cogs), L("Ad spend", head.ad), L("Delivery, other expenses and bonuses", head.other), L("= Total cost", head.totalCost)], note: "Everything taken off revenue to reach net profit." },
      delivered: { title: "Delivered Orders", lines: [["Delivered in these dates", n0(head.delivered)], ["Orders placed in these dates", n0(head.coh.placed)], ["…delivered so far", n0(head.coh.delivered)], ["…failed or cancelled", n0(head.coh.failed)], ["…still pending", n0(head.coh.pending)], ["Delivery rate", p1(head.coh.rate)]], note: "Delivery rate is for the orders PLACED in these dates (delivered ÷ placed). Pending orders are kept apart from failed ones." },
      units: { title: "Goods Sold (Units)", lines: [["Pieces in delivered orders", n0(head.units)], ["Delivered orders", n0(head.delivered)]], note: "Every piece in a delivered order: main product, bundle pieces, add-ons and gifts. One order of five pieces = 1 order, 5 units." }
    };
    setExplain(map[key]);
  };

  const pickPreset = (key: (typeof PRESETS)[number]["key"]) => { setPeriod(presetPeriod(key, today)); setCustomOpen(false); };
  const active = presetOf(period, today);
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

  const summaryBars = [
    { label: "Revenue (Delivered)", value: now.revenue, color: "#10B981" },
    { label: "Goods Cost (COGS)", value: now.cogs, color: "#8B5CF6" },
    { label: "Ad Spend", value: head.ad, color: "#C4B5FD" },
    { label: "Other Operating Expenses", value: head.other, color: "#DDD6FE" }
  ];
  const barMax = Math.max(1, ...summaryBars.map((b) => b.value));
  const totals = {
    placed: sum(productRows, (r) => r.placed), delivered: sum(productRows, (r) => r.delivered), units: sum(productRows, (r) => r.units),
    revenue: sum(productRows, (r) => r.revenue), cogs: sum(productRows, (r) => r.cogs), ad: sum(productRows, (r) => r.adSpend), net: sum(productRows, (r) => r.net),
    stock: productRows.some((r) => r.stockLeft !== null) ? sum(productRows, (r) => r.stockLeft ?? 0) : null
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
      [], ["Product", "Orders", "Delivered", "DR %", "Units", "Revenue", "COGS", "Ad spend", "Net profit", "Margin %", "Stock left"],
      ...productRows.map((x) => [x.name, x.placed, x.delivered, x.rate?.toFixed(1), x.units, r(x.revenue), r(x.cogs), r(x.adSpend), r(x.net), x.margin?.toFixed(1), x.stockLeft ?? ""]),
      [], ["Agent", "Orders", "Delivered", "DR %", "Revenue", "Cash remitted", "Holding now"],
      ...agentRows.map((a) => [a.name, a.placed, a.delivered, a.rate?.toFixed(1), r(a.revenue), r(a.remitted), r(a.holding)]),
      ...(snap?.known ? [[], ["Stock (pieces)", ""], ["Opening", snap.opening], ["Received", snap.received], ["Sent to agents", snap.toAgents], ["Taken off for deliveries", snap.delivered], ["Corrections & put-backs", snap.adjust], ["Remaining", snap.closing]] : [])
    ]);
  };

  const chip = (on: boolean) => `!min-h-0 h-9 shrink-0 rounded-full border px-3 text-[12.5px] font-semibold ${on ? "border-transparent text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`;

  return (
    <div className="space-y-4">
      {/* Date bar + filters */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Previous" onClick={() => setPeriod((p) => shiftPeriod(p, -1))} className={chip(false) + " !px-2.5"}><ChevronLeft className="h-4 w-4" /></button>
        <label className="relative">
          <span className={`${chip(false)} inline-flex items-center gap-2 font-bold`}><CalendarDays className="h-4 w-4 text-gray-500" />{periodLabel(period, today)}</span>
          <input type="date" aria-label="Pick a day" value={cp.to} max={today} onChange={(e) => e.target.value && pickDay(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" />
        </label>
        <button type="button" aria-label="Next" disabled={period.to >= today} onClick={() => setPeriod((p) => shiftPeriod(p, 1))} className={chip(false) + " !px-2.5 disabled:opacity-40"}><ChevronRight className="h-4 w-4" /></button>
        <div className="flex max-w-full gap-1.5 overflow-x-auto no-scrollbar">
          {PRESETS.map((p) => <button key={p.key} type="button" onClick={() => pickPreset(p.key)} className={chip(active === p.key)} style={active === p.key ? { background: PURPLE } : undefined}>{p.label}</button>)}
          <button type="button" onClick={() => setCustomOpen((v) => !v)} className={chip(period.kind === "custom")} style={period.kind === "custom" ? { background: PURPLE } : undefined}>Custom Range</button>
        </div>
        <div className="flex flex-wrap gap-2 min-[1500px]:ml-auto">
          <select aria-label="Product" className={`${select} max-w-[11rem]`} value={filter.productId ?? ""} onChange={(e) => setFilter((f) => ({ ...f, productId: e.target.value || undefined }))}>
            <option value="">All Products</option>
            {ctx.products.filter((p) => p.onForm).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <optgroup label="Not on the order form">{ctx.products.filter((p) => !p.onForm).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
          </select>
          <select aria-label="Agent" className={`${select} max-w-[10rem]`} value={filter.agentId ?? ""} onChange={(e) => setFilter((f) => ({ ...f, agentId: e.target.value || undefined }))}>
            <option value="">All Agents</option>
            {ctx.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select aria-label="State" className={`${select} max-w-[9rem]`} value={filter.state ?? ""} onChange={(e) => setFilter((f) => ({ ...f, state: e.target.value || undefined }))}>
            <option value="">All States</option>
            {ctx.states.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>
      {customOpen && (
        <div className={`${card} flex flex-wrap items-end gap-3 p-3`}>
          <label className="text-[12px] font-bold text-gray-600">From<input type="date" value={custom.from} max={today} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={`${select} mt-1 block`} /></label>
          <label className="text-[12px] font-bold text-gray-600">To<input type="date" value={custom.to} max={today} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={`${select} mt-1 block`} /></label>
          <button type="button" disabled={!custom.from || !custom.to || custom.from > custom.to || daysBetween(custom.from, custom.to) > 366} onClick={() => { setPeriod({ kind: "custom", ...custom }); setCustomOpen(false); }} className="!min-h-0 h-10 rounded-xl px-4 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: PURPLE }}>Show these dates</button>
          <span className="text-[12px] text-gray-500">Up to one year.</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="inline-flex h-8 items-center rounded-lg border border-gray-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900" role="group" aria-label="Count by" title="Delivery date = money on the day it was delivered. Order date = orders placed in these dates and what became of them (best for judging ads).">
        {([["calendar", "By delivery date"], ["cohort", "By order date"]] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setBasis(k)} className={`!min-h-0 h-7 rounded-md px-2.5 text-[12px] font-bold ${basis === k ? "text-white" : "text-gray-600 dark:text-slate-300"}`} style={basis === k ? { background: PURPLE } : undefined}>{l}</button>
        ))}
      </div>
      <p className="m-0 text-[12px] text-gray-500 dark:text-slate-400">
        {dayLabel(cp.from)}{cp.to !== cp.from ? ` – ${dayLabel(cp.to)}` : ""} · Lagos time · weeks run Sunday to Saturday · {basis === "calendar" ? "money counted on the day it was delivered" : "orders placed in these dates and what became of them"}
        {!ctx.ordersComplete && <b className="text-amber-700"> · Older orders are still loading: totals can be short for a moment.</b>}
      </p>
      </div>
      {future && <Empty>These dates have not happened yet.</Empty>}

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
      <div className="grid gap-3 lg:grid-cols-2 min-[1500px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.95fr)_minmax(0,1fr)]">
        <Panel title={<>Daily Financial Summary <span className="font-semibold text-gray-500">– {shortLabel}</span></>} sub="Complete money flow and performance for the selected dates.">
          <div className="space-y-2.5">
            {summaryBars.map((b) => (
              <div key={b.label} className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
                <span className="truncate text-gray-700 dark:text-slate-300">{b.label}</span>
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
      <div className="grid gap-3 min-[1500px]:grid-cols-[minmax(0,2.45fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] lg:grid-cols-2">
        <Panel className="lg:col-span-2 min-[1500px]:col-span-1" title={<>Product Performance <span className="font-semibold text-gray-500">– {shortLabel}</span></>} sub="Sales, delivery, cost, profitability and stock position by product."
          action={productRows.length > 6 ? <button type="button" className={linkBtn} onClick={() => setProductsOpen((v) => !v)}>{productsOpen ? "Show fewer" : `All ${productRows.length}`}<ArrowRight className="h-3.5 w-3.5" /></button> : undefined}>
          {productRows.length === 0 ? <Empty>No orders in these dates.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse">
                <thead><tr className="border-b border-gray-100 dark:border-slate-800">{["Product", "Orders", "Delivered", "DR", "Units", "Revenue", "COGS", "Ad Spend", "Net Profit", "Margin", "Stock Left"].map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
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
                      <td className={`${td} text-right`}>{r.stockLeft === null ? "…" : n0(r.stockLeft)}</td>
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
                    <td className={`${td} text-right font-black`}>{totals.stock === null ? "…" : n0(totals.stock)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="m-0 mt-2 text-[11px] text-gray-500">A product's net profit is after its own product cost, delivery fees, bonuses and product-linked expenses. Shared costs (salaries, general expenses, manager bonus) come off only in the company Net Profit above. Tap a product to look at it alone.</p>
            </div>
          )}
        </Panel>

        <Panel title="Inventory Snapshot" sub={filter.productId ? productName.get(filter.productId) : "Warehouse + agent hubs + waybills on the way"}>
          {snap ? !snap.known ? <Empty>The stock log is exact from {dayLabel(stock!.start)}. Pick dates from then on.</Empty> : (
            <div className="space-y-1.5">
              {([
                [Boxes, "Opening stock", snap.opening, ""], [PackagePlus, "Goods received", snap.received, "into the warehouse from suppliers"],
                [Truck, "Sent to agents", snap.toAgents, "moved inside the network"], [PackageCheck, "Taken off for deliveries", snap.delivered, "when the stock check closes them"],
                [Undo2, "Corrections & put-backs", snap.adjust, "+ / −"], [Layers, "Remaining stock", snap.closing, ""]
              ] as Array<[Icon, string, number, string]>).map(([I, l, v, hint], i) => (
                <div key={l} className={`flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 ${i === 5 ? "bg-violet-50 dark:bg-violet-500/10" : ""}`}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-500/15"><I className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1"><span className="block text-[13px] text-gray-800 dark:text-slate-200">{l}</span>{hint && <span className="block text-[10.5px] text-gray-500">{hint}</span>}</span>
                  <b className="text-[14px] text-gray-900 dark:text-slate-50">{i === 4 && v > 0 ? "+" : ""}{n0(v)} pcs</b>
                </div>
              ))}
              <p className="m-0 pt-1 text-[11px] text-gray-500">Delivered in these dates: <b>{n0(deliveredPieces)} pcs</b>. Pieces come off stock when the stock check closes a delivery, which can be a day or two later. Back to warehouse from agents: {n0(snap.toWarehouse)} pcs.</p>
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
      <div className="grid gap-3 lg:grid-cols-2 min-[1500px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)_minmax(0,0.95fr)]">
        <Panel className="lg:col-span-2 min-[1500px]:col-span-1" title={<>Agent Performance <span className="font-semibold text-gray-500">– {shortLabel}</span></>}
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
                <div key={l} title={tip} className="rounded-xl border border-gray-100 p-2.5 dark:border-slate-800">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-gray-600 dark:text-slate-400"><I className="h-3.5 w-3.5 text-violet-500" />{l}</span>
                  <b className={`mt-0.5 block truncate text-[16px] font-black ${l === "ROAS" ? "text-emerald-600" : "text-gray-900 dark:text-slate-50"}`}>{v}</b>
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

function StockState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  if (error) return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-800">
      <b>The stock figures did not load.</b> {error} <button type="button" onClick={retry} className="!min-h-0 font-bold underline">Try again</button>
    </div>
  );
  return <p className="m-0 animate-pulse py-6 text-center text-[12.5px] text-gray-500">{loading ? "Loading the stock log…" : "No stock figures yet."}</p>;
}
