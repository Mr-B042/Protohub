import type { ReactNode } from "react";
import { CalendarDays, Check } from "lucide-react";
import { Bar, Empty, LoadState, PageHead, Panel, PeriodPills, StatusPill, StepLadder, card, td, th, weekLabel, type PeriodKey, type Status, type Step } from "./kit";

/**
 * My Bonuses · Head of Sales (Bright's design, 7 Dec 2026). The levels are the
 * Owner's Head of Sales bonus settings, the week's level is the server's own
 * evaluation (sales-scripts head review), and the weeks are the saved weekly
 * records. Nothing is worked out here.
 */

export type HosTier = { label: string; amount: number; minAov: number; minRate: number; extra?: string };
export type HosRep = { id: string; name: string; orders: number; delivered: number; rate: number; aov: number; expansion: number; script: number };
export type HosWeek = { weekStart: string; weekEnd: string; aov: number; rate: number; level: string; amount: number; status: Status; statusLabel?: string };

type Props = {
  money: (value: number) => string;
  tabs: ReactNode;
  period: PeriodKey; onPeriod: (key: PeriodKey) => void; customPicker: ReactNode;
  /** The app's standard date bar (presets, range picker, arrows); replaces the pills when given. */
  dateBar?: ReactNode;
  weekText: string;
  tiers: HosTier[];
  /** Index of the level reached this week (-1 = none yet). */
  reached: number;
  teamAov: number | null; teamRate: number | null;
  banner: { amount: number; text: string; tone: "info" | "good" | "warn" | "bad" };
  reasons: string[];
  reps: HosRep[];
  weeks: HosWeek[];
  loading: boolean; error: string; onRetry: () => void;
};

const BANNER: Record<Props["banner"]["tone"], string> = {
  info: "border-violet-200 bg-violet-50 text-violet-900",
  good: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warn: "border-amber-200 bg-amber-50 text-amber-900",
  bad: "border-rose-200 bg-rose-50 text-rose-900"
};

function NeedChip({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-0.5 text-[12px] font-bold ${ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
      {ok ? <Check className="h-3.5 w-3.5" /> : null}{children}
    </span>
  );
}

export default function HeadOfSalesBonuses(p: Props) {
  const { money } = p;
  const next = p.tiers[p.reached + 1] ?? null;
  // The chip names the level the figure is measured against: the next level
  // up, or the top level once every level is reached.
  const target = next ?? p.tiers[p.tiers.length - 1] ?? null;
  const targetName = (t: HosTier | null) => (t ? t.label.split(" - ")[0] : "");
  const aovOk = target ? (p.teamAov ?? 0) >= target.minAov : false;
  const rateOk = target ? (p.teamRate ?? 0) >= target.minRate : false;
  const aovMax = Math.max(...p.tiers.map((t) => t.minAov), p.teamAov ?? 0) * 1.1 || 1;
  const steps: Step[] = p.tiers.map((t, i) => ({
    title: targetName(t),
    amount: money(t.amount),
    state: i <= p.reached ? "done" : i === p.reached + 1 ? "current" : "locked",
    lines: [
      <>Team avg order ≥ {money(t.minAov)}</>,
      <>Team delivery ≥ {t.minRate}%</>,
      ...(t.extra ? [<>{t.extra}</>] : [])
    ]
  }));
  const totals = p.reps.reduce((s, r) => ({ orders: s.orders + r.orders, delivered: s.delivered + r.delivered, expansion: s.expansion + r.expansion, script: s.script + r.script }), { orders: 0, delivered: 0, expansion: 0, script: 0 });

  return (
    <div className="space-y-4">
      <PageHead title={<>My Bonuses <span className="text-gray-400">·</span> Head of Sales</>} sub="Your team bonus: the level your team reached and what each rep added." />
      {p.tabs}
      {p.dateBar ?? <PeriodPills options={["this_week", "last_week", "last_4", "this_month", "custom"]} value={p.period} onChange={p.onPeriod} custom={p.customPicker} />}
      <LoadState loading={p.loading} error={p.error} onRetry={p.onRetry} />

      <section className={`${card} p-4`}>
        <p className="m-0 mb-3 text-[12px] font-semibold text-gray-500">Levels for {p.weekText}</p>
        {steps.length ? <StepLadder steps={steps} /> : <Empty>No Head of Sales levels are set yet. The Owner sets them in Head of Sales settings.</Empty>}
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className={`${card} p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="m-0 text-[13px] font-semibold text-gray-600 dark:text-slate-400">Team average order</p>
              <p className="m-0 mt-1 text-[26px] font-black text-gray-900 dark:text-white">{p.teamAov == null ? "—" : money(p.teamAov)}</p>
            </div>
            {target ? <NeedChip ok={aovOk}>{targetName(target)} needs {money(target.minAov)}</NeedChip> : null}
          </div>
          <div className="mt-3"><Bar value={p.teamAov ?? 0} max={aovMax} color={aovOk ? "#16A34A" : "#F59E0B"} markers={target ? [{ at: target.minAov, label: `${targetName(target)}: ${money(target.minAov)}` }] : []} /></div>
        </section>
        <section className={`${card} p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="m-0 text-[13px] font-semibold text-gray-600 dark:text-slate-400">Team delivery rate</p>
              <p className="m-0 mt-1 text-[26px] font-black text-gray-900 dark:text-white">{p.teamRate == null ? "—" : `${p.teamRate}%`}</p>
            </div>
            {target ? <NeedChip ok={rateOk}>{targetName(target)} needs {target.minRate}%</NeedChip> : null}
          </div>
          <div className="mt-3"><Bar value={p.teamRate ?? 0} max={100} color={rateOk ? "#16A34A" : "#F59E0B"} markers={target ? [{ at: target.minRate, label: `${targetName(target)}: ${target.minRate}%` }] : []} /></div>
        </section>
      </div>

      <div className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${BANNER[p.banner.tone]}`}>
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-white/70"><CalendarDays className="h-5 w-5" /></span>
        <p className="m-0 text-[15px] font-extrabold">{p.weekText}: {money(p.banner.amount)} so far · {p.banner.text}</p>
        {p.reasons.length ? <ul className="m-0 w-full list-disc pl-14 text-[12.5px] font-medium">{p.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
      </div>

      <Panel title="Where it comes from: your team" sub={`${p.weekText}. Reps you lead, with what each one added.`}>
        {p.reps.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr>
                  <th className={th}>Rep</th><th className={`${th} text-right`}>Orders</th><th className={`${th} text-right`}>Delivered</th><th className={`${th} text-right`}>Rate</th>
                  <th className={`${th} text-right`}>Average order</th><th className={`${th} text-right`}>Upgrades + add-ons</th><th className={`${th} text-right`}>Orders used a script</th>
                </tr>
              </thead>
              <tbody>
                {p.reps.map((r) => (
                  <tr key={r.id} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={td}>
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-100 text-[11px] font-black text-violet-700">{r.name.slice(0, 1).toUpperCase()}</span>{r.name}
                      </span>
                    </td>
                    <td className={`${td} text-right`}>{r.orders}</td>
                    <td className={`${td} text-right`}>{r.delivered}</td>
                    <td className={`${td} text-right font-bold`}>{r.rate}%</td>
                    <td className={`${td} text-right`}>{money(r.aov)}</td>
                    <td className={`${td} text-right`}>{r.expansion}</td>
                    <td className={`${td} text-right`}>{r.script}</td>
                  </tr>
                ))}
                <tr className="border-t border-gray-200 bg-gray-50/70 font-bold dark:border-slate-700 dark:bg-slate-800/40">
                  <td className={td}>Team</td>
                  <td className={`${td} text-right`}>{totals.orders}</td>
                  <td className={`${td} text-right`}>{totals.delivered}</td>
                  <td className={`${td} text-right`}>{p.teamRate == null ? "—" : `${p.teamRate}%`}</td>
                  <td className={`${td} text-right`}>{p.teamAov == null ? "—" : money(p.teamAov)}</td>
                  <td className={`${td} text-right`}>{totals.expansion}</td>
                  <td className={`${td} text-right`}>{totals.script}</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : <Empty>No team orders for {p.weekText} yet.</Empty>}
      </Panel>

      <Panel title="Your weeks" sub="Each week's level and what the Owner decided.">
        {p.weeks.length ? (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-0">
              <thead className="bg-gray-50 dark:bg-slate-800/60">
                <tr>
                  <th className={th}>Week</th><th className={`${th} text-right`}>Team average order</th><th className={`${th} text-right`}>Team rate</th>
                  <th className={th}>Level reached</th><th className={`${th} text-right`}>Amount</th><th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {p.weeks.map((w) => (
                  <tr key={w.weekStart} className="border-t border-gray-100 dark:border-slate-800">
                    <td className={`${td} whitespace-nowrap font-semibold`}>{weekLabel(w.weekStart, w.weekEnd)}</td>
                    <td className={`${td} text-right`}>{money(w.aov)}</td>
                    <td className={`${td} text-right`}>{w.rate}%</td>
                    <td className={td}>{w.amount > 0 ? <span className="inline-flex items-center gap-1 font-bold text-emerald-700"><Check className="h-3.5 w-3.5" />{w.level}</span> : <span className="text-gray-500">{w.level}</span>}</td>
                    <td className={`${td} text-right font-bold`}>{money(w.amount)}</td>
                    <td className={td}><StatusPill status={w.status} label={w.statusLabel} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No weeks saved yet. A week shows here once its report is saved.</Empty>}
      </Panel>
    </div>
  );
}
