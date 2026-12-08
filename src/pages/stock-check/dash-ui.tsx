import { useEffect, type ReactNode } from "react";
import DateWindowNav from "../../components/DateWindowNav";
import { LONGER_PRESETS, PRESET_LABEL, matchPreset, presetRange, type DateWindow, type PresetKey } from "../../lib/date-window";
import { CalendarDays, ChevronLeft, ChevronRight, Search, X, type LucideIcon } from "lucide-react";

/**
 * Shared dashboard pieces for the Logistics pages (Daily Stock Check, Weekly
 * Bonus), Bright 2 Dec 2026: "clean dashboard: filtering, date, easy to get around".
 */

export const naira = (n: number) => `₦${Math.round(Math.abs(n)).toLocaleString("en-NG")}`;
const LAGOS_MS = 60 * 60_000;
export const lagosToday = () => new Date(Date.now() + LAGOS_MS).toISOString().slice(0, 10);
export const addDays = (key: string, days: number) => new Date(Date.parse(`${key}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const sundayOf = (key: string) => addDays(key, -new Date(`${key}T12:00:00Z`).getUTCDay());
export const dayLabel = (key: string, long = false) =>
  new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: long ? "long" : "short", day: "numeric", month: long ? "long" : "short", timeZone: "UTC" });
export const timeAt = (ms: number) => { const d = new Date(ms + LAGOS_MS); const h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export const countdown = (ms: number) => {
  if (ms <= 0) return "0m";
  const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
};

export const surface = "rounded-2xl border border-gray-200/80 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.05)] dark:border-slate-800 dark:bg-slate-900";

export function PageHeader({ title, subtitle, right }: { title: string; subtitle: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[26px] font-bold tracking-tight text-gray-900 dark:text-white">{title}</h1>
        <p className="mt-1 text-[14px] text-gray-500 dark:text-slate-400">{subtitle}</p>
      </div>
      {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

const TONES = {
  purple: { icon: "bg-[#EEEBFC] text-[#5B3FD9] dark:bg-violet-500/15 dark:text-violet-300", value: "text-gray-900 dark:text-white" },
  green: { icon: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300", value: "text-emerald-600" },
  amber: { icon: "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-300", value: "text-amber-600" },
  red: { icon: "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-300", value: "text-rose-600" },
  slate: { icon: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300", value: "text-gray-900 dark:text-white" }
} as const;
export type Tone = keyof typeof TONES;

const WAVE: Record<Tone, string> = { purple: "#8B5CF6", green: "#10B981", amber: "#F59E0B", red: "#F43F5E", slate: "#8B5CF6" };

/** A summary card (Bright's design, 2 Dec 2026): tinted icon tile, big number, faint picture and a soft wave. */
export function Kpi({ icon: Icon, tone, label, value, sub, children, art }: { icon: LucideIcon; tone: Tone; label: string; value: ReactNode; sub?: ReactNode; children?: ReactNode; art?: LucideIcon }) {
  const Art = art;
  return (
    <div className={`${surface} relative min-w-0 overflow-hidden p-4 sm:p-5`}>
      <svg className="pointer-events-none absolute bottom-0 right-0 h-16 w-40 opacity-[0.12]" viewBox="0 0 160 64" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 64 C40 52 70 30 110 26 C135 24 150 12 160 4 L160 64 Z" fill={WAVE[tone]} />
      </svg>
      {Art && <Art className="pointer-events-none absolute bottom-3 right-4 h-14 w-14 text-gray-900 opacity-[0.05] dark:text-white" aria-hidden="true" />}
      <div className="relative flex items-center gap-3">
        <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${TONES[tone].icon}`}><Icon className="h-5 w-5" /></span>
        <span className="text-[14px] font-semibold leading-tight text-gray-800 dark:text-slate-200">{label}</span>
      </div>
      <div className={`relative mt-3 truncate text-[30px] font-extrabold leading-none tracking-tight ${TONES[tone].value}`}>{value}</div>
      {sub && <div className="relative mt-2 text-[13px] text-gray-500 dark:text-slate-400">{sub}</div>}
      {children && <div className="relative">{children}</div>}
    </div>
  );
}

/** Tabs with an icon and a count (Weekly Bonus). */
export function TabBar<K extends string>({ value, onChange, items }: { value: K; onChange: (k: K) => void; items: Array<{ key: K; label: string; icon: LucideIcon; count?: number }> }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-gray-100 px-3 [scrollbar-width:none] dark:border-slate-800">
      {items.map(({ key, label, icon: Icon, count }) => {
        const on = key === value;
        return (
          <button key={key} type="button" onClick={() => onChange(key)}
            className={`relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-4 text-[14px] font-semibold transition ${on ? "text-[#5B3FD9]" : "text-gray-600 hover:text-gray-900 dark:text-slate-400 dark:hover:text-slate-200"}`}>
            <Icon className="h-[18px] w-[18px]" />{label}
            {count !== undefined && <span className={`rounded-full px-1.5 text-[11.5px] font-bold ${on ? "bg-[#EEEBFC] text-[#5B3FD9]" : "bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-slate-300"}`}>{count}</span>}
            {on && <span className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-[#5B3FD9]" />}
          </button>
        );
      })}
    </div>
  );
}

/** Status chips with counts: the main filter. */
export function Chips<K extends string>({ value, onChange, items }: { value: K; onChange: (k: K) => void; items: Array<{ key: K; label: string; count?: number; dot?: string }> }) {
  return (
    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
      {items.map((item) => {
        const on = item.key === value;
        return (
          <button key={item.key} type="button" onClick={() => onChange(item.key)}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-[13px] font-semibold transition ${on ? "border-[#5B3FD9] bg-[#5B3FD9] text-white shadow-sm" : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}>
            {item.dot && <span className={`h-2 w-2 rounded-full ${on ? "bg-white" : item.dot}`} />}
            {item.label}
            {item.count !== undefined && <span className={`rounded-full px-1.5 text-[11.5px] ${on ? "bg-white/20" : "bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-slate-300"}`}>{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-[180px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className="h-10 w-full rounded-xl border border-gray-200 bg-white pl-9 pr-8 text-[14px] outline-none focus:border-[#5B3FD9] focus:ring-2 focus:ring-[#5B3FD9]/15 dark:border-slate-700 dark:bg-slate-900" />
      {value && <button type="button" onClick={() => onChange("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700" aria-label="Clear search"><X className="h-3.5 w-3.5" /></button>}
    </div>
  );
}

export function Select({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }>; label: string }) {
  return (
    <label className="relative inline-flex h-10 items-center rounded-xl border border-gray-200 bg-white pl-3 text-[13px] dark:border-slate-700 dark:bg-slate-900">
      <span className="mr-1.5 font-medium text-gray-500 dark:text-slate-400">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-full max-w-[170px] cursor-pointer appearance-none !border-0 bg-transparent !py-0 !pl-0 !pr-7 !shadow-none font-semibold text-gray-900 outline-none !ring-0 dark:text-white">
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronRight className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 rotate-90 text-gray-400" />
    </label>
  );
}

/** ◀ [date] ▶ with a calendar input; never goes past `max`. */
export function DateStepper({ value, onChange, max, step = 1, label }: { value: string; onChange: (v: string) => void; max: string; step?: number; label: string }) {
  const next = addDays(value, step);
  return (
    <div className="inline-flex h-10 items-center rounded-xl border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-900">
      <button type="button" onClick={() => onChange(addDays(value, -step))} className="inline-flex h-full w-9 items-center justify-center rounded-l-xl text-gray-500 hover:bg-gray-50 dark:hover:bg-slate-800" aria-label="Earlier"><ChevronLeft className="h-4 w-4" /></button>
      <label className="relative inline-flex h-full cursor-pointer items-center gap-2 whitespace-nowrap border-x border-gray-200 px-3 text-[13.5px] font-semibold text-gray-900 dark:border-slate-700 dark:text-white">
        <CalendarDays className="h-4 w-4 text-[#5B3FD9]" />{label}
        <input type="date" value={value} max={max} onChange={(e) => e.target.value && onChange(e.target.value > max ? max : e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick a date" />
      </label>
      <button type="button" disabled={next > max} onClick={() => onChange(next)} className="inline-flex h-full w-9 items-center justify-center rounded-r-xl text-gray-500 hover:bg-gray-50 disabled:opacity-30 dark:hover:bg-slate-800" aria-label="Later"><ChevronRight className="h-4 w-4" /></button>
    </div>
  );
}

export function Banner({ tone, icon: Icon, children }: { tone: "blue" | "amber" | "red" | "green" | "purple"; icon: LucideIcon; children: ReactNode }) {
  const look = {
    purple: "border-[#DDD6FE] bg-[#F5F3FF] text-gray-700 [&_b]:text-[#4C1D95] dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-100 [&>svg]:text-[#6D28D9]",
    blue: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-100",
    amber: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100",
    red: "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-100",
    green: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-100"
  }[tone];
  return <div className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-[14px] ${look}`}><Icon className="mt-0.5 h-5 w-5 shrink-0" /><div className="min-w-0">{children}</div></div>;
}

/** A panel that slides in from the right (full screen on phones). Esc closes. */
export function Drawer({ open, onClose, children, width = 600 }: { open: boolean; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative flex h-full w-full flex-col overflow-y-auto bg-[#F8F9FC] shadow-2xl animate-[slideIn_.18s_ease-out] dark:bg-slate-950" style={{ maxWidth: width }}>
        {children}
      </div>
      <style>{"@keyframes slideIn{from{transform:translateX(24px);opacity:.6}to{transform:none;opacity:1}}"}</style>
    </div>
  );
}

export function Empty({ icon: Icon, title, text, happy }: { icon: LucideIcon; title: string; text?: string; happy?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <span className="relative mb-2 inline-flex h-24 w-40 items-center justify-center">
        <span className="absolute inset-0 rounded-[50%] bg-[#F1EDFF] dark:bg-violet-500/10" />
        <span className="relative inline-flex h-16 w-14 items-center justify-center rounded-xl border-2 border-[#A78BFA] bg-white text-[#7C3AED] shadow-sm dark:bg-slate-900"><Icon className="h-8 w-8" /></span>
        {happy && <span className="absolute bottom-3 right-10 inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#7C3AED] text-white shadow-md">✓</span>}
      </span>
      <div className="text-[18px] font-bold text-gray-900 dark:text-slate-100">{title}</div>
      {text && <div className="max-w-sm text-[14px] text-gray-500 dark:text-slate-400">{text}</div>}
    </div>
  );
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-[14px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
      <span>{message}</span>
      <button type="button" onClick={onRetry} className="rounded-lg bg-white px-3 py-1.5 text-[13px] font-semibold text-rose-700 shadow-sm hover:bg-rose-100 dark:bg-slate-900">Try again</button>
    </div>
  );
}

/**
 * The date bar (Bright, 2 Dec 2026, from My Orders): quick ranges as tabs,
 * then the app's own picker (arrows, calendar, window size), so there is
 * still one date picker in the app. Never reaches past today.
 */
export const RANGE_TABS: PresetKey[] = ["today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "lastMonth", ...LONGER_PRESETS, "thisYear"];
export function RangeBar({ value, onChange, todayKey, tabs = RANGE_TABS, right }: { value: DateWindow; onChange: (next: DateWindow) => void; todayKey: string; tabs?: PresetKey[]; right?: ReactNode }) {
  const lit = matchPreset(value, todayKey);
  return (
    <div className={`${surface} space-y-3 p-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="-mx-0.5 flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-gray-100 p-1 [scrollbar-width:none] dark:bg-slate-800">
          {tabs.map((preset) => {
            const on = lit === preset;
            return (
              <button key={preset} type="button" onClick={() => onChange(presetRange(preset, todayKey))}
                className={`!min-h-0 shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-[13.5px] font-semibold transition ${on ? "bg-white text-gray-900 shadow-sm dark:bg-slate-900 dark:text-white" : "text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-slate-200"}`}>
                {PRESET_LABEL[preset]}
              </button>
            );
          })}
        </div>
        {right && <div className="flex items-center gap-2">{right}</div>}
      </div>
      <DateWindowNav value={value} onChange={onChange} todayKey={todayKey} />
    </div>
  );
}
export type { DateWindow };
