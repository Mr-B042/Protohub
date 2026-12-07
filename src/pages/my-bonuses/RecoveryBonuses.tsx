import type { ReactNode } from "react";
import { BarChart3, CheckCircle2, Info, Layers, Trophy, Users, Wallet, XCircle } from "lucide-react";
import { Bar, Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, card, td, th, type PeriodKey, type Status } from "./kit";

/**
 * My Bonuses · Recovery (Bright's design, 7 Dec 2026). Every figure is the
 * recovery KPI summary the Recovery dashboard already reads: a fixed amount
 * per recovered (delivered) order, held back until the upsell-tried and
 * notes-written checks are met. The surplus bonus only shows when the server
 * sends it (it is kept from the rep's own view).
 */

export type RecoverySummary = {
  recovery: {
    recoveredThisMonth: number; recoveredThisWeek: number; weeklyTarget: number; monthlyTarget: number;
    bonusPerOrder: number; bonusValue: number; bonusAtRisk: number; gatesMet: boolean; failedGates: string[];
  };
  deliveryRate?: { pct: number; deliveredCount: number; closedCount: number };
  upsellAttemptRate?: { pct: number; target: number; eligibleCount: number; loggedCount: number };
  documentation?: { pct: number; target: number; scoredCount: number; passingCount: number };
  surplusBonus?: { value: number; pct: number; note?: string };
};
export type RecoveryOrder = { id: string; customer: string; firstOrdered: string; deliveredOn: string; amount: number };
export type RecoveryMonth = { month: string; label: string; recovered: number; target: number; perOrder: number; surplus: number | null; total: number; status: Status; statusLabel?: string };

type Props = {
  money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  periodText: string;
  summary: RecoverySummary | null;
  orders: RecoveryOrder[];
  months: RecoveryMonth[];
  loading: boolean; error: string; onRetry: () => void;
  onOpenOrder: (orderId: string) => void;
};

const day = (d: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "—");

function Tile({ icon: I, tone, children }: { icon: typeof Users; tone: string; children: ReactNode }) {
  return (
    <section className={`${card} p-4`}>
      <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: `${tone}1A`, color: tone }}><I className="h-5 w-5" /></span>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Gate({ label, pct, target, atRisk, money }: { label: string; pct: number; target: number; atRisk: number; money: (v: number) => string }) {
  const ok = pct >= target;
  return (
    <section className={`${card} p-4`}>
      <div className="flex items-start gap-3">
        <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${ok ? "bg-emerald-50 text-emerald-600" : "bg-rose-50 text-rose-600"}`}>{ok ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}</span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[15px] font-bold text-gray-800 dark:text-slate-200">{label} <span className={ok ? "text-emerald-700" : "text-rose-600"}>{pct}%</span></p>
          <p className="m-0 text-[12.5px] text-gray-500">(needs {target}%)</p>
        </div>
        <span className="text-[18px] font-black text-gray-900 dark:text-white">{pct}%</span>
      </div>
      <div className="mt-3"><Bar value={pct} max={100} color={ok ? "#16A34A" : "#EF4444"} markers={[{ at: target, label: `Needs ${target}%` }]} /></div>
      {!ok && atRisk > 0 ? <p className="m-0 mt-2 text-center"><span className="rounded-lg bg-rose-50 px-2 py-1 text-[12.5px] font-bold text-rose-700">Bonus at risk: {money(atRisk)}</span></p> : null}
    </section>
  );
}

export default function RecoveryBonuses(p: Props) {
  const { money } = p;
  const r = p.summary?.recovery ?? null;
  const surplus = p.summary?.surplusBonus ?? null;
  const total = (r?.bonusValue ?? 0) + (surplus?.value ?? 0);
  const weekPct = r && r.weeklyTarget > 0 ? Math.round((r.recoveredThisWeek / r.weeklyTarget) * 100) : 0;

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> Recovery</>} sub="What you earn for each customer you bring back." />
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "this_month", "last_3_months", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading && !r} error={p.error} onRetry={p.onRetry} />

      {r ? (
        <>
          <div className={`grid gap-4 sm:grid-cols-2 ${surplus ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>
            <Tile icon={Users} tone="#7C3AED">
              <p className="m-0 text-[13px] font-semibold text-gray-600">Recovered and delivered {p.periodText.toLowerCase()}</p>
              <p className="m-0 mt-1 text-[24px] font-black text-gray-900 dark:text-white">{r.recoveredThisMonth}{r.monthlyTarget ? <span className="text-gray-500"> of {r.monthlyTarget}</span> : null}</p>
            </Tile>
            <Tile icon={Layers} tone="#6366F1">
              <p className="m-0 text-[13px] font-semibold text-gray-600">{money(r.bonusPerOrder)} each =</p>
              <p className={`m-0 mt-1 text-[24px] font-black ${r.gatesMet ? "text-gray-900 dark:text-white" : "text-gray-400 line-through"}`}>{money(r.recoveredThisMonth * r.bonusPerOrder)}</p>
              {!r.gatesMet ? <p className="m-0 text-[12px] font-bold text-rose-600">Held back until the checks below are met</p> : null}
            </Tile>
            {surplus ? (
              <Tile icon={Trophy} tone="#D97706">
                <p className="m-0 text-[13px] font-semibold text-gray-600">Surplus bonus</p>
                {surplus.note ? <p className="m-0 text-[12px] text-gray-500">{surplus.note}</p> : null}
                <p className="m-0 mt-1 text-[24px] font-black text-gray-900 dark:text-white">{money(surplus.value)}</p>
              </Tile>
            ) : null}
            <Tile icon={Wallet} tone="#16A34A">
              <p className="m-0 text-[13px] font-semibold text-gray-600">Total {p.periodText.toLowerCase()}</p>
              <p className="m-0 mt-1 text-[28px] font-black text-emerald-700">{money(total)}</p>
            </Tile>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {p.summary?.upsellAttemptRate ? <Gate label="Upsell tried on" pct={p.summary.upsellAttemptRate.pct} target={p.summary.upsellAttemptRate.target} atRisk={r.bonusAtRisk} money={money} /> : null}
            {p.summary?.documentation ? <Gate label="Notes written on" pct={p.summary.documentation.pct} target={p.summary.documentation.target} atRisk={r.bonusAtRisk} money={money} /> : null}
          </div>
          <p className="m-0 flex items-center gap-2 text-[13px] text-gray-600"><Info className="h-4 w-4 text-[#7C3AED]" />Delivery rate{p.summary?.deliveryRate ? ` (${p.summary.deliveryRate.pct}%)` : ""} is shown, but it is not a condition.</p>

          <section className="rounded-2xl border border-violet-100 bg-violet-50/60 p-4">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white text-[#7C3AED]"><BarChart3 className="h-5 w-5" /></span>
              <p className="m-0 flex-1 text-[15px] font-extrabold text-violet-950">This week: {r.recoveredThisWeek}{r.weeklyTarget ? ` of ${r.weeklyTarget}` : ""} recovered</p>
              {r.weeklyTarget ? <span className="text-[16px] font-black text-violet-950">{weekPct}%</span> : null}
            </div>
            {r.weeklyTarget ? <div className="mt-3 pl-[52px]"><Bar value={r.recoveredThisWeek} max={r.weeklyTarget} color="#7C3AED" /></div> : null}
          </section>
        </>
      ) : null}

      <Panel title="Recovered customers" sub={`Delivered ${p.periodText.toLowerCase()}.`}>
        {p.orders.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Order #</th><th className={th}>Customer</th><th className={th}>First ordered</th><th className={th}>Delivered on</th><th className={`${th} text-right`}>Amount</th><th className={`${th} text-right`}>Bonus</th></tr>
              </thead>
              <tbody>
                {p.orders.map((o) => (
                  <tr key={o.id} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={td}><button type="button" onClick={() => p.onOpenOrder(o.id)} className="!min-h-0 font-semibold text-[#7C3AED] hover:underline">#{o.id}</button></td>
                    <td className={td}>{o.customer}</td>
                    <td className={td}>{day(o.firstOrdered)}</td>
                    <td className={td}>{day(o.deliveredOn)}</td>
                    <td className={`${td} text-right`}>{money(o.amount)}</td>
                    <td className={`${td} text-right font-bold ${r?.gatesMet ? "text-emerald-700" : "text-gray-400"}`}>{money(r?.bonusPerOrder ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No recovered orders delivered {p.periodText.toLowerCase()} yet.</Empty>}
      </Panel>

      <Panel title="Your months">
        {p.months.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Month</th><th className={`${th} text-right`}>Recovered</th><th className={`${th} text-right`}>Per-order bonus</th>{p.months.some((m) => m.surplus !== null) ? <th className={`${th} text-right`}>Surplus bonus</th> : null}<th className={`${th} text-right`}>Total</th><th className={th}>Status</th></tr>
              </thead>
              <tbody>
                {p.months.map((m) => (
                  <tr key={m.month} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={`${td} font-semibold`}>{m.label}</td>
                    <td className={`${td} text-right`}>{m.recovered}{m.target ? ` of ${m.target}` : ""}</td>
                    <td className={`${td} text-right`}>{money(m.perOrder)}</td>
                    {p.months.some((x) => x.surplus !== null) ? <td className={`${td} text-right`}>{m.surplus === null ? "—" : money(m.surplus)}</td> : null}
                    <td className={`${td} text-right font-bold`}>{money(m.total)}</td>
                    <td className={td}><StatusPill status={m.status} label={m.statusLabel} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No months yet.</Empty>}
      </Panel>
    </div>
  );
}
