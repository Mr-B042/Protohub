import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Clock, ExternalLink, Info, Mic, MicOff, ShieldAlert, X } from "lucide-react";
import { cartsApi, followUpKpiApi, type FollowUpCheck, type FollowUpCheckFlag } from "../lib/api";

// Leaders' follow-up check (Bright, 15 Dec 2026): tap a log on the Daily Log
// grid → everything this rep did on the order, the timings, and anything that
// looks like a log without real work. Owner / Admin / Manager only (the server
// checks too). Rules: backend/src/lib/follow-up-check-model.ts.

const CHANNEL: Record<string, string> = { call: "Call", sms: "SMS", whatsapp: "WhatsApp", whatsapp_text: "WhatsApp", whatsapp_beep: "WA beep", manual: "Note" };
const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Lagos" }) : "—");
const hours = (h: number | null) => (h === null ? "—" : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h * 10) / 10} h` : `${Math.round(h / 24)} days`);

const VERDICT = {
  clean: { label: "Nothing odd found", sub: "Every log looks like real work.", icon: CheckCircle2, wrap: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-100", dot: "bg-emerald-500" },
  check: { label: "Worth a look", sub: "Some logs look rushed or copied.", icon: AlertTriangle, wrap: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100", dot: "bg-amber-500" },
  suspicious: { label: "Looks like foul play", sub: "Some logs don't match what really happened.", icon: ShieldAlert, wrap: "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-100", dot: "bg-rose-500" }
} as const;

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" | "warn" }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900">
      <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">{label}</p>
      <p className={`m-0 mt-0.5 text-[17px] font-black ${tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-gray-900 dark:text-slate-50"}`}>{value}</p>
      {note && <p className="m-0 mt-0.5 text-[11px] font-semibold text-gray-500 dark:text-slate-400">{note}</p>}
    </div>
  );
}

// ── When was each chase meant to happen, and when was it really done? ─────────
// Every customer gets two chases a day: Morning (before 12:00) and Afternoon
// or Evening (from 12:00). Picking a slot pins the grid time to 09:30 / 13:30,
// so the real save time is what shows whether the chase was done on time.
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const NOON = 12 * 60;
const partOfDay = (t: string) => { const m = toMin(t); return m < NOON ? "morning" : m < 16 * 60 ? "afternoon" : "evening"; };
const PART = { morning: { icon: "☀", word: "in the morning" }, afternoon: { icon: "🌤", word: "in the afternoon" }, evening: { icon: "🌙", word: "in the evening" } } as const;
const lateBy = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; return h ? `${h} h${mm ? ` ${mm} min` : ""}` : `${mm} min`; };
const SLOT = {
  morning: { icon: "☀", name: "Morning chase", due: "Should be done before 12:00", chip: "bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-100" },
  later: { icon: "🌙", name: "Afternoon chase", due: "Should be done from 12:00", chip: "bg-indigo-100 text-indigo-900 dark:bg-indigo-400/15 dark:text-indigo-100" }
} as const;
type Slot = keyof typeof SLOT;

/** Was this chase done in its own part of the day? */
function slotVerdict(slot: Slot, savedTime: string, otherDay = false): { ok: boolean; text: string } {
  if (otherDay) return { ok: false, text: "Saved on a different day" };
  const m = toMin(savedTime);
  if (slot === "morning") return m < NOON ? { ok: true, text: "On time" } : { ok: false, text: `${lateBy(m - NOON)} late` };
  return { ok: true, text: "On time" };
}

/** A day from 08:00 to 21:00: the Morning and Afternoon windows shaded, and a pin where each chase was really saved. */
const R0 = 8 * 60, R1 = 21 * 60;
const pos = (m: number) => `${(Math.min(R1, Math.max(R0, m)) - R0) / (R1 - R0) * 100}%`;
function DayRuler({ pins }: { pins: Array<{ time: string; slot: Slot; ok: boolean }> }) {
  // Pins saved within 20 minutes of each other share one marker ("17:40–17:41 ×2"), so labels never sit on top of each other.
  const sorted = [...pins].sort((a, b) => toMin(a.time) - toMin(b.time));
  const groups = new Map<string, typeof pins>();
  let key = "";
  for (const p of sorted) {
    const prev = groups.get(key);
    if (prev && toMin(p.time) - toMin(prev[0].time) <= 20) { groups.set(key, [...prev, p]); continue; }
    key = p.time; groups.set(key, [p]);
  }
  return (
    <div className="mt-2 select-none" aria-hidden="true">
      <div className="relative h-7">
        {[...groups.entries()].map(([time, ps]) => {
          const bad = ps.some((p) => !p.ok);
          return (
            <span key={time} className="absolute bottom-0 flex -translate-x-1/2 flex-col items-center" style={{ left: pos(toMin(time)) }}>
              <span className={`whitespace-nowrap rounded-md px-1.5 py-px text-[10px] font-black text-white shadow ${bad ? "bg-rose-600" : "bg-emerald-600"}`}>{ps.map((p) => SLOT[p.slot].icon).join("")} {ps[ps.length - 1].time !== time ? `${time}–${ps[ps.length - 1].time}` : time}{ps.length > 1 ? ` ×${ps.length}` : ""}</span>
              <span className={`h-1.5 w-px ${bad ? "bg-rose-600" : "bg-emerald-600"}`} />
            </span>
          );
        })}
      </div>
      <div className="relative flex h-3 overflow-hidden rounded-full">
        <span className="h-full bg-amber-200/90 dark:bg-amber-400/30" style={{ width: pos(NOON) }} title="Morning: before 12:00" />
        <span className="h-full flex-1 bg-indigo-200/90 dark:bg-indigo-400/30" title="Afternoon or Evening: from 12:00" />
        {[...groups.keys()].map((time) => <span key={time} className="absolute top-0 h-full w-[3px] -translate-x-1/2 bg-gray-900 dark:bg-white" style={{ left: pos(toMin(time)) }} />)}
      </div>
      <div className="relative mt-0.5 h-3.5 text-[9.5px] font-bold text-gray-400">
        {[["8am", 8], ["12 noon", 12], ["4pm", 16], ["8pm", 20]].map(([l, h]) => <span key={l as string} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pos((h as number) * 60) }}>{l}</span>)}
      </div>
      <div className="flex justify-between text-[9.5px] font-black uppercase tracking-wide">
        <span className="text-amber-700 dark:text-amber-300">☀ Morning window</span>
        <span className="text-indigo-700 dark:text-indigo-300">🌙 Afternoon window</span>
      </div>
    </div>
  );
}

/** "Meant for" vs "Done at" for one chase, in plain words. */
function SlotCompare({ slot, savedTime, otherDay, note }: { slot: Slot; savedTime: string; otherDay?: boolean; note?: string }) {
  const s = SLOT[slot];
  const v = slotVerdict(slot, savedTime, otherDay);
  const part = PART[partOfDay(savedTime)];
  return (
    <div className={`rounded-lg border px-2.5 py-2 ${v.ok && !note ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-400/25 dark:bg-emerald-400/5" : v.ok ? "border-amber-200 bg-amber-50/60 dark:border-amber-400/25 dark:bg-amber-400/5" : "border-rose-200 bg-rose-50/70 dark:border-rose-400/30 dark:bg-rose-500/10"}`}>
      <p className="m-0 flex items-center gap-1.5 text-[12px] font-black text-gray-900 dark:text-slate-50"><span className={`rounded-md px-1.5 py-px ${s.chip}`}>{s.icon} {s.name}</span></p>
      <p className="m-0 mt-1 text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">{s.due}</p>
      <p className="m-0 mt-0.5 text-[12.5px] font-bold text-gray-900 dark:text-slate-50">Done at <span className="font-black">{savedTime}</span> {part.icon} {part.word}</p>
      <p className={`m-0 mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black ${v.ok && !note ? "bg-emerald-600 text-white" : v.ok ? "bg-amber-500 text-white" : "bg-rose-600 text-white"}`}>
        {v.ok && !note ? "✓" : "✗"} {note && v.ok ? note : v.text}
      </p>
    </div>
  );
}

/** The logs behind a burst / same-words flag: time, gap to the one before, customer, words. */
function FlagEvidence({ flag, onCheck, noun = "order" }: { flag: FollowUpCheckFlag; onCheck: (orderId: string, savedAt: string) => void; noun?: "order" | "cart" }) {
  const logs = flag.logs ?? [];
  const burst = flag.code === "burst";
  const gapText = (a: string, b: string) => { const g = Math.round((Date.parse(b) - Date.parse(a)) / 1000); return g < 60 ? `${g} seconds` : `${Math.floor(g / 60)} min`; };
  const pairsWithNext = (i: number) => {
    const a = logs[i], b = logs[i + 1];
    return !!(a && b && a.slot && b.slot && a.slot !== b.slot && a.orderId === b.orderId);
  };
  const anySlots = logs.some((l) => l.slot);
  return (
    <div className="fu-check-in mt-1.5">
    {anySlots && (
      <p className="m-0 mb-1.5 rounded-lg bg-white/80 px-2.5 py-2 text-[11.5px] font-semibold text-gray-600 dark:bg-slate-900 dark:text-slate-300">
        Each customer gets <b>2 chases a day</b>: <b className="text-amber-700 dark:text-amber-300">☀ Morning</b> before 12:00 and <b className="text-indigo-700 dark:text-indigo-300">🌙 Afternoon</b> from 12:00. <span className="text-rose-700 dark:text-rose-300">Red</span> = done at the wrong time.
      </p>
    )}
    <ol className="m-0 list-none overflow-hidden rounded-lg border border-black/5 bg-white p-0 dark:border-white/10 dark:bg-slate-900">
      {logs.map((l, i) => {
        // Second half of a pair: already drawn with the first.
        if (i > 0 && pairsWithNext(i - 1)) return null;
        if (pairsWithNext(i)) {
          const n = logs[i + 1];
          const [m, a] = l.slot === "morning" ? [l, n] : [n, l];
          const self = l.self || n.self;
          const card = (
            <>
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-black text-gray-900 dark:text-slate-50">{l.customer || "Customer"} {noun !== "cart" && <span className="font-semibold text-gray-400">#{l.orderId}</span>}</span>
                {self ? <span className="shrink-0 rounded-md bg-violet-600 px-1.5 py-0.5 text-[10.5px] font-black text-white">This {noun}</span> : <span className="inline-flex shrink-0 items-center text-[11px] font-bold text-violet-700 dark:text-violet-300">Open<ChevronRight className="h-4 w-4" /></span>}
              </span>
              <span className="mt-1 flex items-start gap-1.5 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[12px] font-bold text-white">
                <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" />
                <span>Both chases were done together, {gapText(l.savedAt, n.savedAt)} apart, at {l.savedTime} {PART[partOfDay(l.savedTime)].word}. The Morning chase was not done in the morning.</span>
              </span>
              <span className="mt-2 grid grid-cols-2 gap-2">
                <SlotCompare slot="morning" savedTime={m.savedTime} />
                <SlotCompare slot="later" savedTime={a.savedTime} note={m.savedTime === a.savedTime || Math.abs(Date.parse(a.savedAt) - Date.parse(m.savedAt)) < 30 * 60_000 ? "Same sitting as the morning one" : undefined} />
              </span>
              <DayRuler pins={[{ time: m.savedTime, slot: "morning", ok: slotVerdict("morning", m.savedTime).ok }, { time: a.savedTime, slot: "later", ok: false }]} />
              <span className="mt-1.5 block truncate text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">Words: {l.outcome || "none"} · {l.channels.map((c) => CHANNEL[c] ?? c).join(", ") || "no channel"}</span>
            </>
          );
          const cls = `block w-full border-t border-gray-100 px-3 py-3 text-left first:border-t-0 dark:border-slate-800 ${self ? "bg-violet-50/70 dark:bg-violet-500/10" : ""}`;
          return (
            <li key={`pair-${l.orderId}-${l.savedAt}`}>
              {self ? <div className={cls}>{card}</div>
                : <button type="button" className={`!min-h-0 ${cls} hover:bg-gray-50 dark:hover:bg-slate-800`} title={`Check ${l.customer || "this order"}'s follow-up`} onClick={() => onCheck(l.orderId, l.savedAt)}>{card}</button>}
            </li>
          );
        }
        const gap = i > 0 ? Math.round((Date.parse(l.savedAt) - Date.parse(logs[i - 1].savedAt)) / 1000) : null;
        const row = (
          <>
            <span className="w-12 shrink-0 font-mono text-[12px] font-black text-gray-900 dark:text-slate-50">{l.savedTime}</span>
            {burst && <span className={`w-14 shrink-0 text-right text-[11px] font-bold ${gap !== null && gap <= 30 ? "text-rose-600" : "text-gray-400"}`}>{gap === null ? "" : gap < 60 ? `+${gap}s` : `+${Math.floor(gap / 60)}m ${gap % 60}s`}</span>}
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[12.5px] font-bold text-gray-900 dark:text-slate-50">{l.customer || "Customer"} {noun !== "cart" && <span className="font-semibold text-gray-400">#{l.orderId}</span>}</span>
                {i > 0 && logs[i - 1].orderId === l.orderId && <span className="shrink-0 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-black text-white">Same customer again</span>}
              </span>
              {l.slot && (() => {
                const v = slotVerdict(l.slot, l.savedTime);
                return (
                  <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] font-bold">
                    <span className={`rounded-md px-1.5 py-px ${SLOT[l.slot].chip}`}>{SLOT[l.slot].icon} Meant for: {l.slot === "morning" ? "Morning (before 12:00)" : "Afternoon (from 12:00)"}</span>
                    <span className="text-gray-400">→</span>
                    <span className="text-gray-700 dark:text-slate-200">done {l.savedTime} {PART[partOfDay(l.savedTime)].word}</span>
                    <span className={`rounded-full px-1.5 py-px font-black text-white ${v.ok ? "bg-emerald-600" : "bg-rose-600"}`}>{v.ok ? "✓" : "✗"} {v.text}</span>
                  </span>
                );
              })()}
              <span className="block truncate text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">{l.outcome || "No words"} · {l.channels.map((c) => CHANNEL[c] ?? c).join(", ") || "no channel"}</span>
            </span>
            {l.self ? <span className="shrink-0 rounded-md bg-violet-600 px-1.5 py-0.5 text-[10.5px] font-black text-white">This {noun}</span> : <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />}
          </>
        );
        const cls = `flex w-full items-center gap-2 border-t border-gray-100 px-2.5 py-2 text-left first:border-t-0 dark:border-slate-800 ${l.self ? "bg-violet-50/70 dark:bg-violet-500/10" : ""}`;
        return (
          <li key={`${l.orderId}-${l.savedAt}`}>
            {l.self
              ? <div className={cls}>{row}</div>
              : <button type="button" className={`!min-h-0 ${cls} hover:bg-gray-50 dark:hover:bg-slate-800`} title={`Check ${l.customer || "this order"}'s follow-up`} onClick={() => onCheck(l.orderId, l.savedAt)}>{row}</button>}
          </li>
        );
      })}
    </ol>
    </div>
  );
}

export function FollowUpCheckModal({ orderId: propOrderId, repId, focusAt: propFocusAt, onClose, onOpenOrder, kind = "order" }: {
  orderId: string; repId: string | null; focusAt: string | null; onClose: () => void; onOpenOrder?: (orderId: string) => void;
  /** "cart": an abandoned cart (orderId is the cart id). */
  kind?: "order" | "cart";
}) {
  const noun = kind === "cart" ? "cart" : "order";
  // Orders opened from a flag's list stack up; Back returns to the one before.
  const [stack, setStack] = useState<Array<{ orderId: string; focusAt: string | null }>>([{ orderId: propOrderId, focusAt: propFocusAt }]);
  const { orderId, focusAt } = stack[stack.length - 1];
  const [data, setData] = useState<FollowUpCheck | null>(null);
  const [error, setError] = useState("");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [openFlag, setOpenFlag] = useState<string | null>(null);
  const focusRef = useRef<HTMLLIElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    setData(null); setError(""); setOpenFlag(null);
    bodyRef.current?.scrollTo({ top: 0 });
    (kind === "cart" ? cartsApi.followUpCheck : followUpKpiApi.check)(orderId, repId)
      .then((d) => { if (live) setData(d); })
      .catch((e: any) => { if (live) setError(e?.message || "Could not load the follow-up check."); });
    return () => { live = false; };
  }, [orderId, repId, kind]);
  const checkOrder = (id: string, savedAt: string) => setStack((s) => [...s, { orderId: id, focusAt: savedAt }]);
  const back = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // The log that was tapped: highlighted and scrolled into view.
  const focusId = useMemo(() => {
    if (!data || !focusAt) return null;
    const t = Date.parse(focusAt);
    return data.timeline.reduce<{ id: string; d: number } | null>((best, l) => {
      const d = Math.min(Math.abs(Date.parse(l.at) - t), Math.abs(Date.parse(l.savedAt) - t));
      return !best || d < best.d ? { id: l.id, d } : best;
    }, null)?.id ?? null;
  }, [data, focusAt]);
  useEffect(() => { if (focusId) focusRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [focusId]);

  const days = useMemo(() => {
    const out = new Map<string, FollowUpCheck["timeline"]>();
    for (const l of [...(data?.timeline ?? [])].reverse()) {
      if (onlyFlagged && l.flags.length === 0) continue;
      out.set(l.day, [...(out.get(l.day) ?? []), l]);
    }
    return [...out.entries()];
  }, [data, onlyFlagged]);

  const v = data ? VERDICT[data.verdict] : null;
  const f = data?.frame;

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="fu-check-title" onClick={onClose}>
      <div className="fu-check-sheet flex max-h-[92vh] w-full max-w-[720px] flex-col overflow-hidden rounded-t-3xl bg-gray-50 shadow-2xl dark:bg-slate-950 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        {/* Head */}
        <div className="flex items-start gap-3 border-b border-gray-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
          {stack.length > 1
            ? <button type="button" onClick={back} aria-label="Back to the order before" className="!min-h-0 grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-slate-800 dark:text-slate-200"><ArrowLeft className="h-5 w-5" /></button>
            : <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-violet-600 text-white shadow-lg shadow-violet-600/25"><Clock className="h-5 w-5" /></div>}
          <div className="min-w-0 flex-1">
            <h3 id="fu-check-title" className="m-0 truncate text-[17px] font-black text-gray-900 dark:text-slate-50">Follow-up check{data ? ` · ${data.rep.name}` : ""}</h3>
            <p className="m-0 mt-0.5 truncate text-[12.5px] font-semibold text-gray-500 dark:text-slate-400">
              {data ? `${kind === "cart" ? "Abandoned cart · " : ""}${data.order.customer || "Customer"}${kind === "cart" ? "" : ` · #${data.order.id}`}${data.order.product ? ` · ${data.order.product}` : ""}` : kind === "cart" ? "Abandoned cart" : `Order #${orderId}`}
            </p>
          </div>
          {onOpenOrder && <button type="button" onClick={() => onOpenOrder(orderId)} className="!min-h-0 hidden items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-[12px] font-bold text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 sm:inline-flex"><ExternalLink className="h-3.5 w-3.5" />Open {noun}</button>}
          <button type="button" onClick={onClose} aria-label="Close" className="!min-h-0 grid h-9 w-9 place-items-center rounded-xl text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-slate-800"><X className="h-5 w-5" /></button>
        </div>

        <div ref={bodyRef} className="flex-1 overflow-y-auto px-5 py-4">
          {error && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] font-semibold text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-100">{error}</div>}
          {!data && !error && (
            <div className="space-y-3" aria-busy="true">
              {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-2xl bg-gray-200/70 dark:bg-slate-800" />)}
            </div>
          )}

          {data && v && f && (
            <>
              {/* Verdict */}
              <div className={`fu-check-in flex items-center gap-3 rounded-2xl border px-4 py-3 ${v.wrap}`}>
                <v.icon className="h-6 w-6 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-[15px] font-black">{v.label}</p>
                  <p className="m-0 text-[12.5px] font-semibold opacity-80">{v.sub}</p>
                </div>
                <div className="flex shrink-0 gap-1.5 text-[11.5px] font-black">
                  {data.red > 0 && <span className="rounded-full bg-rose-600 px-2.5 py-1 text-white">{data.red} red</span>}
                  {data.amber > 0 && <span className="rounded-full bg-amber-500 px-2.5 py-1 text-white">{data.amber} amber</span>}
                </div>
              </div>

              {/* Time frame */}
              <p className="m-0 mb-2 mt-5 text-[11px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">Time frame</p>
              <div className="fu-check-in grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Tile label="Assigned" value={dateTime(f.assignedAt)} />
                <Tile label="First follow-up" value={hours(f.hoursToFirst)} note={f.firstLogAt ? `after assigning · ${dateTime(f.firstLogAt)}` : "never logged"} tone={f.hoursToFirst === null || f.hoursToFirst > 24 ? "warn" : undefined} />
                <Tile label="Days logged" value={`${f.daysLogged} of ${f.workingDays}`} note={`${f.logs} log${f.logs === 1 ? "" : "s"} · working days`} tone={f.daysLogged < f.workingDays - 1 ? "warn" : undefined} />
                <Tile label="Longest gap" value={`${f.longestGapDays} day${f.longestGapDays === 1 ? "" : "s"}`} note={kind === "cart" ? (f.missedDays ? `${f.missedDays} working day${f.missedDays === 1 ? "" : "s"} with no log` : "logged every working day") : f.missedDays ? `${f.missedDays} missed day${f.missedDays === 1 ? "" : "s"} fined` : "no fined days"} tone={f.longestGapDays >= 2 ? "bad" : undefined} />
              </div>

              {/* What can't be checked */}
              <div className="fu-check-in mt-3 flex flex-col gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-[12px] font-semibold text-gray-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                {kind === "cart" ? <>
                  <span className="flex items-start gap-2"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />Each log shows how long after tapping Call or WhatsApp in Protohub it was saved. "Talked to the customer" saved within seconds of tapping Call is not a real call.</span>
                  <span className="flex items-start gap-2"><MicOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />Cart calls are not recorded, and WhatsApp chats leave no trace in Protohub, so the words are judged by their timing.</span>
                </> : <>
                <span className="flex items-start gap-2">{data.recorderOn ? <Mic className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : <MicOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />}
                  {data.recorderOn
                    ? `Call recorder is on: ${data.recordedCalls} recorded call${data.recordedCalls === 1 ? "" : "s"} with this customer (${Math.round(data.talkTimeSeconds / 60)} min talk).`
                    : "Call recorder is off for this rep, so calls can't be checked against recordings."}
                </span>
                <span className="flex items-start gap-2"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />Unanswered calls and WhatsApp messages leave no trace in Protohub, so "Not responding" logs are judged by their timing and words.</span>
                </>}
                {data.logsByOtherReps > 0 && <span className="flex items-start gap-2"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />{data.logsByOtherReps} log{data.logsByOtherReps === 1 ? " is" : "s are"} by another rep and not shown here.</span>}
              </div>

              {/* Timeline */}
              <div className="mb-2 mt-5 flex items-center justify-between gap-2">
                <p className="m-0 text-[11px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">Every follow-up, newest first</p>
                {(data.red + data.amber) > 0 && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-bold text-gray-600 dark:text-slate-300">
                    <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} className="h-4 w-4 accent-violet-600" />Only flagged
                  </label>
                )}
              </div>
              {days.length === 0 && <p className="m-0 rounded-xl bg-white px-3 py-4 text-center text-[13px] font-semibold text-gray-500 dark:bg-slate-900">{data.timeline.length ? "No flagged logs." : `This rep has not logged a follow-up on this ${noun}.`}</p>}
              <ol className="m-0 list-none space-y-4 p-0">
                {days.map(([day, logs]) => (
                  <li key={day}>
                    <p className="m-0 mb-1.5 text-[12px] font-black text-gray-800 dark:text-slate-100">{dayLabel(day)}</p>
                    <ol className="m-0 list-none space-y-2 border-l-2 border-gray-200 p-0 pl-4 dark:border-slate-700">
                      {logs.map((l) => {
                        const worst = l.flags.some((x) => x.level === "red") ? "red" : l.flags.length ? "amber" : "ok";
                        const focused = l.id === focusId;
                        return (
                          <li key={l.id} ref={focused ? focusRef : undefined}
                            className={`relative rounded-xl border bg-white px-3 py-2.5 dark:bg-slate-900 ${focused ? "ring-2 ring-violet-500" : ""} ${worst === "red" ? "border-rose-300 dark:border-rose-400/40" : worst === "amber" ? "border-amber-300 dark:border-amber-400/40" : "border-gray-200 dark:border-slate-700"}`}>
                            <span className={`absolute -left-[23px] top-3.5 h-3 w-3 rounded-full ring-4 ring-gray-50 dark:ring-slate-950 ${worst === "red" ? "bg-rose-500" : worst === "amber" ? "bg-amber-500" : "bg-emerald-500"}`} />
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                              <span className="rounded-md bg-gray-900 px-1.5 py-0.5 text-white dark:bg-slate-100 dark:text-slate-900">Saved {l.savedTime}{l.savedDay !== l.day ? ` on ${dayLabel(l.savedDay)}` : ""}</span>
                              {l.channels.map((c) => <span key={c} className="rounded-md bg-emerald-100 px-1.5 py-0.5 uppercase text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200">{CHANNEL[c] ?? c}</span>)}
                              {kind === "cart" && (l.tapGapSeconds == null
                                ? <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-amber-900 dark:bg-amber-400/15 dark:text-amber-100">No Call/WhatsApp tap</span>
                                : <span className={`rounded-md px-1.5 py-0.5 ${l.reached && l.tapChannel === "call" && l.tapGapSeconds < 45 ? "bg-rose-600 text-white" : "bg-gray-100 text-gray-700 dark:bg-slate-800 dark:text-slate-200"}`}>
                                    Tapped {l.tapChannel === "whatsapp" ? "WhatsApp" : l.tapChannel === "sms" ? "SMS" : "Call"} {l.tapGapSeconds < 60 ? `${l.tapGapSeconds} s` : l.tapGapSeconds < 3600 ? `${Math.round(l.tapGapSeconds / 60)} min` : `${Math.round(l.tapGapSeconds / 360) / 10} h`} before saving
                                  </span>)}
                              {l.reached && <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200">Reached</span>}
                              {focused && <span className="ml-auto rounded-md bg-violet-600 px-1.5 py-0.5 text-white">The one you tapped</span>}
                            </div>
                            <p className="m-0 mt-1.5 whitespace-pre-wrap break-words text-[13.5px] font-semibold text-gray-900 dark:text-slate-50">{l.outcome || "No words logged"}</p>
                            {l.slot && (
                              <div className="mt-2">
                                <SlotCompare slot={l.slot} savedTime={l.savedTime} otherDay={l.savedDay !== l.day} note={l.slot === "later" && l.flags.some((x) => x.code === "pair") ? "Same sitting as the morning one" : undefined} />
                                <p className="m-0 mt-1 text-[10.5px] font-semibold text-gray-400">The grid shows this chase at {l.shownTime}, whatever time it was really saved.</p>
                              </div>
                            )}
                            {l.flags.length > 0 && (
                              <ul className="m-0 mt-2 list-none space-y-1 p-0">
                                {l.flags.map((x, i) => {
                                  const key = `${l.id}-${i}`;
                                  const has = (x.logs?.length ?? 0) > 0;
                                  const open = openFlag === key;
                                  const tone = x.level === "red" ? "bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200" : "bg-amber-50 text-amber-900 dark:bg-amber-400/10 dark:text-amber-100";
                                  const body = <>{x.level === "red" ? <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />}<span className="flex-1">{x.text}</span></>;
                                  return (
                                    <li key={i} className={`rounded-lg px-2 py-1.5 text-[12px] font-semibold ${tone}`}>
                                      {has ? (
                                        <button type="button" aria-expanded={open} onClick={() => setOpenFlag(open ? null : key)} className="!min-h-0 flex w-full items-start gap-1.5 text-left">
                                          {body}
                                          <span className="ml-1 inline-flex shrink-0 items-center gap-0.5 rounded-md bg-white/70 px-1.5 py-0.5 text-[10.5px] font-black dark:bg-white/10">{open ? "Hide" : `See all ${x.logs!.length}`}<ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} /></span>
                                        </button>
                                      ) : <div className="flex items-start gap-1.5">{body}</div>}
                                      {open && <FlagEvidence flag={x} onCheck={checkOrder} noun={noun} />}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
