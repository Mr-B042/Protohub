import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Bar as RBar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CheckCircle2, ChevronDown, ChevronRight, Layers, Trophy, Users, Wallet } from "lucide-react";
import { Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, card, monthLabel, td, th, weekLabel, type PeriodKey, type Status } from "./kit";
import FineSwitches from "./FineSwitches";

/**
 * Staff Bonuses (Owner, Bright's design, 7 Dec 2026): what every person earned
 * for the week, from the same figures each person's own My Bonuses page and
 * the weekly report use. Monthly bonuses (Recovery, Sales Closer) sit below.
 */

export type StaffRole = "Sales Rep" | "Head of Sales" | "Manager" | "Logistics";
/** One order on a rep's weekly report, as the report pays it. */
export type StaffOrderLine = { id: string; customer: string; product: string; type: string; delivered: boolean; status: string; amount: number; base: number; upsell: number; crossSell: number; bonus: number; note?: string };
/** A rep's full week, straight from their weekly report, plus their challenges. */
export type StaffRepDetail = {
  orders: number; delivered: number; rate: number; upsellOrders: number; crossSellOrders: number;
  base: number; upsell: number; crossSell: number; delivery: number; review: number; corrections: number;
  rateCut: number; rateCutLabel?: string; fines: number; payoutChange: number; final: number;
  /** Paid on the new bonus rules (weeks from 3 Jan 2027). */
  newRules?: boolean;
  lines: StaffOrderLine[];
  challenges: Array<{ id: string; product: string; from: string; to: string; placed: number; delivered: number; rate: number | null; tierPercent: number; earned: number; payable: number; paid: boolean }>;
  team: { challenge: string; sellTo: string; teamName: string; teamColor: string; teamPoints: number; rivals: Array<{ name: string; points: number; color: string }>; points: number; orders: number; upsells: number; crossSells: number; pending: number } | null;
};
export type StaffRow = {
  key: string; name: string; role: StaffRole; roleLabel: string; weekStart: string; weekEnd: string;
  earned: number; takenOff: number; paid: number; status: Status; statusLabel?: string; onView: () => void;
  /** Sales reps only: the full breakdown shown when the row is opened. */
  detail?: StaffRepDetail;
};
export type StaffMonthRow = { key: string; name: string; role: "Recovery" | "Sales Closer"; month: string; amount: number; status: Status; statusLabel?: string; note?: string; onView: () => void };
/** The role tabs for opening one person's own My Bonuses page. */
export type StaffTab = "Sales Rep" | "Head of Sales" | "Manager" | "Logistics" | "Recovery" | "Sales Closer";
export type StaffPerson = { id: string; name: string; tab: StaffTab; sub?: string };
export type StaffChartWeek = { weekStart: string; salesReps: number; headOfSales: number; manager: number; logistics: number; sharePct: number | null };

type Props = {
  money: (value: number) => string;
  onToast?: (message: string) => void;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  weekText: string; branchName: string;
  rows: StaffRow[];
  people: StaffPerson[];
  onOpenPerson: (id: string, tab: StaffTab) => void;
  monthRows: StaffMonthRow[];
  onOpenOrder: (orderId: string) => void;
  paidThisMonth: number;
  chart: StaffChartWeek[];
  loading: boolean; error: string; onRetry: () => void;
  /** New bonus rules side by side (Owner preview, 2 Jan 2027). */
  preview?: ReactNode;
};

const ROLES: Array<"All" | StaffRole> = ["All", "Sales Rep", "Head of Sales", "Manager", "Logistics"];
const STATUS_FILTER = ["All", "Waiting", "Approved", "Paid"] as const;
const COLORS = { salesReps: "#8B5CF6", headOfSales: "#3B82F6", manager: "#F59E0B", logistics: "#FACC15" };
const waiting = (s: Status) => s === "pending" || s === "earning" || s === "held" || s === "not_sent";

const TABS: StaffTab[] = ["Sales Rep", "Head of Sales", "Manager", "Logistics", "Recovery", "Sales Closer"];

const sign = (v: number, money: (v: number) => string) => (v < 0 ? `−${money(-v)}` : money(v));

function RepBreakdown({ d, money, onOpenOrder }: { d: StaffRepDetail; money: (v: number) => string; onOpenOrder: (id: string) => void }) {
  const lines: Array<[string, number, string?]> = [
    ...(d.newRules
      ? [["Profit share (new rules)", d.base], ["Add-on share (new rules)", d.crossSell]] as Array<[string, number]>
      : [["Base bonus", d.base], ["Upgrades (upsell)", d.upsell], ["Add-ons (cross-sell)", d.crossSell]] as Array<[string, number]>),
    ...(d.delivery ? [["Weekly delivery bonus", d.delivery] as [string, number]] : []),
    ...(d.review ? [["Customer reviews", d.review] as [string, number]] : []),
    ...(d.corrections ? [["Bonus corrections", d.corrections] as [string, number]] : []),
    ...(d.rateCut ? [[d.newRules ? "8% limit" : "Delivery-rate cut", -d.rateCut, d.newRules ? undefined : d.rateCutLabel] as [string, number, string?]] : []),
    ...(d.fines ? [["Fines", -d.fines] as [string, number]] : []),
    ...(d.payoutChange ? [["Manager's change", d.payoutChange] as [string, number]] : [])
  ];
  const sub = "m-0 mb-2 text-[13px] font-extrabold text-gray-800 dark:text-slate-200";
  return (
    <div className="space-y-4 bg-violet-50/40 px-4 py-4 dark:bg-slate-800/30">
      <div className="flex flex-wrap gap-2 text-[12.5px]">
        {[["Orders", d.orders], ["Delivered", `${d.delivered} (${d.rate}%)`], ["Upgrade orders", d.upsellOrders], ["Add-on orders", d.crossSellOrders]].map(([l, v]) => (
          <span key={String(l)} className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 dark:border-slate-700 dark:bg-slate-900"><span className="text-gray-500">{l}:</span> <b>{v}</b></span>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
          <p className={sub}>How the bonus adds up</p>
          {lines.map(([l, v, note]) => (
            <div key={l} className="flex items-baseline justify-between gap-2 py-0.5 text-[13px]">
              <span className="text-gray-600 dark:text-slate-400">{l}{note ? <span className="block text-[11px] text-gray-400">{note}</span> : null}</span>
              <b className={`shrink-0 whitespace-nowrap ${v < 0 ? "text-rose-600" : ""}`}>{sign(v, money)}</b>
            </div>
          ))}
          <div className="mt-1 flex justify-between border-t border-gray-200 pt-1.5 text-[14px] font-black dark:border-slate-700"><span>= To pay</span><span className="text-emerald-700">{money(d.final)}</span></div>
        </div>
        <div className="min-w-0 rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
          <p className={sub}>Orders and who they were sold to ({d.lines.length})</p>
          {d.lines.length ? (
            <div className="max-h-[360px] overflow-auto">
              <table className="w-full !min-w-0">
                <thead className="sticky top-0 bg-gray-50 dark:bg-slate-800">
                  <tr><th className={th}>Order #</th><th className={th}>Customer</th><th className={th}>Product</th><th className={th}>Type</th><th className={th}>Status</th><th className={`${th} text-right`}>Amount</th><th className={`${th} text-right`}>Base</th><th className={`${th} text-right`}>Upgrade</th><th className={`${th} text-right`}>Add-on</th><th className={`${th} text-right`}>Bonus</th></tr>
                </thead>
                <tbody>
                  {d.lines.map((o) => (
                    <tr key={o.id} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={td}><button type="button" onClick={() => onOpenOrder(o.id)} className="!min-h-0 font-semibold text-[#7C3AED] hover:underline">#{o.id}</button></td>
                      <td className={td}>{o.customer || "—"}</td>
                      <td className={`${td} text-[12.5px]`}>{o.product}</td>
                      <td className={`${td} text-[12px]`}>{o.type === "Standard" ? <span className="text-gray-500">Main</span> : <span className="rounded bg-violet-100 px-1.5 py-0.5 font-bold text-violet-700">{o.type}</span>}</td>
                      <td className={`${td} text-[12px]`}>{o.delivered ? <span className="font-bold text-emerald-700">Delivered</span> : <span className="text-gray-500">{o.status}</span>}</td>
                      <td className={`${td} text-right`}>{money(o.amount)}</td>
                      <td className={`${td} text-right`}>{o.base ? money(o.base) : "—"}</td>
                      <td className={`${td} text-right`}>{o.upsell ? money(o.upsell) : "—"}</td>
                      <td className={`${td} text-right`}>{o.crossSell ? money(o.crossSell) : "—"}</td>
                      <td className={`${td} text-right font-bold`}>{o.bonus ? money(o.bonus) : "—"}{o.note ? <span className="block text-[11px] font-medium text-amber-700">{o.note}</span> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty>No orders on this week's report.</Empty>}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
          <p className={sub}>Monthly product challenges</p>
          {d.challenges.length ? (
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800"><tr><th className={th}>Product</th><th className={`${th} text-right`}>Sold</th><th className={`${th} text-right`}>Delivered</th><th className={`${th} text-right`}>Earned</th><th className={`${th} text-right`}>Will pay</th></tr></thead>
              <tbody>
                {d.challenges.map((c) => (
                  <tr key={c.id} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={td}><b>{c.product}</b><span className="block text-[11px] text-gray-500">{weekLabel(c.from, c.to)}</span></td>
                    <td className={`${td} text-right`}>{c.placed}</td>
                    <td className={`${td} text-right`}>{c.delivered}{c.rate !== null ? <span className="block text-[11px] text-gray-500">{c.rate}% rate</span> : null}</td>
                    <td className={`${td} text-right`}>{money(c.earned)}</td>
                    <td className={`${td} text-right font-bold text-emerald-700`}>{money(c.payable)}<span className="block text-[11px] font-medium text-gray-500">{c.paid ? "Paid" : `${c.tierPercent}% of earned`}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty>No product challenge for this rep in this period.</Empty>}
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
          <p className={sub}>Team challenge</p>
          {d.team ? (
            <div className="space-y-2 text-[13px]">
              <p className="m-0"><Trophy className="mr-1 inline h-4 w-4 text-amber-500" /><b>{d.team.challenge}</b> <span className="text-gray-500">· ends {new Date(`${d.team.sellTo}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</span></p>
              {[{ name: `${d.team.teamName} (their team)`, points: d.team.teamPoints, color: d.team.teamColor }, ...d.team.rivals].map((t) => (
                <div key={t.name} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} /><span className="flex-1">{t.name}</span><b>{t.points} pts</b></div>
              ))}
              <div className="grid grid-cols-4 gap-2 pt-1 text-center">
                {[["Their points", d.team.points], ["Orders", d.team.orders], ["Upgrades / add-ons", `${d.team.upsells} / ${d.team.crossSells}`], ["Waiting", d.team.pending]].map(([l, v]) => (
                  <div key={String(l)} className="rounded-lg bg-violet-50 px-1 py-1.5 dark:bg-slate-800"><p className="m-0 text-[11px] text-gray-500">{l}</p><p className="m-0 text-[15px] font-black">{v}</p></div>
                ))}
              </div>
            </div>
          ) : <Empty>Not in a running team challenge.</Empty>}
        </div>
      </div>
    </div>
  );
}

export default function StaffBonuses(p: Props) {
  const { money } = p;
  const [tab, setTab] = useState<StaffTab>("Sales Rep");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const tabPeople = p.people.filter((x) => x.tab === tab);
  const [role, setRole] = useState<(typeof ROLES)[number]>("All");
  const [status, setStatus] = useState<(typeof STATUS_FILTER)[number]>("All");
  const rows = useMemo(() => p.rows.filter((r) => (role === "All" || r.role === role)
    && (status === "All" || (status === "Waiting" ? waiting(r.status) : status === "Paid" ? r.status === "paid" : r.status === "approved"))), [p.rows, role, status]);
  const toPay = rows.reduce((s, r) => s + r.paid, 0);
  const takenOff = rows.reduce((s, r) => s + r.takenOff, 0);
  const waitingCount = new Set(rows.filter((r) => waiting(r.status)).map((r) => r.name)).size;
  const chart = p.chart.map((w) => ({ ...w, label: new Date(`${w.weekStart}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) }));
  const select = "!min-h-0 rounded-lg border border-gray-200 bg-white px-2 py-1 text-[13px] font-semibold dark:border-slate-700 dark:bg-slate-900";

  return (
    <div className="space-y-4">
      <PageHead title="Staff Bonuses" sub="What every person earned, week by week" />
      <FineSwitches onToast={p.onToast} />
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "last_4", "this_month", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <div className="flex flex-wrap items-center gap-4 text-[13px] text-gray-600">
        <label className="inline-flex items-center gap-2">Role:
          <select className={select} value={role} onChange={(e) => setRole(e.target.value as typeof role)}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        </label>
        <span className="inline-flex items-center gap-2">Branch: <b className="text-gray-800 dark:text-slate-200">{p.branchName}</b> <span className="text-[12px] text-gray-400">(change it with the branch picker at the top)</span></span>
        <label className="inline-flex items-center gap-2">Status:
          <select className={select} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>{STATUS_FILTER.map((s) => <option key={s}>{s}</option>)}</select>
        </label>
      </div>
      <LoadState loading={p.loading && !p.rows.length} error={p.error} onRetry={p.onRetry} />

      <section className={`${card} p-4`}>
        <p className="m-0 text-[15px] font-extrabold text-gray-900 dark:text-white">See one person's bonus page</p>
        <p className="m-0 mt-0.5 text-[12.5px] text-gray-500">Pick a role, then a person. Their own My Bonuses page opens as they see it (view only). Leave "View as" at the top to come back here.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {TABS.map((t) => {
            const count = p.people.filter((x) => x.tab === t).length;
            return (
              <button key={t} type="button" onClick={() => setTab(t)}
                className={`!min-h-0 rounded-full border px-3.5 py-1.5 text-[13px] font-bold ${tab === t ? "border-[#7C3AED] bg-[#7C3AED] text-white" : "border-gray-200 bg-white text-gray-700 hover:border-violet-300"}`}>
                {t} <span className={tab === t ? "text-violet-200" : "text-gray-400"}>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {tabPeople.length ? tabPeople.map((x) => (
            <button key={`${x.tab}-${x.id}`} type="button" onClick={() => p.onOpenPerson(x.id, x.tab)}
              className="!min-h-0 inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-left hover:border-violet-400 hover:bg-violet-50/50">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-violet-100 text-[12px] font-black text-violet-700">{x.name.slice(0, 1).toUpperCase()}</span>
              <span><span className="block text-[13.5px] font-bold text-gray-900 dark:text-white">{x.name}</span>{x.sub ? <span className="block text-[11.5px] text-gray-500">{x.sub}</span> : null}</span>
            </button>
          )) : <p className="m-0 text-[13px] text-gray-500">Nobody in this branch has this role.</p>}
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { icon: Wallet, tone: "#16A34A", label: `Total to pay · ${p.weekText.toLowerCase()}`, value: money(toPay) },
          { icon: Layers, tone: "#DC2626", label: "Taken off", value: money(takenOff) },
          { icon: Users, tone: "#D97706", label: "Waiting for approval", value: `${waitingCount} ${waitingCount === 1 ? "person" : "people"}` },
          { icon: CheckCircle2, tone: "#16A34A", label: "Paid this month", value: money(p.paidThisMonth) }
        ].map((k) => (
          <section key={k.label} className={`${card} flex items-center gap-3 p-4`}>
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: `${k.tone}1A`, color: k.tone }}><k.icon className="h-5 w-5" /></span>
            <div><p className="m-0 text-[12.5px] font-semibold text-gray-600">{k.label}</p><p className="m-0 text-[22px] font-black text-gray-900 dark:text-white">{k.value}</p></div>
          </section>
        ))}
      </div>

      <Panel title={`Weekly bonuses · ${p.weekText}`} sub="Open a sales rep to see every order, the customer it was sold to, and their challenges."
        action={rows.some((r) => r.detail) ? (
          <button type="button" onClick={() => setOpen((cur) => (rows.filter((r) => r.detail).every((r) => cur.has(r.key)) ? new Set() : new Set(rows.filter((r) => r.detail).map((r) => r.key))))}
            className="!min-h-0 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[12.5px] font-bold text-violet-700">
            {rows.filter((r) => r.detail).every((r) => open.has(r.key)) ? "Close all breakdowns" : "Open all breakdowns"}
          </button>
        ) : undefined}>
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Name</th><th className={th}>Role</th><th className={th}>Week</th><th className={`${th} text-right`}>Base</th><th className={`${th} text-right`}>Upgrades</th><th className={`${th} text-right`}>Add-ons</th><th className={`${th} text-right`}>Earned</th><th className={`${th} text-right`}>Taken off</th><th className={`${th} text-right`}>To pay</th><th className={th}>Status</th><th className={th} /></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const isOpen = open.has(r.key);
                  return (
                    <Fragment key={r.key}>
                      <tr className={`border-t border-gray-100 dark:border-slate-800 ${r.detail ? "cursor-pointer hover:bg-violet-50/40" : ""} ${isOpen ? "bg-violet-50/60" : ""}`} onClick={r.detail ? () => toggle(r.key) : undefined}>
                        <td className={td}><span className="inline-flex items-center gap-2 font-semibold">{r.detail ? (isOpen ? <ChevronDown className="h-4 w-4 text-[#7C3AED]" /> : <ChevronRight className="h-4 w-4 text-gray-400" />) : <span className="w-4" />}<span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-100 text-[11px] font-black text-violet-700">{r.name.slice(0, 1).toUpperCase()}</span>{r.name}</span></td>
                        <td className={`${td} text-[12.5px] text-gray-600`}>{r.roleLabel}</td>
                        <td className={`${td} whitespace-nowrap`}>{weekLabel(r.weekStart, r.weekEnd)}</td>
                        <td className={`${td} text-right`}>{r.detail ? money(r.detail.base) : "—"}</td>
                        <td className={`${td} text-right`}>{r.detail ? <>{money(r.detail.upsell)}<span className="block text-[11px] text-gray-500">{r.detail.upsellOrders} orders</span></> : "—"}</td>
                        <td className={`${td} text-right`}>{r.detail ? <>{money(r.detail.crossSell)}<span className="block text-[11px] text-gray-500">{r.detail.crossSellOrders} orders</span></> : "—"}</td>
                        <td className={`${td} text-right`}>{money(r.earned)}</td>
                        <td className={`${td} text-right ${r.takenOff ? "font-semibold text-rose-600" : "text-gray-500"}`}>{r.takenOff ? `−${money(r.takenOff)}` : money(0)}</td>
                        <td className={`${td} text-right font-bold`}>{money(r.paid)}</td>
                        <td className={td}><StatusPill status={r.status} label={r.statusLabel} /></td>
                        <td className={`${td} whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                          {r.detail ? <button type="button" onClick={() => toggle(r.key)} className="!min-h-0 mr-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1 text-[12.5px] font-bold text-violet-700">{isOpen ? "Hide" : "Breakdown"}</button> : null}
                          <button type="button" onClick={r.onView} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1 text-[12.5px] font-bold text-gray-700 hover:border-violet-300">View</button>
                        </td>
                      </tr>
                      {isOpen && r.detail ? <tr><td colSpan={11} className="p-0"><RepBreakdown d={r.detail} money={money} onOpenOrder={p.onOpenOrder} /></td></tr> : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>No weekly bonuses match these filters.</Empty>}
      </Panel>

      {p.preview ?? null}

      <Panel title="Monthly bonuses" sub="Recovery and Sales Closer are paid by the month.">
        {p.monthRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Name</th><th className={th}>Role</th><th className={th}>Month</th><th className={`${th} text-right`}>Amount</th><th className={th}>Status</th><th className={th} /></tr>
              </thead>
              <tbody>
                {p.monthRows.map((r) => (
                  <tr key={r.key} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={`${td} font-semibold`}>{r.name}</td>
                    <td className={`${td} text-[12.5px] text-gray-600`}>{r.role}</td>
                    <td className={td}>{monthLabel(r.month)}</td>
                    <td className={`${td} text-right font-bold`}>{money(r.amount)}{r.note ? <span className="block text-[11.5px] font-semibold text-rose-600">{r.note}</span> : null}</td>
                    <td className={td}><StatusPill status={r.status} label={r.statusLabel} /></td>
                    <td className={td}><button type="button" onClick={r.onView} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1 text-[12.5px] font-bold text-gray-700 hover:border-violet-300">View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No Recovery or Sales Closer staff in this branch.</Empty>}
      </Panel>

      <Panel title="Bonus cost by week (last 8 weeks)" sub="Weekly bonuses by role, and their share of the week's net profit.">
        {chart.length ? (
          <div className="h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                <CartesianGrid stroke="#EEF0F4" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                <YAxis yAxisId="money" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
                <YAxis yAxisId="pct" orientation="right" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => `${v}%`} />
                <Tooltip formatter={(value: number, name: string) => (name === "Share of net profit" ? `${value}%` : money(value))} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <RBar yAxisId="money" dataKey="salesReps" name="Sales reps" stackId="a" fill={COLORS.salesReps} />
                <RBar yAxisId="money" dataKey="headOfSales" name="Head of Sales" stackId="a" fill={COLORS.headOfSales} />
                <RBar yAxisId="money" dataKey="manager" name="Manager" stackId="a" fill={COLORS.manager} />
                <RBar yAxisId="money" dataKey="logistics" name="Logistics" stackId="a" fill={COLORS.logistics} radius={[4, 4, 0, 0]} />
                <Line yAxisId="pct" dataKey="sharePct" name="Share of net profit" stroke="#312E81" strokeWidth={2} dot={{ r: 3 }} connectNulls />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : <Empty>No weeks to show yet.</Empty>}
      </Panel>
    </div>
  );
}
