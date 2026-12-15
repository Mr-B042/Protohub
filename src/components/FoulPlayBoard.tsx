import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Clock, Copy, Moon, RefreshCw, ShieldAlert, ShieldCheck, Sunrise, Zap, PhoneCall, PhoneOff } from "lucide-react";
import { cartsApi, followUpKpiApi, type FoulPlayRep, type FoulPlaySummary } from "../lib/api";

// Follow-up foul-play summary (Bright, 15 Dec 2026): one card per rep who logged
// follow-ups, ranked by who games the most. Same rules as the per-order check
// (backend/src/lib/follow-up-check-model.ts → repFoulPlay). Leaders only.

type Period = "today" | "week" | "7d" | "30d";
const PERIODS: Array<{ key: Period; label: string }> = [
  { key: "today", label: "Today" }, { key: "week", label: "This week" }, { key: "7d", label: "Last 7 days" }, { key: "30d", label: "Last 30 days" }
];

const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function rangeOf(p: Period): { from: string; to: string } {
  const to = lagosToday();
  if (p === "today") return { from: to, to };
  if (p === "7d") return { from: shift(to, -6), to };
  if (p === "30d") return { from: shift(to, -29), to };
  const dow = new Date(`${to}T12:00:00Z`).getUTCDay(); // Mon-based week, like the Daily Log
  return { from: shift(to, -((dow + 6) % 7)), to };
}
const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00–${String((h + 1) % 24).padStart(2, "0")}:00`;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

function severity(r: FoulPlayRep) {
  if (r.red > 0 && r.flaggedPct >= 30) return { label: "Looks like foul play", ring: "#e11d48", chip: "bg-rose-600 text-white", soft: "from-rose-50 to-white dark:from-rose-500/10 dark:to-slate-900", border: "border-rose-200 dark:border-rose-400/30" };
  if (r.red > 0 || r.amber > 0) return { label: "Worth a look", ring: "#f59e0b", chip: "bg-amber-500 text-white", soft: "from-amber-50 to-white dark:from-amber-400/10 dark:to-slate-900", border: "border-amber-200 dark:border-amber-400/30" };
  return { label: "Clean", ring: "#10b981", chip: "bg-emerald-600 text-white", soft: "from-emerald-50 to-white dark:from-emerald-400/10 dark:to-slate-900", border: "border-emerald-200 dark:border-emerald-400/30" };
}

/** Share of flagged logs as a ring. */
function Ring({ pct, color }: { pct: number; color: string }) {
  const r = 26, c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 64 64" className="h-16 w-16 shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="32" cy="32" r={r} fill="none" strokeWidth="7" className="stroke-gray-100 dark:stroke-slate-800" />
      <circle cx="32" cy="32" r={r} fill="none" strokeWidth="7" stroke={color} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(100, pct) / 100)} className="fu-ring" />
      <text x="32" y="32" dy="0.36em" textAnchor="middle" className="rotate-90 fill-gray-900 text-[15px] font-black dark:fill-slate-50" style={{ transformOrigin: "32px 32px" }}>{pct}%</text>
    </svg>
  );
}

function Stat({ icon: Icon, label, value, of, tone }: { icon: typeof Zap; label: string; value: number; of: number; tone: "red" | "amber" }) {
  const pct = of > 0 ? Math.min(100, (value / of) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <Icon className={`h-3.5 w-3.5 shrink-0 ${value ? (tone === "red" ? "text-rose-600" : "text-amber-600") : "text-gray-300 dark:text-slate-600"}`} />
      <span className="w-[8.75rem] shrink-0 truncate text-[12px] font-semibold text-gray-600 dark:text-slate-300">{label}</span>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className={`block h-full rounded-full ${tone === "red" ? "bg-rose-500" : "bg-amber-400"}`} style={{ width: `${pct}%` }} /></span>
      <span className={`w-8 shrink-0 text-right text-[12.5px] font-black ${value ? "text-gray-900 dark:text-slate-50" : "text-gray-300 dark:text-slate-600"}`}>{value}</span>
    </div>
  );
}

function RepCard({ r, rank, onCheck, onPickRep, picked, kind = "order" }: { kind?: "order" | "cart"; r: FoulPlayRep; rank: number; onCheck: (orderId: string, repId: string, at: string) => void; onPickRep?: (repId: string) => void; picked?: boolean }) {
  const [open, setOpen] = useState(false);
  const s = severity(r);
  return (
    <article className={`fu-check-in relative flex flex-col overflow-hidden rounded-2xl border bg-gradient-to-b ${s.soft} ${s.border} shadow-sm`} style={{ animationDelay: `${Math.min(rank, 8) * 50}ms` }}>
      <div className="flex items-center gap-3 px-4 pt-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[13px] font-black text-white shadow" style={{ background: s.ring }}>{initials(r.name)}</span>
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[15px] font-black text-gray-900 dark:text-slate-50">{rank}. {r.name}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            <span className={`inline-block rounded-full px-2 py-0.5 text-[10.5px] font-black ${s.chip}`}>{s.label}</span>
            {rank === 1 && r.red > 0 && <span className="inline-block rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-white shadow">Most foul play</span>}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 px-4 pt-3">
        <Ring pct={r.flaggedPct} color={s.ring} />
        <div className="min-w-0">
          <p className="m-0 text-[12px] font-semibold text-gray-500 dark:text-slate-400">of {r.logs} log{r.logs === 1 ? "" : "s"} flagged</p>
          <p className="m-0 mt-1 flex flex-wrap gap-1.5 text-[12px] font-black">
            <span className="rounded-md bg-rose-100 px-1.5 py-0.5 text-rose-700 dark:bg-rose-500/15 dark:text-rose-200">{r.red} red</span>
            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200">{r.amber} amber</span>
          </p>
        </div>
      </div>

      <div className="mt-3 space-y-1.5 px-4">
        {kind === "cart" ? <>
          <Stat icon={Zap} label="Speed-run logs" value={r.burstLogs} of={r.logs} tone="red" />
          <Stat icon={PhoneCall} label='"Talked" too fast' value={r.quickTap ?? 0} of={r.logs} tone="red" />
          <Stat icon={PhoneOff} label="No Call/WhatsApp tap" value={r.noTap ?? 0} of={r.logs} tone="amber" />
        </> : <>
          <Stat icon={Sunrise} label="Morning saved late" value={r.morningLate} of={r.logs} tone="red" />
          <Stat icon={Moon} label="Both slots in one go" value={r.pairs} of={Math.max(1, Math.ceil(r.logs / 2))} tone="amber" />
          <Stat icon={Zap} label="Speed-run logs" value={r.burstLogs} of={r.logs} tone="red" />
        </>}
        <Stat icon={Copy} label="Same words copied" value={r.sameWords} of={r.logs} tone="amber" />
        <Stat icon={Clock} label="Saved after 9 pm" value={r.lateHour} of={r.logs} tone="amber" />
      </div>

      <div className="mx-4 mt-3 space-y-1 rounded-xl bg-white/80 px-3 py-2 text-[11.5px] font-semibold text-gray-600 dark:bg-slate-900/70 dark:text-slate-300">
        {r.busiestHour !== null && <p className="m-0">Most logs saved <b className="text-gray-900 dark:text-slate-50">{hourLabel(r.busiestHour)}</b> · {r.eveningPct}% after 4 pm</p>}
        {r.worstBurst && <p className="m-0">Fastest run: <b className="text-rose-600">{r.worstBurst.count} {kind === "cart" ? "carts" : "orders"} in 2 min</b> ({r.worstBurst.from}–{r.worstBurst.to}, {dayLabel(r.worstBurst.day)})</p>}
      </div>

      <div className="mt-auto flex items-center gap-2 px-4 pb-4 pt-3">
        {r.worst.length > 0 && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-gray-900 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-gray-700 dark:bg-slate-100 dark:text-slate-900">
            {open ? "Hide" : "See worst logs"}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        )}
        {onPickRep && (picked
          ? <button type="button" onClick={() => onPickRep("")} title="Show every rep in the grid again" className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-[12px] font-bold text-white shadow-sm hover:bg-violet-700">✓ In the grid below · Show all reps</button>
          : <button type="button" onClick={() => onPickRep(r.repId)} title={`Show only ${r.name}'s follow-ups in the grid below`} className="!min-h-0 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-[12px] font-bold text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">Show in grid ↓</button>)}
      </div>
      {open && (
        <ol className="fu-check-in m-0 list-none border-t border-black/5 bg-white p-0 dark:border-white/10 dark:bg-slate-900">
          {r.worst.map((w, i) => (
            <li key={i}>
              <button type="button" onClick={() => onCheck(w.orderId, r.repId, w.savedAt)} className="!min-h-0 flex w-full items-center gap-2 border-t border-gray-100 px-4 py-2 text-left first:border-t-0 hover:bg-gray-50 dark:border-slate-800 dark:hover:bg-slate-800">
                {w.level === "red" ? <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-600" /> : <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-bold text-gray-900 dark:text-slate-50">{w.customer || "Customer"} {kind !== "cart" && <span className="font-semibold text-gray-400">#{w.orderId}</span>}</span>
                  <span className="block text-[11.5px] leading-snug font-semibold text-gray-500 dark:text-slate-400">{dayLabel(w.day)} · saved {w.savedTime} · {w.why}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

/** `range` + `toolbar`: the page's own date bar (Today … This Year, Pick a date range, arrows) drives the card. */
export function FoulPlayBoard({ onCheck, onPickRep, pickedRepId, range, toolbar, kind = "order" }: {
  /** "cart": abandoned-cart follow-ups (onCheck gets the cart id). */
  kind?: "order" | "cart";
  onCheck: (orderId: string, repId: string, at: string) => void; onPickRep?: (repId: string) => void; pickedRepId?: string;
  range?: { from: string; to: string }; toolbar?: ReactNode;
}) {
  const [period, setPeriod] = useState<Period>("week");
  const [data, setData] = useState<FoulPlaySummary | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    const { from, to } = range ?? rangeOf(period);
    if (!from || !to) return;
    setLoading(true); setError("");
    (kind === "cart" ? cartsApi.followUpFoulPlay : followUpKpiApi.foulPlay)(from, to)
      .then((d) => { if (live) setData(d); })
      .catch((e: any) => { if (live) setError(e?.message || "Could not load the foul-play summary."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [period, tick, range?.from, range?.to, kind]);

  const reps = data?.reps ?? [];
  const totalRed = reps.reduce((s, r) => s + r.red, 0);
  const worst = reps.find((r) => r.red > 0);

  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-3 text-white dark:border-slate-800">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-white/20"><ShieldAlert className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[15px] font-black">{kind === "cart" ? "Abandoned cart follow-up foul play" : "Follow-up foul play"}</h3>
          <p className="m-0 text-[12px] font-semibold text-white/85">
            {loading && !data ? "Checking every rep's logs…" : worst ? `${worst.name} has the most: ${worst.red} red sign${worst.red === 1 ? "" : "s"}. ${totalRed} red across ${reps.length} rep${reps.length === 1 ? "" : "s"}.` : reps.length ? `No red signs across ${reps.length} rep${reps.length === 1 ? "" : "s"}.` : "No follow-up logs in this period."}
          </p>
        </div>
        {!range && <div className="flex flex-wrap items-center gap-1 rounded-xl bg-white/15 p-1">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" onClick={() => setPeriod(p.key)} className={`!min-h-0 rounded-lg px-2.5 py-1 text-[12px] font-bold transition ${period === p.key ? "bg-white text-violet-700 shadow" : "text-white/90 hover:bg-white/15"}`}>{p.label}</button>
          ))}
        </div>}
        <button type="button" onClick={() => setTick((t) => t + 1)} aria-label="Refresh" className="!min-h-0 grid h-8 w-8 place-items-center rounded-lg bg-white/15 hover:bg-white/25"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /></button>
        <button type="button" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed} className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[12px] font-bold hover:bg-white/25">{collapsed ? "Show" : "Hide"}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${collapsed ? "" : "rotate-180"}`} /></button>
      </div>
      {!collapsed && toolbar && <div className="border-b border-gray-100 px-4 py-3 dark:border-slate-800">{toolbar}</div>}
      {!collapsed && (
        <div className="p-4">
          {error && <p className="m-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] font-semibold text-rose-800">{error}</p>}
          {!data && loading && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="h-72 animate-pulse rounded-2xl bg-gray-100 dark:bg-slate-800" />)}</div>}
          {data && reps.length === 0 && <p className="m-0 flex items-center gap-2 text-[13px] font-semibold text-gray-500"><ShieldCheck className="h-4 w-4 text-emerald-600" />No follow-up logs in this period.</p>}
          {reps.length > 0 && (
            <div className={`grid gap-3 sm:grid-cols-2 xl:grid-cols-3 ${loading ? "opacity-60" : ""}`}>
              {reps.map((r, i) => <RepCard key={r.repId} r={r} rank={i + 1} kind={kind} onCheck={onCheck} onPickRep={onPickRep} picked={!!pickedRepId && pickedRepId === r.repId} />)}
            </div>
          )}
          {data?.truncated && <p className="m-0 mt-3 text-[11.5px] font-semibold text-amber-700">Too many logs to check them all in this period. Pick a shorter one for exact numbers.</p>}
          <p className="m-0 mt-3 text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">
            {kind === "cart"
              ? "Red = 5+ carts logged within 2 minutes, or \"talked to the customer\" saved less than 45 seconds after tapping Call. Amber = 3–4 carts in 2 minutes, no Call or WhatsApp tap before the log, the same words on 5+ carts a day, or saved after 9 pm. Tap a log to open its full check."
              : "Red = a Morning chase saved after noon, or 5+ orders logged within 2 minutes. Amber = Morning and Afternoon saved together, 3–4 orders in 2 minutes, the same words on 5+ orders a day, or saved after 9 pm. Tap a log to open its full check."}
          </p>
        </div>
      )}
    </section>
  );
}
