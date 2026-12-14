import { useMemo, useState } from "react";
import {
  AlertTriangle, Bell, Boxes, CheckCircle2, CircleDollarSign, ClipboardList, Clock, FileText, Package, PackageCheck, Rocket, Target, Truck, Users, Zap
} from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { financeIntelApi, type FinanceDecision, type FinanceDecisionPriority, type FinanceDecisionStatus } from "../../lib/api";
import { Donut, Empty, Modal, downloadCsv, input, select } from "../expense-intel/ui";
import PeriodBar, { type TabProps } from "./PeriodBar";
import { Change, Panel, RatePill, Stat, Tag, compact, linkBtn, n0, p1, td, th, type Tone } from "./kit";
import { VERDICT_TONE } from "./AdsTab";
import {
  adSpendIn, addDays, agentTable, buckets, cohort, comparePeriod, counted, daysOf, decide, deliveredFor, periodLabel, productTable,
  recovery, shortDay, stockAtEnd, sum, sundayOf, forecast as buildForecast, type Period
} from "./model";
import { useProblemPopup } from "../../lib/problem-popup";

/** Tab 6 of Finance & Accounting: what to do next, with the figures behind each call, and what was decided (spec §9 + design). */

type Rec = { key: string; title: string; subject: string; priority: FinanceDecisionPriority; evidence: string; impact: string; go?: () => void; goLabel?: string };
const PRIORITY_TONE: Record<FinanceDecisionPriority, Tone> = { critical: "red", high: "amber", medium: "blue", low: "grey" };
const STATUS_LABEL: Record<FinanceDecisionStatus, string> = { new: "New", under_review: "Under review", approved: "Approved", in_progress: "In progress", completed: "Completed", dismissed: "Dismissed" };
const roasText = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}x`);

export default function DecisionsTab({ ctx, stock, exporter, view, setView, decisions, decisionsError, reloadDecisions, onSaved, onPickTab }: TabProps & {
  decisions: FinanceDecision[]; decisionsError: string; reloadDecisions: () => void; onSaved: (d: FinanceDecision) => void; onPickTab: (tab: string) => void;
}) {
  const { today, money } = ctx;
  const { period, basis, filter } = view;
  const cp = counted(period, today);
  const canDecide = ["Owner", "Admin", "Manager"].includes(ctx.role);
  const names = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.name])), [ctx.products]);
  const images = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.image])), [ctx.products]);
  const peopleFilter = Boolean(filter.agentId || filter.state);

  const head = useMemo(() => {
    const now = ctx.profit({ period: cp, basis, filter });
    const cmp = comparePeriod(period, today);
    const before = ctx.profit({ period: cmp.period, basis, filter });
    const ad = peopleFilter ? 0 : adSpendIn(ctx.expenses, cp, filter), adBefore = peopleFilter ? 0 : adSpendIn(ctx.expenses, cmp.period, filter);
    const coh = cohort(ctx.orders, cp, filter), cohBefore = cohort(ctx.orders, cmp.period, filter);
    return { now, before, ad, adBefore, coh, cohBefore, label: cmp.label };
  }, [ctx, cp.from, cp.to, basis, filter, period, today, peopleFilter]);

  const products = useMemo(() => productTable({
    orders: ctx.orders, expenses: ctx.expenses, profit: ctx.profit, period: cp, basis, filter, names,
    stockEnd: stock ? stockAtEnd(stock, cp.to > stock.today ? stock.today : cp.to) : null, today
  }), [ctx, cp.from, cp.to, basis, filter, names, stock, today]);
  const verdicts = useMemo(() => new Map(products.map((r) => [r.productId, decide(r, money)])), [products, money]);
  const agents = useMemo(() => agentTable({ orders: ctx.orders, agents: ctx.agents, stock, period: cp, filter, today, unitCost: ctx.unitCost }), [ctx.orders, ctx.agents, ctx.unitCost, stock, cp.from, cp.to, filter, today]);
  const rec = useMemo(() => (stock ? recovery(stock, ctx.orders, ctx.unitCost, filter.productId ?? null) : null), [stock, ctx.orders, ctx.unitCost, filter.productId]);

  const daily = useMemo(() => buckets(period, today).map((b) => {
    const p: Period = { kind: b.from === b.to ? "day" : "custom", from: b.from, to: b.to };
    const r = ctx.profit({ period: p, basis: "calendar", filter });
    const ad = peopleFilter ? 0 : adSpendIn(ctx.expenses, p, filter);
    return { b, label: b.label.replace(/^\w+, /, ""), orders: cohort(ctx.orders, p, filter).placed, delivered: deliveredFor(ctx.orders, p, "calendar", filter).length, revenue: r.revenue, cost: r.revenue - r.netProfit, net: r.netProfit, roas: ad > 0 ? r.revenue / ad : null };
  }), [ctx, period.from, period.to, today, filter, peopleFilter]);

  const fc = useMemo(() => {
    const days = daysOf(addDays(today, -13), today);
    const inflow = days.map((d) => sum((stock?.remitted ?? []).filter((r) => r.date === d), (r) => r.amount));
    const outflow = days.map((d) => sum(ctx.expenses.filter((e) => e.date === d), (e) => e.amount));
    return buildForecast({ today, recentIn: inflow, recentOut: outflow, opening: null, scenario: "base" }).map((d) => ({ label: shortDay(d.day), in: Math.round(d.inflow), out: Math.round(d.outflow) }));
  }, [stock, ctx.expenses, today]);

  // ── Headline reading ──
  const { now, coh, ad } = head;
  const roas = ad > 0 ? now.revenue / ad : null;
  const roasBefore = head.adBefore > 0 ? head.before.revenue / head.adBefore : 0;
  const cpd = coh.delivered && ad ? ad / coh.delivered : null;
  const cpdBefore = head.cohBefore.delivered && head.adBefore ? head.adBefore / head.cohBefore.delivered : 0;
  const judged = products.filter((r) => !["Insufficient Data", "Awaiting Delivery Outcomes"].includes(verdicts.get(r.productId)!.verdict));
  const profitable = judged.filter((r) => r.contribution > 0).length;
  const count = (v: string) => products.filter((r) => verdicts.get(r.productId)!.verdict === v).length;
  const overall = now.sharedCostsLeftOut ? { title: "Check by product", sub: "an agent or state filter is on" }
    : !judged.length ? { title: "Wait for results", sub: "not enough delivered orders yet" }
    : now.netProfit < 0 ? { title: "Fix before scaling", sub: `a loss of ${money(-now.netProfit)} in these dates` }
    : count("Scale") ? { title: "Scale with control", sub: `focus on ${count("Scale")} top performer${count("Scale") === 1 ? "" : "s"}` }
    : { title: "Hold steady", sub: "profitable; improve before adding spend" };

  const health = { healthy: agents.filter((a) => a.status === "Healthy").length, follow: agents.filter((a) => a.status === "Follow-up Required" || a.status === "Overdue").length, critical: agents.filter((a) => a.status === "Critical").length };
  const pieces = stock ? {
    total: sum(stock.now, (n) => n.warehouse + n.hubs + n.inTransit), agents: sum(stock.now, (n) => n.hubs + n.inTransit),
    sold: sum(deliveredFor(ctx.orders, cp, "calendar", {}), (o) => sum(o.lines.filter((l) => !filter.productId || l.productId === filter.productId), (l) => l.qty)), warehouse: sum(stock.now, (n) => n.warehouse)
  } : null;
  const lowStock = stock ? ctx.products.filter((p) => p.onForm).map((p) => ({ p, left: Math.max(0, stockAtEnd(stock, stock.today).get(p.id) ?? 0) })).filter((x) => x.left <= 20) : [];
  const overdue = sum(agents, (a) => a.overdue), overdueAgents = agents.filter((a) => a.overdue > 0).length;
  const pending = sum(agents, (a) => a.pending), pendingValue = sum(agents, (a) => a.pendingValue);

  const alerts: Array<{ tone: "red" | "amber" | "blue"; text: string }> = [];
  if (overdue) alerts.push({ tone: "red", text: `${money(overdue)} overdue remittance (${overdueAgents} agent${overdueAgents === 1 ? "" : "s"})` });
  if (pending) alerts.push({ tone: "amber", text: `${n0(pending)} orders pending delivery (est. ${money(pendingValue)})` });
  if (lowStock.length) alerts.push({ tone: "amber", text: `${lowStock.length} product${lowStock.length === 1 ? "" : "s"} low in stock (≤ 20 pcs)` });
  for (const a of agents.filter((x) => x.placed >= 10 && (x.rate ?? 100) < 65).slice(0, 2)) alerts.push({ tone: "blue", text: `${a.name} delivery rate is ${p1(a.rate)} (target ≥ 65%)` });
  if (head.adBefore && roasBefore) alerts.push({ tone: "blue", text: `Ad spend ${ad >= head.adBefore ? "+" : ""}${(((ad - head.adBefore) / head.adBefore) * 100).toFixed(1)}%, ROAS ${roas !== null && roas >= roasBefore ? "up" : "down"} ${roas !== null ? `${(((roas - roasBefore) / roasBefore) * 100).toFixed(1)}%` : ""} vs ${head.label}` });

  // ── Recommendations (spec §9.4): evidence + impact, one key per week so they come back fresh ──
  const week = sundayOf(cp.to);
  const recs: Rec[] = [];
  for (const r of products) {
    const d = verdicts.get(r.productId)!;
    if (d.verdict === "Scale") recs.push({ key: `scale:${r.productId}:${week}`, title: `Scale ${r.name}`, subject: r.name, priority: "high", evidence: d.reason, impact: d.action, go: () => onPickTab("Advertising Profitability"), goLabel: "Open ads" });
    if (d.verdict === "Pause") recs.push({ key: `pause:${r.productId}:${week}`, title: `Pause or rework ${r.name}`, subject: r.name, priority: "critical", evidence: d.reason, impact: d.action, go: () => onPickTab("Advertising Profitability"), goLabel: "Open ads" });
    if (d.verdict === "Optimize") recs.push({ key: `optimize:${r.productId}:${week}`, title: `Improve ${r.name} before more spend`, subject: r.name, priority: "medium", evidence: d.reason, impact: d.action, go: () => onPickTab("Advertising Profitability"), goLabel: "Open ads" });
    if (d.verdict === "Restock") recs.push({ key: `restock:${r.productId}:${week}`, title: `Restock ${r.name}`, subject: r.name, priority: "high", evidence: d.reason, impact: d.action, go: ctx.openStock, goLabel: "Open stock" });
  }
  if (overdue) recs.push({ key: `collect:${week}`, title: `Follow up on ${money(overdue)} overdue remittance`, subject: `${overdueAgents} agents`, priority: overdue > 500000 ? "critical" : "high", evidence: agents.filter((a) => a.overdue).sort((a, b) => b.overdue - a.overdue).slice(0, 3).map((a) => `${a.name} ${money(a.overdue)} (${a.maxDaysLate} day${a.maxDaysLate === 1 ? "" : "s"} late)`).join(", "), impact: `Brings ${money(overdue)} back into the business.`, go: () => onPickTab("Agent Money & Stock"), goLabel: "Open agents" });
  if (lowStock.length) recs.push({ key: `lowstock:${week}`, title: `Restock ${lowStock.length} product${lowStock.length === 1 ? "" : "s"} low on stock`, subject: lowStock.map((x) => x.p.name).slice(0, 3).join(", "), priority: "medium", evidence: lowStock.slice(0, 4).map((x) => `${x.p.name} ${x.left} pcs`).join(", "), impact: "Avoids losing orders to stock-outs.", go: ctx.openStock, goLabel: "Open stock" });
  const order: FinanceDecisionPriority[] = ["critical", "high", "medium", "low"];
  recs.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
  const saved = new Map(decisions.map((d) => [d.key, d]));
  const [editing, setEditing] = useState<Rec | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [saveError, setSaveError] = useState("");
  useProblemPopup(saveError);

  const save = async (r: Rec, patch: Partial<FinanceDecision>) => {
    const cur = saved.get(r.key);
    setBusyKey(r.key);
    setSaveError("");
    try {
      const { decision } = await financeIntelApi.saveDecision({
        key: r.key, title: r.title, subject: r.subject, priority: r.priority, evidence: r.evidence,
        status: patch.status ?? cur?.status ?? "new", reason: patch.reason ?? cur?.reason ?? "", expectedOutcome: patch.expectedOutcome ?? cur?.expectedOutcome ?? r.impact, actualOutcome: patch.actualOutcome ?? cur?.actualOutcome ?? ""
      });
      onSaved(decision);
      ctx.toast("Decision saved.");
      return true;
    } catch (e: any) {
      setSaveError(`Could not save "${r.title}": ${e?.message ?? "no answer from the server"}. Check your connection and try again.`);
      return false;
    } finally { setBusyKey(""); }
  };

  const incomplete = [
    !ctx.ordersComplete && "older orders were still loading",
    !stock && "stock figures did not load",
    coh.placed && coh.pending / coh.placed > 0.4 && `${p1((coh.pending / coh.placed) * 100)} of orders are still pending`,
    peopleFilter && "an agent or state filter leaves out ad spend and shared costs"
  ].filter(Boolean) as string[];
  const reportRows: Array<[string, string]> = [
    ["Dates", periodLabel(period, today)], ["Revenue (delivered)", money(now.revenue)], ["Net profit", money(now.netProfit)], ["Ad spend", money(ad)], ["ROAS", roasText(roas)],
    ["Delivery rate", p1(coh.rate)], ["Cost per delivered order", cpd === null ? "—" : money(cpd)], ["Profitable products", `${profitable} / ${judged.length}`],
    ["Money put into stock recovered", rec ? `${p1(rec.recoveredPct)} (${money(rec.unrecovered)} still in stock)` : "—"], ["Cash with agents", money(sum(agents, (a) => a.holding))], ["Overdue remittance", money(overdue)], ["Overall action", overall.title]
  ];
  exporter.current = () => downloadCsv(`decision-center-${cp.from}-${cp.to}.csv`, [
    ["Weekly management report"], ...reportRows, [], ["Recommendation", "Priority", "Evidence", "Expected impact", "Status", "Reason", "Actual outcome", "Decided by"],
    ...recs.map((r) => { const d = saved.get(r.key); return [r.title, r.priority, r.evidence, d?.expectedOutcome || r.impact, STATUS_LABEL[d?.status ?? "new"], d?.reason ?? "", d?.actualOutcome ?? "", d?.decidedByName ?? ""]; }),
    ...(incomplete.length ? [[], ["Incomplete data", incomplete.join("; ")]] : [])
  ]);

  const T = { orders: sum(daily, (d) => d.orders), delivered: sum(daily, (d) => d.delivered), revenue: sum(daily, (d) => d.revenue), cost: sum(daily, (d) => d.cost), net: sum(daily, (d) => d.net) };

  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: true, states: true, basis: true }}
        extra={<button type="button" onClick={() => setReportOpen(true)} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 text-[12.5px] font-bold text-violet-700"><FileText className="h-4 w-4" />Weekly Report</button>} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
        <Stat icon={Target} tone="#7C3AED" label="Net Profit (Delivered)" value={money(now.netProfit)} sub={<Change now={now.netProfit} before={head.before.netProfit} label={head.label} />} />
        <Stat icon={CircleDollarSign} tone="#16A34A" label="ROAS" value={roasText(roas)} sub={<Change now={roas ?? 0} before={roasBefore} label={head.label} />} />
        <Stat icon={PackageCheck} tone="#16A34A" label="Delivery Rate" value={p1(coh.rate)} sub={head.cohBefore.rate !== null && coh.rate !== null ? `${coh.rate >= head.cohBefore.rate ? "+" : ""}${(coh.rate - head.cohBefore.rate).toFixed(1)} pts vs ${head.label}` : "orders placed in these dates"} />
        <Stat icon={Truck} tone="#7C3AED" label="Cost per Delivered Order" value={cpd === null ? "—" : money(cpd)} sub={<Change now={cpd ?? 0} before={cpdBefore} label={head.label} lowerIsBetter />} />
        <Stat icon={CheckCircle2} tone="#16A34A" label="Break-even Status" value={`${profitable} / ${judged.length} Products`} sub="profitable after ads and direct costs" />
        <Stat icon={Rocket} tone="#7C3AED" label="Overall Action" value={overall.title} sub={overall.sub} />
      </div>

      <div className="grid gap-4 min-[1900px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel title={<>Product Decision Matrix <span className="font-semibold text-gray-500">({basis === "cohort" ? "by order date" : "by delivery date"})</span></>} sub="Never decided on ROAS alone: enough orders, outcomes in, contribution, cost per delivered vs break-even, then delivery rate.">
          {products.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[52rem]">
                <thead><tr><th className={th}>Product</th><th className={th}>DR</th><th className={th}>Net Profit</th><th className={th}>ROAS</th><th className={th}>Cost/Del.</th><th className={th}>Status</th><th className={th}>Recommended Action</th></tr></thead>
                <tbody>{products.map((r) => { const d = verdicts.get(r.productId)!; return (
                  <tr key={r.productId} className="border-t border-gray-100 dark:border-slate-800" title={d.reason}>
                    <td className={td}><span className="flex items-center gap-2">{images.get(r.productId) ? <img src={images.get(r.productId)!} alt="" className="h-7 w-7 rounded-md object-cover" /> : null}<b className="min-w-[9rem] max-w-[16rem] whitespace-normal leading-snug">{r.name}</b></span></td>
                    <td className={td}><RatePill rate={r.matureRate ?? r.rate} /></td>
                    <td className={`${td} font-bold ${r.net >= 0 ? "!text-emerald-700" : "!text-rose-700"}`}>{money(r.net)}</td>
                    <td className={td}>{roasText(r.roas)}</td><td className={td}>{r.cpd === null ? "—" : money(r.cpd)}</td>
                    <td className={td}><Tag tone={VERDICT_TONE[d.verdict]}>{d.verdict}</Tag></td>
                    <td className={`${td} max-w-[20rem] !whitespace-normal text-[12.5px]`}>{d.action}</td>
                  </tr>
                ); })}</tbody>
              </table>
            </div>
          ) : <Empty>No product orders in these dates.</Empty>}
        </Panel>
        <Panel title="Profit Trend" sub="Revenue, all costs and net profit for each day (each week over long ranges)">
          {daily.length ? (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={daily.map((d) => ({ label: d.label, revenue: Math.round(d.revenue), cost: Math.round(d.cost), net: Math.round(d.net) }))} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                  <Tooltip formatter={(v: any, k: any) => [money(Number(v)), k === "revenue" ? "Revenue (Delivered)" : k === "cost" ? "Total Cost" : "Net Profit"]} />
                  <Legend formatter={(k) => (k === "revenue" ? "Revenue (Delivered)" : k === "cost" ? "Total Cost (COGS + Ops)" : "Net Profit")} wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="net" fill="#22C55E" radius={[4, 4, 0, 0]} maxBarSize={30} />
                  <Line type="monotone" dataKey="revenue" stroke="#7C3AED" strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="cost" stroke="#C4B5FD" strokeWidth={2} dot={{ r: 2 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : <Empty>These dates have not happened yet.</Empty>}
        </Panel>
      </div>

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <Panel title="Money Recovery Status" action={<button type="button" onClick={() => onPickTab("Product Money Recovery")} className={linkBtn}>Open →</button>}>
          {rec ? (
            <div className="flex flex-wrap items-center gap-3">
              <Donut size={130} center={p1(rec.recoveredPct)} sub="Recovered" data={[{ name: "Recovered", value: rec.recovered, color: "#16A34A" }, { name: "Unrecovered", value: rec.unrecovered, color: "#E5E7EB" }]} />
              <dl className="m-0 min-w-0 flex-1 space-y-2 text-[12.5px]">
                <div className="flex justify-between gap-2"><dt>Total Stock Investment</dt><dd className="m-0 font-bold">{money(rec.investment)}</dd></div>
                <div className="flex justify-between gap-2"><dt>Recovered (from delivered)</dt><dd className="m-0 font-bold text-emerald-700">{money(rec.recovered)}</dd></div>
                <div className="flex justify-between gap-2"><dt>Unrecovered Balance</dt><dd className="m-0 font-bold text-rose-600">{money(rec.unrecovered)}</dd></div>
              </dl>
            </div>
          ) : <Empty>Stock figures are loading.</Empty>}
        </Panel>
        <Panel title="Agent Financial Health" action={<button type="button" onClick={() => onPickTab("Agent Money & Stock")} className={linkBtn}>View All →</button>}>
          <ul className="m-0 list-none space-y-3 p-0 text-[13px]">
            <li className="flex items-center gap-3"><CheckCircle2 className="h-5 w-5 text-emerald-600" /><span><b>{health.healthy} Agent{health.healthy === 1 ? "" : "s"}</b> – Healthy (no cash held, 85%+ remitted)</span></li>
            <li className="flex items-center gap-3"><Clock className="h-5 w-5 text-amber-500" /><span><b>{health.follow} Agent{health.follow === 1 ? "" : "s"}</b> – Follow up / overdue</span></li>
            <li className="flex items-center gap-3"><AlertTriangle className="h-5 w-5 text-rose-600" /><span><b>{health.critical} Agent{health.critical === 1 ? "" : "s"}</b> – Critical (8+ days late or under 60%)</span></li>
          </ul>
        </Panel>
        <Panel title="Inventory Position" action={<button type="button" onClick={ctx.openStock} className={linkBtn}>View Stock →</button>}>
          {pieces ? (
            <dl className="m-0 space-y-2.5 text-[13px]">
              {([[Boxes, "Total Stock", pieces.total], [Users, "With Agents", pieces.agents], [Truck, "Sold (Delivered) in these dates", pieces.sold], [Package, "In the Warehouse", pieces.warehouse]] as const).map(([I, k, v]) => (
                <div key={k} className="flex items-center justify-between gap-2"><dt className="flex items-center gap-2"><I className="h-4 w-4 text-violet-500" />{k}</dt><dd className="m-0 font-black">{n0(v)} pcs</dd></div>
              ))}
            </dl>
          ) : <Empty>Stock figures are loading.</Empty>}
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><Bell className="h-4 w-4 text-rose-600" />Key Alerts ({alerts.length})</span>}>
          {alerts.length ? (
            <ul className="m-0 list-none space-y-2 p-0 text-[12.5px]">
              {alerts.map((a, i) => <li key={i} className="flex gap-2"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.tone === "red" ? "bg-rose-500" : a.tone === "amber" ? "bg-amber-500" : "bg-blue-500"}`} /><b className="font-semibold text-gray-800 dark:text-slate-200">{a.text}</b></li>)}
            </ul>
          ) : <Empty>Nothing needs attention.</Empty>}
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2 xl:[&>*:nth-child(3)]:col-span-2 min-[1900px]:[&>*:nth-child(3)]:col-span-1 min-[1900px]:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.2fr)]">
        <Panel title="Daily Financial Breakdown" action={<button type="button" onClick={() => onPickTab("Daily Financial Intelligence")} className={linkBtn}>View Details →</button>}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem]">
              <thead><tr><th className={th}>Day</th><th className={th}>Orders</th><th className={th}>Delivered</th><th className={th}>Revenue</th><th className={th}>Total Cost</th><th className={th}>Net Profit</th><th className={th}>ROAS</th></tr></thead>
              <tbody>
                {daily.map((d) => <tr key={d.b.key} className="border-t border-gray-100 dark:border-slate-800"><td className={td}>{d.b.label}</td><td className={td}>{n0(d.orders)}</td><td className={td}>{n0(d.delivered)}</td><td className={td}>{money(d.revenue)}</td><td className={td}>{money(d.cost)}</td><td className={`${td} font-bold ${d.net >= 0 ? "!text-emerald-700" : "!text-rose-700"}`}>{money(d.net)}</td><td className={td}>{roasText(d.roas)}</td></tr>)}
                <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10"><td className={td}>Total</td><td className={td}>{n0(T.orders)}</td><td className={td}>{n0(T.delivered)}</td><td className={td}>{money(T.revenue)}</td><td className={td}>{money(T.cost)}</td><td className={td}>{money(T.net)}</td><td className={td}>{roasText(roas)}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="m-0 mt-2 text-[11px] text-gray-500">Each day by delivery date. Day rows carry no manager bonus; the period total does, so rows may not add up exactly to the headline.</p>
        </Panel>
        <Panel title="Cash Flow Forecast" sub="Next 7 days at the average of the last 14 (remittances in, expenses out)">
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={fc} margin={{ left: 0, right: 8, top: 8 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                <Tooltip formatter={(v: any, k: any) => [money(Number(v)), k === "in" ? "Expected Inflow" : "Expected Outflow"]} />
                <Legend formatter={(k) => (k === "in" ? "Expected Inflow" : "Expected Outflow")} wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="in" fill="#22C55E" radius={[4, 4, 0, 0]} maxBarSize={20} /><Bar dataKey="out" fill="#A78BFA" radius={[4, 4, 0, 0]} maxBarSize={20} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><Zap className="h-4 w-4 text-violet-600" />Recommended Actions <span className="font-semibold text-gray-500">(next 7 days)</span></span>} className="!bg-violet-50/30"
          sub={canDecide ? "Mark what was decided; the record stays with the evidence." : "Owner, Admin and Manager can record decisions."}>
          {decisionsError && <p className="m-0 mb-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-800"><b>Saved decisions did not load.</b> {decisionsError} <button type="button" onClick={reloadDecisions} className="!min-h-0 font-bold underline">Try again</button></p>}
          {saveError && <p className="m-0 mb-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-800">{saveError}</p>}
          {recs.length ? (
            <ul className="m-0 list-none space-y-2.5 p-0">
              {recs.slice(0, 6).map((r) => { const d = saved.get(r.key); return (
                <li key={r.key} className="rounded-xl border border-gray-100 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center gap-2"><Tag tone={PRIORITY_TONE[r.priority]}>{r.priority}</Tag><b className="text-[13px] text-gray-900 dark:text-slate-50">{r.title}</b></div>
                  <p className="m-0 mt-1 text-[12px] text-gray-600 dark:text-slate-400"><b>Why:</b> {r.evidence}</p>
                  <p className="m-0 mt-0.5 text-[12px] text-gray-600 dark:text-slate-400"><b>Impact:</b> {d?.expectedOutcome || r.impact}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select aria-label="Decision status" disabled={!canDecide || busyKey === r.key} value={d?.status ?? "new"} onChange={(e) => void save(r, { status: e.target.value as FinanceDecisionStatus })} className={`${select} !h-8 !text-[12px]`}>
                      {(Object.keys(STATUS_LABEL) as FinanceDecisionStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                    </select>
                    {canDecide && <button type="button" onClick={() => setEditing(r)} className={linkBtn}><ClipboardList className="h-3.5 w-3.5" />Notes</button>}
                    {r.go && <button type="button" onClick={r.go} className={linkBtn}>{r.goLabel} →</button>}
                    {d && <span className="text-[11px] text-gray-500">{d.decidedByName} · {new Date(d.decidedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>}
                  </div>
                </li>
              ); })}
            </ul>
          ) : <Empty>No actions needed from these figures.</Empty>}
        </Panel>
      </div>

      {editing && <DecisionEditor rec={editing} current={saved.get(editing.key)} onClose={() => setEditing(null)} onSave={async (patch) => { if (await save(editing, patch)) setEditing(null); }} busy={busyKey === editing.key} />}
      {reportOpen && (
        <Modal title="Weekly Management Report" sub={periodLabel(period, today)} onClose={() => setReportOpen(false)} wide footer={
          <div className="flex justify-end gap-2"><button type="button" onClick={() => exporter.current?.()} className="!min-h-0 h-10 rounded-xl bg-violet-600 px-4 text-[13px] font-bold text-white">Download CSV</button></div>
        }>
          <div className="space-y-3 px-6 py-4">
            {incomplete.length > 0 && <p className="m-0 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12.5px] text-amber-900"><b>Incomplete data:</b> {incomplete.join("; ")}. Read these figures with care.</p>}
            <dl className="m-0 grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
              {reportRows.map(([k, v]) => <div key={k} className="flex justify-between gap-2 border-b border-gray-50 py-1 dark:border-slate-800"><dt className="text-gray-600">{k}</dt><dd className="m-0 font-bold">{v}</dd></div>)}
            </dl>
            <div>
              <b className="text-[13px]">Recommendations and decisions</b>
              <ul className="m-0 mt-1 space-y-1 pl-4 text-[12.5px]">{recs.map((r) => { const d = saved.get(r.key); return <li key={r.key}>{r.title} — <b>{STATUS_LABEL[d?.status ?? "new"]}</b>{d?.reason ? ` (${d.reason})` : ""}</li>; })}</ul>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function DecisionEditor({ rec, current, onClose, onSave, busy }: { rec: Rec; current?: FinanceDecision; onClose: () => void; onSave: (patch: Partial<FinanceDecision>) => void; busy: boolean }) {
  const [status, setStatus] = useState<FinanceDecisionStatus>(current?.status ?? "under_review");
  const [reason, setReason] = useState(current?.reason ?? "");
  const [expected, setExpected] = useState(current?.expectedOutcome || rec.impact);
  const [actual, setActual] = useState(current?.actualOutcome ?? "");
  const label = "block text-[12px] font-bold text-gray-600 dark:text-slate-400";
  return (
    <Modal title={rec.title} sub={rec.evidence} onClose={onClose} footer={
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="!min-h-0 h-10 rounded-xl border border-gray-200 px-4 text-[13px] font-bold">Cancel</button>
        <button type="button" disabled={busy} onClick={() => onSave({ status, reason, expectedOutcome: expected, actualOutcome: actual })} className="!min-h-0 h-10 rounded-xl bg-violet-600 px-4 text-[13px] font-bold text-white disabled:opacity-50">{busy ? "Saving…" : "Save decision"}</button>
      </div>
    }>
      <div className="space-y-3 px-6 py-4">
        <label className={label}>Status<select value={status} onChange={(e) => setStatus(e.target.value as FinanceDecisionStatus)} className={`${select} mt-1 block w-full`}>{(Object.keys(STATUS_LABEL) as FinanceDecisionStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
        <label className={label}>Why (the reason for this decision)<input value={reason} onChange={(e) => setReason(e.target.value)} className={`${input} mt-1`} placeholder="e.g. Budget raised 20% on the main campaign" /></label>
        <label className={label}>Expected result<input value={expected} onChange={(e) => setExpected(e.target.value)} className={`${input} mt-1`} /></label>
        <label className={label}>Actual result (fill in later)<input value={actual} onChange={(e) => setActual(e.target.value)} className={`${input} mt-1`} placeholder="What happened after a week" /></label>
      </div>
    </Modal>
  );
}

