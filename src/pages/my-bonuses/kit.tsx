import type { ComponentType, ReactNode } from "react";
import { Check, Lock } from "lucide-react";

/**
 * Building blocks shared by every "My Bonuses" screen (Bright's designs,
 * 7 Dec 2026). Layout only: every figure comes from the app's own pay rules.
 */

export type Icon = ComponentType<{ className?: string }>;
export const PURPLE = "#7C3AED";

export const card = "rounded-2xl border border-gray-200/80 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:border-slate-800 dark:bg-slate-900";
export const th = "px-3 py-2 text-left text-[11.5px] font-bold text-gray-600 dark:text-slate-400";
export const td = "px-3 py-2.5 text-[13px] text-gray-800 dark:text-slate-200";

export type PeriodKey = "this_week" | "last_week" | "last_4" | "this_month" | "last_month" | "last_3_months" | "custom";
export const PERIOD_LABEL: Record<PeriodKey, string> = {
  this_week: "This week", last_week: "Last week", last_4: "Last 4 weeks", this_month: "This month",
  last_month: "Last month", last_3_months: "Last 3 months", custom: "Custom range"
};

/** The row of period buttons under each page title. */
export function PeriodPills({ options, value, onChange, custom }: {
  options: PeriodKey[]; value: PeriodKey; onChange: (key: PeriodKey) => void;
  /** Shown after the buttons when "Custom range" is picked. */
  custom?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map((key) => (
        <button key={key} type="button" onClick={() => onChange(key)}
          className={`!min-h-0 rounded-full border px-4 py-1.5 text-[13px] font-semibold transition ${value === key
            ? "border-transparent bg-[#7C3AED] text-white shadow-sm"
            : "border-gray-200 bg-white text-gray-700 hover:border-violet-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}>
          {PERIOD_LABEL[key]}
        </button>
      ))}
      {value === "custom" ? custom : null}
    </div>
  );
}

export function PageHead({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="m-0 text-[26px] font-black tracking-tight text-gray-900 dark:text-slate-50">{title}</h1>
        {sub ? <p className="m-0 mt-1 text-[14px] text-gray-500 dark:text-slate-400">{sub}</p> : null}
      </div>
      {right}
    </header>
  );
}

export function Panel({ title, sub, action, children, className = "" }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`${card} p-4 ${className}`}>
      {title ? (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="m-0 text-[17px] font-extrabold text-gray-900 dark:text-slate-50">{title}</h2>
            {sub ? <p className="m-0 mt-0.5 text-[12.5px] text-gray-500">{sub}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** A numbered section heading, as on the Manager design ("1 Weekly manager bonus"). */
export function NumberedTitle({ n, children }: { n: number; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#7C3AED] text-[13px] font-black text-white">{n}</span>
      {children}
    </span>
  );
}

export function Kpi({ icon: I, label, value, sub, tone = PURPLE, big, className = "" }: {
  icon: Icon; label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: string; big?: boolean; className?: string;
}) {
  return (
    <div className={`${card} flex min-w-0 items-start gap-3 p-4 ${className}`}>
      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: `${tone}14`, color: tone }}><I className="h-5 w-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[13px] font-semibold text-gray-600 dark:text-slate-400">{label}</p>
        <p className={`m-0 mt-0.5 break-words font-black text-gray-900 dark:text-slate-50 ${big ? "text-[30px] leading-9" : "text-[24px] leading-8"}`}>{value}</p>
        {sub ? <div className="mt-0.5 text-[12.5px] text-gray-500">{sub}</div> : null}
      </div>
    </div>
  );
}

export type Status = "earning" | "pending" | "held" | "approved" | "paid" | "not_sent" | "withheld";
const STATUS: Record<Status, { label: string; cls: string }> = {
  earning: { label: "Earning", cls: "bg-emerald-100 text-emerald-800" },
  pending: { label: "Pending", cls: "bg-amber-100 text-amber-800" },
  held: { label: "Held", cls: "bg-amber-100 text-amber-800" },
  approved: { label: "Approved", cls: "bg-emerald-100 text-emerald-800" },
  paid: { label: "Paid", cls: "bg-emerald-100 text-emerald-800" },
  not_sent: { label: "Not sent", cls: "bg-gray-100 text-gray-600" },
  withheld: { label: "Withheld", cls: "bg-rose-100 text-rose-700" }
};
export function StatusPill({ status, label }: { status: Status; label?: string }) {
  const s = STATUS[status];
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-bold ${s.cls}`}>{label ?? s.label}</span>;
}

/** A met / not met tick. */
export function Met({ ok, label }: { ok: boolean; label?: string }) {
  return ok
    ? <span className="inline-flex items-center gap-1 font-bold text-emerald-700"><span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-3 w-3" /></span>{label ?? "Met"}</span>
    : <span className="inline-flex items-center gap-1 font-bold text-amber-700"><span className="inline-flex h-4 w-4 items-center justify-center rounded-full border-2 border-amber-500" />{label ?? "Not yet"}</span>;
}

/** A progress bar with an optional marker line (e.g. the 65% target). */
export function Bar({ value, max, color = "#16A34A", markers = [] }: { value: number; max: number; color?: string; markers?: Array<{ at: number; label?: string }> }) {
  const pctOf = (v: number) => `${Math.max(0, Math.min(100, max > 0 ? (v / max) * 100 : 0))}%`;
  return (
    <span className="relative block h-2.5 rounded-full bg-gray-100 dark:bg-slate-800">
      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: pctOf(value), background: color }} />
      {markers.map((m) => (
        <span key={m.at} title={m.label} className="absolute -top-1 bottom-[-4px] w-0.5 rounded bg-gray-400" style={{ left: pctOf(m.at) }} />
      ))}
    </span>
  );
}

export type Step = { title: ReactNode; amount: ReactNode; lines?: ReactNode[]; state: "done" | "current" | "locked" };
/** Steps joined by a line: tick for reached, ring for the current one, lock ahead (Head of Sales, Sales Closer). */
export function StepLadder({ steps, compact }: { steps: Step[]; compact?: boolean }) {
  return (
    <div className="grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
      {steps.map((s, i) => {
        const dot = s.state === "done"
          ? <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-4 w-4" /></span>
          : s.state === "current"
            ? <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border-[5px] border-[#7C3AED] bg-white" />
            : <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-gray-300 bg-white text-gray-400"><Lock className="h-3.5 w-3.5" /></span>;
        const leftDone = i > 0 && steps[i].state !== "locked";
        const rightDone = i < steps.length - 1 && steps[i + 1].state !== "locked";
        return (
          <div key={i} className={`min-w-0 px-1 text-center ${!compact && i > 0 ? "border-l border-gray-100 dark:border-slate-800" : ""}`}>
            <div className="relative flex items-center justify-center">
              {i > 0 ? <span className={`absolute left-0 right-1/2 top-1/2 h-0.5 -translate-y-1/2 ${leftDone ? (s.state === "current" ? "bg-[#7C3AED]" : "bg-emerald-500") : "bg-gray-200"}`} /> : null}
              {i < steps.length - 1 ? <span className={`absolute left-1/2 right-0 top-1/2 h-0.5 -translate-y-1/2 ${rightDone ? (steps[i + 1].state === "current" ? "bg-[#7C3AED]" : "bg-emerald-500") : "bg-gray-200"}`} /> : null}
              <span className="relative flex">{dot}</span>
            </div>
            <p className={`m-0 mt-2 font-extrabold ${compact ? "text-[13px]" : "text-[16px]"} ${s.state === "done" ? "text-emerald-700" : s.state === "current" ? "text-[#7C3AED]" : "text-gray-800 dark:text-slate-200"}`}>{s.title}</p>
            <p className={`m-0 font-black ${compact ? "text-[12px] text-gray-500" : "text-[18px]"} ${!compact && s.state === "done" ? "text-emerald-700" : !compact && s.state === "current" ? "text-[#7C3AED]" : ""}`}>{s.amount}</p>
            {s.lines?.length ? <div className="mt-1.5 space-y-0.5 text-[12px] leading-snug text-gray-600 dark:text-slate-400">{s.lines.map((l, j) => <p key={j} className="m-0">{l}</p>)}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

/** A grey "nothing here" note inside a panel. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-xl border border-dashed border-gray-200 px-3 py-5 text-center text-[13px] text-gray-500 dark:border-slate-700">{children}</p>;
}

/** A loading / error line that says what happened and what to do. */
export function LoadState({ loading, error, onRetry }: { loading?: boolean; error?: string; onRetry?: () => void }) {
  if (error) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-800">
        <span><b>Could not load your bonuses.</b> {error}</span>
        {onRetry ? <button type="button" onClick={onRetry} className="!min-h-0 rounded-lg border border-rose-300 bg-white px-3 py-1 text-[12.5px] font-bold text-rose-700">Try again</button> : null}
      </div>
    );
  }
  if (loading) return <p className="m-0 text-[13px] text-gray-500">Loading your bonuses…</p>;
  return null;
}

/** Sunday-first week label: "Dec 1 – Dec 6" style ("1 – 6 Dec"). */
export function weekLabel(start: string, end: string) {
  const f = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${f(start)} – ${f(end)}`;
}
export function monthLabel(month: string) {
  return new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}
export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
export const sundayOf = (day: string) => addDays(day, -new Date(`${day}T12:00:00Z`).getUTCDay());
export const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/** The Sunday weeks a period covers (newest last). */
export function weeksFor(period: PeriodKey, today: string, custom?: { from: string; to: string }): string[] {
  const thisWeek = sundayOf(today);
  const span = (from: string, to: string) => { const out: string[] = []; for (let w = sundayOf(from); w <= to; w = addDays(w, 7)) out.push(w); return out; };
  if (period === "this_week") return [thisWeek];
  if (period === "last_week") return [addDays(thisWeek, -7)];
  if (period === "last_4") return [addDays(thisWeek, -21), addDays(thisWeek, -14), addDays(thisWeek, -7), thisWeek];
  if (period === "this_month") return span(`${today.slice(0, 7)}-01`, today);
  if (period === "last_month" || period === "last_3_months") {
    const first = new Date(`${today.slice(0, 7)}-01T12:00:00Z`);
    first.setUTCMonth(first.getUTCMonth() - (period === "last_month" ? 1 : 2));
    const end = period === "last_month" ? addDays(`${today.slice(0, 7)}-01`, -1) : today;
    return span(first.toISOString().slice(0, 10), end);
  }
  if (period === "custom" && custom?.from && custom?.to) return span(custom.from, custom.to > today ? today : custom.to);
  return [thisWeek];
}
