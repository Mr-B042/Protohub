import { useMemo, useState } from "react";
import {
  AlertTriangle, Bell, Boxes, CalendarClock, CheckCircle2, Clock, MapPin, MessageCircle, Package, PackageCheck, Phone, Search,
  Send, Timer, Truck, Wallet
} from "lucide-react";
import { Donut, Empty, downloadCsv, select } from "../expense-intel/ui";
import PeriodBar, { type TabProps } from "./PeriodBar";
import { CopyButton, FitText, Panel, RatePill, Stat, Tag, card, linkBtn, n0, p1, td, th, waLink, type Tone } from "./kit";
import {
  AGING, REMIT_DAYS, MONTHLY_GRACE_DAYS, STATUS_RULES, agentTable, counted, dayLabel, inRange, isDelivered, isFailed, isOpen, sum,
  type AgentFull, type AgentStatus
} from "./model";

/** Tab 3 of Finance & Accounting: goods and cash with each agent (spec §6 + design). */

const STATUS_TONE: Record<AgentStatus, Tone> = { Healthy: "green", "Follow-up Required": "amber", Overdue: "red", Critical: "red" };
const STATUS_TEXT: Record<AgentStatus, string> = { Healthy: "Good", "Follow-up Required": "Follow Up", Overdue: "Overdue", Critical: "Critical" };
const DETAIL = ["Overview", "Stock", "Orders", "Remittance", "History"] as const;
type Detail = (typeof DETAIL)[number];
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default function AgentsTab({ ctx, stock, exporter, view, setView }: TabProps) {
  const { today, money } = ctx;
  const { period, filter } = view;
  const cp = counted(period, today);
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState("");
  const [detail, setDetail] = useState<Detail>("Overview");

  const rows = useMemo(() => agentTable({ orders: ctx.orders, agents: ctx.agents, stock, period: cp, filter, today, unitCost: ctx.unitCost }),
    [ctx.orders, ctx.agents, ctx.unitCost, stock, cp.from, cp.to, filter, today]);
  const shown = rows.filter((r) => !search || `${r.name} ${r.state}`.toLowerCase().includes(search.toLowerCase()));
  const selId = filter.agentId ?? (rows.some((r) => r.agentId === pick) ? pick : rows[0]?.agentId ?? "");
  const sel = rows.find((r) => r.agentId === selId) ?? null;
  const productName = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.name])), [ctx.products]);

  const T = {
    stock: sum(rows, (r) => r.stockLeft + r.inTransit), delivered: sum(rows, (r) => r.delivered), cash: sum(rows, (r) => r.remitted),
    holding: sum(rows, (r) => r.holding), overdue: sum(rows, (r) => r.overdue), pending: sum(rows, (r) => r.pending), pendingValue: sum(rows, (r) => r.pendingValue),
    due: sum(rows, (r) => r.dueInPeriod), paid: sum(rows, (r) => r.paidInPeriod), placed: sum(rows, (r) => r.placed), revenue: sum(rows, (r) => r.revenue),
    given: sum(rows, (r) => r.given), piecesDelivered: sum(rows, (r) => r.piecesDelivered), returned: sum(rows, (r) => r.returned)
  };
  const remitRate = T.due ? (T.paid / T.due) * 100 : null;
  const placedDelivered = sum(rows, (r) => ((r.rate ?? 0) / 100) * r.placed);
  const overdueAgents = rows.filter((r) => r.overdue > 0).length;

  const remits = useMemo(() => (stock?.recentRemits ?? []).filter((r) => inRange(r.at.slice(0, 10), cp.from, cp.to) && (!filter.agentId || r.agentId === filter.agentId)), [stock, cp.from, cp.to, filter.agentId]);
  const agentName = (id: string | null) => (id ? rows.find((r) => r.agentId === id)?.name ?? ctx.agents.find((a) => a.id === id)?.name ?? "Agent" : "Agent");

  exporter.current = () => downloadCsv(`agent-money-and-stock-${cp.from}-${cp.to}.csv`, [
    ["Agent", "State", "Orders", "Delivered", "Delivery rate %", "Revenue (delivered)", "Cash received", "Cash with agent", "Overdue", "Stock given", "Stock left", "Remittance rate %", "Status"],
    ...rows.map((r) => [r.name, r.state, r.placed, r.delivered, r.rate?.toFixed(1) ?? "", Math.round(r.revenue), Math.round(r.remitted), Math.round(r.holding), Math.round(r.overdue), r.given, r.stockLeft + r.inTransit, r.remitRate?.toFixed(1) ?? "", STATUS_TEXT[r.status]])
  ]);

  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: true, states: true }}
        note={<> · cash is due {REMIT_DAYS} days after delivery ({MONTHLY_GRACE_DAYS} days after month end for monthly agents)</>} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        <Stat icon={Truck} tone="#2563EB" label="Total Agents" value={n0(rows.length)} sub="with orders, cash or stock" />
        <Stat icon={Boxes} tone="#F59E0B" label="Stock with Agents" value={`${n0(T.stock)} pcs`} sub="right now, incl. on the road" />
        <Stat icon={PackageCheck} tone="#16A34A" label="Delivered Orders" value={n0(T.delivered)} />
        <Stat icon={Wallet} tone="#16A34A" label="Cash Received" value={money(T.cash)} sub="remitted in these dates" />
        <Stat icon={Clock} tone="#7C3AED" label="Cash with Agents" value={money(T.holding)} sub="delivered, not yet handed over" />
        <Stat icon={AlertTriangle} tone="#DC2626" label="Overdue Remittance" value={money(T.overdue)} sub={`${overdueAgents} agent${overdueAgents === 1 ? "" : "s"} past the due date`} />
        <Stat icon={Package} tone="#7C3AED" label="Pending Deliveries" value={`${n0(T.pending)} order${T.pending === 1 ? "" : "s"}`} sub={`${money(T.pendingValue)} order value, not cash owed`} />
        <Stat icon={CheckCircle2} tone="#16A34A" label="Remittance Rate" value={p1(remitRate)} sub="cash in ÷ cash due on these deliveries" />
      </div>

      <div className="grid gap-4 min-[1900px]:grid-cols-[minmax(0,1fr)_28rem]">
        <Panel title={<>Agent Performance <span className="font-semibold text-gray-500">(these dates)</span></>} action={
          <label className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search agent…" aria-label="Search agent" className={`${select} !h-9 w-44 pl-8`} /></label>
        }>
          {shown.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[56rem]">
                <thead><tr><th className={th}>Agent / Location</th><th className={th}>Orders</th><th className={th}>Delivered</th><th className={th}>DR</th><th className={th}>Revenue (Delivered)</th><th className={th}>Cash Received</th><th className={th}>Cash with Agent</th><th className={th}>Stock Given</th><th className={th}>Stock Left</th><th className={th}>Remittance Rate</th><th className={th}>Status</th></tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.agentId} onClick={() => setPick(r.agentId)} className={`cursor-pointer border-t border-gray-100 dark:border-slate-800 ${r.agentId === selId ? "bg-violet-50/70 dark:bg-violet-500/10" : "hover:bg-gray-50 dark:hover:bg-slate-800/50"}`}>
                      <td className={td}><span className="flex items-center gap-2"><MapPin className="h-4 w-4 shrink-0 text-gray-400" /><span><b className="block">{r.name}</b><span className="text-[11.5px] text-gray-500">{r.state || "—"}</span></span></span></td>
                      <td className={td}>{n0(r.placed)}</td><td className={td}>{n0(r.delivered)}</td><td className={td}><RatePill rate={r.rate} /></td>
                      <td className={td}>{money(r.revenue)}</td><td className={td}>{money(r.remitted)}</td>
                      <td className={`${td} ${r.holding ? "font-bold !text-rose-700" : ""}`}>{money(r.holding)}</td>
                      <td className={td}>{n0(r.given)}</td><td className={td}>{n0(r.stockLeft + r.inTransit)}</td>
                      <td className={`${td} font-bold ${(r.remitRate ?? 100) >= STATUS_RULES.followUpRate ? "!text-emerald-700" : "!text-amber-700"}`}>{p1(r.remitRate)}</td>
                      <td className={td}><Tag tone={STATUS_TONE[r.status]}>{STATUS_TEXT[r.status]}</Tag></td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10">
                    <td className={`${td} font-black`}>Total</td><td className={td}>{n0(T.placed)}</td><td className={td}>{n0(T.delivered)}</td><td className={td}>{p1(T.placed ? (placedDelivered / T.placed) * 100 : null)}</td>
                    <td className={td}>{money(T.revenue)}</td><td className={td}>{money(T.cash)}</td><td className={td}>{money(T.holding)}</td><td className={td}>{n0(T.given)}</td><td className={td}>{n0(T.stock)}</td><td className={td}>{p1(remitRate)}</td><td className={td} />
                  </tr>
                </tbody>
              </table>
            </div>
          ) : <Empty>{rows.length ? "No agent matches that search." : "No agent had orders, cash or stock in these dates."}</Empty>}
          <p className="m-0 mt-2 text-[11.5px] text-gray-500">Status: Good = nothing held and {STATUS_RULES.followUpRate}%+ remitted · Follow Up = holding cash not yet due, or under {STATUS_RULES.followUpRate}% · Overdue = cash past its due date · Critical = overdue {STATUS_RULES.criticalDays}+ days or under {STATUS_RULES.criticalRate}% remitted.</p>
        </Panel>

        {sel ? <AgentDetail key={sel.agentId} a={sel} ctx={ctx} stock={stock} cp={cp} detail={detail} setDetail={setDetail} productName={productName} remits={remits.filter((r) => r.agentId === sel.agentId)} /> : <Empty>Pick an agent to see their details.</Empty>}
      </div>

      <div className="grid gap-4 md:grid-cols-2 min-[1900px]:grid-cols-4">
        <Panel title={<>Stock by Agent <span className="font-semibold text-gray-500">({filter.productId ? productName.get(filter.productId) : "All Products"})</span></>} action={<button type="button" onClick={ctx.openStock} className={linkBtn}>View Details →</button>}>
          <table className="w-full !min-w-0">
            <thead><tr><th className={th}>Agent</th><th className={th}>Given</th><th className={th}>Delivered</th><th className={th}>Returned</th><th className={th}>Left</th></tr></thead>
            <tbody>
              {rows.filter((r) => r.given || r.stockLeft || r.inTransit || r.piecesDelivered).slice(0, 8).map((r) => (
                <tr key={r.agentId} className="border-t border-gray-100 dark:border-slate-800"><td className={`${td} font-bold`}>{r.name}</td><td className={td}>{n0(r.given)}</td><td className={td}>{n0(r.piecesDelivered)}</td><td className={td}>{n0(r.returned)}</td><td className={td}>{n0(r.stockLeft + r.inTransit)}</td></tr>
              ))}
              <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10"><td className={td}>Total</td><td className={td}>{n0(T.given)}</td><td className={td}>{n0(T.piecesDelivered)}</td><td className={td}>{n0(T.returned)}</td><td className={td}>{n0(T.stock)}</td></tr>
            </tbody>
          </table>
          <p className="m-0 mt-2 text-[11px] text-gray-500">Given, delivered and returned are pieces in these dates; Left is right now.</p>
        </Panel>

        <Panel title={<>Remittance Activity <span className="font-semibold text-gray-500">(these dates)</span></>} action={<button type="button" onClick={ctx.openRemittance} className={linkBtn}>View All →</button>}>
          {remits.length ? (
            <ul className="m-0 list-none space-y-3 p-0">
              {remits.slice(0, 6).map((r, i) => {
                const partial = r.expected > 0 && r.amount < r.expected - 1;
                return (
                  <li key={i} className="flex gap-3">
                    {partial ? <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />}
                    <span className="min-w-0 text-[13px]">
                      <b className="text-gray-900 dark:text-slate-50">{agentName(r.agentId)} – {partial ? "Partial" : "Remitted"} {money(r.amount)}</b>
                      {partial && <span className="font-semibold text-rose-600"> (Balance: {money(r.expected - r.amount)})</span>}
                      <span className="block text-[11.5px] text-gray-500">{when(r.at)}{r.by ? ` · recorded by ${r.by}` : ""}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : <Empty>No cash recorded as handed over in these dates.</Empty>}
        </Panel>

        <Panel title={<>Pending Deliveries <span className="font-semibold text-gray-500">({n0(T.pending)} orders)</span></>} action={<button type="button" onClick={ctx.openOrders} className={linkBtn}>View All →</button>}>
          {T.pending ? (
            <table className="w-full !min-w-0">
              <thead><tr><th className={th}>Agent</th><th className={th}>Orders</th><th className={th}>Est. Value</th><th className={th}>Oldest</th></tr></thead>
              <tbody>{[...rows].filter((r) => r.pending).sort((a, b) => b.pending - a.pending).slice(0, 6).map((r) => (
                <tr key={r.agentId} className="border-t border-gray-100 dark:border-slate-800"><td className={`${td} font-bold`}>{r.name}</td><td className={td}>{n0(r.pending)}</td><td className={td}>{money(r.pendingValue)}</td>
                  <td className={td}><Tag tone={(r.oldestPendingDays ?? 0) > 5 ? "red" : "amber"}>{r.oldestPendingDays ?? 0} day{(r.oldestPendingDays ?? 0) === 1 ? "" : "s"}</Tag></td></tr>
              ))}</tbody>
            </table>
          ) : <Empty>No orders waiting with agents.</Empty>}
          <p className="m-0 mt-2 text-[11px] text-gray-500">Orders with an agent and not yet delivered, from any date. Their value is not cash owed until delivered.</p>
        </Panel>

        <Panel title={<span className="inline-flex items-center gap-2 text-rose-700"><Bell className="h-4 w-4" />Agent Alerts &amp; Actions</span>} className="!bg-rose-50/30">
          <ul className="m-0 list-none space-y-3 p-0 text-[13px]">
            {T.overdue > 0 && <AlertLine icon={AlertTriangle} tone="text-rose-600" title={`${money(T.overdue)} overdue remittance`} text={`(${overdueAgents} agent${overdueAgents === 1 ? "" : "s"}) – follow up today.`} />}
            {T.pending > 0 && <AlertLine icon={Clock} tone="text-amber-500" title={`${n0(T.pending)} orders pending delivery`} text={`(${money(T.pendingValue)}) – track with agents.`} />}
            {T.stock > 0 && <AlertLine icon={Boxes} tone="text-blue-600" title={`${n0(T.stock)} pcs still with agents`} text="– watch stock movement." />}
            <AlertLine icon={CheckCircle2} tone={(remitRate ?? 100) >= STATUS_RULES.followUpRate ? "text-emerald-600" : "text-amber-500"} title={`Remittance rate: ${p1(remitRate)}`}
              text={`Target: ≥ ${STATUS_RULES.followUpRate}%${remitRate !== null && remitRate < STATUS_RULES.followUpRate ? ` (${(STATUS_RULES.followUpRate - remitRate).toFixed(1)}% gap)` : ""}.`} />
          </ul>
        </Panel>
      </div>
    </div>
  );
}

function AlertLine({ icon: I, tone, title, text }: { icon: typeof Bell; tone: string; title: string; text: string }) {
  return <li className="flex gap-3"><I className={`mt-0.5 h-5 w-5 shrink-0 ${tone}`} /><span><b className="text-gray-900 dark:text-slate-50">{title}</b> <span className="text-gray-600 dark:text-slate-400">{text}</span></span></li>;
}

function AgentDetail({ a, ctx, stock, cp, detail, setDetail, productName, remits }: {
  a: AgentFull; ctx: TabProps["ctx"]; stock: TabProps["stock"]; cp: { from: string; to: string }; detail: Detail; setDetail: (d: Detail) => void;
  productName: Map<string, string>; remits: NonNullable<TabProps["stock"]>["recentRemits"];
}) {
  const { money, today } = ctx;
  const phone = a.phone || a.whatsapp;
  const wa = a.whatsapp || a.phone;
  const remind = waLink(wa, `Hello ${a.name}, a quick reminder from Protohub: please send the cash for delivered orders (${money(a.holding)} outstanding${a.overdue ? `, ${money(a.overdue)} of it past due` : ""}). Thank you.`);
  const request = waLink(wa, `Hello ${a.name}, please remit ${money(a.overdue || a.holding)} for delivered orders today and send the payment proof. Thank you.`);
  const hubs = (stock?.hubs ?? []).filter((h) => h.agentId === a.agentId && (h.quantity || h.inTransit));
  const mine = ctx.orders.filter((o) => o.agentId === a.agentId);
  const inP = mine.filter((o) => inRange(o.createdKey, cp.from, cp.to));
  const counts = { Assigned: inP.length, Pending: inP.filter(isOpen).length, Delivered: inP.filter(isDelivered).length, "Failed / Cancelled": inP.filter(isFailed).length, Returned: inP.filter((o) => o.status === "Returned").length };
  const history = [
    ...(stock?.agentMoves ?? []).filter((m) => m.agentId === a.agentId && m.date <= today).map((m) => ({ day: m.date, text: [m.received && `received ${n0(m.received)} pcs`, m.delivered && `delivered ${n0(m.delivered)} pcs`, m.returned && `returned ${n0(m.returned)} pcs`, m.sentOut && `sent out ${n0(m.sentOut)} pcs`].filter(Boolean).join(", ") + ` · ${productName.get(m.productId) ?? "product"}` })),
    ...(stock?.recentRemits ?? []).filter((r) => r.agentId === a.agentId).map((r) => ({ day: r.at.slice(0, 10), text: `remitted ${money(r.amount)}` }))
  ].filter((h) => h.text.trim()).sort((x, y) => y.day.localeCompare(x.day)).slice(0, 25);
  const action = "!min-h-0 flex w-full items-center gap-2 rounded-xl border border-violet-100 bg-white px-3 py-2 text-[12.5px] font-bold text-violet-700 hover:bg-violet-50 dark:border-slate-700 dark:bg-slate-900 disabled:opacity-50";
  return (
    <section className={`${card} min-w-0 p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2"><h3 className="m-0 text-[16px] font-extrabold text-gray-900 dark:text-slate-50">Agent Details – {a.name}</h3><Tag tone={STATUS_TONE[a.status]}>{STATUS_TEXT[a.status]}</Tag></div>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-3 text-[12.5px] text-gray-600"><span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{a.state || "—"}</span>{phone && <span className="inline-flex select-text items-center gap-1"><Phone className="h-3.5 w-3.5" />{phone}<CopyButton raw value={phone.replace(/\s/g, "")} label="phone number" className="ml-1 !h-6" /></span>}{a.monthly && <Tag tone="blue">Pays monthly</Tag>}</p>
        </div>
      </div>
      <div className="my-3 flex flex-wrap gap-1.5">{DETAIL.map((t) => <button key={t} type="button" onClick={() => setDetail(t)} className={`!min-h-0 h-8 rounded-lg px-3 text-[12.5px] font-bold ${detail === t ? "bg-violet-600 text-white" : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}>{t}</button>)}</div>
      {detail === "Overview" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4">
            <Donut size={128} center={p1(a.remitRate)} sub="Remitted" data={[{ name: "Remitted", value: a.paidInPeriod, color: "#16A34A" }, { name: "Not yet", value: Math.max(0, a.dueInPeriod - a.paidInPeriod), color: "#E5E7EB" }]} />
            <dl className="m-0 grid min-w-[13rem] flex-1 grid-cols-2 gap-2 md:grid-cols-4">
              {([["Orders", n0(a.placed), ""], ["Delivered", n0(a.delivered), ""], ["Revenue (Delivered)", money(a.revenue), ""], ["Cash Received", money(a.remitted), "text-emerald-700"], ["Cash with Agent", money(a.holding), a.holding ? "text-rose-600" : ""], ["Overdue", money(a.overdue), a.overdue ? "text-rose-600" : ""], ["Stock Given", `${n0(a.given)} pcs`, ""], ["Stock Left", `${n0(a.stockLeft + a.inTransit)} pcs`, ""]] as const).map(([k, v, tone]) => (
                <div key={k} className="min-w-0 rounded-xl bg-gray-50 px-2.5 py-2 dark:bg-slate-800/60"><dt className="text-[11px] font-semibold text-gray-500">{k}</dt><dd className="m-0"><FitText max={15} className={`font-black text-gray-900 dark:text-slate-50 ${tone}`}>{v}</FitText></dd></div>
              ))}
            </dl>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {phone ? <a href={`tel:${phone}`} className={action}><Phone className="h-4 w-4 shrink-0" />Call Agent</a> : <button type="button" disabled className={action}><Phone className="h-4 w-4 shrink-0" />No phone saved</button>}
            <a href={remind || undefined} target="_blank" rel="noreferrer" aria-disabled={!remind} className={`${action} ${remind ? "" : "pointer-events-none opacity-50"}`}><MessageCircle className="h-4 w-4 shrink-0" />Send Reminder</a>
            <a href={request || undefined} target="_blank" rel="noreferrer" aria-disabled={!request || !a.holding} className={`${action} ${request && a.holding ? "" : "pointer-events-none opacity-50"}`}><Send className="h-4 w-4 shrink-0" />Request Remittance</a>
            <button type="button" onClick={ctx.openWaybills} className={action}><CalendarClock className="h-4 w-4 shrink-0" />Schedule Pickup</button>
          </div>
        </div>
      )}
      {detail === "Stock" && (hubs.length ? (
        <table className="w-full !min-w-0"><thead><tr><th className={th}>Product</th><th className={th}>At the hub</th><th className={th}>On the road</th><th className={th}>Value at cost</th></tr></thead>
          <tbody>{hubs.map((h, i) => <tr key={i} className="border-t border-gray-100 dark:border-slate-800"><td className={`${td} font-bold`}>{productName.get(h.productId) ?? "Product"}</td><td className={td}>{n0(h.quantity)}</td><td className={td}>{n0(h.inTransit)}</td><td className={td}>{money((h.quantity + h.inTransit) * ctx.unitCost(h.productId, today))}</td></tr>)}</tbody></table>
      ) : <Empty>This agent holds no stock right now.</Empty>)}
      {detail === "Orders" && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {Object.entries(counts).map(([k, v]) => <div key={k} className="rounded-xl border border-gray-100 p-2.5 dark:border-slate-800"><span className="block text-[11.5px] font-semibold text-gray-600">{k}</span><b className="text-[18px]">{n0(v)}</b></div>)}
          <p className="col-span-full m-0 text-[11.5px] text-gray-500">Orders placed in these dates and assigned to this agent. <button type="button" onClick={ctx.openOrders} className={linkBtn}>Open Orders</button></p>
        </div>
      )}
      {detail === "Remittance" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {AGING.map((k) => <div key={k} className="rounded-xl border border-gray-100 p-2.5 dark:border-slate-800"><span className="block text-[11.5px] font-semibold text-gray-600">{k}</span><b className={`text-[14px] ${k !== "Not yet due" && a.aging[k] ? "text-rose-600" : ""}`}>{money(a.aging[k])}</b></div>)}
          </div>
          {remits.length ? (
            <table className="w-full !min-w-0"><thead><tr><th className={th}>When</th><th className={th}>Amount</th><th className={th}>Expected</th><th className={th}>Recorded by</th></tr></thead>
              <tbody>{remits.map((r, i) => <tr key={i} className="border-t border-gray-100 dark:border-slate-800"><td className={td}>{when(r.at)}</td><td className={`${td} font-bold`}>{money(r.amount)}</td><td className={td}>{r.expected ? money(r.expected) : "—"}</td><td className={td}>{r.by || "—"}</td></tr>)}</tbody></table>
          ) : <Empty>No cash recorded from this agent in these dates.</Empty>}
          <p className="m-0 text-[11.5px] text-gray-500">Owed = delivered order amount − the agent's recorded delivery fee − cash already handed over. Late days count from the due date, not the delivery date.</p>
        </div>
      )}
      {detail === "History" && (history.length ? (
        <ul className="m-0 max-h-72 list-none space-y-2 overflow-y-auto p-0">
          {history.map((h, i) => <li key={i} className="flex gap-3 text-[12.5px]"><Timer className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" /><span><b>{dayLabel(h.day)}</b> · {h.text}</span></li>)}
        </ul>
      ) : <Empty>No stock or cash activity recorded yet.</Empty>)}
    </section>
  );
}

