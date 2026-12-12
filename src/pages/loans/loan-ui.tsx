import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { LoanHealth, LoanInstallmentState } from "../../lib/api";
import { isMoneyHidden, money } from "../../lib/money-privacy";

// Building blocks for Loan Turnover (Bright, 12 Dec 2026).

export const pcs = (n: number) => Math.round(n).toLocaleString("en-NG");
export const dayLabel = (key: string | null | undefined) =>
  key ? new Date(`${key}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "—";
export const shortDay = (key: string | null | undefined) =>
  key ? new Date(`${key}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short" }) : "—";
export const todayLagos = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).slice(0, 10);
export const addDaysKey = (key: string, days: number) => new Date(Date.parse(`${key}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** "5,000" or "₦5,000" typed into a money box reads as 5000, never 0. */
export const parseAmount = (text: string) => { const c = text.replace(/[^\d.]/g, ""); return c ? Number(c) : NaN; };
export const signedMoney = (v: number) => (v < 0 ? `−${money(Math.abs(v))}` : money(v));
export const inDays = (d: number) => (d === 0 ? "today" : d === 1 ? "tomorrow" : d > 1 ? `in ${d} days` : d === -1 ? "1 day late" : `${-d} days late`);

export const HEALTH: Record<LoanHealth, { label: string; chip: string; dot: string; ring: string; say: string }> = {
  paid_off: { label: "Paid off", chip: "bg-emerald-50 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500", ring: "#10b981", say: "Everything is paid back." },
  safe: { label: "Safe", chip: "bg-emerald-50 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500", ring: "#10b981", say: "Sales are fast enough to meet the next payment." },
  tight: { label: "Tight", chip: "bg-amber-50 text-amber-700 ring-amber-200", dot: "bg-amber-500", ring: "#f59e0b", say: "You will meet the next payment only if you keep most of the loan sales aside." },
  at_risk: { label: "At risk", chip: "bg-rose-50 text-rose-700 ring-rose-200", dot: "bg-rose-500", ring: "#f43f5e", say: "Loan sales are too slow for the next payment. Plan other money for it." },
  overdue: { label: "Payment late", chip: "bg-rose-50 text-rose-700 ring-rose-200", dot: "bg-rose-600", ring: "#e11d48", say: "A payment date has passed and it is not fully paid." },
  not_started: { label: "Not selling yet", chip: "bg-slate-100 text-slate-600 ring-slate-200", dot: "bg-slate-400", ring: "#94a3b8", say: "No loan stock has sold yet." }
};

export const INSTALLMENT: Record<LoanInstallmentState, { label: string; chip: string }> = {
  paid: { label: "Paid", chip: "bg-emerald-50 text-emerald-700" },
  part_paid: { label: "Part paid", chip: "bg-blue-50 text-blue-700" },
  overdue: { label: "Late", chip: "bg-rose-50 text-rose-700" },
  due_soon: { label: "Due soon", chip: "bg-amber-50 text-amber-700" },
  upcoming: { label: "Coming", chip: "bg-slate-100 text-slate-600" }
};

export function HealthBadge({ health, big }: { health: LoanHealth; big?: boolean }) {
  const h = HEALTH[health];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full font-bold ring-1 ring-inset ${h.chip} ${big ? "px-3 py-1 text-[13px]" : "px-2 py-0.5 text-[11.5px]"}`}>
      <span className={`h-2 w-2 rounded-full ${h.dot}`} />{h.label}
    </span>
  );
}

/** A round progress ring with the figure in the middle. */
export function Ring({ pct, size = 64, stroke = 7, color = "#7c3aed", children }: { pct: number; size?: number; stroke?: number; color?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct));
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-gray-100 dark:text-slate-800" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c - (p / 100) * c} style={{ transition: "stroke-dashoffset .6s ease" }} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center text-center leading-none">{children}</span>
    </span>
  );
}

/** Thin progress bar. */
export function Bar({ pct, color = "#7c3aed", className = "" }: { pct: number; color?: string; className?: string }) {
  return (
    <span className={`block h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800 ${className}`}>
      <span className="block h-full rounded-full transition-all" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} />
    </span>
  );
}

// Hand-drawn icons for the money journey (24×24, stroke = currentColor).
const svg = (children: ReactNode) => (props: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={props.className}>{children}</svg>
);
export const IconLoan = svg(<><path d="M3 10.5 12 5l9 5.5" /><path d="M5 10.5V18M9.5 10.5V18M14.5 10.5V18M19 10.5V18" /><path d="M3 20h18" /><circle cx="12" cy="8.2" r="0.9" fill="currentColor" /></>);
export const IconStock = svg(<><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /><path d="m8 5.3 8 4.5" /></>);
export const IconTruck = svg(<><path d="M2.5 6.5h11v9h-11z" /><path d="M13.5 9.5h4l3 3v3h-7" /><circle cx="6.5" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></>);
export const IconSold = svg(<><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" /><circle cx="7.5" cy="7.5" r="1.5" /><path d="m10 14 2 2 4-4" /></>);
export const IconCash = svg(<><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 9.5v5M18 9.5v5" /></>);
export const IconPayback = svg(<><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4h4" /><path d="M12 8v8M14.4 9.6c-.6-.6-1.4-.9-2.4-.9-1.3 0-2.2.7-2.2 1.7 0 2.4 4.7 1.2 4.7 3.6 0 1-1 1.8-2.4 1.8-1 0-2-.4-2.6-1.1" /></>);
export const IconTurn = svg(<><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 3.5V8h4.5" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20.5V16h-4.5" /></>);
export const IconShield = svg(<><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" /><path d="m8.8 12 2.2 2.2 4.4-4.4" /></>);
export const IconAlarm = svg(<><circle cx="12" cy="13" r="7.5" /><path d="M12 9.5V13l2.5 2M5 3.5 2.5 6M19 3.5 21.5 6" /></>);
export const IconProfit = svg(<><path d="M3 17 9 11l4 4 8-8" /><path d="M15 7h6v6" /></>);
export const IconHub = svg(<><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.4" /></>);
export const IconPot = svg(<><path d="M5 9h14l-1.2 9.2A2 2 0 0 1 15.8 20H8.2a2 2 0 0 1-2-1.8z" /><path d="M9 9V6.5a3 3 0 0 1 6 0V9" /><path d="M12 12.5v4M10.2 14.5h3.6" /></>);

export type JourneyIcon = ReturnType<typeof svg>;

/** One step of the money journey: icon tile, label, figure, small note. */
export function JourneyStep({ icon: I, tone, label, value, note }: { icon: JourneyIcon; tone: string; label: string; value: string; note?: ReactNode }) {
  return (
    <div className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl shadow-sm ring-1 ring-inset" style={{ background: `${tone}14`, color: tone, boxShadow: `0 6px 16px -8px ${tone}`, borderColor: `${tone}40` }}>
        <I className="h-6 w-6" />
      </span>
      <span className="text-[11.5px] font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">{label}</span>
      <b className="text-[17px] font-black leading-tight text-gray-900 dark:text-slate-50">{value}</b>
      {note && <span className="text-[11.5px] font-semibold leading-snug text-gray-500 dark:text-slate-400">{note}</span>}
    </div>
  );
}

export function JourneyArrow() {
  return (
    <svg viewBox="0 0 40 12" className="mt-5 hidden h-3 w-10 shrink-0 text-violet-300 md:block" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
      <path d="M2 6h33" strokeDasharray="3 4" /><path d="m31 2 4 4-4 4" />
    </svg>
  );
}

const compactMoney = (v: number) => (isMoneyHidden() ? "•••" : v >= 1e6 ? `₦${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `₦${Math.round(v / 1e3)}K` : `₦${Math.round(v)}`);

/** Money from loan stock sold, week by week (Sunday weeks). */
export function WeekBars({ weeks }: { weeks: Array<{ week: string; earned: number; pieces: number }> }) {
  const shown = weeks.slice(-12);
  const max = Math.max(1, ...shown.map((w) => w.earned));
  if (shown.length === 0) return <p className="m-0 py-6 text-center text-[12.5px] text-gray-500">No weeks yet.</p>;
  return (
    <div className="flex items-end gap-2">
      {shown.map((w) => (
        <div key={w.week} className="group flex min-w-0 flex-1 flex-col items-center gap-1" title={`Week of ${shortDay(w.week)}: ${money(w.earned)} from ${pcs(w.pieces)} pieces`}>
          <span className="whitespace-nowrap text-[10.5px] font-bold text-gray-500">{w.earned > 0 ? compactMoney(w.earned) : ""}</span>
          <span className="flex h-[130px] w-full items-end">
            <span className="block w-full rounded-t-lg bg-gradient-to-t from-violet-600 to-fuchsia-400 transition-all group-hover:from-violet-700"
              style={{ height: Math.max(w.earned > 0 ? 4 : 2, Math.round((w.earned / max) * 130)), opacity: w.earned > 0 ? 1 : 0.25 }} />
          </span>
          <span className="whitespace-nowrap text-[10.5px] font-semibold text-gray-500">{shortDay(w.week)}</span>
        </div>
      ))}
    </div>
  );
}

/** Portal modal with its own padding (the shared shell has none). */
export function Modal({ title, sub, icon: I, onClose, busy, children, footer, wide }: {
  title: string; sub?: ReactNode; icon?: JourneyIcon; onClose: () => void; busy?: boolean; children: ReactNode; footer: ReactNode; wide?: boolean;
}) {
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 backdrop-blur-[2px] sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className={`w-full ${wide ? "max-w-4xl" : "max-w-2xl"} overflow-hidden rounded-3xl bg-white shadow-2xl dark:bg-slate-900`}>
        <div className="flex items-start gap-3 border-b border-gray-100 bg-gradient-to-r from-violet-50 to-white px-6 py-4 dark:border-slate-800 dark:from-violet-500/10 dark:to-slate-900">
          {I && <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white shadow-md shadow-violet-200"><I className="h-5 w-5" /></span>}
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[17px] font-black text-gray-900 dark:text-slate-50">{title}</h2>
            {sub && <p className="m-0 mt-0.5 text-[12.5px] text-gray-500">{sub}</p>}
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="!min-h-0 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-6 py-5">{children}</div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 bg-gray-50/70 px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900">{footer}</div>
      </div>
    </div>,
    document.body
  );
}

export const btnPrimary = "!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl bg-violet-600 px-4 text-[13.5px] font-bold text-white shadow-sm shadow-violet-200 transition hover:bg-violet-700 disabled:opacity-50";
export const btnGhost = "!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-[13.5px] font-bold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200";
export const input = "h-10 w-full rounded-xl border border-gray-200 bg-white px-3 text-[14px] text-gray-900 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50";
export const label = "mb-1 block text-[12.5px] font-bold text-gray-700 dark:text-slate-300";

export function ErrorCard({ children }: { children: ReactNode }) {
  return <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] font-semibold text-rose-800">{children}</div>;
}
