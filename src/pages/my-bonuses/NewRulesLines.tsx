import type { BonusPreviewRep } from "../../lib/api";
import type { ManagerNewPay, RepNewPay } from "../../lib/profit-share-bonus";

/** Breakdown lines for the new bonus rules, shared by the Owner panel and My Bonuses. */

export const pct = (share: number) => `${Math.round(share * 10000) / 100}%`;

export function Line({ label, value, note, money, strong }: { label: string; value: number; note?: string; money: (v: number) => string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-0.5 text-[13px] ${strong ? "mt-1 border-t border-gray-200 pt-1.5 font-black dark:border-slate-700" : ""}`}>
      <span className="text-gray-600 dark:text-slate-400">{label}{note ? <span className="block text-[11.5px] text-gray-400">{note}</span> : null}</span>
      <b className="shrink-0 whitespace-nowrap">{money(value)}</b>
    </div>
  );
}

export function RepLines({ pay, m, money }: { pay: RepNewPay; m: BonusPreviewRep; money: (v: number) => string }) {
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

export function ManagerLines({ m, money }: { m: ManagerNewPay; money: (v: number) => string }) {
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
