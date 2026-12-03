import { useEffect, useState, type ReactNode } from "react";
import { AlarmClock, CheckCircle2, type LucideIcon } from "lucide-react";

/**
 * A big, obvious countdown to the next inventory charge (Bright, 3 Dec 2026:
 * "a big obvious countdown so it won't fine as a surprise ... big FOMO").
 * Calm (purple) with time to spare → amber under 2 hours → red and pulsing
 * under 30 minutes → "charging now" once the time has passed.
 */

const LAGOS_MS = 60 * 60_000;
export const clockAt = (ms: number) => { const d = new Date(ms + LAGOS_MS); const h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export const nairaText = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;

/** A clock that ticks every second (optionally corrected to the server's time). */
export function useTick(serverNowMs?: number) {
  const [offset, setOffset] = useState(0);
  useEffect(() => { if (serverNowMs) setOffset(serverNowMs - Date.now()); }, [serverNowMs]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  return now + offset;
}

type Level = "calm" | "soon" | "urgent" | "late" | "clear";
const levelOf = (leftMs: number): Level => (leftMs <= 0 ? "late" : leftMs < 30 * 60_000 ? "urgent" : leftMs < 2 * 3600_000 ? "soon" : "calm");

const LOOK: Record<Level, { wrap: string; digit: string; label: string; chip: string; button: string }> = {
  calm: { wrap: "border-[#DDD6FE] bg-gradient-to-br from-[#F5F3FF] via-white to-white dark:border-violet-500/30 dark:from-violet-500/10 dark:via-slate-900 dark:to-slate-900", digit: "bg-white text-[#4C1D95] ring-1 ring-[#DDD6FE] dark:bg-slate-900 dark:text-violet-200 dark:ring-violet-500/30", label: "text-[#6D28D9]", chip: "bg-[#EDE9FE] text-[#5B21B6]", button: "bg-[#5B3FD9] hover:bg-[#4a31c4]" },
  soon: { wrap: "border-amber-300 bg-gradient-to-br from-amber-50 via-white to-white dark:border-amber-500/40 dark:from-amber-500/10 dark:via-slate-900 dark:to-slate-900", digit: "bg-white text-amber-700 ring-1 ring-amber-300 dark:bg-slate-900 dark:text-amber-300", label: "text-amber-700", chip: "bg-amber-100 text-amber-800", button: "bg-amber-600 hover:bg-amber-700" },
  urgent: { wrap: "border-rose-400 bg-gradient-to-br from-rose-50 via-white to-white shadow-[0_0_0_4px_rgba(244,63,94,0.12)] dark:border-rose-500/50 dark:from-rose-500/15 dark:via-slate-900 dark:to-slate-900", digit: "bg-rose-600 text-white", label: "text-rose-600", chip: "bg-rose-600 text-white", button: "bg-rose-600 hover:bg-rose-700" },
  late: { wrap: "border-rose-500 bg-gradient-to-br from-rose-100 via-rose-50 to-white dark:border-rose-500/60 dark:from-rose-500/20 dark:via-slate-900 dark:to-slate-900", digit: "bg-rose-700 text-white", label: "text-rose-700", chip: "bg-rose-700 text-white", button: "bg-rose-700 hover:bg-rose-800" },
  clear: { wrap: "border-emerald-200 bg-gradient-to-br from-emerald-50 via-white to-white dark:border-emerald-500/30 dark:from-emerald-500/10 dark:via-slate-900 dark:to-slate-900", digit: "", label: "text-emerald-700", chip: "bg-emerald-100 text-emerald-800", button: "bg-emerald-600 hover:bg-emerald-700" }
};

export type Countdown = {
  key: string;
  icon: LucideIcon;
  /** "Delivered order logs", "Daily Stock Check", "Waybill follow-ups". */
  title: string;
  /** When the charge happens. null = nothing at risk right now. */
  targetMs: number | null;
  /** What happens at the deadline; "{t}" becomes its time, e.g. "Paste every agent's count by {t}". */
  what: string;
  /** "6 orders not logged". */
  items?: string;
  /** Naira at risk if the time runs out. */
  atRisk?: number;
  /** Shown when nothing is at risk. */
  clearText?: string;
  practice?: boolean;
  cta?: { label: string; onClick: () => void };
};

const whatText = (c: Countdown) => (c.targetMs ? c.what.replace("{t}", clockAt(c.targetMs)) : c.what.replace(/\s*\{t\}/, ""));
/** "2h 17m 08s", "12m 39s", "45s": never mistaken for a clock time. */
const spanText = (ms: number) => {
  const { h, m, s } = parts(ms);
  return h ? `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s` : m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
};

function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

/** The big banner for one page. */
export function FineCountdown({ c, nowMs }: { c: Countdown; nowMs: number }) {
  const left = c.targetMs == null ? null : c.targetMs - nowMs;
  const level: Level = left == null ? "clear" : levelOf(left);
  const look = LOOK[level];
  const Icon = c.icon;
  const p = parts(left ?? 0);
  return (
    <div className={`relative overflow-hidden rounded-2xl border p-4 sm:p-5 ${look.wrap}`}>
      {level === "urgent" && <span className="pointer-events-none absolute inset-0 animate-pulse rounded-2xl ring-2 ring-rose-400/60" aria-hidden="true" />}
      <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${level === "clear" ? "bg-emerald-100 text-emerald-700" : level === "urgent" || level === "late" ? "bg-rose-600 text-white" : level === "soon" ? "bg-amber-100 text-amber-700" : "bg-[#EDE9FE] text-[#5B21B6]"}`}>
            {level === "clear" ? <CheckCircle2 className="h-6 w-6" /> : <Icon className="h-6 w-6" />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[16px] font-bold text-gray-900 dark:text-white">{c.title}</span>
              {c.practice && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11.5px] font-semibold text-sky-800">Practice: not charged yet</span>}
            </div>
            <div className={`mt-0.5 text-[14px] font-semibold ${look.label}`}>
              {level === "clear" ? c.clearText ?? "Nothing at risk right now." : level === "late" ? "Time's up: being charged now" : whatText(c)}
            </div>
            {c.items && level !== "clear" && <div className="mt-0.5 text-[13px] text-gray-600 dark:text-slate-300">{c.items}</div>}
          </div>
        </div>

        {level !== "clear" && (
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-end gap-1.5" aria-label="Time left" role="timer">
              {[["h", p.h], ["m", p.m], ["s", p.s]].map(([unit, value], i) => (
                <div key={String(unit)} className="flex items-end gap-1.5">
                  {i > 0 && <span className={`pb-5 text-[26px] font-black ${look.label}`}>:</span>}
                  <div className="text-center">
                    <div className={`min-w-[3.6rem] rounded-xl px-2 py-1.5 text-[34px] font-black leading-none tabular-nums shadow-sm sm:text-[40px] ${look.digit}`}>{String(value).padStart(2, "0")}</div>
                    <div className="mt-1 text-[10.5px] font-bold uppercase tracking-wider text-gray-500">{unit === "h" ? "hours" : unit === "m" ? "min" : "sec"}</div>
                  </div>
                </div>
              ))}
            </div>
            {c.atRisk != null && c.atRisk > 0 && (
              <div className="text-right">
                <div className="text-[11.5px] font-bold uppercase tracking-wide text-gray-500">At risk</div>
                <div className={`text-[26px] font-black leading-tight tabular-nums ${level === "calm" ? "text-gray-900 dark:text-white" : look.label}`}>{nairaText(c.atRisk)}</div>
              </div>
            )}
            {c.cta && <button type="button" onClick={c.cta.onClick} className={`inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[14px] font-bold text-white shadow-sm ${look.button}`}><AlarmClock className="h-4 w-4" />{c.cta.label}</button>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Several deadlines side by side, soonest first (Weekly Bonus). */
export function CountdownStrip({ items, nowMs, title = "Your deadlines" }: { items: Countdown[]; nowMs: number; title?: ReactNode }) {
  const sorted = [...items].sort((a, b) => (a.targetMs ?? Infinity) - (b.targetMs ?? Infinity));
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-gray-500"><AlarmClock className="h-4 w-4" />{title}</div>
      <div className="grid gap-3 lg:grid-cols-3">
        {sorted.map((c) => {
          const left = c.targetMs == null ? null : c.targetMs - nowMs;
          const level: Level = left == null ? "clear" : levelOf(left);
          const look = LOOK[level];
          const Icon = c.icon;
          return (
            <button key={c.key} type="button" onClick={c.cta?.onClick} disabled={!c.cta}
              className={`relative overflow-hidden rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md disabled:cursor-default disabled:hover:translate-y-0 disabled:hover:shadow-none ${look.wrap}`}>
              {level === "urgent" && <span className="pointer-events-none absolute inset-0 animate-pulse rounded-2xl ring-2 ring-rose-400/60" aria-hidden="true" />}
              <div className="relative flex items-center gap-2">
                <Icon className={`h-4 w-4 ${look.label}`} />
                <span className="truncate text-[13.5px] font-bold text-gray-900 dark:text-white">{c.title}</span>
                {c.practice && <span className="ml-auto rounded-full bg-sky-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-800">Practice</span>}
              </div>
              {level === "clear"
                ? <div className="relative mt-3 flex items-center gap-2 text-[15px] font-bold text-emerald-700"><CheckCircle2 className="h-5 w-5" />{c.clearText ?? "Nothing at risk"}</div>
                : (
                  <>
                    <div className={`relative mt-2 text-[34px] font-black leading-none tabular-nums ${level === "calm" ? "text-gray-900 dark:text-white" : look.label}`}>
                      {level === "late" ? "Time's up" : spanText(left!)}
                    </div>
                    <div className="relative mt-1.5 text-[12.5px] text-gray-600 dark:text-slate-300">{level === "late" ? "Being charged now" : whatText(c)}</div>
                    <div className="relative mt-2 flex flex-wrap items-center gap-1.5">
                      {c.items && <span className="rounded-full bg-white/80 px-2 py-0.5 text-[11.5px] font-semibold text-gray-700 ring-1 ring-gray-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700">{c.items}</span>}
                      {c.atRisk != null && c.atRisk > 0 && <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-bold ${look.chip}`}>{nairaText(c.atRisk)} at risk</span>}
                    </div>
                  </>
                )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
