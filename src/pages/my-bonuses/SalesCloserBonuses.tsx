import type { ReactNode } from "react";
import { Check, Minus, Trophy } from "lucide-react";
import type { SalesCloserBonus, SalesCloserBonusComponent, SalesCloserOrderRow } from "../../lib/api";
import { Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, StepLadder, card, monthLabel, td, th, type PeriodKey, type Step } from "./kit";

/**
 * My Bonuses · Sales Closer (Bright's design, 7 Dec 2026). The steps are the
 * Owner's Sales Closer bonus settings and "You" is the server's own monthly
 * result (saved record, or the live preview). Nothing is worked out here.
 */

type Props = {
  money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  data: SalesCloserBonus | null;
  /** Lagos month, YYYY-MM. */
  currentMonth: string;
  orders: SalesCloserOrderRow[];
  leadByOrder: Record<string, string>;
  loading: boolean; error: string; onRetry: () => void;
  onOpenOrder: (orderId: string) => void;
};

const short = (v: number) => (v >= 1000 && v % 1000 === 0 ? `${v / 1000}k` : v.toLocaleString());

function fmt(metric: SalesCloserBonusComponent["metric"], value: number, money: (v: number) => string, compact = false) {
  if (metric === "aov") return money(value);
  if (metric === "upsellCrossSellRevenue") return compact ? `₦${short(value)}` : money(value);
  if (metric === "activityScore") return String(Math.round(value));
  return `${Math.round(value * 10) / 10}%`;
}

export default function SalesCloserBonuses(p: Props) {
  const { money, data } = p;
  const results = data?.record?.componentResults ?? data?.preview?.componentResults ?? [];
  const total = data?.record?.totalAmount ?? data?.preview?.totalAmount ?? 0;
  const status = data?.record?.status ?? null;
  const thisMonth = data ? data.monthStart.slice(0, 7) === p.currentMonth : false;
  const when = data ? (thisMonth ? "This month" : monthLabel(data.monthStart.slice(0, 7))) : "This month";
  const bannerText = status === "Paid" ? "Paid" : status === "Pending" ? "Pending, the Owner confirms it" : thisMonth ? "so far · Pending, the Owner confirms it" : "Not saved yet · the Owner confirms it";

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> Sales Closer</>} sub="Your monthly bonus from each part of your work." />
      {p.dateBar ?? <PeriodPills options={["this_month", "last_month", "last_3_months", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading && !data} error={p.error} onRetry={p.onRetry} />

      {data ? (
        <div className="flex items-center gap-3 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-violet-950">
          <Trophy className="h-6 w-6 text-[#7C3AED]" />
          <p className="m-0 text-[15px] font-bold">{when} <span className="text-[22px] font-black">{money(total)}</span> {bannerText}</p>
        </div>
      ) : null}

      {data ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.settings.components.map((c) => {
            const r = results.find((x) => x.id === c.id) ?? null;
            const tiers = [...c.tiers].sort((a, b) => a.minValue - b.minValue);
            const reached = r?.tierId ? tiers.findIndex((t) => t.id === r.tierId) : -1;
            const steps: Step[] = tiers.map((t, i) => ({
              title: fmt(c.metric, t.minValue, money, true), amount: money(t.amount),
              state: i <= reached ? "done" : i === reached + 1 ? "current" : "locked"
            }));
            return (
              <section key={c.id} className={`${card} p-4`}>
                <div className="flex items-start justify-between gap-2">
                  <p className="m-0 text-[14px] font-extrabold text-gray-900 dark:text-white">{c.label}</p>
                  <span className={`whitespace-nowrap rounded-lg px-2 py-0.5 text-[12px] font-bold ${reached >= 0 ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>You: {r ? fmt(c.metric, r.achieved, money) : "—"}</span>
                </div>
                <div className="mt-4"><StepLadder steps={steps} compact /></div>
                <p className="m-0 mt-2 text-right text-[12.5px] font-bold text-gray-700 dark:text-slate-300">Earned: {money(r?.amount ?? 0)}</p>
              </section>
            );
          })}
        </div>
      ) : null}

      <Panel title="Leads that became orders" sub={`${when}.`}>
        {p.orders.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr><th className={th}>Lead</th><th className={th}>Customer</th><th className={th}>Order #</th><th className={th}>Product</th><th className={`${th} text-right`}>Amount</th><th className={th}>Delivered</th></tr>
              </thead>
              <tbody>
                {p.orders.map((o) => {
                  const delivered = o.status === "Delivered";
                  const closed = ["Cancelled", "Failed", "Returned"].includes(o.status);
                  return (
                    <tr key={o.id} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={`${td} text-gray-500`}>{p.leadByOrder[o.id] ?? "—"}</td>
                      <td className={td}>{o.customer}</td>
                      <td className={td}><button type="button" onClick={() => p.onOpenOrder(o.id)} className="!min-h-0 font-semibold text-[#7C3AED] hover:underline">#{o.id}</button></td>
                      <td className={td}>{o.packageName || o.productName}</td>
                      <td className={`${td} text-right`}>{money(o.amount)}</td>
                      <td className={td}>
                        {delivered ? <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-0.5 text-[12px] font-bold text-emerald-700"><Check className="h-3.5 w-3.5" />Yes</span>
                          : closed ? <span className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2 py-0.5 text-[12px] font-bold text-rose-700"><Minus className="h-3.5 w-3.5" />No</span>
                          : <span className="rounded-lg bg-gray-100 px-2 py-0.5 text-[12px] font-bold text-gray-600">{o.status}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>No orders from your leads in this month yet.</Empty>}
      </Panel>

      <Panel title="Your months">
        {data?.history.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60"><tr><th className={th}>Month</th><th className={`${th} text-right`}>Total</th><th className={th}>Status</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.monthStart} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={`${td} font-semibold`}>{monthLabel(h.monthStart.slice(0, 7))}</td>
                    <td className={`${td} text-right font-bold`}>{money(h.totalAmount)}</td>
                    <td className={td}><StatusPill status={h.status === "Paid" ? "paid" : "pending"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No months saved yet. A month shows here once the Owner saves it.</Empty>}
      </Panel>
    </div>
  );
}
