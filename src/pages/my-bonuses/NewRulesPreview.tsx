import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FlaskConical } from "lucide-react";
import { bonusPreviewApi, featureSwitchesApi, type BonusPreviewWeek } from "../../lib/api";
import { PROFIT_SHARE_FIRST_WEEK, managerNewPay, repNewPay } from "../../lib/profit-share-bonus";
import { Empty, Panel, card, td, th } from "./kit";
import { ManagerLines, RepLines } from "./NewRulesLines";

/**
 * New bonus rules, side by side with today's pay (Bright, 2 Jan 2027, step 1).
 * Also holds the Owner's two switches: show the preview to staff (step 2) and
 * pay weeks from 3 Jan 2027 on the new rules (step 3). Weeks before 3 Jan 2027
 * are last year's and always stay on the old rules while last year's bonuses
 * are cleared.
 */

export type PreviewOldRep = { repId: string; name: string; rate: number; orders: number; delivered: number; oldPay: number };

type Props = {
  weekStart: string;
  money: (value: number) => string;
  oldReps: PreviewOldRep[];
  oldManager: { name: string; total: number; rate: number } | null;
  oldHeadOfSales: { name: string; amount: number } | null;
};

export default function NewRulesPreview(p: Props) {
  const { money, weekStart } = p;
  const [data, setData] = useState<BonusPreviewWeek | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [tries, setTries] = useState(0);
  // Owner's switch: show the new rules on the reps' and manager's My Bonuses pages.
  const [staffOn, setStaffOn] = useState<boolean | null>(null);
  const [staffBusy, setStaffBusy] = useState(false);
  const [staffMsg, setStaffMsg] = useState("");
  // Owner's switch: PAY weeks from 3 Jan 2027 on the new rules (step 3).
  const [payOn, setPayOn] = useState<boolean | null>(null);
  const [payBusy, setPayBusy] = useState(false);
  const [payMsg, setPayMsg] = useState("");
  useEffect(() => {
    let live = true;
    featureSwitchesApi.list()
      .then((result) => {
        if (!live) return;
        setStaffOn(result.switches.find((row) => row.key === "bonus.new_rules_staff")?.on ?? false);
        setPayOn(result.switches.find((row) => row.key === "bonus.new_rules_pay")?.on ?? false);
      })
      .catch(() => { if (live) { setStaffOn(null); setPayOn(null); } });
    return () => { live = false; };
  }, []);
  const flipPay = async () => {
    if (payOn === null) return;
    const question = payOn
      ? "Switch pay back to the old rules? Weekly reports not sent yet, the manager's bonus and payroll go back to today's rules. Reports already sent keep the figure they were sent with."
      : "Pay weeks from 3 Jan 2027 on the new rules? Weekly reports, the manager's bonus and payroll switch to the new rules, and the Head of Sales bonus stops. Last year's weeks stay on the old rules.";
    if (!window.confirm(question)) return;
    setPayBusy(true);
    setPayMsg("");
    try {
      const result = await featureSwitchesApi.set("bonus.new_rules_pay", !payOn);
      const on = result.switches.find((row) => row.key === "bonus.new_rules_pay")?.on ?? false;
      setPayOn(on);
      setPayMsg(on ? "Weeks from 3 Jan 2027 are now paid on the new rules. Reps see it on their weekly report." : "Back on the old rules for every week.");
      setTries((n) => n + 1);
    } catch (err) {
      setPayMsg(`Could not change it. ${(err as Error)?.message ?? "Try again."}`);
    } finally {
      setPayBusy(false);
    }
  };
  const flipStaff = async () => {
    if (staffOn === null) return;
    setStaffBusy(true);
    setStaffMsg("");
    try {
      const result = await featureSwitchesApi.set("bonus.new_rules_staff", !staffOn);
      const on = result.switches.find((row) => row.key === "bonus.new_rules_staff")?.on ?? false;
      setStaffOn(on);
      setStaffMsg(on ? "Reps and the manager now see the new-rules preview on My Bonuses (weeks from 3 Jan 2027)." : "Hidden from reps and the manager again.");
    } catch (err) {
      setStaffMsg(`Could not change it. ${(err as Error)?.message ?? "Try again."}`);
    } finally {
      setStaffBusy(false);
    }
  };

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
      sub="Today's pay next to what the new profit-share rules pay for the same week."
      action={view ? <button type="button" onClick={() => setOpen((cur) => (cur.size ? new Set() : new Set(["manager", ...view.reps.map((r) => r.money.repId)])))} className="!min-h-0 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[12.5px] font-bold text-violet-700">{open.size ? "Close all" : "Open all"}</button> : undefined}>
      <div className={`mb-3 rounded-xl border px-3 py-2 text-[13px] ${lastYear ? "border-amber-200 bg-amber-50 text-amber-900" : "border-violet-200 bg-violet-50 text-violet-900"}`}>
        {lastYear
          ? <><b>Last year's week: paid on the old rules.</b> Last year's bonuses are still being cleared, so this week stays on today's rules. The new column is a test only.</>
          : data?.paid
            ? <><b>This week is paid on the new rules.</b> The weekly reports, the manager's bonus and payroll use the new column. "Today's" shows what the reports carry, so sent reports already show the new figure.</>
            : <><b>Nothing is paid on the new column yet.</b> Pay, weekly reports and payroll still follow today's rules. The new rules start from the week of 3 Jan 2027 once you switch them on below.</>}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13.5px] font-bold text-gray-900 dark:text-white">Pay on the new rules</p>
          <p className="m-0 text-[12px] text-gray-500">Weeks from 3 Jan 2027: the weekly report, the manager's bonus and payroll use the new rules, and the Head of Sales bonus stops. Last year's weeks always stay on the old rules.</p>
          {payMsg ? <p className="m-0 mt-1 text-[12px] font-semibold text-violet-800">{payMsg}</p> : null}
        </div>
        <button type="button" role="switch" aria-checked={Boolean(payOn)} aria-label={`Pay on the new rules: ${payOn ? "on" : "off"}`}
          disabled={payBusy || payOn === null} onClick={flipPay}
          className={`!min-h-0 shrink-0 rounded-full border px-3 py-1.5 text-[12.5px] font-bold disabled:opacity-60 ${payOn ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-gray-300 bg-gray-100 text-gray-600"}`}>
          {payOn === null ? "…" : payOn ? "On" : "Off"}
        </button>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13.5px] font-bold text-gray-900 dark:text-white">Show the preview to staff</p>
          <p className="m-0 text-[12px] text-gray-500">Reps and the manager see their own new-rules pay next to today's on My Bonuses, for weeks from 3 Jan 2027. Pay is unchanged either way.</p>
          {staffMsg ? <p className="m-0 mt-1 text-[12px] font-semibold text-violet-800">{staffMsg}</p> : null}
        </div>
        <button type="button" role="switch" aria-checked={Boolean(staffOn)} aria-label={`Show the preview to staff: ${staffOn ? "on" : "off"}`}
          disabled={staffBusy || staffOn === null} onClick={flipStaff}
          className={`!min-h-0 shrink-0 rounded-full border px-3 py-1.5 text-[12.5px] font-bold disabled:opacity-60 ${staffOn ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-gray-300 bg-gray-100 text-gray-600"}`}>
          {staffOn === null ? "…" : staffOn ? "On" : "Off"}
        </button>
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
              { label: data?.paid ? "On the weekly reports (before fines)" : "Today's rules (before fines)", value: money(view.oldTotal), tone: "text-gray-900 dark:text-white" },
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
                  <tr><th className={th}>Name</th><th className={`${th} text-right`}>Orders</th><th className={`${th} text-right`}>Delivered</th><th className={`${th} text-right`}>Profit after ads</th><th className={`${th} text-right`}>{data?.paid ? "On reports" : "Today's rules"}</th><th className={`${th} text-right`}>New rules</th><th className={`${th} text-right`}>Change</th></tr>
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
