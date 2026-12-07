import { useMemo, useState, type ReactNode } from "react";
import { Bar as RBar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CheckCircle2, Layers, Users, Wallet } from "lucide-react";
import { Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, card, monthLabel, td, th, weekLabel, type PeriodKey, type Status } from "./kit";

/**
 * Staff Bonuses (Owner, Bright's design, 7 Dec 2026): what every person earned
 * for the week, from the same figures each person's own My Bonuses page and
 * the weekly report use. Monthly bonuses (Recovery, Sales Closer) sit below.
 */

export type StaffRole = "Sales Rep" | "Head of Sales" | "Manager" | "Logistics";
export type StaffRow = {
  key: string; name: string; role: StaffRole; roleLabel: string; weekStart: string; weekEnd: string;
  earned: number; takenOff: number; paid: number; status: Status; statusLabel?: string; onView: () => void;
};
export type StaffMonthRow = { key: string; name: string; role: "Recovery" | "Sales Closer"; month: string; amount: number; status: Status; statusLabel?: string; note?: string; onView: () => void };
/** The role tabs for opening one person's own My Bonuses page. */
export type StaffTab = "Sales Rep" | "Head of Sales" | "Manager" | "Logistics" | "Recovery" | "Sales Closer";
export type StaffPerson = { id: string; name: string; tab: StaffTab; sub?: string };
export type StaffChartWeek = { weekStart: string; salesReps: number; headOfSales: number; manager: number; logistics: number; sharePct: number | null };

type Props = {
  money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  weekText: string; branchName: string;
  rows: StaffRow[];
  people: StaffPerson[];
  onOpenPerson: (id: string, tab: StaffTab) => void;
  monthRows: StaffMonthRow[];
  paidThisMonth: number;
  chart: StaffChartWeek[];
  loading: boolean; error: string; onRetry: () => void;
};

const ROLES: Array<"All" | StaffRole> = ["All", "Sales Rep", "Head of Sales", "Manager", "Logistics"];
const STATUS_FILTER = ["All", "Waiting", "Approved", "Paid"] as const;
const COLORS = { salesReps: "#8B5CF6", headOfSales: "#3B82F6", manager: "#F59E0B", logistics: "#FACC15" };
const waiting = (s: Status) => s === "pending" || s === "earning" || s === "held" || s === "not_sent";

const TABS: StaffTab[] = ["Sales Rep", "Head of Sales", "Manager", "Logistics", "Recovery", "Sales Closer"];

export default function StaffBonuses(p: Props) {
  const { money } = p;
  const [tab, setTab] = useState<StaffTab>("Sales Rep");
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

      <Panel title={`Weekly bonuses · ${p.weekText}`}>
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Name</th><th className={th}>Role</th><th className={th}>Week</th><th className={`${th} text-right`}>Earned</th><th className={`${th} text-right`}>Taken off</th><th className={`${th} text-right`}>To pay</th><th className={th}>Status</th><th className={th} /></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={td}><span className="inline-flex items-center gap-2 font-semibold"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-100 text-[11px] font-black text-violet-700">{r.name.slice(0, 1).toUpperCase()}</span>{r.name}</span></td>
                    <td className={`${td} text-[12.5px] text-gray-600`}>{r.roleLabel}</td>
                    <td className={`${td} whitespace-nowrap`}>{weekLabel(r.weekStart, r.weekEnd)}</td>
                    <td className={`${td} text-right`}>{money(r.earned)}</td>
                    <td className={`${td} text-right ${r.takenOff ? "font-semibold text-rose-600" : "text-gray-500"}`}>{r.takenOff ? `−${money(r.takenOff)}` : money(0)}</td>
                    <td className={`${td} text-right font-bold`}>{money(r.paid)}</td>
                    <td className={td}><StatusPill status={r.status} label={r.statusLabel} /></td>
                    <td className={td}><button type="button" onClick={r.onView} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1 text-[12.5px] font-bold text-gray-700 hover:border-violet-300">View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No weekly bonuses match these filters.</Empty>}
      </Panel>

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
