import { useEffect, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { bonusPreviewApi, type BonusPreviewMine, type BonusPreviewTeam } from "../../lib/api";
import { PROFIT_SHARE_FIRST_WEEK, managerNewPay, repNewPay } from "../../lib/profit-share-bonus";
import { Panel, card, td, th } from "./kit";
import { ManagerLines, RepLines } from "./NewRulesLines";

/**
 * My Bonuses: what the new bonus rules would pay (Bright, 2 Jan 2027, step 2).
 * Shown only while the Owner's "New bonus rules on staff pages" switch is on,
 * and only for weeks from 3 Jan 2027: last year's weeks stay on the old rules.
 * Preview only: the weekly report still pays today's rules.
 */

const Notice = ({ paid }: { paid?: boolean }) => paid ? (
  <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900">
    <b>This week is paid on the new rules.</b> Your weekly report shows this bonus, and it is frozen when the report is sent.
  </div>
) : (
  <div className="mb-3 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-[13px] text-violet-900">
    <b>Preview: not paid yet.</b> Your weekly report still pays today's rules. This shows what the new bonus rules would pay for the same week, so you can see how they work before they start.
  </div>
);

function useLoad<T>(weekStart: string, load: (week: string) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (weekStart < PROFIT_SHARE_FIRST_WEEK) { setData(null); return; }
    let live = true;
    setError("");
    load(weekStart)
      .then((result) => { if (live) setData(result); })
      .catch((err) => { if (live) setError(`Could not load the new-rules preview. ${(err as Error)?.message ?? ""}`); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart, tries]);
  return { data, error, retry: () => setTries((n) => n + 1) };
}

const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <Panel title="New bonus rules (preview)">
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-700">
      <span className="flex-1">{error}</span>
      <button type="button" onClick={retry} className="!min-h-0 rounded-lg border border-rose-300 bg-white px-3 py-1 text-[12.5px] font-bold">Try again</button>
    </div>
  </Panel>
);

const title = (paid?: boolean) => <span className="inline-flex items-center gap-2"><FlaskConical className="h-5 w-5 text-[#7C3AED]" />{paid ? "New bonus rules" : "New bonus rules (preview)"}</span>;

/** A sales rep's own week. `rate` and `oldPay` come from their weekly report. */
export function RepNewRulesCard({ weekStart, money, rate, oldPay }: { weekStart: string; money: (v: number) => string; rate: number | null; oldPay: number | null }) {
  const { data, error, retry } = useLoad<BonusPreviewMine>(weekStart, bonusPreviewApi.mine);
  if (weekStart < PROFIT_SHARE_FIRST_WEEK) return null;
  if (error) return <Failed error={error} retry={retry} />;
  if (!data || !data.on || data.weekStart !== weekStart) return null;
  const m = data.rep;
  if (!m) return null;
  const ownRate = m.placed > 0 ? Math.round((m.delivered / m.placed) * 1000) / 10 : 0;
  const pay = repNewPay(m, rate ?? ownRate);
  const diff = oldPay === null ? null : pay.total - oldPay;
  return (
    <Panel title={title(data.paid)} sub="Your base is a share of the profit your delivered orders made after ads. Add-ons earn a bigger share the more often you sell them.">
      <Notice paid={data.paid} />
      <div className={`mb-3 grid gap-3 sm:grid-cols-3 ${data.paid ? "[&>section:not(:nth-child(2))]:hidden" : ""}`}>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">Today's rules (before fines)</p><p className="m-0 text-[20px] font-black">{oldPay === null ? "—" : money(oldPay)}</p></section>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">New rules</p><p className="m-0 text-[20px] font-black text-[#7C3AED]">{money(pay.total)}</p></section>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">Difference</p><p className={`m-0 text-[20px] font-black ${diff === null || diff === 0 ? "" : diff > 0 ? "text-emerald-700" : "text-rose-600"}`}>{diff === null ? "—" : diff === 0 ? "same" : `${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}`}</p></section>
      </div>
      <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700"><RepLines pay={pay} m={m} money={money} /></div>
      <p className="m-0 mt-3 text-[12px] text-gray-500">How to earn more under the new rules: deliver more of your orders (70%+ gets the top share), and sell upgrades and add-ons on more orders (16%+ of delivered orders gets 30% of their profit).</p>
    </Panel>
  );
}

/** The manager's week: her new pay and each rep's, from the reps' own weekly reports. */
export function ManagerNewRulesCard({ weekStart, money, teamRate, oldTotal, reportRates }: {
  weekStart: string; money: (v: number) => string; teamRate: number | null; oldTotal: number | null;
  /** Each rep's delivery rate from their weekly report, by rep id. */
  reportRates: Record<string, number>;
}) {
  const { data, error, retry } = useLoad<BonusPreviewTeam>(weekStart, bonusPreviewApi.team);
  const view = useMemo(() => {
    if (!data || !data.on || data.weekStart !== weekStart) return null;
    const reps = data.reps.map((m) => {
      const own = m.placed > 0 ? Math.round((m.delivered / m.placed) * 1000) / 10 : 0;
      return { m, pay: repNewPay(m, reportRates[m.repId] ?? own) };
    });
    const placed = reps.reduce((s, r) => s + r.m.placed, 0);
    const delivered = reps.reduce((s, r) => s + r.m.delivered, 0);
    const rate = teamRate ?? (placed > 0 ? Math.round((delivered / placed) * 1000) / 10 : 0);
    const manager = managerNewPay({
      rate, teamProfitAfterAds: reps.reduce((s, r) => s + r.pay.profitAfterAds, 0), teamAddOnProfit: reps.reduce((s, r) => s + r.m.addOnProfit, 0),
      previousAddOnProfit: data.previousAddOnProfit, reps: reps.filter((r) => r.m.placed > 0).map((r) => ({ name: r.m.name, rate: r.pay.rate, placed: r.m.placed }))
    });
    return { reps, manager };
  }, [data, weekStart, teamRate, reportRates]);
  if (weekStart < PROFIT_SHARE_FIRST_WEEK) return null;
  if (error) return <Failed error={error} retry={retry} />;
  if (!view) return null;
  const paid = !!(data && data.on && data.paid);
  const diff = oldTotal === null ? null : view.manager.total - oldTotal;
  return (
    <Panel title={title(paid)} sub="Your bonus becomes a share of the team's profit after ads, plus add-on growth and a bonus when every rep delivers.">
      <Notice paid={paid} />
      <div className={`mb-3 grid gap-3 sm:grid-cols-3 ${paid ? "[&>section:not(:nth-child(2))]:hidden" : ""}`}>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">Today's rules</p><p className="m-0 text-[20px] font-black">{oldTotal === null ? "—" : money(oldTotal)}</p></section>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">New rules</p><p className="m-0 text-[20px] font-black text-[#7C3AED]">{money(view.manager.total)}</p></section>
        <section className={`${card} p-3`}><p className="m-0 text-[12.5px] font-semibold text-gray-600">Difference</p><p className={`m-0 text-[20px] font-black ${diff === null || diff === 0 ? "" : diff > 0 ? "text-emerald-700" : "text-rose-600"}`}>{diff === null ? "—" : diff === 0 ? "same" : `${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}`}</p></section>
      </div>
      <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700"><ManagerLines m={view.manager} money={money} /></div>
      <p className="m-0 mb-2 mt-4 text-[13px] font-extrabold">Your reps under the new rules</p>
      <div className="overflow-x-auto">
        <table className="w-full !min-w-0">
          <thead className="bg-gray-50 dark:bg-slate-800/60"><tr><th className={th}>Rep</th><th className={`${th} text-right`}>Orders</th><th className={`${th} text-right`}>Delivered</th><th className={`${th} text-right`}>Profit after ads</th><th className={`${th} text-right`}>Add-on share</th><th className={`${th} text-right`}>New rules pay</th></tr></thead>
          <tbody>
            {view.reps.map(({ m, pay }) => (
              <tr key={m.repId} className="border-t border-gray-100 dark:border-slate-800">
                <td className={`${td} font-semibold`}>{m.name}</td>
                <td className={`${td} text-right`}>{m.placed}</td>
                <td className={`${td} text-right`}>{m.delivered} <span className="text-[12px] text-gray-500">({pay.rate}%)</span></td>
                <td className={`${td} text-right`}>{money(pay.profitAfterAds)}</td>
                <td className={`${td} text-right`}>{Math.round(pay.addOnShare * pay.addOnFactor * 1000) / 10}%</td>
                <td className={`${td} text-right font-bold`}>{money(pay.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
