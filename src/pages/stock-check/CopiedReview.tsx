import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ClipboardList, Loader2, ShieldAlert, X } from "lucide-react";
import { stockCheckApi, type ScCopied } from "../../lib/api";
import { Chips, dayLabel, lagosToday, naira, SearchBox, Select, timeAt } from "./dash-ui";
import { LONGER_PRESETS, matchPreset, PRESET_LABEL, presetRange, windowContains, type DateWindow, type PresetKey } from "../../lib/date-window";
import DateWindowNav from "../../components/DateWindowNav";

type RangeKey = PresetKey | "all";
const RANGES: RangeKey[] = ["today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "lastMonth", ...LONGER_PRESETS, "all"];
const OUTCOMES = [
  { value: "waiting", label: "To check" }, { value: "all", label: "All outcomes" },
  { value: "fined", label: "Fined" }, { value: "notFake", label: "Not fake" }, { value: "practice", label: "Practice days" }
];
const SORTS = [
  { value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" },
  { value: "most", label: "Most items changed" }, { value: "agent", label: "Agent A–Z" }
];
const outcomeOf = (f: ScCopied) => (f.decision ? (f.decision.fined ? "fined" : "notFake") : f.practice ? "practice" : "waiting");

/**
 * Counts changed to the system's numbers (Bright, 8 Dec 2026): after a count
 * that did not match, a re-paste typed in exactly what the system says while
 * nobody corrected the stock. Owner / Admin / Manager only - the person
 * pasting is not told until a fine is written.
 */
export default function CopiedReview({ onToast: toastOut }: { onToast?: (message: string) => void }) {
  const [said, setSaid] = useState("");
  const onToast = (message: string) => { setSaid(message); toastOut?.(message); };
  const [data, setData] = useState<{ flags: ScCopied[]; fine: number; from: string } | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(true);
  // null = all days. Chips and the calendar both set this one window.
  const [win, setWin] = useState<DateWindow | null>(null);
  const [outcome, setOutcome] = useState("waiting");
  const [sort, setSort] = useState("newest");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [viewing, setViewing] = useState<ScCopied | null>(null);
  const load = useCallback(async () => {
    try { setData(await stockCheckApi.copied()); setError(""); }
    catch (e: any) { setError(String(e?.message ?? "Could not load the copied counts.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const today = lagosToday();
  const flags = data?.flags ?? [];
  // Outcome + search first, so each date chip counts what it would show.
  const matching = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return flags.filter((f) => {
      const o = outcomeOf(f);
      if (outcome === "waiting" ? f.decision != null : outcome !== "all" && o !== outcome) return false;
      const text = `${f.agentName} ${f.state} ${f.byName} ${f.note ?? ""} ${f.items.map((i) => i.productName).join(" ")}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [flags, outcome, q]);
  const inRange = (f: ScCopied, key: RangeKey) => key === "all" || windowContains(presetRange(key, today), f.date);
  const range: RangeKey | null = win ? matchPreset(win, today) : "all";
  const firstDay = flags.reduce((min, f) => (f.date < min ? f.date : min), today);
  const shown = useMemo(() => {
    const rows = matching.filter((f) => !win || windowContains(win, f.date));
    const t = (f: ScCopied) => Date.parse(f.laterAt);
    return rows.sort((a, b) => sort === "oldest" ? t(a) - t(b) : sort === "most" ? b.items.length - a.items.length || t(b) - t(a) : sort === "agent" ? a.agentName.localeCompare(b.agentName) || t(b) - t(a) : t(b) - t(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matching, win, sort]);

  if (error) return <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">Could not load the counts to check: {error} <button type="button" onClick={() => load()} className="ml-2 font-bold underline">Try again</button></div>;
  if (!data || data.flags.length === 0) return null;
  const waiting = data.flags.filter((f) => !f.decision);
  const decide = async (f: ScCopied, fine: boolean) => {
    const key = `${f.hubId}|${f.date}`;
    setBusy(key + (fine ? "|fine" : "|ok"));
    try {
      await stockCheckApi.decideCopied({ hubId: f.hubId, date: f.date, fine, note: notes[key] ?? "" });
      onToast(fine ? `Fined ${naira(data.fine)} for ${f.agentName} on ${dayLabel(f.date)}. It now shows in her Weekly Bonus.` : `Marked not fake: ${f.agentName} on ${dayLabel(f.date)}.`);
      await load();
    } catch (e: any) { onToast(`Could not save: ${e?.message ?? "please try again"}.`); }
    finally { setBusy(""); }
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-rose-200 bg-white dark:border-rose-500/30 dark:bg-slate-900">
      <button type="button" onClick={() => setOpen((v) => !v)} className="!min-h-0 flex w-full items-center justify-between gap-3 bg-rose-50 px-4 py-3 text-left dark:bg-rose-500/10">
        <span className="flex min-w-0 items-start gap-2.5">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <span className="min-w-0">
            <b className="block text-[14.5px] text-rose-800 dark:text-rose-200">Counts changed to match the system: {waiting.length} to check</b>
            <span className="block text-[12.5px] text-rose-700 dark:text-rose-300">After a count that didn't match, the next paste typed in exactly the system's numbers and nobody corrected the stock. Fine {naira(data.fine)} or mark it not fake. Only Owner, Admin and Manager see this; she is told only if you fine her.</span>
          </span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-rose-500 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="divide-y divide-gray-100 dark:divide-slate-800">
          {said && <p className="m-0 bg-gray-50 px-4 py-2 text-[12.5px] font-semibold text-gray-700 dark:bg-slate-800 dark:text-slate-200">{said}</p>}
          <div className="space-y-2.5 px-4 py-3">
            <Chips value={(range ?? "") as RangeKey} onChange={(k) => setWin(k === "all" ? null : presetRange(k, today))} items={RANGES.map((k) => ({ key: k, label: k === "all" ? "All days" : PRESET_LABEL[k], count: matching.filter((f) => inRange(f, k)).length }))} />
            <div className="flex flex-wrap items-center gap-2">
              <SearchBox value={q} onChange={setQ} placeholder="Search agent, state, product or note..." />
              <DateWindowNav variant="compact" value={win ?? { start: firstDay, end: today }} onChange={setWin} todayKey={today} buttonLabel={win ? undefined : "Pick a day or dates"} hideSize />
              {win && <button type="button" onClick={() => setWin(null)} className="!min-h-0 h-10 rounded-xl px-3 text-[13px] font-semibold text-gray-500 hover:bg-gray-100 hover:text-gray-900">All days</button>}
              <Select label="Show" value={outcome} onChange={setOutcome} options={OUTCOMES.map((o) => ({ ...o, label: `${o.label} (${o.value === "all" ? flags.length : o.value === "waiting" ? waiting.length : flags.filter((f) => outcomeOf(f) === o.value).length})` }))} />
              <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
            </div>
          </div>
          {shown.length === 0 && <p className="m-0 px-4 py-6 text-center text-sm text-gray-500">{outcome === "waiting" && !q && !win ? "All checked. Nothing waiting." : "Nothing matches these filters."}</p>}
          {shown.map((f) => {
            const key = `${f.hubId}|${f.date}`;
            return (
              <div key={key} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div role="button" tabIndex={0} onClick={() => setViewing(f)} onKeyDown={(e) => { if (e.key === "Enter") setViewing(f); }} title="See exactly what she pasted"
                  className="min-w-0 cursor-pointer rounded-lg p-1 -m-1 hover:bg-rose-50/60 dark:hover:bg-rose-500/5">
                  <div className="flex flex-wrap items-baseline gap-x-2 text-[14px]"><b className="text-gray-900 dark:text-slate-50">{f.agentName}</b><span className="text-gray-500">{f.state} · {dayLabel(f.date, true)}</span>{f.practice && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-700">Practice day: no fine</span>}<span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1F8FE0]"><ClipboardList className="h-3.5 w-3.5" />See her {f.pastes.length} pastes</span></div>
                  <div className="mt-0.5 text-[12px] text-gray-500">First count {timeAt(Date.parse(f.firstAt))} · changed {timeAt(Date.parse(f.laterAt))}{f.byName ? ` by ${f.byName}` : ""}{f.note ? <> · her note: <i>"{f.note}"</i></> : null}</div>
                  <div className="mt-2 grid max-w-[520px] grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-4 text-[12.5px]">
                    <span className="font-semibold text-gray-500">Product</span><span className="text-right font-semibold text-gray-500">First count</span><span className="text-right font-semibold text-gray-500">Changed to</span><span className="text-right font-semibold text-gray-500">System</span>
                    {f.items.map((it) => (
                      <span key={it.productId} className="contents">
                        <span className="truncate border-t border-gray-100 py-1 text-gray-900 dark:border-slate-800 dark:text-slate-100">{it.productName}</span>
                        <span className="border-t border-gray-100 py-1 text-right tabular-nums font-bold text-gray-900 dark:border-slate-800 dark:text-slate-100">{it.first}</span>
                        <span className="border-t border-gray-100 py-1 text-right tabular-nums font-bold text-rose-700 dark:border-slate-800">{it.later}</span>
                        <span className="border-t border-gray-100 py-1 text-right tabular-nums text-gray-600 dark:border-slate-800">{it.system}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  {f.decision ? (
                    <div className={`rounded-lg px-3 py-2 text-[12.5px] ${f.decision.fined ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>
                      <b>{f.decision.fined ? `Fined ${naira(f.decision.amount)}` : "Not fake"}</b>{f.decision.byName ? ` · ${f.decision.byName}` : ""}{f.decision.note ? <span className="block">{f.decision.note}</span> : null}
                    </div>
                  ) : null}
                  <input value={notes[key] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [key]: e.target.value }))} placeholder="Note (optional)"
                    className="!min-h-0 h-9 rounded-lg border border-gray-200 px-2.5 text-[13px] dark:border-slate-700 dark:bg-slate-900" />
                  <div className="flex gap-2">
                    <button type="button" disabled={!!busy || f.practice || f.decision?.fined === true} onClick={() => decide(f, true)}
                      className="!min-h-0 inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 text-[13px] font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:bg-gray-300">
                      {busy === key + "|fine" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Fine {naira(data.fine)}
                    </button>
                    <button type="button" disabled={!!busy || f.decision?.fined === false} onClick={() => decide(f, false)}
                      className="!min-h-0 inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-300 px-3 text-[13px] font-bold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
                      {busy === key + "|ok" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Not fake
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {viewing && <PastesPopup flag={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** Every paste that day for one agent, exactly as she sent it. Esc, × or a click outside closes it. */
function PastesPopup({ flag, onClose }: { flag: ScCopied; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = before; };
  }, [onClose]);
  const flagged = new Set(flag.items.map((it) => it.productId));
  const qty = (lines: Array<{ productId: string; quantity: number }>) => { const m = new Map<string, number>(); for (const l of lines ?? []) m.set(l.productId, (m.get(l.productId) ?? 0) + l.quantity); return m; };
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-3 backdrop-blur-[2px] sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className="my-4 w-full max-w-[880px] overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="sticky top-0 z-[1] flex items-start justify-between gap-3 border-b border-gray-100 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0">
            <h2 className="m-0 text-[17px] font-black text-gray-900 dark:text-slate-50">{flag.agentName}</h2>
            <p className="m-0 mt-0.5 text-[13px] text-gray-500">{flag.state} · {dayLabel(flag.date, true)} · {flag.pastes.length} paste{flag.pastes.length === 1 ? "" : "s"}, oldest first. Red rows are the items changed to the system's number.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="!min-h-0 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-gray-200 text-gray-500 hover:bg-gray-50 hover:text-gray-900 dark:border-slate-700"><X className="h-4 w-4" /></button>
        </div>
        <ol className="m-0 list-none space-y-4 p-5">
          {flag.pastes.map((p, i) => {
            const c = qty(p.counted), sys = qty(p.system);
            const names = new Map<string, string>();
            for (const l of [...(p.counted ?? []), ...(p.system ?? [])]) names.set(l.productId, l.productName);
            const ids = [...names.keys()].sort((a, b) => (names.get(a) ?? "").localeCompare(names.get(b) ?? ""));
            return (
              <li key={i} className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 px-4 py-2.5 dark:bg-slate-800/60">
                  <span className="text-[13.5px] font-bold text-gray-900 dark:text-slate-100">Paste {i + 1} · {timeAt(Date.parse(p.pastedAt))}{p.byName ? ` · ${p.byName}` : ""}</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-bold ${p.matched ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}`}>{p.matched ? "Matched the system" : `${ids.filter((id) => (c.get(id) ?? 0) !== (sys.get(id) ?? 0)).length} off`}</span>
                </div>
                {p.note && <p className="m-0 border-b border-gray-100 px-4 py-2 text-[13px] text-gray-700 dark:border-slate-800 dark:text-slate-300">Her note: <i>"{p.note}"</i></p>}
                <div className="grid gap-0 md:grid-cols-2">
                  <div className="border-b border-gray-100 p-4 md:border-b-0 md:border-r dark:border-slate-800">
                    <div className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-gray-400">What she pasted</div>
                    <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-3 font-mono text-[12.5px] leading-5 text-gray-800 dark:bg-slate-800 dark:text-slate-200">{p.raw || "(empty)"}</pre>
                  </div>
                  <div className="p-4">
                    <div className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-gray-400">Read as · against the system then</div>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 text-[12.5px]">
                      <span className="font-semibold text-gray-500">Product</span><span className="text-right font-semibold text-gray-500">Her count</span><span className="text-right font-semibold text-gray-500">System</span>
                      {ids.map((id) => {
                        const off = (c.get(id) ?? 0) !== (sys.get(id) ?? 0);
                        const hot = flagged.has(id);
                        const tone = hot ? "bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200" : off ? "text-amber-700" : "text-gray-800 dark:text-slate-200";
                        return (
                          <span key={id} className="contents">
                            <span className={`truncate border-t border-gray-100 px-1 py-1 dark:border-slate-800 ${tone}`}>{names.get(id)}</span>
                            <span className={`border-t border-gray-100 px-1 py-1 text-right font-bold tabular-nums dark:border-slate-800 ${tone}`}>{c.get(id) ?? 0}</span>
                            <span className={`border-t border-gray-100 px-1 py-1 text-right tabular-nums dark:border-slate-800 ${tone}`}>{sys.get(id) ?? 0}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        <div className="flex justify-end border-t border-gray-100 px-5 py-3 dark:border-slate-800">
          <button type="button" onClick={onClose} className="!min-h-0 rounded-xl bg-gray-900 px-4 py-2 text-sm font-bold text-white hover:bg-gray-700">Close</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
