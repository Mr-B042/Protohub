import { useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Check, Copy } from "lucide-react";
import { td as tdBase, th as thBase } from "../expense-intel/ui";

/** Building blocks shared by the Finance & Accounting intelligence tabs. */

/**
 * A figure that is never cut off: it starts at `max` px and shrinks (down to
 * `min`) until the whole value fits its box, re-checking when the box resizes
 * (Bright, 6 Dec 2026: "₦785,8…" on narrow cards).
 */
export function FitText({ children, max, min = 11, className = "", style }: { children: ReactNode; max: number; min?: number; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let size = max;
      el.style.fontSize = `${size}px`;
      while (size > min && el.scrollWidth > el.clientWidth + 0.5) { size -= 1; el.style.fontSize = `${size}px`; }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children, max, min]);
  return <b ref={ref} className={`block overflow-hidden whitespace-nowrap ${className}`} style={{ fontSize: max, ...style }}>{children}</b>;
}

export type Icon = ComponentType<{ className?: string; style?: CSSProperties }>;
export const td = `${tdBase} whitespace-nowrap !px-2`;
export const th = `${thBase} whitespace-nowrap !px-2`;
export const card = "rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900";
export const linkBtn = "!min-h-0 inline-flex items-center gap-1 text-[12.5px] font-bold text-violet-700 hover:underline dark:text-violet-300";
export const p1 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v.toFixed(1)}%`);
export const n0 = (v: number) => Math.round(v).toLocaleString("en-NG");
export const compact = (v: number) => (Math.abs(v) >= 1e6 ? `₦${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `₦${Math.round(v / 1e3)}K` : `₦${Math.round(v)}`);

export function Panel({ title, sub, action, children, className = "" }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`${card} min-w-0 p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="m-0 text-[15.5px] font-extrabold text-gray-900 dark:text-slate-50">{title}</h3>
          {sub && <p className="m-0 mt-0.5 text-[12px] text-gray-500 dark:text-slate-400">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * What a figure copies as: the plain number, ready for a spreadsheet or
 * calculator ("₦1,514,787" → "1514787", "37,562 pcs" → "37562", "49.2%" → "49.2").
 * Anything that is not one number ("2 / 24", "Scale with control") copies as shown.
 */
export function plainNumber(value: string) {
  const v = value.trim();
  if (!/\d/.test(v) || /\d\s*\/\s*\d/.test(v) || (v.match(/\d[\d,.]*/g) ?? []).length !== 1) return v;
  const neg = /^-|^−|^\(/.test(v);
  const num = (v.match(/\d[\d,]*(\.\d+)?/) ?? [""])[0].replace(/,/g, "");
  return `${neg ? "-" : ""}${num}`;
}

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers / non-secure pages: fall back to a hidden text box.
    const box = document.createElement("textarea");
    box.value = text; box.setAttribute("readonly", ""); box.style.position = "fixed"; box.style.opacity = "0";
    document.body.appendChild(box); box.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    box.remove();
    return ok;
  }
}

/** One-tap copy for a figure. Shows a tick when copied, and says so when the browser refuses. */
export function CopyButton({ value, label, className = "", raw }: { value: string; label?: string; className?: string; raw?: boolean }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const text = raw ? value : plainNumber(value);
  return (
    <button type="button" aria-label={`Copy ${label ?? "figure"}: ${text}`}
      title={state === "failed" ? "Your browser blocked copying. Select the figure and press Ctrl+C (⌘C on Mac)." : state === "done" ? `Copied ${text}` : `Copy ${text}`}
      onClick={async (e) => { e.stopPropagation(); const ok = await writeClipboard(text); setState(ok ? "done" : "failed"); window.setTimeout(() => setState("idle"), ok ? 1500 : 4000); }}
      className={`!min-h-0 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-[11px] font-bold transition ${state === "done" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : state === "failed" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-gray-200 bg-white text-gray-500 hover:border-violet-300 hover:text-violet-700 dark:border-slate-700 dark:bg-slate-900"} ${className}`}>
      {state === "done" ? <><Check className="h-3.5 w-3.5" />Copied</> : state === "failed" ? <>Copy blocked</> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

/** Copy icon: shown on hover with a mouse, always shown on touch screens. */
const copyReveal = "opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100";

export function Stat({ icon: I, tone, label, value, sub, onClick }: { icon: Icon; tone: string; label: string; value: string; sub?: ReactNode; onClick?: () => void }) {
  // Icon + label on top, the figure full width underneath: nothing is squeezed beside the icon (Bright, 6 Dec 2026).
  // A div, not a button, so the figure can be selected by hand; dragging across it does not open the explanation.
  const open = () => { if (onClick && !window.getSelection()?.toString()) onClick(); };
  return (
    <div role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined} onClick={open}
      onKeyDown={(e) => { if (onClick && (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) { e.preventDefault(); onClick(); } }}
      title={onClick ? `${label}: ${value} · click to see how it is worked out` : `${label}: ${value}`}
      className={`${card} group relative flex min-w-0 select-text flex-col gap-2 overflow-hidden p-3.5 text-left transition hover:-translate-y-0.5 hover:border-violet-300 hover:shadow-md ${onClick ? "cursor-pointer" : ""}`}>
      <span className="absolute inset-x-0 top-0 h-1" style={{ background: tone, opacity: 0.85 }} />
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${tone}1A`, color: tone }}><I className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1 text-[12px] font-bold leading-tight text-gray-600 dark:text-slate-400">{label}</span>
        <CopyButton value={value} label={label} className={copyReveal} />
      </span>
      {/\d/.test(value)
        ? <FitText max={22} className="font-black leading-tight tracking-tight text-gray-900 dark:text-slate-50">{value}</FitText>
        : <b className="block text-[17px] font-black leading-tight text-gray-900 dark:text-slate-50">{value}</b>}
      {sub && <span className="block min-w-0 text-[11.5px] font-semibold leading-snug text-gray-500 dark:text-slate-400">{sub}</span>}
    </div>
  );
}

export function Change({ now, before, label, lowerIsBetter }: { now: number; before: number; label: string; lowerIsBetter?: boolean }) {
  if (!before) return <span>no figure for {label}</span>;
  const change = ((now - before) / Math.abs(before)) * 100;
  const good = Math.abs(change) < 0.05 ? null : (change > 0) !== Boolean(lowerIsBetter);
  return (
    <span className={`inline-flex items-center gap-0.5 ${good === null ? "text-gray-500" : good ? "text-emerald-600" : "text-rose-600"}`}>
      {change >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{change >= 0 ? "+" : ""}{change.toFixed(0)}% vs {label}
    </span>
  );
}

export const rateTone = (r: number | null) => (r === null ? "bg-gray-100 text-gray-600" : r >= 70 ? "bg-emerald-50 text-emerald-700" : r >= 55 ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700");
export function RatePill({ rate }: { rate: number | null }) {
  return <span className={`inline-block rounded-md px-1.5 py-0.5 text-[11.5px] font-bold ${rateTone(rate)}`}>{p1(rate)}</span>;
}


export function StockState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  if (error) return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-800">
      <b>The stock figures did not load.</b> {error} <button type="button" onClick={retry} className="!min-h-0 font-bold underline">Try again</button>
    </div>
  );
  return <p className="m-0 animate-pulse py-6 text-center text-[12.5px] text-gray-500">{loading ? "Loading the stock log…" : "No stock figures yet."}</p>;
}

const TONE: Record<string, string> = {
  green: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  amber: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  red: "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
  blue: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
  purple: "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  grey: "bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-slate-300"
};
export type Tone = keyof typeof TONE;
export function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-block max-w-full whitespace-normal rounded-md px-2 py-0.5 text-[11.5px] font-bold leading-snug ${TONE[tone]}`}>{children}</span>;
}

/** A small boxed figure (Ad Spend & Returns style). */
export function Box({ icon: I, label, value, tip, tone }: { icon: Icon; label: string; value: string; tip?: string; tone?: string }) {
  return (
    <div title={tip} className="group min-w-0 select-text rounded-xl border border-gray-100 p-2.5 dark:border-slate-800">
      <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-gray-600 dark:text-slate-400"><I className="h-3.5 w-3.5 shrink-0 text-violet-500" /><span className="min-w-0 flex-1">{label}</span><CopyButton value={value} label={label} className={`!h-6 ${copyReveal}`} /></span>
      <FitText max={16} className="mt-0.5 font-black text-gray-900 dark:text-slate-50" style={tone ? { color: tone } : undefined}>{value}</FitText>
    </div>
  );
}

/** Label · bar · value row. */
export function BarRow({ label, value, max, color, text }: { label: ReactNode; value: number; max: number; color: string; text: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
      <span className="break-words leading-tight text-gray-700 dark:text-slate-300">{label}</span>
      <span className="block h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="block h-full rounded-full" style={{ width: `${max > 0 ? Math.min(100, (Math.max(0, value) / max) * 100) : 0}%`, background: color }} /></span>
      <b className="text-right text-gray-900 dark:text-slate-50">{text}</b>
    </div>
  );
}

/** Small segmented tabs inside a panel. */
export function SubTabs<T extends string>({ tabs, value, onChange }: { tabs: readonly T[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex max-w-full gap-1.5 overflow-x-auto no-scrollbar">
      {tabs.map((t) => (
        <button key={t} type="button" onClick={() => onChange(t)} className={`!min-h-0 h-9 shrink-0 rounded-xl px-3.5 text-[13px] font-bold ${value === t ? "bg-violet-600 text-white" : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}>{t}</button>
      ))}
    </div>
  );
}

/** One plain-English line with a tick / warning mark. */
export function Say({ tone, children }: { tone: "good" | "warn" | "bad" | "info"; children: ReactNode }) {
  const c = tone === "good" ? "bg-emerald-500" : tone === "warn" ? "bg-amber-500" : tone === "bad" ? "bg-rose-500" : "bg-blue-500";
  return <li className="flex gap-2 text-[12.5px] leading-snug text-gray-700 dark:text-slate-300"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${c}`} /><span>{children}</span></li>;
}

export const waLink = (phone: string, text: string) => {
  const digits = phone.replace(/\D/g, "").replace(/^0/, "234");
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : "";
};
