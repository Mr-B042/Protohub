import { useMemo, useState, type ReactNode } from "react";
import { ArrowRight, BadgeCheck, CheckCircle2, CircleDollarSign, Layers, PackageCheck, ShoppingCart, Trophy, Truck, Users, Wallet, X } from "lucide-react";
import type { WeeklyReportSnapshot } from "../weekly-report-model";
import { DELIVERY_BONUS_MAIN, WEEKLY_RATE_RULE_MIN_ORDERS, paidInReportWeek } from "../weekly-report-model";
import {
  Bar, Empty, Kpi, LoadState, Met, PageHead, Panel, PeriodPills, StatusPill, card, pct, td, th, weekLabel,
  type PeriodKey, type Status
} from "./kit";

/**
 * My Bonuses · Sales Rep (Bright's design, 7 Dec 2026). Every figure is the
 * rep's own weekly report: the same snapshot the Weekly Reports page builds
 * and the manager approves, so this page can never show a different bonus.
 */

export type RepWeek = {
  weekStart: string; weekEnd: string;
  /** Null when the week has no report yet and no live figures. */
  snapshot: WeeklyReportSnapshot | null;
  status: Status; statusLabel?: string;
  /** The week still running (figures move until Saturday). */
  live: boolean;
};
export type RepChallenge = {
  id: string; product: string; from: string; to: string;
  targetUnits: number; deliveredUnits: number; rewardAmount: number; earned: number;
  rate: number | null; tierPercent: number; payable: number; paid: boolean;
  milestonesHit: number; milestones: number;
};
export type RepTeamChallenge = {
  name: string; sellTo: string; teamName: string; teamColor: string; teamPoints: number;
  rivals: Array<{ name: string; points: number; color: string }>;
  myPoints: number; myOrders: number; myPending: number;
  next: { target: number; winnerAmount: number; runnerUpAmount: number } | null;
} | null;

type Props = {
  name: string; today: string; money: (value: number) => string;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  /** The weeks of the chosen period, oldest first. */
  weeks: RepWeek[];
  /** The week before the period, for "vs last week". */
  before: RepWeek | null;
  /** Up to 8 recent weeks, newest first, for "Your weeks". */
  history: RepWeek[];
  challenges: RepChallenge[]; team: RepTeamChallenge;
  loading: boolean; error: string; onRetry: () => void;
  onOpenOrder: (orderId: string) => void;
  /** Head of Sales only: the "My sales bonus | Head of Sales bonus" switch and the page subtitle. */
  tabs?: ReactNode; roleLabel?: string;
  /** New bonus rules preview (2 Jan 2027); only while the Owner's staff switch is on. */
  newRules?: ReactNode;
};

const sumBy = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + (pick(r) || 0), 0);

function weekFigures(snaps: WeeklyReportSnapshot[]) {
  const orders = sumBy(snaps, (s) => s.totals.orders);
  const delivered = sumBy(snaps, (s) => s.totals.delivered);
  const deliveredRows = snaps.flatMap((s) => (s.orders ?? []).filter((o) => paidInReportWeek(o, s.weekStart)));
  const revenue = sumBy(deliveredRows, (o) => o.amount);
  const upsells = sumBy(snaps, (s) => s.totals.upsellOrders);
  const crossSells = sumBy(snaps, (s) => s.totals.crossSellOrders);
  return {
    orders, delivered, rate: pct(delivered, orders),
    deliveredForBonus: sumBy(snaps, (s) => s.totals.deliveredForBonus),
    aov: deliveredRows.length ? Math.round(revenue / deliveredRows.length) : 0,
    upsells, crossSells,
    base: sumBy(snaps, (s) => s.totals.baseBonus),
    upsellBonus: sumBy(snaps, (s) => s.totals.upsellBonus),
    crossSellBonus: sumBy(snaps, (s) => s.totals.crossSellBonus),
    deliveryBonus: sumBy(snaps, (s) => s.totals.deliveryBonus ?? 0),
    reviewBonus: sumBy(snaps, (s) => s.totals.reviewBonus ?? 0),
    adjustments: sumBy(snaps, (s) => s.totals.adjustments ?? 0),
    fines: sumBy(snaps, (s) => s.totals.fines),
    rateCut: sumBy(snaps, (s) => s.totals.rateCut ?? 0),
    payoutChange: sumBy(snaps, (s) => s.totals.payoutChange ?? 0),
    final: sumBy(snaps, (s) => s.totals.finalBonus),
    rows: snaps.flatMap((s) => (s.orders ?? []).map((o) => ({ ...o, weekStart: s.weekStart, weekEnd: s.weekEnd })))
  };
}

export default function SalesRepBonuses(p: Props) {
  const { money } = p;
  const [allOrders, setAllOrders] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const snaps = useMemo(() => p.weeks.map((w) => w.snapshot).filter(Boolean) as WeeklyReportSnapshot[], [p.weeks]);
  const f = useMemo(() => weekFigures(snaps), [snaps]);
  const prev = useMemo(() => (p.before?.snapshot ? weekFigures([p.before.snapshot]) : null), [p.before]);
  const single = p.weeks.length === 1 ? p.weeks[0] : null;
  const liveWeek = single?.live ? single : null;
  const periodWord = single ? (single.live ? "This week" : "That week") : "These weeks";

  // Projection: only for the running week, at the pace so far.
  const daysIn = liveWeek ? Math.min(7, Math.max(1, Math.round((Date.parse(`${p.today}T12:00:00Z`) - Date.parse(`${liveWeek.weekStart}T12:00:00Z`)) / 86_400_000) + 1)) : 0;
  const projected = liveWeek && daysIn < 7 ? Math.round((f.final / daysIn) * 7) : null;
  const ordersChange = prev && prev.orders > 0 ? Math.round(((f.orders - prev.orders) / prev.orders) * 100) : null;

  // The weekly rate rule, as it stands (a single week) or per week.
  const ruleFor = (orders: number, rate: number) => orders < WEEKLY_RATE_RULE_MIN_ORDERS
    ? { tone: "ok" as const, title: "Paid in full", sub: `Fewer than ${WEEKLY_RATE_RULE_MIN_ORDERS} orders, so the delivery rate does not cut your bonus` }
    : rate >= 65 ? { tone: "ok" as const, title: "Qualified for full bonus", sub: "Delivery rate 65% or more" }
      : rate >= 60 ? { tone: "warn" as const, title: "Upsell and cross-sell paid at half", sub: "Delivery rate 60–64%: base in full, extras half" }
        : { tone: "bad" as const, title: "All bonus paid at half", sub: "Delivery rate under 60%: base, upsell and cross-sell half" };
  const rule = ruleFor(f.orders, f.rate);
  const toFull = f.orders >= WEEKLY_RATE_RULE_MIN_ORDERS && f.rate < 65 ? Math.max(0, Math.ceil(f.orders * 0.65) - f.delivered) : 0;

  const deliveredRows = f.rows.filter((o) => paidInReportWeek(o, o.weekStart));
  const orderRows = [...f.rows].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const shownOrders = allOrders ? orderRows : orderRows.slice(0, 5);
  const upsellRows = deliveredRows.filter((o) => (o.upsellBonus ?? 0) > 0).length;
  const crossRows = deliveredRows.filter((o) => (o.crossSellBonus ?? 0) > 0).length;
  const addOns = f.upsells + f.crossSells;
  const statusOf = single ? single.status : (p.weeks.some((w) => w.status === "pending" || w.status === "earning") ? "pending" : "approved");

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> {p.roleLabel ?? "Sales Rep"}</>} sub="Your weekly and monthly earnings from orders, upsells, cross-sells and delivery." />
      {p.tabs}
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "last_4", "this_month", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading && !snaps.length} error={p.error} onRetry={p.onRetry} />

      {/* Row 1: headline cards */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.5fr)_repeat(4,minmax(0,1fr))]">
        <div className={`${card} flex items-start gap-3 border-violet-200 bg-violet-50/60 p-4 dark:bg-violet-500/10`}>
          <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white text-[#7C3AED] shadow-sm"><Wallet className="h-6 w-6" /></span>
          <div className="min-w-0">
            <p className="m-0 text-[13.5px] font-semibold text-gray-700">{periodWord}{liveWeek ? " (so far)" : ""}</p>
            <p className="m-0 flex flex-wrap items-center gap-2"><span className="text-[32px] font-black leading-10 text-emerald-700">{money(f.final)}</span><StatusPill status={statusOf} label={single?.statusLabel} /></p>
            <p className="m-0 text-[12.5px] text-gray-600">{projected !== null ? <>Projected: <b>{money(projected)}</b> (if you keep this pace)</> : single ? "What this week's report pays" : `${p.weeks.length} weeks added up`}</p>
          </div>
        </div>
        <Kpi icon={ShoppingCart} label="Orders" value={f.orders} sub={ordersChange !== null && single ? <span className={ordersChange >= 0 ? "font-bold text-emerald-700" : "font-bold text-rose-600"}>{ordersChange >= 0 ? "+" : ""}{ordersChange}% vs last week</span> : "placed by you"} />
        <Kpi icon={Truck} label="Delivered" value={f.delivered} sub={<span className={f.rate >= 65 ? "font-bold text-emerald-700" : f.rate >= 60 ? "font-bold text-amber-700" : "font-bold text-rose-600"}>{f.rate}% delivery rate</span>} />
        <Kpi icon={CircleDollarSign} label="Average order" value={money(f.aov)} sub="per delivered order" />
        <Kpi icon={Layers} label="Upsells / Add-ons" value={addOns} sub={<span className="font-bold text-emerald-700">{f.upsells} upsell · {f.crossSells} cross-sell</span>} />
      </div>

      {p.newRules ?? null}

      {/* Row 2: eligibility + where the bonus comes from */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel title={<>Bonus eligibility <span className="font-semibold text-gray-500">({periodWord.toLowerCase()})</span></>}>
          <div className={`flex items-start justify-between gap-3 rounded-xl px-4 py-3 ${rule.tone === "ok" ? "bg-emerald-50" : rule.tone === "warn" ? "bg-amber-50" : "bg-rose-50"}`}>
            <div className="flex items-start gap-3">
              {rule.tone === "ok" ? <CheckCircle2 className="h-7 w-7 shrink-0 text-emerald-600" /> : <X className={`h-7 w-7 shrink-0 ${rule.tone === "warn" ? "text-amber-600" : "text-rose-600"}`} />}
              <div><p className="m-0 text-[15px] font-extrabold text-gray-900">{rule.title}</p><p className="m-0 text-[12.5px] text-gray-600">{rule.sub}{toFull ? ` · ${toFull} more delivered would reach 65%` : ""}</p></div>
            </div>
            <button type="button" onClick={() => setRulesOpen((v) => !v)} className="!min-h-0 shrink-0 text-[13px] font-bold text-[#7C3AED]">{rulesOpen ? "Hide rules" : "View rules"}</button>
          </div>
          {rulesOpen ? (
            <ul className="m-0 mt-3 list-disc space-y-1 pl-5 text-[12.5px] text-gray-700">
              <li>Delivery rate = orders you placed in the week that were delivered ÷ orders you placed.</li>
              <li>65% or more: base, upsell and cross-sell paid in full. 60–64%: base in full, upsell and cross-sell half. Under 60%: all half.</li>
              <li>Fewer than {WEEKLY_RATE_RULE_MIN_ORDERS} orders in the week: paid in full whatever the rate.</li>
              <li>Delivery bonus: ₦{DELIVERY_BONUS_MAIN.perOrder} per delivered order with {DELIVERY_BONUS_MAIN.minOrders}+ orders at {DELIVERY_BONUS_MAIN.minRate}%+ (₦400 for one product with 50+ orders at 70%+).</li>
              <li>Bonus is paid on orders delivered in the week. Fines come off the total.</li>
            </ul>
          ) : null}
          <div className="mt-3 space-y-3">
            <div className={`${card} flex items-center gap-3 p-3`}>
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-[#7C3AED]"><PackageCheck className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2"><span className="text-[14px] font-bold">Delivery rate (DR)</span><b className="text-[20px]">{f.rate}%</b></div>
                <Bar value={f.rate} max={100} color={f.rate >= 65 ? "#16A34A" : f.rate >= 60 ? "#F59E0B" : "#E11D48"} markers={[{ at: 60, label: "60%" }, { at: 65, label: "65%" }]} />
                <p className="m-0 mt-1 text-right text-[12px] text-gray-500">≥ 65% for full bonus {f.rate >= 65 ? <Met ok label="" /> : null}</p>
              </div>
            </div>
            <div className={`${card} flex items-center gap-3 p-3`}>
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-[#7C3AED]"><ShoppingCart className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2"><span className="text-[14px] font-bold">Orders placed</span><b className="text-[20px]">{f.orders}</b></div>
                <Bar value={f.orders} max={Math.max(DELIVERY_BONUS_MAIN.minOrders, f.orders)} color="#16A34A" markers={[{ at: WEEKLY_RATE_RULE_MIN_ORDERS, label: "20" }, { at: DELIVERY_BONUS_MAIN.minOrders, label: "50" }]} />
                <p className="m-0 mt-1 text-right text-[12px] text-gray-500">Under {WEEKLY_RATE_RULE_MIN_ORDERS}: paid in full · {DELIVERY_BONUS_MAIN.minOrders}+ at {DELIVERY_BONUS_MAIN.minRate}%: delivery bonus</p>
              </div>
            </div>
          </div>
        </Panel>

        <div className="space-y-3">
          <Panel title={<>Your bonus <span className="font-semibold text-gray-500">(where it comes from)</span></>}>
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: "Base", sub: `${f.deliveredForBonus} delivered`, value: f.base },
                { label: "Upgrades", sub: `${upsellRows} order${upsellRows === 1 ? "" : "s"}`, value: f.upsellBonus },
                { label: "Cross-sells", sub: `${crossRows} order${crossRows === 1 ? "" : "s"}`, value: f.crossSellBonus }
              ].map((b, i) => (
                <div key={b.label} className={`rounded-xl border p-2.5 text-center ${i === 0 ? "border-violet-300 bg-violet-50/60" : "border-gray-200"}`}>
                  <p className="m-0 text-[20px] font-black">{money(b.value)}</p>
                  <p className="m-0 text-[12.5px] font-semibold text-gray-700">{b.label}</p>
                  <p className="m-0 text-[11.5px] text-gray-500">{b.sub}</p>
                </div>
              ))}
            </div>
            <div className="mt-2 space-y-1 rounded-xl bg-violet-50 px-3 py-2 text-[12.5px] text-gray-800">
              {f.deliveryBonus ? <p className="m-0 flex justify-between"><span>Delivery bonus</span><b className="text-emerald-700">+{money(f.deliveryBonus)}</b></p> : <p className="m-0 flex justify-between"><span>Delivery bonus ({DELIVERY_BONUS_MAIN.minOrders}+ orders at {DELIVERY_BONUS_MAIN.minRate}%+)</span><b>{money(0)}</b></p>}
              {f.reviewBonus ? <p className="m-0 flex justify-between"><span>Customer reviews</span><b className="text-emerald-700">+{money(f.reviewBonus)}</b></p> : null}
              {f.adjustments ? <p className="m-0 flex justify-between"><span>Bonus corrections</span><b>{f.adjustments > 0 ? "+" : "−"}{money(Math.abs(f.adjustments))}</b></p> : null}
              {f.rateCut ? <p className="m-0 flex justify-between"><span>Cut by the delivery rate</span><b className="text-rose-600">−{money(f.rateCut)}</b></p> : null}
              {f.fines ? <p className="m-0 flex justify-between"><span>Fines</span><b className="text-rose-600">−{money(f.fines)}</b></p> : null}
              {f.payoutChange ? <p className="m-0 flex justify-between"><span>Manager's change</span><b>{f.payoutChange > 0 ? "+" : "−"}{money(Math.abs(f.payoutChange))}</b></p> : null}
              <p className="m-0 flex justify-between border-t border-violet-200 pt-1 font-extrabold"><span>= You are paid</span><span>{money(f.final)}</span></p>
            </div>
          </Panel>
          <section className={`${card} border-violet-200 bg-violet-50/50 p-4`}>
            <p className="m-0 mb-2 flex items-center gap-2 text-[15px] font-extrabold"><Trophy className="h-5 w-5 text-[#7C3AED]" />{periodWord}'s performance</p>
            <div className="grid grid-cols-5 divide-x divide-violet-200 text-center">
              {[["Orders", f.orders], ["Delivered", f.delivered], ["DR", `${f.rate}%`], ["AOV", money(f.aov)], ["Upsells/Add-ons", <>{addOns} <span className="text-[12px] text-gray-500">({pct(addOns, f.orders)}%)</span></>]].map(([l, v]) => (
                <div key={String(l)} className="min-w-0 px-1"><p className="m-0 text-[12px] text-gray-600">{l}</p><p className="m-0 break-words text-[18px] font-black">{v}</p></div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Row 3: orders + weekly summary */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel title={<>Orders {single?.live ? "this week" : single ? "that week" : "in these weeks"} <span className="text-[12.5px] font-semibold text-gray-500">(Showing {shownOrders.length} of {orderRows.length})</span></>}
          action={orderRows.length > 5 ? <button type="button" onClick={() => setAllOrders((v) => !v)} className="!min-h-0 inline-flex items-center gap-1 text-[13px] font-bold text-[#7C3AED]">{allOrders ? "Show fewer" : "View all"}<ArrowRight className="h-3.5 w-3.5" /></button> : null}>
          {orderRows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full !min-w-0">
                <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Order #", "Customer", "Product(s)", "Amount", "Delivered", "Bonus"].map((h, i) => <th key={h} className={`${th} ${i >= 3 ? "text-right" : ""} ${i === 4 ? "!text-center" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {shownOrders.map((o) => {
                    const inWeek = paidInReportWeek(o, o.weekStart);
                    const failed = ["Failed", "Cancelled", "Rejected", "Returned"].includes(o.status);
                    return (
                      <tr key={`${o.weekStart}-${o.id}`} className="border-t border-gray-100 dark:border-slate-800">
                        <td className={td}><button type="button" onClick={() => p.onOpenOrder(o.id)} className="!min-h-0 font-semibold text-[#7C3AED] hover:underline">#{o.id}</button></td>
                        <td className={td}>{o.customer || "—"}</td>
                        <td className={`${td} max-w-[220px]`}>{o.product}{o.type !== "Standard" ? <span className="ml-1 rounded bg-violet-50 px-1 text-[11px] font-bold text-violet-700">{o.type}</span> : null}</td>
                        <td className={`${td} text-right`}>{money(o.amount)}</td>
                        <td className={`${td} text-center`}>{inWeek || o.status === "Delivered"
                          ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[12px] font-bold text-emerald-700">✓ Yes</span>
                          : failed ? <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[12px] font-bold text-rose-700">✕ No</span>
                            : <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[12px] font-bold text-gray-600">{o.status}</span>}</td>
                        <td className={`${td} text-right font-bold ${o.bonus > 0 && inWeek ? "text-emerald-700" : "text-gray-400"}`} title={o.bonusNote}>{o.bonus > 0 && inWeek ? money(o.bonus) : "–"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <Empty>No orders in {single?.live ? "this week" : "these dates"} yet.</Empty>}
        </Panel>

        <Panel title={`Your ${single ? "weekly" : ""} summary`.replace("  ", " ")}>
          <table className="w-full !min-w-0">
            <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Metric", "Your result", "Target", "Status"].map((h, i) => <th key={h} className={`${th} ${i > 0 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>
              {[
                { icon: Truck, label: "Delivery rate", result: `${f.rate}%`, target: "≥ 65%", ok: f.rate >= 65 || f.orders < WEEKLY_RATE_RULE_MIN_ORDERS },
                { icon: ShoppingCart, label: "Orders placed", result: String(f.orders), target: `${DELIVERY_BONUS_MAIN.minOrders}+ for delivery bonus`, ok: f.orders >= DELIVERY_BONUS_MAIN.minOrders },
                { icon: Layers, label: "Upgrades sold", result: String(f.upsells), target: "each pays", ok: f.upsells > 0 },
                { icon: Users, label: "Cross-sells sold", result: String(f.crossSells), target: "each pays", ok: f.crossSells > 0 },
                { icon: BadgeCheck, label: "Fines", result: money(f.fines), target: money(0), ok: f.fines === 0 }
              ].map((m) => (
                <tr key={m.label} className="border-t border-gray-100 dark:border-slate-800">
                  <td className={td}><span className="inline-flex items-center gap-2"><m.icon className="h-4 w-4 text-[#7C3AED]" />{m.label}</span></td>
                  <td className={`${td} text-right font-bold`}>{m.result}</td>
                  <td className={`${td} text-right text-gray-600`}>{m.target}</td>
                  <td className={`${td} text-right`}><Met ok={m.ok} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>

      {/* Row 4: challenges and team bonus (Bright: "all the challenge bonus, team bonus") */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel title="Monthly product challenges" sub="Paid the week after the month ends, cut by the month's delivery rate (70%+ full, 65–69% half, 60–64% quarter).">
          {p.challenges.length ? (
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Product", "Target", "Progress", "Earned", "Will pay"].map((h, i) => <th key={h} className={`${th} ${i >= 3 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
              <tbody>
                {p.challenges.map((c) => (
                  <tr key={c.id} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={`${td} font-semibold`}>{c.product}<span className="block text-[11.5px] font-normal text-gray-500">{weekLabel(c.from, c.to)}</span></td>
                    <td className={td}>{c.targetUnits} pcs</td>
                    <td className={`${td} min-w-[140px]`}><Bar value={c.deliveredUnits} max={Math.max(1, c.targetUnits)} /><span className="text-[11.5px] text-gray-500">{c.deliveredUnits} / {c.targetUnits} · {c.milestonesHit}/{c.milestones} weeks hit</span></td>
                    <td className={`${td} text-right font-bold`}>{money(c.earned)}</td>
                    <td className={`${td} text-right`}>{c.paid ? <StatusPill status="paid" /> : <b className="text-emerald-700">{money(c.payable)}</b>}<span className="block text-[11px] text-gray-500">{c.rate === null ? "rate not known yet" : `month rate ${c.rate}% → ${c.tierPercent}%`}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty>No monthly product challenge for you right now.</Empty>}
        </Panel>
        <Panel title="Team challenge" sub="Points come from upsells and cross-sells that were delivered and paid.">
          {p.team ? (
            <div className="space-y-2">
              <p className="m-0 text-[14px] font-extrabold">{p.team.name} <span className="font-normal text-gray-500">· ends {new Date(`${p.team.sellTo}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</span></p>
              {[{ name: `${p.team.teamName} (your team)`, points: p.team.teamPoints, color: p.team.teamColor }, ...p.team.rivals].map((t) => {
                const top = Math.max(1, p.team!.next?.target ?? 0, p.team!.teamPoints, ...p.team!.rivals.map((r) => r.points));
                return (
                  <div key={t.name}><div className="flex justify-between text-[13px]"><span className="font-semibold">{t.name}</span><b>{t.points} pts</b></div><Bar value={t.points} max={top} color={t.color || "#7C3AED"} /></div>
                );
              })}
              <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                <div className="rounded-xl bg-violet-50 p-2"><p className="m-0 text-[11.5px] text-gray-600">Your points</p><b className="text-[18px]">{p.team.myPoints}</b></div>
                <div className="rounded-xl bg-violet-50 p-2"><p className="m-0 text-[11.5px] text-gray-600">Your orders</p><b className="text-[18px]">{p.team.myOrders}</b></div>
                <div className="rounded-xl bg-violet-50 p-2"><p className="m-0 text-[11.5px] text-gray-600">Waiting</p><b className="text-[18px]">{p.team.myPending}</b></div>
              </div>
              {p.team.next ? <p className="m-0 rounded-xl bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-800">Next prize at <b>{p.team.next.target} points</b>: {money(p.team.next.winnerAmount)} to the first team, {money(p.team.next.runnerUpAmount)} to the second.</p> : null}
            </div>
          ) : <Empty>No team challenge is running.</Empty>}
        </Panel>
      </div>

      {/* Row 5: your weeks */}
      <Panel title={<>Your weeks <span className="font-semibold text-gray-500">(newest first)</span></>}>
        {p.history.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60"><tr>{["Week", "Orders", "Delivered", "DR", "Average order", "Upsells/Add-ons", "Bonus earned", "Status"].map((h, i) => <th key={h} className={`${th} ${i > 0 && i < 7 ? "text-center" : ""} ${i === 7 ? "text-center" : ""}`}>{h}</th>)}</tr></thead>
              <tbody>
                {p.history.map((w) => {
                  const g = w.snapshot ? weekFigures([w.snapshot]) : null;
                  return (
                    <tr key={w.weekStart} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={`${td} font-semibold`}>{weekLabel(w.weekStart, w.weekEnd)}</td>
                      <td className={`${td} text-center`}>{g ? g.orders : "—"}</td>
                      <td className={`${td} text-center`}>{g ? g.delivered : "—"}</td>
                      <td className={`${td} text-center`}>{g ? `${g.rate}%` : "—"}</td>
                      <td className={`${td} text-center`}>{g ? money(g.aov) : "—"}</td>
                      <td className={`${td} text-center`}>{g ? `${g.upsells + g.crossSells} (${pct(g.upsells + g.crossSells, g.orders)}%)` : "—"}</td>
                      <td className={`${td} text-center font-bold`}>{g ? money(g.final) : "—"}</td>
                      <td className={`${td} text-center`}><StatusPill status={w.status} label={w.statusLabel} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>Your weekly reports will show here once you send them.</Empty>}
      </Panel>
    </div>
  );
}
