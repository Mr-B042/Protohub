import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, ClipboardPaste, Clock, Loader2, MessageCircle, RefreshCw, Search, Sparkles, X, XCircle } from "lucide-react";
import { stockCheckApi, type ScBoard, type ScHistory, type ScHubRow, type ScRead, type ScReadLine, type ScStatus, type ScSubmitResult } from "../../lib/api";
import { useLiveNow } from "../waybill-follow-up/Timers";
import { Card } from "../waybill-follow-up/wf-ui";

/**
 * Daily Stock Check (Bright, 2 Dec 2026): "very nice but simple, ABC".
 * A = pick an agent, B = paste their count, C = it matches, or fix it in 30
 * minutes. Nothing pasted by 12:00 costs ₦100 a hub; a count still not
 * matching 30 minutes after it was pasted costs ₦100.
 */

const LAGOS_MS = 60 * 60_000;
const naira = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;
const timeAt = (ms: number) => { const d = new Date(ms + LAGOS_MS); const h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const left = (ms: number) => {
  if (ms <= 0) return "0m";
  const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
};
const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

type Filter = "all" | "todo" | "fix" | "missed" | "done";
const LOOK: Record<ScStatus, { label: string; cls: string; dot: string }> = {
  todo: { label: "To do", cls: "bg-slate-100 text-slate-600 dark:bg-slate-700/50 dark:text-slate-300", dot: "bg-slate-400" },
  matched: { label: "Matches", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300", dot: "bg-emerald-500" },
  fixing: { label: "Fix now", cls: "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300", dot: "bg-amber-500" },
  not_fixed: { label: "Not fixed", cls: "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-300", dot: "bg-rose-500" },
  missed: { label: "Missed", cls: "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-300", dot: "bg-rose-500" },
  not_due: { label: "Not due today", cls: "bg-slate-50 text-slate-400 dark:bg-slate-800 dark:text-slate-500", dot: "bg-slate-300" },
  rest: { label: "Day off", cls: "bg-slate-50 text-slate-400 dark:bg-slate-800 dark:text-slate-500", dot: "bg-slate-300" }
};
const inFilter = (row: ScHubRow, filter: Filter) =>
  filter === "all" ? true : filter === "todo" ? row.status === "todo" : filter === "fix" ? row.status === "fixing" || row.status === "not_fixed"
    : filter === "missed" ? row.status === "missed" : row.status === "matched";

export default function StockCheckPage({ onToast }: { onToast: (message: string) => void }) {
  const [board, setBoard] = useState<ScBoard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const nowMs = useLiveNow(board?.nowMs);

  const load = useCallback(async () => {
    setLoading(true);
    try { setBoard(await stockCheckApi.board()); setError(""); }
    catch (loadError: any) { setError(String(loadError?.message ?? "Could not load today's stock check. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = window.setInterval(() => { void load(); }, 60_000); return () => window.clearInterval(t); }, [load]);

  const hubs = board?.hubs ?? [];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hubs.filter((row) => inFilter(row, filter) && (!q || `${row.agentName} ${row.state} ${row.place}`.toLowerCase().includes(q)));
  }, [hubs, filter, search]);
  const byState = useMemo(() => {
    const map = new Map<string, ScHubRow[]>();
    for (const row of shown) { const list = map.get(row.state || "No state") ?? []; list.push(row); map.set(row.state || "No state", list); }
    return [...map.entries()];
  }, [shown]);

  const pick = (hubId: string) => {
    setSelected(hubId);
    window.setTimeout(() => { if (window.innerWidth < 1024) panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, 50);
  };

  if (!board) {
    return <div className="mx-auto max-w-7xl p-4 sm:p-6">{error ? <ErrorCard message={error} onRetry={load} /> : <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading today's agents…</div>}</div>;
  }
  const s = board.summary;
  const deadlineMs = Date.parse(`${board.date}T${String(board.settings.hour).padStart(2, "0")}:00:00+01:00`);
  const beforeDeadline = nowMs < deadlineMs;
  const done = s.matched;
  const due = Math.max(1, s.total);
  const selectedRow = hubs.find((row) => row.hubId === selected) ?? null;

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold tracking-tight text-gray-900 dark:text-white">Daily Stock Check</h1>
          <p className="mt-1 text-[14px] text-gray-500 dark:text-slate-400">{dayLabel(board.date)} · Paste every agent's count by {timeAt(deadlineMs)}.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-[13.5px] font-semibold ${beforeDeadline ? (deadlineMs - nowMs < 3600_000 ? "bg-amber-50 text-amber-700" : "bg-[#EEEBFC] text-[#5B3FD9]") : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>
            <Clock className="h-4 w-4" /> {beforeDeadline ? `${left(deadlineMs - nowMs)} to ${timeAt(deadlineMs)}` : `${timeAt(deadlineMs)} has passed`}
          </span>
          <button type="button" onClick={load} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Refresh">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>
        </div>
      </div>
      {error && <ErrorCard message={error} onRetry={load} />}

      {/* Progress + the day */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[15px] font-semibold text-gray-900 dark:text-white">{done} of {s.total} agents done and matching</div>
          {s.chargedToday > 0 && <span className="text-[13.5px] font-semibold text-rose-600">Charged today: {naira(s.chargedToday)}</span>}
        </div>
        <div className="mt-3 h-3 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(done / due) * 100}%` }} /></div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat tone="slate" label="To do" value={s.todo} active={filter === "todo"} onClick={() => setFilter(filter === "todo" ? "all" : "todo")} />
          <Stat tone="amber" label="Fix now" value={s.fixing + s.notFixed} active={filter === "fix"} onClick={() => setFilter(filter === "fix" ? "all" : "fix")} />
          <Stat tone="rose" label="Missed" value={s.missed} active={filter === "missed"} onClick={() => setFilter(filter === "missed" ? "all" : "missed")} />
          <Stat tone="green" label="Matches" value={s.matched} active={filter === "done"} onClick={() => setFilter(filter === "done" ? "all" : "done")} />
        </div>
      </Card>

      {/* A B C */}
      <div className="grid gap-2 text-[13px] sm:grid-cols-3">
        <Step letter="A" text="Pick an agent from the list" />
        <Step letter="B" text="Paste what they sent you, exactly as it is" />
        <Step letter="C" text={`Doesn't match? Fix it within ${board.settings.fixMinutes} minutes`} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        {/* A — the list */}
        <Card className="overflow-hidden">
          <div className="border-b border-gray-100 p-3 dark:border-slate-800">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find an agent or state" className="h-10 w-full rounded-xl border border-gray-200 bg-white pl-9 pr-3 text-[14px] dark:border-slate-700 dark:bg-slate-800" />
            </div>
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {byState.length === 0 && <p className="p-6 text-center text-[14px] text-gray-500">{hubs.length ? "Nothing here." : "No agent is holding stock."}</p>}
            {byState.map(([state, rows]) => (
              <div key={state}>
                <div className="sticky top-0 z-[1] bg-gray-50/95 px-4 py-1.5 text-[11.5px] font-bold uppercase tracking-wide text-gray-500 backdrop-blur dark:bg-slate-800/95 dark:text-slate-400">{state}</div>
                {rows.map((row) => <HubItem key={row.hubId} row={row} nowMs={nowMs} active={row.hubId === selected} onClick={() => pick(row.hubId)} />)}
              </div>
            ))}
          </div>
        </Card>

        {/* B + C — the agent */}
        <div ref={panelRef} className="scroll-mt-24">
          {selectedRow
            ? <HubPanel key={selectedRow.hubId} row={selectedRow} amount={board.settings.amount} fixMinutes={board.settings.fixMinutes} nowMs={nowMs} onToast={onToast} onSaved={load} onClose={() => setSelected(null)} />
            : (
              <Card className="flex min-h-[320px] flex-col items-center justify-center gap-3 p-8 text-center">
                <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EEEBFC] text-[#5B3FD9]"><ClipboardPaste className="h-7 w-7" /></span>
                <h2 className="text-[18px] font-semibold text-gray-900 dark:text-white">Pick an agent to start</h2>
                <p className="max-w-sm text-[14px] text-gray-500 dark:text-slate-400">Paste their count in any format. We'll match each line to the right product and tell you at once if anything is off.</p>
                <p className="text-[13px] font-semibold text-rose-600">{naira(board.settings.amount)} for each agent not pasted by {timeAt(deadlineMs)}.</p>
              </Card>
            )}
        </div>
      </div>
    </div>
  );
}

function Stat({ tone, label, value, active, onClick }: { tone: "slate" | "amber" | "rose" | "green"; label: string; value: number; active: boolean; onClick: () => void }) {
  const color = { slate: "text-slate-700 dark:text-slate-200", amber: "text-amber-600", rose: "text-rose-600", green: "text-emerald-600" }[tone];
  return (
    <button type="button" onClick={onClick} className={`rounded-xl border px-3 py-2.5 text-left transition ${active ? "border-[#5B3FD9] bg-[#F6F4FE] dark:bg-violet-500/10" : "border-gray-200 bg-white hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"}`}>
      <div className={`text-[22px] font-bold ${color}`}>{value}</div>
      <div className="text-[12.5px] font-semibold text-gray-500 dark:text-slate-400">{label}</div>
    </button>
  );
}

function Step({ letter, text }: { letter: string; text: string }) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-gray-200/80 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#EEEBFC] text-[13px] font-bold text-[#5B3FD9] dark:bg-violet-500/15 dark:text-violet-300">{letter}</span>
      <span className="font-medium text-gray-700 dark:text-slate-200">{text}</span>
    </div>
  );
}

function HubItem({ row, nowMs, active, onClick }: { row: ScHubRow; nowMs: number; active: boolean; onClick: () => void }) {
  const look = LOOK[row.status];
  const timer = row.status === "fixing" && row.fixByMs ? ` · ${left(row.fixByMs - nowMs)}` : "";
  return (
    <button type="button" onClick={onClick} className={`flex w-full items-center gap-3 border-b border-gray-100 px-4 py-3 text-left transition dark:border-slate-800 ${active ? "bg-[#F6F4FE] dark:bg-violet-500/10" : "hover:bg-gray-50 dark:hover:bg-slate-800/40"}`}>
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${look.dot} ${row.status === "fixing" ? "animate-pulse" : ""}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold text-gray-900 dark:text-white">{row.agentName}</span>
        <span className="block truncate text-[12.5px] text-gray-500 dark:text-slate-400">{row.productCount} product{row.productCount === 1 ? "" : "s"}{row.place && row.place !== row.state ? ` · ${row.place}` : ""}</span>
      </span>
      <span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-semibold ${look.cls}`}>{look.label}{timer}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
    </button>
  );
}

// ── B + C for one agent ──────────────────────────────────────────────────────

type Draft = { key: string; raw: string; phrase: string; status: ScReadLine["status"]; productId: string; quantity: string; picked: boolean; options: ScReadLine["options"]; via: ScReadLine["via"] };

function HubPanel({ row, amount, fixMinutes, nowMs, onToast, onSaved, onClose }: { row: ScHubRow; amount: number; fixMinutes: number; nowMs: number; onToast: (m: string) => void; onSaved: () => void; onClose: () => void }) {
  const [history, setHistory] = useState<ScHistory | null>(null);
  const [text, setText] = useState("");
  const [read, setRead] = useState<ScRead | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"" | "read" | "save">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<ScSubmitResult | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const loadHistory = useCallback(async () => {
    try { setHistory(await stockCheckApi.hub(row.hubId)); } catch (e: any) { setError(String(e?.message ?? "Could not load this agent.")); }
  }, [row.hubId]);
  useEffect(() => { void loadHistory(); }, [loadHistory]);

  const last = history?.pastes[history.pastes.length - 1] ?? null;
  const sawMismatch = !!history?.pastes.some((p) => !p.matched);

  const doRead = async () => {
    if (!text.trim()) { setError("Paste the agent's count in the box first."); return; }
    setBusy("read"); setError(""); setResult(null);
    try {
      const r = await stockCheckApi.read(row.hubId, text);
      setRead(r);
      setDrafts(r.lines.map((line, i) => ({
        key: `${i}`, raw: line.raw, phrase: line.phrase, status: line.status, productId: line.productId ?? "", quantity: line.quantity === null ? "" : String(line.quantity),
        picked: false, options: line.options, via: line.via
      })));
      setExtra({});
    } catch (e: any) { setError(String(e?.message ?? "Could not read the paste. Try again.")); }
    finally { setBusy(""); }
  };

  const used = drafts.filter((d) => d.status !== "skipped" || d.productId);
  const skipped = drafts.filter((d) => d.status === "skipped" && !d.productId);
  const unsure = used.filter((d) => !d.productId);
  const noNumber = used.filter((d) => d.productId && !/^\d+$/.test(d.quantity));
  const named = new Set(used.map((d) => d.productId).filter(Boolean));
  const notMentioned = (read?.notMentioned ?? []).filter((p) => !named.has(p.productId));
  const extraMissing = notMentioned.filter((p) => !/^\d+$/.test(extra[p.productId] ?? ""));
  const blockers = unsure.length + noNumber.length + extraMissing.length + (sawMismatch && note.trim().length < 5 ? 1 : 0);

  const update = (key: string, patch: Partial<Draft>) => setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const save = async () => {
    if (blockers) { setError("Fix the red lines first."); return; }
    setBusy("save"); setError("");
    try {
      const lines = [
        ...used.map((d) => ({ productId: d.productId, quantity: Number(d.quantity), raw: d.raw, phrase: d.phrase, picked: d.picked })),
        ...notMentioned.map((p) => ({ productId: p.productId, quantity: Number(extra[p.productId]) }))
      ];
      const r = await stockCheckApi.submit({ hubId: row.hubId, text, note: note.trim() || undefined, lines });
      setResult(r); setRead(null); setDrafts([]); setText(""); setNote("");
      onToast(r.matched ? `${row.agentName}: matches the system.` : `${row.agentName}: doesn't match. Fix it within ${fixMinutes} minutes.`);
      void loadHistory(); onSaved();
    } catch (e: any) { setError(String(e?.message ?? "Could not save. Try again.")); }
    finally { setBusy(""); }
  };

  const status = result?.status ?? history?.status ?? row.status;
  const fixByMs = result?.fixByMs ?? history?.fixByMs ?? row.fixByMs;
  const diffs = result ? result.differences : (last && !last.matched ? last.differences : []);
  const waText = encodeURIComponent("Good morning. Please send me your stock count for today: each product and how many you have. Thank you.");
  const waPhone = (row.phone ?? "").replace(/\D/g, "").replace(/^0/, "234");

  return (
    <Card>
      {/* Agent */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 p-4 dark:border-slate-800">
        <div className="min-w-0">
          <div className="text-[12px] font-bold uppercase tracking-wide text-[#5B3FD9]">A · Agent</div>
          <h2 className="truncate text-[19px] font-bold text-gray-900 dark:text-white">{row.agentName}</h2>
          <p className="text-[13px] text-gray-500 dark:text-slate-400">{row.state}{row.place && row.place !== row.state ? ` · ${row.place}` : ""} · {row.productCount} product{row.productCount === 1 ? "" : "s"} to count</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`whitespace-nowrap rounded-md px-2 py-1 text-[12.5px] font-semibold ${LOOK[status].cls}`}>{LOOK[status].label}</span>
          {waPhone && <a href={`https://wa.me/${waPhone}?text=${waText}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#1FAF52] px-3 text-[13px] font-semibold text-white hover:bg-[#18964a]"><MessageCircle className="h-4 w-4" /> Ask for count</a>}
          <button type="button" onClick={onClose} className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {error && <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13.5px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}</div>}

        {/* C — result */}
        {(status === "matched" && !read) && (
          <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
            <CheckCircle2 className="h-7 w-7 shrink-0" />
            <div><div className="text-[16px] font-bold">Matches the system</div><div className="text-[13px]">Nothing more to do for {row.agentName} today.{history?.late ? " (Pasted after the deadline.)" : ""}</div></div>
          </div>
        )}
        {(status === "fixing" || status === "not_fixed") && !read && diffs.length > 0 && (
          <div className={`rounded-2xl border p-4 ${status === "fixing" ? "border-amber-300 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10" : "border-rose-200 bg-rose-50 dark:border-rose-500/30 dark:bg-rose-500/10"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[16px] font-bold text-gray-900 dark:text-white"><XCircle className={`h-6 w-6 ${status === "fixing" ? "text-amber-600" : "text-rose-600"}`} /> Doesn't match the system</div>
              {status === "fixing" && fixByMs
                ? <span className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-[14px] font-bold text-amber-700 shadow-sm dark:bg-slate-900"><Clock className="h-4 w-4" /> {left(fixByMs - nowMs)} left</span>
                : <span className="rounded-lg bg-white px-2.5 py-1 text-[13px] font-bold text-rose-600 shadow-sm dark:bg-slate-900">{naira(amount)} charged</span>}
            </div>
            <div className="mt-3 overflow-hidden rounded-xl bg-white/70 text-[13.5px] dark:bg-slate-900/40">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 border-b border-black/5 px-3 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-gray-500">
                <span>Product</span><span className="text-right">You counted</span><span className="text-right">System says</span>
              </div>
              {diffs.map((d) => (
                <div key={d.productId} className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 border-b border-black/5 px-3 py-2 last:border-0">
                  <span className="truncate font-medium">{d.productName}</span>
                  <span className="w-[88px] text-right font-semibold">{d.counted}</span>
                  <span className="w-[88px] text-right font-semibold">{d.system}</span>
                </div>
              ))}
            </div>
            {status === "fixing" && (
              <ul className="mt-3 space-y-1 text-[13px] text-gray-700 dark:text-slate-200">
                <li>• Call {row.agentName}, ask them to count again, then paste the new count below.</li>
                <li>• If the system is wrong, ask the Owner or Admin to correct it in Stock by Agent. It re-checks by itself.</li>
                <li className="font-semibold text-rose-700 dark:text-rose-300">• Still not matching at {fixByMs ? timeAt(fixByMs) : ""}: {naira(amount)} is charged.</li>
              </ul>
            )}
          </div>
        )}
        {status === "missed" && !read && (
          <div className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <XCircle className="h-6 w-6 shrink-0" /><div><div className="text-[15px] font-bold">Missed: {naira(amount)} charged</div><div className="text-[13px]">Paste it anyway, so the stock is checked today.</div></div>
          </div>
        )}

        {/* B — paste */}
        {!read && (
          <div>
            <div className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-[#5B3FD9]">B · Paste the count</div>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} placeholder={"Paste here, any way it came. For example:\nMulti corner shelf 12\nRacks - 4\nEdge brusher: 7"} className="w-full rounded-xl border border-gray-200 bg-white p-3 font-mono text-[13.5px] leading-6 dark:border-slate-700 dark:bg-slate-800" />
            <div className="mt-2 flex justify-end">
              <button type="button" disabled={busy === "read" || !text.trim()} onClick={doRead} className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#5B3FD9] px-5 text-[14.5px] font-semibold text-white hover:bg-[#4a31c4] disabled:opacity-50">
                {busy === "read" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Read my paste
              </button>
            </div>
          </div>
        )}

        {/* B — what we read */}
        {read && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-[12px] font-bold uppercase tracking-wide text-[#5B3FD9]">B · Check what we read</div>
              <button type="button" onClick={() => { setRead(null); setDrafts([]); }} className="text-[13px] font-semibold text-gray-500 hover:text-gray-800">Edit paste</button>
            </div>

            {(unsure.length > 0 || noNumber.length > 0) && (
              <div className="flex items-start gap-2 rounded-xl border-2 border-rose-400 bg-rose-50 p-3 text-[13.5px] font-semibold text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                <span>{unsure.length > 0 && <>We're not sure which product {unsure.length === 1 ? "1 line means" : `${unsure.length} lines mean`}. Pick the right one. A wrong product changes real stock numbers. </>}{noNumber.length > 0 && <>{noNumber.length} line{noNumber.length === 1 ? " has" : "s have"} no number: type it.</>}</span>
              </div>
            )}

            <div className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 dark:divide-slate-800 dark:border-slate-700">
              {used.map((d) => {
                const bad = !d.productId || !/^\d+$/.test(d.quantity);
                return (
                  <div key={d.key} className={`flex flex-wrap items-center gap-2 p-3 ${bad ? "bg-rose-50/70 dark:bg-rose-500/5" : ""}`}>
                    <span className="w-5 shrink-0">{bad ? <AlertTriangle className="h-4 w-4 text-rose-600" /> : <CheckCircle2 className="h-4 w-4 text-emerald-600" />}</span>
                    <div className="min-w-0 flex-1">
                      {d.productId && !d.picked && d.status === "sure"
                        ? <div className="text-[14px] font-semibold text-gray-900 dark:text-white">{read.catalog.find((c) => c.productId === d.productId)?.name}{d.via === "alias" && <span className="ml-1.5 text-[11.5px] font-normal text-gray-400">(remembered)</span>}</div>
                        : (
                          <select value={d.productId} onChange={(e) => update(d.key, { productId: e.target.value, picked: true })} className={`h-9 w-full max-w-sm rounded-lg border px-2 text-[13.5px] ${d.productId ? "border-gray-200" : "border-rose-400 ring-2 ring-rose-200"} bg-white dark:bg-slate-800`}>
                            <option value="">Which product is this?</option>
                            {d.options.length > 0 && <optgroup label="Best guesses">{d.options.map((o) => <option key={o.productId} value={o.productId}>{o.name}</option>)}</optgroup>}
                            <optgroup label="All products">{read.catalog.map((c) => <option key={c.productId} value={c.productId}>{c.name}</option>)}</optgroup>
                          </select>
                        )}
                      <div className="mt-0.5 truncate font-mono text-[12px] text-gray-400">“{d.raw}”</div>
                    </div>
                    <input inputMode="numeric" value={d.quantity} onChange={(e) => update(d.key, { quantity: e.target.value.replace(/\D/g, "") })} placeholder="0" className={`h-9 w-20 rounded-lg border px-2 text-right text-[14px] font-semibold ${/^\d+$/.test(d.quantity) ? "border-gray-200" : "border-rose-400 ring-2 ring-rose-200"} bg-white dark:bg-slate-800`} aria-label="Count" />
                    <button type="button" onClick={() => update(d.key, { status: "skipped", productId: "" })} className="text-gray-300 hover:text-gray-600" aria-label="Remove line"><X className="h-4 w-4" /></button>
                  </div>
                );
              })}
              {used.length === 0 && <div className="p-3 text-[13.5px] text-gray-500">We couldn't find any product in the paste.</div>}
            </div>

            {notMentioned.length > 0 && (
              <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3 dark:border-amber-500/40 dark:bg-amber-500/10">
                <div className="mb-2 text-[13.5px] font-semibold text-amber-900 dark:text-amber-200">{row.agentName} holds {notMentioned.length === 1 ? "this product" : "these products"}, but the paste doesn't mention {notMentioned.length === 1 ? "it" : "them"}. How many? (Type 0 if none.)</div>
                <div className="space-y-2">
                  {notMentioned.map((p) => (
                    <div key={p.productId} className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-medium text-gray-800 dark:text-slate-100">{p.productName}</span>
                      <input inputMode="numeric" value={extra[p.productId] ?? ""} onChange={(e) => setExtra((x) => ({ ...x, [p.productId]: e.target.value.replace(/\D/g, "") }))} placeholder="?" className={`h-9 w-20 rounded-lg border px-2 text-right text-[14px] font-semibold ${/^\d+$/.test(extra[p.productId] ?? "") ? "border-gray-200" : "border-amber-400 ring-2 ring-amber-200"} bg-white dark:bg-slate-800`} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {skipped.length > 0 && (
              <div className="text-[12.5px] text-gray-500">
                <button type="button" onClick={() => setShowSkipped((v) => !v)} className="font-semibold hover:text-gray-800">{skipped.length} line{skipped.length === 1 ? "" : "s"} skipped (greetings, dates, names) {showSkipped ? "▲" : "▼"}</button>
                {showSkipped && <ul className="mt-1 space-y-0.5 font-mono">{skipped.map((d) => <li key={d.key} className="flex items-center gap-2">“{d.raw}” <button type="button" onClick={() => update(d.key, { status: "unsure" })} className="font-sans font-semibold text-[#5B3FD9]">This is a product</button></li>)}</ul>}
              </div>
            )}

            {sawMismatch && (
              <label className="block text-[13px] font-semibold text-gray-700 dark:text-slate-200">What did you check before pasting again?
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called the agent, he recounted the shelves" className={`mt-1 h-10 w-full rounded-xl border px-3 text-[14px] font-normal ${note.trim().length >= 5 ? "border-gray-200" : "border-rose-400 ring-2 ring-rose-200"} bg-white dark:bg-slate-800`} />
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-slate-800">
              <span className={`text-[13px] font-semibold ${blockers ? "text-rose-600" : "text-emerald-600"}`}>{blockers ? `${blockers} thing${blockers === 1 ? "" : "s"} to fix before saving` : "All clear: ready to check"}</span>
              <button type="button" disabled={!!blockers || busy === "save"} onClick={save} className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-5 text-[14.5px] font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-gray-300">
                {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} C · Save and check
              </button>
            </div>
          </div>
        )}

        {/* Today's pastes */}
        {history && history.pastes.length > 0 && (
          <details className="rounded-xl border border-gray-200 p-3 text-[13px] dark:border-slate-700">
            <summary className="cursor-pointer font-semibold text-gray-700 dark:text-slate-200">Today's pastes ({history.pastes.length})</summary>
            <ul className="mt-2 space-y-2">
              {[...history.pastes].reverse().map((p) => (
                <li key={p.id} className="rounded-lg bg-gray-50 p-2 dark:bg-slate-800/60">
                  <div className="flex items-center justify-between"><span className="font-semibold">{timeAt(Date.parse(p.pastedAt))} · {p.byName}</span><span className={p.matched ? "font-semibold text-emerald-600" : "font-semibold text-rose-600"}>{p.matched ? "Matched" : `${p.differences.length} off`}</span></div>
                  <div className="text-gray-500">{p.counted.map((c) => `${c.productName} ${c.quantity}`).join(" · ")}</div>
                  {p.note && <div className="text-gray-600 dark:text-slate-300">Checked: {p.note}</div>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-[14px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
      <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" /> {message}</span>
      <button type="button" onClick={onRetry} className="rounded-lg bg-white px-3 py-1.5 text-[13px] font-semibold text-rose-700 shadow-sm hover:bg-rose-100 dark:bg-slate-900">Try again</button>
    </div>
  );
}
