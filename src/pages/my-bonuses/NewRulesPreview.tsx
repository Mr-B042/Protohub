import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FlaskConical } from "lucide-react";
import { bonusPreviewApi, type BonusPreviewWeek } from "../../lib/api";
import { PROFIT_SHARE_FIRST_WEEK, managerNewPay, repNewPay, type RepNewPay } from "../../lib/profit-share-bonus";
import { Empty, Panel, card, td, th } from "./kit";

/**
 * New bonus rules, side by side with today's pay (Bright, 2 Jan 2027, step 1).
 * PREVIEW ONLY: pay still follows today's rules. Weeks before 3 Jan 2027 are
 * last year's and stay on the old rules while last year's bonuses are cleared.
 */

export type PreviewOldRep = { repId: string; name: string; rate: number; orders: number; delivered: number; oldPay: number };

type Props = {
  weekStart: string;
  money: (value: number) => string;
  oldReps: PreviewOldRep[];
  oldManager: { name: string; total: number; rate: number } | null;
  oldHeadOfSales: { name: string; amount: number } | null;
};

const pct = (share: number) => `${Math.round(share * 10000) / 100}%`;

export default function NewRulesPreview(p: Props) {
  const { money, weekStart } = p;
  const [data, setData] = useState<BonusPreviewWeek | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    bonusPreviewApi.week(weekStart)
      .then((result) => { if (live) setData(result); })
      .catch((err) => { if (live) setError(`Could not work out the new-rules numbers. ${(err as Error)?.message ?? ""} Tap Try again.`); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [weekStart, tries]);

  const lastYear = weekStart < PROFIT_SHARE_FIRST_WEEK;
  const view = useMemo(() => {
    if (!data || data.weekStart !== weekStart) return null;
    const oldBy = new Map(p.oldReps.map((rep) => [rep.repId, rep]));
    const reps = data.reps.map((money) => {
      const old = oldBy.get(money.repId) ?? null;
      const ownRate = money.placed > 0 ? Math.round((money.delivered / money.placed) * 1000) / 10 : 0;
      // The rate on the rep's own weekly report, so both columns agree on it.
      const rate = old ? old.rate : ownRate;
      const pay = repNewPay(money, rate);
      return { money, old, pay };
    });
    for (const old of p.oldReps) if (!reps.some((row) => row.money.repId === old.repId)) {
      reps.push({ money: { repId: old.repId, name: old.name, placed: old.orders, delivered: old.delivered, deliveredProfit: 0, adCost: 0, upsellProfit: 0, crossSellProfit: 0, addOnProfit: 0, addOnOrders: 0, lateProfit: 0, lateOrders: 0, monthlySalary: 0 }, old, pay: repNewPay({ repId: old.repId, name: old.name, placed: 0, delivered: 0, deliveredProfit: 0, adCost: 0, addOnProfit: 0, addOnOrders: 0, lateProfit: 0, lateOrders: 0, monthlySalary: 0 }, old.rate) });
    }
    reps.sort((a, b) => a.money.name.localeCompare(b.money.name));
    const teamPlaced = reps.reduce((s, r) => s + r.money.placed, 0);
    const teamDelivered = reps.reduce((s, r) => s + r.money.delivered, 0);
    const teamRate = p.oldManager ? p.oldManager.rate : teamPlaced > 0 ? Math.round((teamDelivered / teamPlaced) * 1000) / 10 : 0;
    const manager = managerNewPay({
      rate: teamRate,
      teamProfitAfterAds: reps.reduce((s, r) => s + r.pay.profitAfterAds, 0),
      teamAddOnProfit: reps.reduce((s, r) => s + r.money.addOnProfit, 0),
      previousAddOnProfit: data.previousAddOnProfit,
      reps: reps.filter((r) => r.money.placed > 0).map((r) => ({ name: r.money.name, rate: r.pay.rate, placed: r.money.placed }))
    });
    const oldReps = reps.reduce((s, r) => s + (r.old?.oldPay ?? 0), 0);
    const newReps = reps.reduce((s, r) => s + r.pay.total, 0);
    const oldTotal = oldReps + (p.oldManager?.total ?? 0) + (p.oldHeadOfSales?.amount ?? 0);
    const newTotal = newReps + manager.total;
    return { reps, manager, oldTotal, newTotal, teamRate };
  }, [data, weekStart, p.oldReps, p.oldManager, p.oldHeadOfSales]);

  const toggle = (key: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const change = (now: number, before: number) => {
    const diff = Math.round(now - before);
    if (!diff) return <span className="text-gray-500">same</span>;
    return <span className={diff > 0 ? "font-bold text-emerald-700" : "font-bold text-rose-600"}>{diff > 0 ? "+" : "−"}{money(Math.abs(diff))}</span>;
  };

  return (
    <Panel
      title={<span className="inline-flex items-center gap-2"><FlaskConical className="h-5 w-5 text-[#7C3AED]" />New bonus rules: side by side</span>}
      sub="Today's pay next to what the new profit-share rules would pay for the same week. Preview only."
      action={view ? <button type="button" onClick={() => setOpen((cur) => (cur.size ? new Set() : new Set(["manager", ...view.reps.map((r) => r.money.repId)])))} className="!min-h-0 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[12.5px] font-bold text-violet-700">{open.size ? "Close all" : "Open all"}</button> : undefined}>
      <div className={`mb-3 rounded-xl border px-3 py-2 text-[13px] ${lastYear ? "border-amber-200 bg-amber-50 text-amber-900" : "border-violet-200 bg-violet-50 text-violet-900"}`}>
        {lastYear
          ? <><b>Last year's week: paid on the old rules.</b> Last year's bonuses are still being cleared, so this week stays on today's rules. The new column is a test only.</>
          : <><b>Nothing is paid on the new column yet.</b> Pay, weekly reports and payroll still follow today's rules. The new rules start from the week of 3 Jan 2027 once you switch them on.</>}
      </div>
      {error ? (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-700">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setTries((n) => n + 1)} className="!min-h-0 rounded-lg border border-rose-300 bg-white px-3 py-1 text-[12.5px] font-bold">Try again</button>
        </div>
      ) : null}
      {!view ? (loading || !error ? <p className="m-0 text-[13px] text-gray-500">Working out the new-rules numbers…</p> : null) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            {[
              { label: "Today's rules (before fines)", value: money(view.oldTotal), tone: "text-gray-900 dark:text-white" },
              { label: "New rules", value: money(view.newTotal), tone: "text-[#7C3AED]" },
              { label: "Difference", value: change(view.newTotal, view.oldTotal), tone: "" }
            ].map((k) => (
              <section key={k.label} className={`${card} p-3`}>
                <p className="m-0 text-[12.5px] font-semibold text-gray-600">{k.label}</p>
                <p className={`m-0 text-[20px] font-black ${k.tone}`}>{k.value}</p>
              </section>
            ))}
          </div>
          <p className="m-0 mb-3 text-[12.5px] text-gray-500">
            Ad cost this week: {money(data!.adSpend)} ÷ {data!.placedAll} orders = {money(data!.adPerOrder)} per order placed. Orders delivered by {new Date(`${data!.reportDay}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" })} count.
            Both columns are before fines; fines come off the same way under both.
          </p>
          {view.reps.length ? (
            <div className="overflow-x-auto">
              <table className="w-full !min-w-0">
                <thead className="bg-gray-50 dark:bg-slate-800/60">
                  <tr><th className={th}>Name</th><th className={`${th} text-right`}>Orders</th><th className={`${th} text-right`}>Delivered</th><th className={`${th} text-right`}>Profit after ads</th><th className={`${th} text-right`}>Today's rules</th><th className={`${th} text-right`}>New rules</th><th className={`${th} text-right`}>Change</th></tr>
                </thead>
                <tbody>
                  {view.reps.map(({ money: m, old, pay }) => {
                    const isOpen = open.has(m.repId);
                    return (
                      <Fragment key={m.repId}>
                        <tr className={`cursor-pointer border-t border-gray-100 hover:bg-violet-50/40 dark:border-slate-800 ${isOpen ? "bg-violet-50/60" : ""}`} onClick={() => toggle(m.repId)}>
                          <td className={td}><span className="inline-flex items-center gap-2 font-semibold">{isOpen ? <ChevronDown className="h-4 w-4 text-[#7C3AED]" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}{m.name}</span></td>
                          <td className={`${td} text-right`}>{m.placed}</td>
                          <td className={`${td} text-right`}>{m.delivered} <span className="text-[12px] text-gray-500">({pay.rate}%)</span></td>
                          <td className={`${td} text-right`}>{money(pay.profitAfterAds)}</td>
                          <td className={`${td} text-right`}>{old ? money(old.oldPay) : "—"}</td>
                          <td className={`${td} text-right font-bold`}>{money(pay.total)}</td>
                          <td className={`${td} text-right`}>{change(pay.total, old?.oldPay ?? 0)}</td>
                        </tr>
                        {isOpen ? <tr><td colSpan={7} className="p-0"><RepLines pay={pay} m={m} money={money} /></td></tr> : null}
                      </Fragment>
                    );
                  })}
                  <tr className={`cursor-pointer border-t-2 border-gray-200 hover:bg-violet-50/40 dark:border-slate-700 ${open.has("manager") ? "bg-violet-50/60" : ""}`} onClick={() => toggle("manager")}>
                    <td className={td}><span className="inline-flex items-center gap-2 font-semibold">{open.has("manager") ? <ChevronDown className="h-4 w-4 text-[#7C3AED]" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}{p.oldManager?.name ?? "Manager"} <span className="text-[12px] font-normal text-gray-500">Manager</span></span></td>
                    <td className={`${td} text-right`}>{view.reps.reduce((s, r) => s + r.money.placed, 0)}</td>
                    <td className={`${td} text-right`}><span className="text-[12px] text-gray-500">team {view.teamRate}%</span></td>
                    <td className={`${td} text-right`}>{money(view.manager.teamProfitAfterAds)}</td>
                    <td className={`${td} text-right`}>{p.oldManager ? money(p.oldManager.total) : "—"}</td>
                    <td className={`${td} text-right font-bold`}>{money(view.manager.total)}</td>
                    <td className={`${td} text-right`}>{change(view.manager.total, p.oldManager?.total ?? 0)}</td>
                  </tr>
                  {open.has("manager") ? <tr><td colSpan={7} className="p-0"><ManagerLines m={view.manager} money={money} /></td></tr> : null}
                  {p.oldHeadOfSales ? (
                    <tr className="border-t border-gray-100 dark:border-slate-800">
                      <td className={td}><span className="inline-flex items-center gap-2 pl-6 font-semibold">{p.oldHeadOfSales.name} <span className="text-[12px] font-normal text-gray-500">Head of Sales bonus</span></span></td>
                      <td className={td} colSpan={3}><span className="text-[12.5px] text-gray-500">Dropped under the new rules: the Head of Sales is paid as a rep (her row above).</span></td>
                      <td className={`${td} text-right`}>{money(p.oldHeadOfSales.amount)}</td>
                      <td className={`${td} text-right font-bold`}>{money(0)}</td>
                      <td className={`${td} text-right`}>{change(0, p.oldHeadOfSales.amount)}</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : <Empty>No sales rep had orders in this week.</Empty>}
          <p className="m-0 mt-3 text-[12px] text-gray-500">
            Not in this preview yet: the monthly top-performer reward, clawbacks on returned orders, the minimum-price check, leads following results and the new-rep starter weeks. Monthly product challenges and the team race stay as they are.
          </p>
        </>
      )}
    </Panel>
  );
}

function Line({ label, value, note, money, strong }: { label: string; value: number; note?: string; money: (v: number) => string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-0.5 text-[13px] ${strong ? "mt-1 border-t border-gray-200 pt-1.5 font-black dark:border-slate-700" : ""}`}>
      <span className="text-gray-600 dark:text-slate-400">{label}{note ? <span className="block text-[11.5px] text-gray-400">{note}</span> : null}</span>
      <b className="shrink-0 whitespace-nowrap">{money(value)}</b>
    </div>
  );
}

function RepLines({ pay, m, money }: { pay: RepNewPay; m: BonusPreviewWeek["reps"][number]; money: (v: number) => string }) {
  return (
    <div className="grid gap-4 bg-violet-50/40 px-4 py-4 md:grid-cols-2 dark:bg-slate-800/30">
      <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
        <p className="m-0 mb-2 text-[13px] font-extrabold">The week's profit</p>
        <Line money={money} label={`Profit from ${m.delivered} delivered orders`} note="Price − product cost − delivery fee" value={m.deliveredProfit} />
        <Line money={money} label={`Ad cost for ${m.placed} orders placed`} value={-m.adCost} />
        <Line money={money} label="Profit after ads" value={pay.profitAfterAds} strong />
        <Line money={money} label="Of which add-on profit" note={`Upgrades ${money(Math.max(0, m.upsellProfit))} · cross-sells ${money(Math.max(0, m.crossSellProfit))}`} value={m.addOnProfit} />
        {m.lateOrders ? <Line money={money} label={`${m.lateOrders} late deliveries from earlier weeks`} note="Paid this week, no second ad cost" value={m.lateProfit} /> : null}
        <p className="m-0 mt-2 text-[12px] text-gray-500">Weekly salary {money(pay.weeklySalary)}: {pay.gateMet ? "profit after ads is above it." : "profit after ads is below it, so nothing is paid."}</p>
      </div>
      <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
        <p className="m-0 mb-2 text-[13px] font-extrabold">New bonus</p>
        <Line money={money} label={`Base: ${pct(pay.baseShare)} of profit (add-ons taken out)`} note={`Delivery rate ${pay.rate}%`} value={pay.base} />
        {m.lateOrders ? <Line money={money} label={`Late deliveries at ${pct(pay.baseShare)}`} value={pay.late} /> : null}
        <Line money={money} label={`Add-ons: ${pct(pay.addOnShare * pay.addOnFactor)} of add-on profit`} note={`${m.addOnOrders} of ${m.delivered} delivered orders had a ₦3,000+ add-on (${pay.addOnRate}%)`} value={pay.addOns} />
        {pay.capped ? <Line money={money} label="8% limit" note={`8% of ${money(pay.cap / 0.08)}`} value={pay.cap - pay.beforeCap} /> : null}
        <Line money={money} label="= New rules pay" value={pay.total} strong />
        {pay.notes.length ? <ul className="m-0 mt-2 list-disc pl-5 text-[12px] text-amber-800">{pay.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      </div>
    </div>
  );
}

function ManagerLines({ m, money }: { m: ReturnType<typeof managerNewPay>; money: (v: number) => string }) {
  return (
    <div className="bg-violet-50/40 px-4 py-4 dark:bg-slate-800/30">
      <div className="max-w-[560px] rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
        <Line money={money} label={`Team share: ${pct(m.share)} of team profit (add-ons taken out)`} note={`Team delivery rate ${m.rate}% · team profit after ads ${money(m.teamProfitAfterAds)}`} value={m.teamShare} />
        <Line money={money} label="Add-ons: 3% + 10% of growth" note={`Team add-on profit ${money(m.teamAddOnProfit)} vs last 4 weeks' average ${money(m.addOnAverage)}`} value={m.addOns} />
        <Line money={money} label="Weakest-rep bonus" note={m.weakestName ? `Weakest: ${m.weakestName} at ${Math.round((m.weakestRate ?? 0) * 10) / 10}%. ₦30,000 if everyone is 60%+, ₦15,000 if 55%+` : "No reps this week"} value={m.weakestBonus} />
        {m.capped ? <Line money={money} label="7% limit" value={m.cap - m.beforeCap} /> : null}
        <Line money={money} label="= New rules pay" value={m.total} strong />
        {m.notes.length ? <ul className="m-0 mt-2 list-disc pl-5 text-[12px] text-amber-800">{m.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      </div>
    </div>
  );
}
