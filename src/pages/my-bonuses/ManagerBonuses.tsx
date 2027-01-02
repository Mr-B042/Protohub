import type { ReactNode } from "react";
import { BarChart3, CheckCircle2, Database, Info, ShoppingBag, Truck, X } from "lucide-react";
import { Bar, Empty, LoadState, NumberedTitle, PageHead, Panel, PeriodPills, StatusPill, card, td, th, weekLabel, type PeriodKey, type Status } from "./kit";

/**
 * My Bonuses · Manager (Bright's design, 7 Dec 2026). The weekly bonus is the
 * server's manager bonus summary (profit gate + delivery-rate tiers), the
 * growth bonus is the Upsell Bonus tab's own sum, and the challenges are the
 * monthly product challenges - the same figures the weekly report freezes.
 */

export type MgrTier = { label: string; minRate: number; maxRate: number | null; amount: number };
export type MgrGrowthTier = { label: string; minProfit: number; maxProfit: number | null; amount: number };
export type MgrWeek = {
  weekStart: string; weekEnd: string; netProfitOps: number | null; deliveryRate: number | null;
  weekly: number | null; growth: number | null; status: Status; statusLabel?: string;
};
export type MgrChallenge = {
  id: string; product: string; image?: string; target: number; progress: number; milestonesHit: number; milestones: number;
  rate: number | null; tierPercent: number; reward: number; paid: boolean;
};

type Props = {
  money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  /** Set when the period covers several weeks: the detail shows this week. */
  detailWeekLabel: string;
  headline: { total: number; weekly: number; growth: number; challenges: number; eligible: boolean };
  weekly: { netProfitOps: number; gate: number; gateMet: boolean; rate: number; tiers: MgrTier[]; belowTierAmount: number; support: number; amount: number } | null;
  growth: { profit: number; profitGate: number; profitOk: boolean; netProfitOps: number; rateGate: number; rateOk: boolean; rate: number; capPct: number; tiers: MgrGrowthTier[]; amount: number | null; note: string } | null;
  challenges: MgrChallenge[];
  snapshot: { netProfitOps: number; netChange: number | null; rate: number; ratePp: number | null; growthProfit: number | null; growthChange: number | null; orders: number; delivered: number } | null;
  byRep: Array<{ name: string; orders: number; profit: number }>;
  weeks: MgrWeek[];
  loading: boolean; error: string; onRetry: () => void;
  /** New bonus rules preview (2 Jan 2027); only while the Owner's staff switch is on. */
  newRules?: ReactNode;
};

const change = (v: number | null, unit = "%") => (v === null ? null : <span className={v >= 0 ? "text-emerald-700" : "text-rose-600"}>{v >= 0 ? "+" : ""}{v}{unit} vs last week</span>);

export default function ManagerBonuses(p: Props) {
  const { money } = p;
  const w = p.weekly;
  const currentTier = w && w.gateMet ? w.tiers.find((t) => w.rate >= t.minRate && (t.maxRate == null || w.rate <= t.maxRate)) ?? null : null;
  const g = p.growth;
  const growthTier = g && g.profitOk && g.rateOk ? g.tiers.find((t) => g.profit >= t.minProfit && (t.maxProfit == null || g.profit <= t.maxProfit)) ?? null : null;
  const totalProfit = p.byRep.reduce((s, r) => s + r.profit, 0);
  const totalOrders = p.byRep.reduce((s, r) => s + r.orders, 0);

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> Manager</>} sub="My weekly, growth and monthly challenge bonuses" />
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "last_4", "this_month", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading && !w} error={p.error} onRetry={p.onRetry} />
      {p.newRules ?? null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Left column */}
        <div className="space-y-4">
          <section className={`${card} flex flex-wrap items-center gap-4 p-4`}>
            <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-violet-50 text-[#7C3AED]"><Database className="h-7 w-7" /></span>
            <div className="min-w-0">
              <p className="m-0 text-[14px] font-semibold text-gray-700">Total bonus {p.detailWeekLabel ? "in these weeks" : "this week"}</p>
              <p className="m-0 flex flex-wrap items-center gap-2"><span className="text-[32px] font-black leading-10 text-emerald-700">{money(p.headline.total)}</span>
                <span className={`rounded-full px-2 py-0.5 text-[12px] font-bold ${p.headline.eligible ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{p.headline.eligible ? "Eligible" : "Support only"}</span></p>
            </div>
            <div className="ml-auto grid min-w-[260px] flex-1 grid-cols-3 divide-x divide-gray-200 text-center">
              {[["Weekly bonus", p.headline.weekly], ["Growth bonus", p.headline.growth], ["Monthly challenges", p.headline.challenges]].map(([l, v]) => (
                <div key={String(l)} className="px-2"><p className="m-0 text-[12px] text-gray-500">{l}</p><p className="m-0 text-[20px] font-black">{money(Number(v))}</p></div>
              ))}
            </div>
          </section>

          <Panel title={<NumberedTitle n={1}>Weekly manager bonus{p.detailWeekLabel ? <span className="ml-1 text-[13px] font-semibold text-gray-500">({p.detailWeekLabel})</span> : null}</NumberedTitle>}>
            {w ? (
              <>
                <div className={`flex flex-wrap items-center gap-x-8 gap-y-1 rounded-xl px-3 py-2 text-[14px] font-bold ${w.gateMet ? "bg-emerald-50" : "bg-amber-50"}`}>
                  <span className="inline-flex items-center gap-2">{w.gateMet ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <X className="h-5 w-5 text-amber-600" />}Net Profit (Ops) this week: {money(w.netProfitOps)}</span>
                  <span>Gate: {money(w.gate)}</span>
                  <span className={w.gateMet ? "text-emerald-700" : "text-amber-700"}>{w.gateMet ? "✓ Met" : "Not met"}</span>
                </div>
                <p className="m-0 mt-3 text-[13px] text-gray-600">Your bonus by company delivery rate (DR)</p>
                <div className="mt-2 grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, w.tiers.length)}, minmax(0, 1fr))` }}>
                  {w.tiers.map((t) => {
                    const on = currentTier === t;
                    return (
                      <div key={t.label + t.minRate} className={`rounded-xl border p-2 text-center ${on ? "border-violet-400 bg-violet-50 ring-2 ring-violet-200" : "border-gray-200"}`}>
                        <p className={`m-0 text-[16px] font-black ${on ? "text-[#7C3AED]" : ""}`}>{t.maxRate == null ? `${t.minRate}%+` : `${t.minRate}%`}</p>
                        <p className={`m-0 text-[15px] font-black ${on ? "text-[#7C3AED]" : ""}`}>{money(t.amount)}</p>
                        {on ? <span className="mt-1 inline-block rounded-full bg-[#7C3AED] px-2 py-0.5 text-[11px] font-bold text-white">Current: {Math.round(w.rate)}%</span> : null}
                      </div>
                    );
                  })}
                </div>
                {!currentTier ? <p className="m-0 mt-2 text-[12.5px] font-semibold text-amber-700">Company delivery rate this week: {Math.round(w.rate)}%{w.gateMet ? ` - below the first tier (${money(w.belowTierAmount)})` : ""}</p> : null}
                <p className="m-0 mt-2 flex items-center gap-1.5 text-[12.5px] text-gray-500"><Info className="h-4 w-4 text-[#7C3AED]" />Under the profit gate: {money(w.support)} support only.</p>
              </>
            ) : <Empty>The manager bonus for this week is still loading.</Empty>}
          </Panel>

          <Panel title={<NumberedTitle n={2}>Upgrade &amp; add-on growth bonus</NumberedTitle>}>
            {g ? (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className={`flex items-center gap-2 rounded-xl px-3 py-2 text-[13.5px] font-bold ${g.profitOk ? "bg-emerald-50" : "bg-rose-50"}`}>
                    {g.profitOk ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <X className="h-5 w-5 text-rose-600" />}Net Profit (Ops): {money(g.profitGate)}+ <span className="text-gray-600">({money(g.netProfitOps)})</span>
                  </div>
                  <div className={`flex items-center gap-2 rounded-xl px-3 py-2 text-[13.5px] font-bold ${g.rateOk ? "bg-emerald-50" : "bg-rose-50"}`}>
                    {g.rateOk ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <X className="h-5 w-5 text-rose-600" />}Company delivery: {g.rateGate}%+ <span className="text-gray-600">({Math.round(g.rate)}%)</span>
                  </div>
                </div>
                <p className="m-0 mt-3 text-[13px] text-gray-600">Your bonus by profit from the team's upgrades and add-ons{g.amount !== null ? <> · this week <b>{money(g.profit)}</b> → <b className="text-emerald-700">{money(g.amount)}</b></> : null}</p>
                <div className="mt-2 grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, g.tiers.length)}, minmax(0, 1fr))` }}>
                  {g.tiers.map((t) => {
                    const on = growthTier === t;
                    return (
                      <div key={t.label + t.minProfit} className={`rounded-xl border p-2 text-center ${on ? "border-violet-400 bg-violet-50 ring-2 ring-violet-200" : "border-gray-200"}`}>
                        <p className="m-0 text-[12.5px] font-bold text-gray-700">{t.maxProfit == null ? `${money(t.minProfit)}+` : `${money(t.minProfit)} – ${money(t.maxProfit)}`}</p>
                        <p className={`m-0 text-[16px] font-black ${on ? "text-[#7C3AED]" : ""}`}>{money(t.amount)}</p>
                      </div>
                    );
                  })}
                </div>
                <p className="m-0 mt-2 flex items-center gap-1.5 text-[12.5px] text-gray-500"><Info className="h-4 w-4 text-[#7C3AED]" />Never more than {g.capPct}% of that profit. {g.note}</p>
              </>
            ) : <Empty>The growth bonus is still being worked out.</Empty>}
          </Panel>

          <Panel title={<NumberedTitle n={3}>Monthly product challenges</NumberedTitle>}>
            {p.challenges.length ? (
              <div className="overflow-x-auto">
                <table className="w-full !min-w-0">
                  <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Product", "Target (pcs)", "Progress", "Weekly milestones", "Company DR", "Reward"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody>
                    {p.challenges.map((c, i) => (
                      <tr key={c.id} className="border-t border-gray-100 dark:border-slate-800">
                        <td className={`${td} font-semibold`}><span className="inline-flex items-center gap-2">{c.image ? <img src={c.image} alt="" className="h-7 w-9 rounded object-cover" /> : null}{c.product}</span></td>
                        <td className={td}>{c.target.toLocaleString("en-NG")} pcs</td>
                        <td className={`${td} min-w-[150px]`}><Bar value={c.progress} max={Math.max(1, c.target)} /><span className={`text-[11.5px] ${c.progress >= c.target ? "font-bold text-emerald-700" : "text-gray-500"}`}>{c.progress.toLocaleString("en-NG")} / {c.target.toLocaleString("en-NG")}{c.progress >= c.target ? " ✓" : ""}</span></td>
                        <td className={`${td} font-bold ${c.milestonesHit >= c.milestones && c.milestones > 0 ? "text-emerald-700" : ""}`}>{c.milestonesHit}/{c.milestones}{c.milestonesHit >= c.milestones && c.milestones > 0 ? " ✓" : ""}</td>
                        {i === 0 ? <td rowSpan={p.challenges.length} className={`${td} border-l border-gray-100 text-[12px] leading-snug text-gray-600`}>70%+ full<br />65 – 69% half<br />60 – 64% quarter{c.rate !== null ? <><br /><b className="text-gray-900">This month: {c.rate}%</b></> : null}</td> : null}
                        <td className={td}>{c.paid ? <StatusPill status="paid" label={money(c.reward)} /> : <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[13px] font-black text-emerald-700">{money(c.reward)}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty>No monthly product challenge is running.</Empty>}
          </Panel>
        </div>

        {/* Right column */}
        <div className="space-y-4">
          <Panel title={`Company snapshot (${p.detailWeekLabel || "this week"})`}>
            {p.snapshot ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { icon: BarChart3, label: "Net Profit (Ops)", value: money(p.snapshot.netProfitOps), sub: change(p.snapshot.netChange) },
                  { icon: Truck, label: "Company DR", value: `${Math.round(p.snapshot.rate)}%`, sub: change(p.snapshot.ratePp, " pp") },
                  { icon: ShoppingBag, label: "Upgrades & Add-ons Profit", value: p.snapshot.growthProfit === null ? "—" : money(p.snapshot.growthProfit), sub: change(p.snapshot.growthChange) },
                  { icon: ShoppingBag, label: "Total Orders", value: p.snapshot.orders, sub: <span className="text-gray-500">Delivered: {p.snapshot.delivered}</span> }
                ].map((k) => (
                  <div key={k.label} className={`${card} min-w-0 p-3`}>
                    <k.icon className="h-6 w-6 text-[#7C3AED]" />
                    <p className="m-0 mt-2 text-[12px] text-gray-600">{k.label}</p>
                    <p className="m-0 break-words text-[22px] font-black">{k.value}</p>
                    <p className="m-0 text-[11.5px] font-semibold">{k.sub}</p>
                  </div>
                ))}
              </div>
            ) : <Empty>Loading the week…</Empty>}
          </Panel>

          <Panel title="Where it comes from (Upgrades & Add-ons)">
            {p.byRep.length ? (
              <table className="w-full !min-w-0">
                <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Rep", "Upgrade & Add-on Orders", "Extra Profit", "% of Total"].map((h, i) => <th key={h} className={`${th} ${i > 0 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {p.byRep.map((r) => (
                    <tr key={r.name} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={td}><span className="inline-flex items-center gap-2"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-100 text-[11px] font-black text-violet-700">{r.name.charAt(0)}</span>{r.name}</span></td>
                      <td className={`${td} text-right`}>{r.orders}</td>
                      <td className={`${td} text-right font-bold`}>{money(r.profit)}</td>
                      <td className={`${td} text-right`}>{totalProfit > 0 ? `${((r.profit / totalProfit) * 100).toFixed(1)}%` : "—"}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-gray-200 bg-violet-50 font-black dark:border-slate-700"><td className={`${td} font-black`}>Total</td><td className={`${td} text-right font-black`}>{totalOrders}</td><td className={`${td} text-right font-black`}>{money(totalProfit)}</td><td className={`${td} text-right font-black`}>100%</td></tr>
                </tbody>
              </table>
            ) : <Empty>No delivered upgrade or add-on orders this week yet.</Empty>}
          </Panel>

          <Panel title={<>Your weeks <span className="font-semibold text-gray-500">(newest first)</span></>}>
            {p.weeks.length ? (
              <table className="w-full !min-w-0">
                <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Week", "Net Profit (Ops)", "Company Rate", "Weekly Bonus", "Growth Bonus", "Status"].map((h, i) => <th key={h} className={`${th} ${i > 0 ? "text-right" : ""} ${i === 5 ? "!text-center" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {p.weeks.map((row) => (
                    <tr key={row.weekStart} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={`${td} font-semibold`}>{weekLabel(row.weekStart, row.weekEnd)}</td>
                      <td className={`${td} text-right`}>{row.netProfitOps === null ? "…" : money(row.netProfitOps)}</td>
                      <td className={`${td} text-right`}>{row.deliveryRate === null ? "…" : `${Math.round(row.deliveryRate)}%`}</td>
                      <td className={`${td} text-right font-bold`}>{row.weekly === null ? "…" : money(row.weekly)}</td>
                      <td className={`${td} text-right font-bold`}>{row.growth === null ? "—" : money(row.growth)}</td>
                      <td className={`${td} text-center`}><StatusPill status={row.status} label={row.statusLabel} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty>No weeks yet.</Empty>}
          </Panel>
        </div>
      </div>
    </div>
  );
}
