import { useEffect, useMemo, useState } from "react";
import { ArrowDownCircle, ArrowLeftRight, ArrowUpCircle, BarChart3, CalendarDays, Coins, Landmark, Layers, MapPin, RefreshCcw, Sparkles, Target, Truck, Wallet } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, LabelList, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { cashFlowApi } from "../../lib/api";
import type { CashFlowView } from "../CashFlowPage";
import { Donut, Empty, downloadCsv } from "../expense-intel/ui";
import PeriodBar, { type TabProps } from "./PeriodBar";
import { Panel, Say, Stat, Tag, card, compact, linkBtn, n0, p1, td, th, waLink, type Tone } from "./kit";
import {
  AGING, addDays, agentTable, buckets, counted, daysOf, inRange, isDelivered, isOpen, matches, shortDay, sum, weekday, forecast as buildForecast,
  type AgentFull
} from "./model";

/** Tab 5 of Finance & Accounting: real cash in and out, money still owed, the next 7 days (spec §8 + design). */

type Scenario = "base" | "optimistic" | "conservative";
const AGING_TONE = ["#16A34A", "#F59E0B", "#F97316", "#DC2626", "#991B1B"];
const err = (e: any) => `${e?.message ?? "No answer from the server."} Check your connection and try again.`;

function receivableStatus(a: AgentFull): { text: string; tone: Tone } {
  if (a.holding <= 0) return { text: "Settled", tone: "green" };
  if (a.overdue <= 0) return { text: "On Time", tone: "green" };
  if (a.maxDaysLate <= 3) return { text: "Due", tone: "amber" };
  return { text: "Overdue", tone: "red" };
}

export default function CashTab({ ctx, stock, exporter, view, setView }: TabProps) {
  const { today, money } = ctx;
  const { period, filter } = view;
  const cp = counted(period, today);
  const owner = ctx.role === "Owner";
  const peopleFilter = Boolean(filter.agentId || filter.state || filter.productId);

  // The Cash Flow ledger (Owner only): this period, and the last 14 days for the forecast.
  const [cf, setCf] = useState<CashFlowView | null>(null);
  const [recent, setRecent] = useState<CashFlowView | null>(null);
  const [cfError, setCfError] = useState("");
  useEffect(() => {
    if (!owner || cp.from > cp.to) return;
    let live = true;
    setCfError("");
    cashFlowApi.summary(cp.from, cp.to).then((v) => { if (live) setCf(v); }).catch((e) => { if (live) setCfError(err(e)); });
    return () => { live = false; };
  }, [owner, cp.from, cp.to]);
  useEffect(() => {
    if (!owner) return;
    cashFlowApi.summary(addDays(today, -13), today).then(setRecent).catch((e) => setCfError(err(e)));
  }, [owner, today]);
  const [scenario, setScenario] = useState<Scenario>("base");

  const agents = useMemo(() => agentTable({ orders: ctx.orders, agents: ctx.agents, stock, period: cp, filter, today, unitCost: ctx.unitCost }),
    [ctx.orders, ctx.agents, ctx.unitCost, stock, cp.from, cp.to, filter, today]);
  const prof = useMemo(() => ctx.profit({ period: cp, basis: "calendar", filter }), [ctx, cp.from, cp.to, filter]);

  const remittedIn = (from: string, to: string) => sum((stock?.remitted ?? []).filter((r) => inRange(r.date, from, to) && (!filter.agentId || r.agentId === filter.agentId)), (r) => r.amount);
  const expensesIn = (from: string, to: string) => sum(ctx.expenses.filter((e) => inRange(e.date, from, to) && (!filter.productId || e.productId === filter.productId)), (e) => e.amount);
  const received = filter.state || filter.productId ? sum(agents, (a) => a.remitted) : remittedIn(cp.from, cp.to);
  const withAgents = sum(agents, (a) => a.holding);
  const overdue = sum(agents, (a) => a.overdue);
  const pendingValue = sum(agents, (a) => a.pendingValue);
  const useLedger = owner && cf && !peopleFilter;
  const cashOut = useLedger ? cf!.cashOut : expensesIn(cp.from, cp.to);
  const cashIn = useLedger ? cf!.cashIn : received;
  const net = cashIn - cashOut;
  const revenue = prof.revenue;
  const share = (v: number) => (revenue ? (v / revenue) * 100 : null);
  const aging = AGING.map((k, i) => ({ k, v: sum(agents, (a) => a.aging[k]), color: AGING_TONE[i] }));

  const trend = useMemo(() => {
    const ledger = useLedger ? new Map(cf!.trend.map((t) => [t.day, t])) : null;
    return buckets(period, today).map((b) => {
      const days = daysOf(b.from, b.to);
      const i = ledger ? sum(days, (d) => ledger.get(d)?.cashIn ?? 0) : remittedIn(b.from, b.to);
      const o = ledger ? sum(days, (d) => ledger.get(d)?.cashOut ?? 0) : expensesIn(b.from, b.to);
      return { label: b.label.replace(/^\w+, /, ""), in: Math.round(i), out: Math.round(o), net: Math.round(i - o) };
    });
  }, [useLedger, cf, period.from, period.to, today, stock, ctx.expenses, filter]);

  const byProduct = useMemo(() => {
    const m = new Map<string, { id: string; received: number; withAgents: number; pending: number; revenue: number }>();
    const row = (id: string) => { let r = m.get(id); if (!r) { r = { id, received: 0, withAgents: 0, pending: 0, revenue: 0 }; m.set(id, r); } return r; };
    for (const x of stock?.remittedByProduct ?? []) if (x.productId && inRange(x.date, cp.from, cp.to) && (!filter.productId || x.productId === filter.productId) && !filter.agentId && !filter.state) row(x.productId).received += x.amount;
    for (const o of ctx.orders) {
      if (!o.productId || !matches(o, filter)) continue;
      if (o.owed > 0) row(o.productId).withAgents += o.owed;
      if (isOpen(o) && o.status !== "New") row(o.productId).pending += o.amount;
      if (isDelivered(o) && inRange(o.deliveredKey, cp.from, cp.to)) row(o.productId).revenue += o.amount;
    }
    return [...m.values()].filter((r) => r.received || r.withAgents || r.revenue).sort((a, b) => b.revenue - a.revenue);
  }, [stock, ctx.orders, cp.from, cp.to, filter]);
  const names = useMemo(() => new Map(ctx.products.map((p) => [p.id, p])), [ctx.products]);

  // Next 7 days from the last 14 days (stated on the chart).
  const fc = useMemo(() => {
    const days = daysOf(addDays(today, -13), today);
    const ledger = recent ? new Map(recent.trend.map((t) => [t.day, t])) : null;
    const inflow = days.map((d) => (ledger ? ledger.get(d)?.cashIn ?? 0 : remittedIn(d, d)));
    const outflow = days.map((d) => (ledger ? ledger.get(d)?.cashOut ?? 0 : expensesIn(d, d)));
    return buildForecast({ today, recentIn: inflow, recentOut: outflow, opening: recent ? recent.closingCash : null, scenario });
  }, [recent, today, scenario, stock, ctx.expenses]);
  const fcIn = sum(fc, (d) => d.inflow);

  exporter.current = () => downloadCsv(`cash-flow-and-receivables-${cp.from}-${cp.to}.csv`, [
    ["Agent", "State", "Delivered orders", "Amount due", "Overdue", "Days late", ...AGING, "Status"],
    ...agents.filter((a) => a.holding > 0 || a.delivered).map((a) => [a.name, a.state, a.delivered, Math.round(a.holding), Math.round(a.overdue), a.maxDaysLate, ...AGING.map((k) => Math.round(a.aging[k])), receivableStatus(a).text])
  ]);

  const topHolders = [...agents].filter((a) => a.holding > 0).sort((a, b) => b.holding - a.holding);
  const overdueAgents = agents.filter((a) => a.overdue > 0);

  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: true, states: true }}
        note={useLedger ? <> · cash in and out from the Cash Flow ledger</> : <> · cash in = remittances recorded, cash out = expenses recorded</>} />
      {cfError && <p className="m-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-800"><b>The cash ledger did not load.</b> {cfError} Figures below use recorded remittances and expenses.</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-7">
        <Stat icon={Coins} tone="#7C3AED" label="Total Revenue" value={money(revenue)} sub="(from delivered orders)" />
        <Stat icon={Layers} tone="#16A34A" label="Cash Received" value={money(received)} sub={<span className="text-emerald-700">{p1(share(received))} of revenue</span>} />
        <Stat icon={Wallet} tone="#F59E0B" label="With Agents (Receivable)" value={money(withAgents)} sub={<span className="text-amber-700">{p1(share(withAgents))} of revenue · all dates</span>} />
        <Stat icon={Truck} tone="#2563EB" label="In Transit / Pending" value={money(pendingValue)} sub="order value out for delivery, not cash yet" />
        <Stat icon={RefreshCcw} tone="#7C3AED" label="Total Expenses" value={money(cashOut)} sub={useLedger ? "cash paid out (ledger)" : "(ads, stock, ops, etc.)"} />
        <Stat icon={BarChart3} tone={net >= 0 ? "#16A34A" : "#DC2626"} label="Net Cash Flow" value={money(net)} sub="Cash in – Cash out" />
        <Stat icon={CalendarDays} tone="#7C3AED" label="Cash Balance" value={owner ? (cf ? money(cf.closingCash) : "…") : "Owner only"} sub={owner ? (cf && !cf.openingAnchored ? "no counted opening yet: estimate" : "(at the end of these dates)") : "set in Cash Flow"} />
      </div>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.9fr)]">
        <Panel title={<>Cash Flow Trend <span className="font-semibold text-gray-500">(these dates)</span></>}>
          {trend.length ? (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={trend} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                  <Tooltip formatter={(v: any, k: any) => [money(Number(v)), k === "in" ? "Cash Received" : k === "out" ? "Expenses" : "Net Cash Flow"]} />
                  <Legend formatter={(k) => (k === "in" ? "Cash Received" : k === "out" ? "Expenses (Total)" : "Net Cash Flow")} wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="in" fill="#22C55E" radius={[4, 4, 0, 0]} maxBarSize={22} />
                  <Bar dataKey="out" fill="#A78BFA" radius={[4, 4, 0, 0]} maxBarSize={22} />
                  <Line type="monotone" dataKey="net" stroke="#7C3AED" strokeWidth={2} dot={{ r: 3 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : <Empty>These dates have not happened yet.</Empty>}
        </Panel>
        <Panel title="Cash Flow Summary" sub="Where the revenue of these dates is now">
          <div className="flex flex-wrap items-center gap-4">
            <Donut size={150} center={compact(received)} sub={`Cash Received (${p1(share(received))})`} data={[{ name: "Cash Received", value: received, color: "#16A34A" }, { name: "With Agents", value: withAgents, color: "#F59E0B" }, { name: "In Transit / Pending", value: pendingValue, color: "#A78BFA" }]} />
            <dl className="m-0 min-w-0 flex-1 space-y-2 text-[13px]">
              {([["Cash Received", received, "#16A34A"], ["With Agents (Receivable)", withAgents, "#F59E0B"], ["In Transit / Pending", pendingValue, "#A78BFA"]] as const).map(([k, v, c]) => (
                <div key={k} className="flex items-center justify-between gap-2"><dt className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{k}</dt><dd className="m-0 font-bold">{money(v)} <span className="ml-1 text-[11.5px] font-semibold text-gray-500">{p1(share(v))}</span></dd></div>
              ))}
              <div className="flex justify-between border-t border-gray-100 pt-2 font-bold dark:border-slate-800"><dt>Total Revenue</dt><dd className="m-0">{money(revenue)}</dd></div>
            </dl>
          </div>
          <p className="m-0 mt-2 text-[11px] text-gray-500">Revenue is for these dates; cash with agents and pending are right now, so the parts need not add up to 100%.</p>
        </Panel>
        <Panel title="Money with Agents by Age" sub="Days past the due date, not the delivery date">
          <div className="space-y-1.5">
            {aging.map((a) => (
              <div key={a.k} className="grid grid-cols-[7rem_minmax(0,1fr)_3.5rem] items-center gap-2 rounded-lg px-2 py-1.5 text-[13px]" style={{ background: `${a.color}10` }}>
                <span className="font-semibold" style={{ color: a.color }}>{a.k}</span><b className="text-right">{money(a.v)}</b><span className="text-right text-[12px] font-semibold text-gray-500">{p1(withAgents ? (a.v / withAgents) * 100 : null)}</span>
              </div>
            ))}
            <div className="grid grid-cols-[7rem_minmax(0,1fr)_3.5rem] gap-2 rounded-lg bg-violet-50 px-2 py-2 text-[13px] font-black dark:bg-violet-500/10"><span>Total Outstanding</span><span className="text-right">{money(withAgents)}</span><span className="text-right">100%</span></div>
          </div>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2 xl:[&>*:nth-child(3)]:col-span-2 min-[1900px]:[&>*:nth-child(3)]:col-span-1 min-[1900px]:grid-cols-[minmax(0,1.15fr)_minmax(0,0.8fr)_minmax(0,1.15fr)]">
        <Panel title={<>Receivables by Agent <span className="font-semibold text-gray-500">(money with agents)</span></>} action={<button type="button" onClick={ctx.openRemittance} className={linkBtn}>View All Agents →</button>}>
          {topHolders.length || agents.some((a) => a.delivered) ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem]">
                <thead><tr><th className={th}>Agent / Location</th><th className={th}>Delivered</th><th className={th}>Amount Due</th><th className={th}>Late</th><th className={th}>Status</th><th className={th}>Action</th></tr></thead>
                <tbody>
                  {[...agents].filter((a) => a.holding > 0 || a.delivered).sort((a, b) => b.holding - a.holding).slice(0, 10).map((a) => {
                    const s = receivableStatus(a);
                    const link = waLink(a.whatsapp || a.phone, `Hello ${a.name}, please send ${money(a.holding)} for delivered orders and the payment proof. Thank you.`);
                    return (
                      <tr key={a.agentId} className="border-t border-gray-100 dark:border-slate-800">
                        <td className={td}><span className="flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 text-gray-400" /><b>{a.name}</b></span></td>
                        <td className={td}>{n0(a.delivered)}</td><td className={`${td} font-bold`}>{money(a.holding)}</td>
                        <td className={`${td} ${a.maxDaysLate ? "!text-rose-600 font-bold" : ""}`}>{a.maxDaysLate ? `${a.maxDaysLate} day${a.maxDaysLate === 1 ? "" : "s"}` : "–"}</td>
                        <td className={td}><Tag tone={s.tone}>{s.text}</Tag></td>
                        <td className={td}>{a.holding > 0 && link ? <a href={link} target="_blank" rel="noreferrer" className={`${linkBtn} rounded-lg border border-violet-200 px-2 py-0.5`}>Follow Up</a> : <span className="text-[12px] text-gray-400">{a.holding > 0 ? "No number" : "—"}</span>}</td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10"><td className={td}>Total</td><td className={td}>{n0(sum(agents, (a) => a.delivered))}</td><td className={td}>{money(withAgents)}</td><td className={td} colSpan={3}>{money(overdue)} past due</td></tr>
                </tbody>
              </table>
            </div>
          ) : <Empty>No agent is holding cash.</Empty>}
        </Panel>
        <Panel title={<>Cash Movements <span className="font-semibold text-gray-500">(these dates)</span></>} action={owner ? <button type="button" onClick={() => ctx.toast("Open Operations & Reports › Cash Flow for every transaction.")} className={linkBtn}>View Details →</button> : undefined}>
          <dl className="m-0 space-y-2 text-[13.5px]">
            <Move icon={ArrowDownCircle} tone="text-emerald-600" k="Cash In (Received)" v={money(cashIn)} />
            <Move icon={ArrowUpCircle} tone="text-rose-600" k="Cash Out (Expenses)" v={money(cashOut)} />
            <Move icon={ArrowLeftRight} tone="text-emerald-700" k="Net Cash Flow" v={money(net)} strong />
            <Move icon={Landmark} tone="text-violet-600" k="Opening Cash Balance" v={owner ? (cf ? money(cf.openingCash) : "…") : "Owner only"} />
            <Move icon={Landmark} tone="text-violet-600" k="Closing Cash Balance" v={owner ? (cf ? money(cf.closingCash) : "…") : "Owner only"} />
          </dl>
          {useLedger && (cf!.cashInBreakdown.slices.length > 0 || cf!.cashOutBreakdown.slices.length > 0) && (
            <div className="mt-3 grid gap-3 text-[12px] sm:grid-cols-2">
              {([["Cash in by source", cf!.cashInBreakdown.slices, "text-emerald-700"], ["Cash out by type", cf!.cashOutBreakdown.slices, "text-rose-700"]] as const).map(([title, slices, tone]) => (
                <div key={title}><b className="block text-gray-700 dark:text-slate-300">{title}</b>
                  {slices.slice(0, 6).map((x) => <div key={x.label} className="flex justify-between gap-2"><span className="truncate text-gray-600">{x.label}</span><b className={tone}>{compact(x.amount)}</b></div>)}
                </div>
              ))}
            </div>
          )}
          {peopleFilter && owner && <p className="m-0 mt-2 text-[11.5px] text-gray-500">A filter is on, so cash in and out use the remittances and expenses that match it; balances are the whole business.</p>}
        </Panel>
        <Panel title={<>Cash Flow by Product <span className="font-semibold text-gray-500">(received vs outstanding)</span></>}>
          {byProduct.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem]">
                <thead><tr><th className={th}>Product</th><th className={th}>Received</th><th className={th}>With Agents</th><th className={th}>Pending</th><th className={th}>Revenue</th></tr></thead>
                <tbody>
                  {byProduct.slice(0, 8).map((r) => (
                    <tr key={r.id} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={td}><span className="flex items-center gap-2">{names.get(r.id)?.image ? <img src={names.get(r.id)!.image!} alt="" className="h-6 w-6 rounded object-cover" /> : null}<b className="min-w-[9rem] max-w-[16rem] whitespace-normal leading-snug">{names.get(r.id)?.name ?? "Product"}</b></span></td>
                      <td className={`${td} font-bold !text-emerald-700`}>{money(r.received)}</td><td className={td}>{money(r.withAgents)}</td><td className={td}>{money(r.pending)}</td><td className={td}>{money(r.revenue)}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10"><td className={td}>Total</td><td className={td}>{money(sum(byProduct, (r) => r.received))}</td><td className={td}>{money(sum(byProduct, (r) => r.withAgents))}</td><td className={td}>{money(sum(byProduct, (r) => r.pending))}</td><td className={td}>{money(sum(byProduct, (r) => r.revenue))}</td></tr>
                </tbody>
              </table>
            </div>
          ) : <Empty>No cash or revenue by product in these dates.</Empty>}
          <p className="m-0 mt-2 text-[11px] text-gray-500">Received and revenue are for these dates; with agents and pending are right now. Cash is matched to the order's main product.</p>
        </Panel>
      </div>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title={<>Cash Flow Forecast <span className="font-semibold text-gray-500">(next 7 days)</span></>} action={
          <div className="inline-flex rounded-lg border border-gray-200 p-0.5 dark:border-slate-700">
            {(["conservative", "base", "optimistic"] as const).map((s) => <button key={s} type="button" onClick={() => setScenario(s)} className={`!min-h-0 h-7 rounded-md px-2 text-[11.5px] font-bold capitalize ${scenario === s ? "bg-violet-600 text-white" : "text-gray-600"}`}>{s === "base" ? "Expected" : s}</button>)}
          </div>
        }>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={fc.map((d) => ({ label: `${weekday(d.day)} ${shortDay(d.day)}`, v: Math.round(recent ? d.closing ?? 0 : d.inflow) }))} margin={{ left: 0, right: 8, top: 18 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                <Tooltip formatter={(v: any) => [money(Number(v)), recent ? "Expected cash balance" : "Expected cash in"]} />
                <Bar dataKey="v" fill="#C4B5FD" radius={[6, 6, 0, 0]} maxBarSize={44}><LabelList dataKey="v" position="top" formatter={(v: any) => compact(Number(v))} style={{ fontSize: 11, fontWeight: 700 }} /></Bar>
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <p className="m-0 mt-1 text-[11.5px] text-gray-500">
            {recent ? "Bars = expected cash balance at the end of each day. " : "Bars = expected cash in each day (the cash balance is Owner only). "}
            Assumes each day matches the average of the last 14 days{scenario === "optimistic" ? ", with 20% more in and 10% less out" : scenario === "conservative" ? ", with 20% less in and 10% more out" : ""}. A guide, not a promise: confidence is low when a big payment or stock buy is due.
          </p>
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><BarChart3 className="h-4 w-4 text-emerald-600" />Key Insights</span>} className="!bg-emerald-50/30">
          <ul className="m-0 list-none space-y-2 p-0">
            <Say tone="good">{money(received)} ({p1(share(received))}) of revenue in these dates has come in as cash.</Say>
            {withAgents > 0 && <Say tone="warn">{money(withAgents)} is still with agents{topHolders.length ? ` (mainly ${topHolders.slice(0, 3).map((a) => a.name).join(", ")})` : ""}.</Say>}
            <Say tone={net >= 0 ? "good" : "bad"}>{money(net)} net cash {net >= 0 ? "inflow" : "outflow"} for these dates.</Say>
            {owner && cf && <Say tone={cf.closingCash > 0 ? "good" : "bad"}>Cash balance is {money(cf.closingCash)}{cf.openingAnchored ? "" : " (estimate: no counted opening balance yet)"}.</Say>}
          </ul>
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><Target className="h-4 w-4 text-violet-600" />Recommended Actions</span>} className="!bg-violet-50/30">
          <ul className="m-0 list-none space-y-2 p-0">
            {overdue > 0 && <Say tone="bad">Follow up on {money(overdue)} overdue remittance ({overdueAgents.length} agent{overdueAgents.length === 1 ? "" : "s"}).</Say>}
            <Say tone="info">Keep weekly cash received at 70%+ of revenue (now {p1(share(received))}).</Say>
            {overdueAgents.length > 0 && <Say tone="warn">Collect from {overdueAgents.sort((a, b) => b.overdue - a.overdue).slice(0, 2).map((a) => a.name).join(" and ")} first today.</Say>}
            <Say tone="info">Expected cash in over the next 7 days: about {money(fcIn)} at the recent pace.</Say>
          </ul>
        </Panel>
      </div>
      <p className="m-0 text-[11.5px] text-gray-500"><Sparkles className="mr-1 inline h-3.5 w-3.5" />Stock buys appear as cash out when paid, not as a loss. Product cost is taken off profit only when goods are delivered.</p>
    </div>
  );
}

function Move({ icon: I, tone, k, v, strong }: { icon: typeof Landmark; tone: string; k: string; v: string; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 ${strong ? "bg-emerald-50 dark:bg-emerald-500/10" : `${card} !rounded-xl !shadow-none`}`}>
      <dt className="flex items-center gap-2 font-semibold text-gray-700 dark:text-slate-300"><I className={`h-5 w-5 ${tone}`} />{k}</dt><dd className={`m-0 font-black ${strong ? "text-emerald-700" : "text-gray-900 dark:text-slate-50"}`}>{v}</dd>
    </div>
  );
}
