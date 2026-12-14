import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Clock, ExternalLink, Info, Mic, MicOff, ShieldAlert, X } from "lucide-react";
import { followUpKpiApi, type FollowUpCheck, type FollowUpCheckFlag } from "../lib/api";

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

/** The logs behind a burst / same-words flag: time, gap to the one before, customer, words. */
function FlagEvidence({ flag, onCheck }: { flag: FollowUpCheckFlag; onCheck: (orderId: string, savedAt: string) => void }) {
  const logs = flag.logs ?? [];
  const burst = flag.code === "burst";
  return (
    <ol className="fu-check-in m-0 mt-1.5 list-none overflow-hidden rounded-lg border border-black/5 bg-white p-0 dark:border-white/10 dark:bg-slate-900">
      {logs.map((l, i) => {
        const gap = i > 0 ? Math.round((Date.parse(l.savedAt) - Date.parse(logs[i - 1].savedAt)) / 1000) : null;
        const row = (
          <>
            <span className="w-12 shrink-0 font-mono text-[12px] font-black text-gray-900 dark:text-slate-50">{l.savedTime}</span>
            {burst && <span className={`w-14 shrink-0 text-right text-[11px] font-bold ${gap !== null && gap <= 30 ? "text-rose-600" : "text-gray-400"}`}>{gap === null ? "" : gap < 60 ? `+${gap}s` : `+${Math.floor(gap / 60)}m ${gap % 60}s`}</span>}
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[12.5px] font-bold text-gray-900 dark:text-slate-50">{l.customer || "Customer"} <span className="font-semibold text-gray-400">#{l.orderId}</span></span>
                {l.slot && <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-black ${l.slot === "morning" ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : "bg-indigo-100 text-indigo-800 dark:bg-indigo-400/15 dark:text-indigo-200"}`}>{l.slot === "morning" ? "☀ Morning" : "🌙 Afternoon"} · shows {l.shownTime}</span>}
                {i > 0 && logs[i - 1].orderId === l.orderId && <span className="shrink-0 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-black text-white">Same customer again</span>}
              </span>
              <span className="block truncate text-[11.5px] font-semibold text-gray-500 dark:text-slate-400">{l.outcome || "No words"} · {l.channels.map((c) => CHANNEL[c] ?? c).join(", ") || "no channel"}</span>
            </span>
            {l.self ? <span className="shrink-0 rounded-md bg-violet-600 px-1.5 py-0.5 text-[10.5px] font-black text-white">This order</span> : <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />}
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
  );
}

export function FollowUpCheckModal({ orderId: propOrderId, repId, focusAt: propFocusAt, onClose, onOpenOrder }: {
  orderId: string; repId: string | null; focusAt: string | null; onClose: () => void; onOpenOrder?: (orderId: string) => void;
}) {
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
    followUpKpiApi.check(orderId, repId)
      .then((d) => { if (live) setData(d); })
      .catch((e: any) => { if (live) setError(e?.message || "Could not load the follow-up check."); });
    return () => { live = false; };
  }, [orderId, repId]);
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
              {data ? `${data.order.customer || "Customer"} · #${data.order.id}${data.order.product ? ` · ${data.order.product}` : ""}` : `Order #${orderId}`}
            </p>
          </div>
          {onOpenOrder && <button type="button" onClick={() => onOpenOrder(orderId)} className="!min-h-0 hidden items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-[12px] font-bold text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 sm:inline-flex"><ExternalLink className="h-3.5 w-3.5" />Open order</button>}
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
                <Tile label="Longest gap" value={`${f.longestGapDays} day${f.longestGapDays === 1 ? "" : "s"}`} note={f.missedDays ? `${f.missedDays} missed day${f.missedDays === 1 ? "" : "s"} fined` : "no fined days"} tone={f.longestGapDays >= 2 ? "bad" : undefined} />
              </div>

              {/* What can't be checked */}
              <div className="fu-check-in mt-3 flex flex-col gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-[12px] font-semibold text-gray-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <span className="flex items-start gap-2">{data.recorderOn ? <Mic className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : <MicOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />}
                  {data.recorderOn
                    ? `Call recorder is on: ${data.recordedCalls} recorded call${data.recordedCalls === 1 ? "" : "s"} with this customer (${Math.round(data.talkTimeSeconds / 60)} min talk).`
                    : "Call recorder is off for this rep, so calls can't be checked against recordings."}
                </span>
                <span className="flex items-start gap-2"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />Unanswered calls and WhatsApp messages leave no trace in Protohub, so "Not responding" logs are judged by their timing and words.</span>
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
              {days.length === 0 && <p className="m-0 rounded-xl bg-white px-3 py-4 text-center text-[13px] font-semibold text-gray-500 dark:bg-slate-900">{data.timeline.length ? "No flagged logs." : "This rep has not logged a follow-up on this order."}</p>}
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
                              {l.slot && <span className="rounded-md bg-violet-100 px-1.5 py-0.5 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200">{l.slot === "morning" ? "Morning" : "Afternoon or Evening"} slot · shows {l.shownTime}</span>}
                              {l.channels.map((c) => <span key={c} className="rounded-md bg-emerald-100 px-1.5 py-0.5 uppercase text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200">{CHANNEL[c] ?? c}</span>)}
                              {l.reached && <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200">Reached</span>}
                              {focused && <span className="ml-auto rounded-md bg-violet-600 px-1.5 py-0.5 text-white">The one you tapped</span>}
                            </div>
                            <p className="m-0 mt-1.5 whitespace-pre-wrap break-words text-[13.5px] font-semibold text-gray-900 dark:text-slate-50">{l.outcome || "No words logged"}</p>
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
                                      {open && <FlagEvidence flag={x} onCheck={checkOrder} />}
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
