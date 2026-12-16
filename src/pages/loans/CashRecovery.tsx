import type { LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";

// "Where the cash goes" (Bright, 16 Dec 2026). Cash the agents have paid in fills
// these in order: the loan first, then the loan money used to restock, then your
// own money put into rounds, then the ads behind these sales, then running costs.
// What's left after all five is real profit in hand.

const STEPS: Record<string, { n: number; title: string; say: string; tone: string }> = {
  loan: { n: 1, title: "Pay back the loan", say: "what you owe the lender, interest included", tone: "#e11d48" },
  restock: { n: 2, title: "Sales money put back into stock", say: "cash from sales that already paid for new rounds", tone: "#0891b2" },
  own: { n: 3, title: "Your own money back", say: "what you put into rounds from your pocket", tone: "#2563eb" },
  ads: { n: 4, title: "Ads money back", say: "the ads behind these sales (paid from your ad account)", tone: "#f59e0b" },
  ops: { n: 5, title: "Running costs back", say: "these sales' share of salaries, bonuses, data…", tone: "#8b5cf6" }
};

export function CashRecoveryCard({ entry }: { entry: LoanEntry }) {
  const r = entry.summary.recovery;
  if (!r) return null;
  const steps = r.steps.filter((s) => s.need > 0);
  if (steps.length === 0) return null;
  const firstOpen = steps.find((s) => s.left > 0);
  const done = steps.filter((s) => s.left <= 0).length;
  const headline = !firstOpen
    ? r.leftOver > 0 ? `Everything is covered: ${money(r.leftOver)} is real profit in hand` : "Everything is covered"
    : `Now filling step ${steps.indexOf(firstOpen) + 1}: ${STEPS[firstOpen.key].title.toLowerCase()} (${money(firstOpen.left)} to go)`;
  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-800 dark:bg-[#0c1722]">
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
        <div className="min-w-0">
          <span className="text-[11.5px] font-black uppercase tracking-wider text-slate-500">Where the cash goes</span>
          <h3 className="m-0 mt-0.5 text-[18px] font-black text-gray-900 dark:text-slate-50">{headline}</h3>
          <p className="m-0 mt-1 text-[12.5px] text-gray-500">The {money(r.cashIn)} agents have paid in fills these in order. Profit only starts once all of them are full.</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <span className="rounded-xl bg-emerald-50 px-3 py-2 text-center dark:bg-emerald-500/10"><b className="block text-[15px] font-black text-emerald-700 dark:text-emerald-300">{money(r.cashIn)}</b><span className="text-[10.5px] font-bold uppercase text-emerald-700/80">paid in</span></span>
          {r.withAgent > 0 && <span className="rounded-xl bg-amber-50 px-3 py-2 text-center dark:bg-amber-500/10"><b className="block text-[15px] font-black text-amber-700 dark:text-amber-300">{money(r.withAgent)}</b><span className="text-[10.5px] font-bold uppercase text-amber-700/80">still with agents</span></span>}
        </div>
      </div>
      <ol className="m-0 list-none space-y-2.5 px-5 pb-4">
        {steps.map((s, i) => {
          const m = STEPS[s.key];
          const pct = s.need > 0 ? Math.min(100, (s.covered / s.need) * 100) : 100;
          const full = s.left <= 0;
          const active = firstOpen?.key === s.key;
          return (
            <li key={s.key} className={`rounded-xl border p-3 ${active ? "border-2" : "border-gray-100 dark:border-slate-800"}`} style={active ? { borderColor: m.tone } : undefined}>
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-black text-white" style={{ background: full ? "#10b981" : m.tone }}>{full ? "✓" : i + 1}</span>
                <span className="min-w-0 flex-1">
                  <b className="block text-[13.5px] text-gray-900 dark:text-slate-100">{m.title}</b>
                  <span className="block text-[11.5px] text-gray-500">{m.say}</span>
                </span>
                <span className="text-right">
                  <b className={`block text-[14px] font-black ${full ? "text-emerald-700" : "text-gray-900 dark:text-slate-100"}`}>{full ? "Covered" : `${money(s.left)} to go`}</b>
                  <span className="block text-[11px] text-gray-500">{money(s.covered)} of {money(s.need)}</span>
                </span>
              </div>
              <span className="mt-2 block h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="block h-full rounded-full transition-all" style={{ width: `${pct}%`, background: full ? "#10b981" : m.tone }} /></span>
            </li>
          );
        })}
        <li className="flex items-center justify-between rounded-xl bg-gray-50 p-3 dark:bg-slate-900">
          <b className="text-[13.5px] text-gray-900 dark:text-slate-100">Profit in hand</b>
          <b className={`text-[16px] font-black ${r.leftOver > 0 ? "text-emerald-700" : "text-gray-400"}`}>{r.leftOver > 0 ? money(r.leftOver) : `Not yet · ${done} of ${steps.length} steps covered`}</b>
        </li>
      </ol>
    </section>
  );
}
