import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bookmark, Check, ChevronDown, RotateCcw, RotateCw, UserPlus, Clock, Ear, EarOff, Headphones, MessageCircle, Pause, PhoneCall, Play, Search, Smartphone, Star, Trash2, Users, X } from "lucide-react";
import { callRecordingsApi, type CallCoverageRep, type CallMark, type ListeningCall, type RecorderPhone } from "../../lib/api";
import { popProblem, useProblemPopup } from "../../lib/problem-popup";

// Call Listening (Bright, 7 Dec 2026). One page where the Owner and leaders
// play the recorded customer calls, see who has heard each one, and score it.
// A score is saved as a Rep Coaching call review, so it shows there too.

const BRAND = "#1F8FE0";
const OUTCOMES = ["Order confirmed", "Upsold", "Follow-up needed", "Not interested", "No answer", "Other"];
const RANGES = [
  { key: "today", label: "Today", days: 1 },
  { key: "7", label: "7 days", days: 7 },
  { key: "30", label: "30 days", days: 30 },
  { key: "60", label: "60 days", days: 60 }
] as const;
type RangeKey = (typeof RANGES)[number]["key"];
type Kind = "all" | ListeningCall["kind"];
type Heard = "all" | "not_heard" | "heard" | "scored" | "not_scored";

export type CallListeningApi = Pick<typeof callRecordingsApi, "hub" | "play" | "listened" | "review" | "phones" | "marks" | "addMark" | "removeMark" | "enableReps" | "coverage" | "setPaused">;

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, Math.floor(secs % 60))).padStart(2, "0")}`;
const talkTime = (secs: number) => {
  const h = Math.floor(secs / 3600);
  const m = Math.round((secs % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};
/** YYYY-MM-DD in Lagos time, `back` days before today. */
function lagosDay(back = 0) {
  const d = new Date(Date.now() - back * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
const whenText = (iso: string) => {
  const d = new Date(iso);
  return {
    day: d.toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short" }),
    time: d.toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true })
  };
};
const KIND_LABEL: Record<ListeningCall["kind"], string> = { phone: "Phone call", whatsapp: "WhatsApp", iphone: "iPhone" };
const KIND_ICON = { phone: PhoneCall, whatsapp: MessageCircle, iphone: Smartphone };

function Stars({ value, size = 14 }: { value: number | null; size?: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={value ? `${value} out of 5` : "No score"}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} size={size} className={value && n <= value ? "fill-amber-400 text-amber-400" : "text-slate-300"} />
      ))}
    </span>
  );
}

function StatCard({ label, value, hint, icon: Icon, tone }: { label: string; value: string; hint: string; icon: typeof Ear; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${tone}`}><Icon size={16} /></span>
      </div>
      <div className="mt-2 text-2xl font-bold text-slate-900">{value}</div>
      <div className="mt-0.5 text-xs text-slate-500">{hint}</div>
    </div>
  );
}

export default function CallListeningPage({
  api = callRecordingsApi, me, onOpenOrder, onOpenCart
}: {
  api?: CallListeningApi;
  me: { id: string; name: string };
  onOpenOrder?: (orderId: string) => void;
  onOpenCart?: (cartId: string) => void;
}) {
  const [range, setRange] = useState<RangeKey>("7");
  const [calls, setCalls] = useState<ListeningCall[]>([]);
  const [capped, setCapped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [rep, setRep] = useState("all");
  const [kind, setKind] = useState<Kind>("all");
  const [heard, setHeard] = useState<Heard>("all");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    const days = RANGES.find((r) => r.key === range)!.days;
    setLoading(true);
    setLoadError("");
    try {
      const answer = await api.hub(lagosDay(days - 1), lagosDay(0));
      setCalls(answer.calls);
      setCapped(answer.capped);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the calls.");
    } finally {
      setLoading(false);
    }
  }, [api, range]);
  useEffect(() => { void load(); }, [load]);

  const reps = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of calls) if (c.repId) map.set(c.repId, c.repName || "Rep");
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [calls]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return calls.filter((c) => {
      if (rep !== "all" && c.repId !== rep) return false;
      if (kind !== "all" && c.kind !== kind) return false;
      if (heard === "not_heard" && c.heardByMe) return false;
      if (heard === "heard" && !c.heardByMe) return false;
      if (heard === "scored" && !c.review) return false;
      if (heard === "not_scored" && c.review) return false;
      if (q) {
        const text = `${c.customer} ${c.product} ${c.repName} ${c.recordStatus}`.toLowerCase();
        const phoneHit = digits.length >= 4 && c.phone.replace(/\D/g, "").includes(digits.replace(/^0/, ""));
        if (!text.includes(q) && !phoneHit) return false;
      }
      return true;
    });
  }, [calls, rep, kind, heard, search]);

  const stats = useMemo(() => {
    const scored = shown.filter((c) => c.review?.stars);
    const avg = scored.length ? scored.reduce((s, c) => s + (c.review!.stars ?? 0), 0) / scored.length : null;
    return {
      count: shown.length,
      seconds: shown.reduce((s, c) => s + c.seconds, 0),
      notHeard: shown.filter((c) => !c.heardByMe).length,
      scored: shown.filter((c) => c.review).length,
      avg
    };
  }, [shown]);

  const perRep = useMemo(() => {
    const map = new Map<string, { name: string; calls: number; seconds: number; heard: number; scored: number; starSum: number; starCount: number }>();
    for (const c of calls) {
      const key = c.repId ?? "none";
      const row = map.get(key) ?? { name: c.repName || "Unknown rep", calls: 0, seconds: 0, heard: 0, scored: 0, starSum: 0, starCount: 0 };
      row.calls += 1;
      row.seconds += c.seconds;
      if (c.heardBy.length) row.heard += 1;
      if (c.review) row.scored += 1;
      if (c.review?.stars) { row.starSum += c.review.stars; row.starCount += 1; }
      map.set(key, row);
    }
    return [...map.entries()].sort((a, b) => b[1].calls - a[1].calls);
  }, [calls]);

  // ── Player ──
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<ListeningCall | null>(null);
  const [isPaused, setIsPaused] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [playError, setPlayError] = useState("");
  useProblemPopup(playError);
  const [playMarks, setPlayMarks] = useState<CallMark[]>([]);
  const [markAt, setMarkAt] = useState<number | null>(null);
  const [markText, setMarkText] = useState("");
  const [markBusy, setMarkBusy] = useState(false);
  const [markError, setMarkError] = useState("");
  useProblemPopup(markError);

  const markHeard = (id: string) => {
    setCalls((list) => list.map((c) => c.id !== id || c.heardByMe ? c : {
      ...c, heardByMe: true, heardBy: [...c.heardBy, { userId: me.id, name: me.name, at: new Date().toISOString() }]
    }));
    api.listened(id).catch(() => { /* the tick is already shown; it is saved again next time it is played */ });
  };

  const playCall = async (call: ListeningCall) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing?.id === call.id) {
      if (audio.paused) void audio.play(); else audio.pause();
      return;
    }
    setPlayError("");
    setLoadingId(call.id);
    try {
      const { url } = await api.play(call.id);
      audio.src = url;
      audio.playbackRate = speed;
      setPlaying(call);
      setPosition(0);
      setLength(call.seconds);
      setPlayMarks([]);
      setMarkAt(null);
      setMarkError("");
      await audio.play();
      markHeard(call.id);
      api.marks(call.id).then((r) => setPlayMarks(r.marks)).catch(() => setMarkError("The marked moments for this call did not load."));
    } catch (err) {
      setPlayError(`Could not play this call: ${err instanceof Error ? err.message : "try again"}. If it keeps failing, the file may have been removed after 60 days.`);
    } finally {
      setLoadingId(null);
    }
  };

  const skip = (secs: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, Math.min((Number.isFinite(audio.duration) ? audio.duration : length) || 0, audio.currentTime + secs));
  };
  const [autoNext, setAutoNext] = useState(true);
  const nextUnheard = (afterId: string) => {
    const i = shown.findIndex((c) => c.id === afterId);
    return [...shown.slice(i + 1), ...shown.slice(0, Math.max(0, i))].find((c) => !c.heardByMe) ?? null;
  };
  const onEnded = () => {
    setIsPaused(true);
    if (!autoNext || !playing || markAt !== null || scoring) return;
    const next = nextUnheard(playing.id);
    if (next) void playCall(next);
  };
  // Keyboard: space plays/pauses, arrows skip 10 seconds (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!playing || scoring || markAt !== null || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable))) return;
      if (e.key === " ") { e.preventDefault(); void playCall(playing); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); skip(-10); }
      else if (e.key === "ArrowRight") { e.preventDefault(); skip(10); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const setRate = (rate: number) => {
    setSpeed(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  };

  const startMark = () => {
    const audio = audioRef.current;
    setMarkAt(Math.round((audio?.currentTime ?? position) * 10) / 10);
    setMarkText("");
    setMarkError("");
    audio?.pause();
  };
  const saveMark = async () => {
    if (!playing || markAt === null) { setMarkError("Play the call first, then mark the moment."); return; }
    if (!markText.trim()) { setMarkError("Write what happened at this moment."); return; }
    setMarkBusy(true);
    setMarkError("");
    try {
      const { mark } = await api.addMark(playing.id, { atSeconds: markAt, note: markText.trim() });
      setPlayMarks((list) => [...list, mark].sort((a, b) => a.atSeconds - b.atSeconds));
      setCalls((list) => list.map((c) => c.id === playing.id ? { ...c, marks: (c.marks ?? 0) + 1 } : c));
      setMarkAt(null);
      void audioRef.current?.play();
    } catch (err) {
      setMarkError(`The moment was not saved: ${err instanceof Error ? err.message : "try again"}.`);
    } finally {
      setMarkBusy(false);
    }
  };
  const removeMark = async (mark: CallMark) => {
    setMarkError("");
    try {
      await api.removeMark(mark.id);
      setPlayMarks((list) => list.filter((m) => m.id !== mark.id));
      if (playing) setCalls((list) => list.map((c) => c.id === playing.id ? { ...c, marks: Math.max(0, (c.marks ?? 1) - 1) } : c));
    } catch (err) {
      setMarkError(`Could not remove it: ${err instanceof Error ? err.message : "try again"}.`);
    }
  };
  const jumpTo = (secs: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = secs;
    void audio.play();
  };

  // ── Score window ──
  const [scoring, setScoring] = useState<ListeningCall | null>(null);
  const [stars, setStars] = useState(0);
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  useProblemPopup(saveError);
  const openScore = (call: ListeningCall) => {
    setScoring(call);
    setStars(call.review?.stars ?? 0);
    setOutcome(call.review?.outcome ?? "");
    setNotes(call.review?.notes ?? "");
    setSaveError("");
  };
  const saveScore = async () => {
    if (!scoring) return;
    if (!stars) { setSaveError("Pick a score from 1 to 5 stars."); return; }
    if (!outcome) { setSaveError("Pick how the call ended."); return; }
    setSaving(true);
    setSaveError("");
    try {
      await api.review(scoring.id, { stars, outcome, notes: notes.trim() || undefined });
      const at = new Date().toISOString();
      setCalls((list) => list.map((c) => c.id !== scoring.id ? c : {
        ...c,
        review: { id: c.review?.id ?? "new", stars, outcome, notes: notes.trim() || null, reviewer: me.name, at },
        heardByMe: true,
        heardBy: c.heardByMe ? c.heardBy : [...c.heardBy, { userId: me.id, name: me.name, at }]
      }));
      setScoring(null);
    } catch (err) {
      setSaveError(`The score was not saved: ${err instanceof Error ? err.message : "try again"}. Check your internet and press Save again.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full space-y-5 pb-28">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900"><Headphones size={24} style={{ color: BRAND }} /> Call Listening</h1>
          <p className="mt-1 text-sm text-slate-500">Play your team's recorded customer calls, see who has heard them, and give each call a score. Scores also show in Rep Coaching.</p>
        </div>
        <div className="flex rounded-lg border border-slate-200 bg-white p-1">
          {RANGES.map((r) => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)}
              className={`rounded-md px-3 py-1.5 text-sm font-semibold ${range === r.key ? "text-white" : "text-slate-600 hover:bg-slate-50"}`}
              style={range === r.key ? { background: BRAND } : undefined}>{r.label}</button>
          ))}
        </div>
      </div>

      {loadError ? (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div className="flex-1"><b>The calls did not load.</b> {loadError}</div>
          <button type="button" onClick={() => void load()} className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white">Try again</button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Calls" value={String(stats.count)} hint="Recorded customer calls" icon={PhoneCall} tone="bg-blue-50 text-blue-600" />
        <StatCard label="Talk time" value={talkTime(stats.seconds)} hint="All calls added together" icon={Clock} tone="bg-violet-50 text-violet-600" />
        <StatCard label="Not heard by you" value={String(stats.notHeard)} hint="Calls you have not played" icon={EarOff} tone="bg-amber-50 text-amber-600" />
        <StatCard label="Scored" value={String(stats.scored)} hint={stats.count ? `${Math.round((stats.scored / stats.count) * 100)}% of calls` : "No calls yet"} icon={Check} tone="bg-emerald-50 text-emerald-600" />
        <StatCard label="Average score" value={stats.avg ? `${stats.avg.toFixed(1)} / 5` : "—"} hint="From the scored calls" icon={Star} tone="bg-yellow-50 text-yellow-600" />
      </div>

      <RecordingSwitchPanel api={api} />
      <PhonesPanel api={api} />
      <CoveragePanel api={api} onOpenOrder={onOpenOrder} onOpenCart={onOpenCart} />

      {perRep.length ? (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-800"><Users size={16} /> By rep</div>
          <div className="grid gap-px bg-slate-100 sm:grid-cols-2 xl:grid-cols-4">
            {perRep.map(([id, r]) => (
              <button key={id} type="button" onClick={() => setRep(rep === id ? "all" : id)}
                className={`bg-white px-4 py-3 text-left hover:bg-slate-50 ${rep === id ? "ring-2 ring-inset ring-blue-400" : ""}`}>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">{r.name}</span>
                  <Stars value={r.starCount ? Math.round(r.starSum / r.starCount) : null} size={12} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {r.calls} call{r.calls === 1 ? "" : "s"} · {talkTime(r.seconds)} · {r.heard} heard · {r.scored} scored
                  {r.starCount ? ` · ${(r.starSum / r.starCount).toFixed(1)} avg` : ""}
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <div className="relative min-w-[220px] flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer, phone number or product"
              className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-blue-400" />
          </div>
          <select value={rep} onChange={(e) => setRep(e.target.value)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <option value="all">All reps</option>
            {reps.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <option value="all">All call types</option>
            <option value="phone">Phone calls</option>
            <option value="whatsapp">WhatsApp calls</option>
            <option value="iphone">Added from an iPhone</option>
          </select>
          <select value={heard} onChange={(e) => setHeard(e.target.value as Heard)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <option value="all">Heard or not</option>
            <option value="not_heard">Not heard by me</option>
            <option value="heard">Heard by me</option>
            <option value="not_scored">Not scored yet</option>
            <option value="scored">Scored</option>
          </select>
        </div>

        {playError ? (
          <div className="m-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertTriangle size={16} className="mt-0.5 shrink-0" /> {playError}</div>
        ) : null}
        {capped ? (
          <div className="m-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Showing the newest 1,000 calls. Pick a shorter time to see the rest.</div>
        ) : null}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-14 px-3 py-2.5"></th>
                <th className="px-3 py-2.5">When</th>
                <th className="px-3 py-2.5">Rep</th>
                <th className="px-3 py-2.5">Customer</th>
                <th className="px-3 py-2.5">Type</th>
                <th className="px-3 py-2.5">Length</th>
                <th className="px-3 py-2.5">Heard by</th>
                <th className="px-3 py-2.5">Score</th>
                <th className="px-3 py-2.5"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={9} className="px-3 py-10 text-center text-slate-500">Loading calls…</td></tr>
              ) : !shown.length ? (
                <tr><td colSpan={9} className="px-3 py-10 text-center text-slate-500">
                  {calls.length ? "No calls match these filters." : "No recorded customer calls in this time. Calls show here once reps' phones send them."}
                </td></tr>
              ) : shown.map((c) => {
                const w = whenText(c.startedAt);
                const KindIcon = KIND_ICON[c.kind];
                const isCurrent = playing?.id === c.id;
                return (
                  <tr key={c.id} className={isCurrent ? "bg-blue-50/60" : c.heardByMe ? "" : "bg-amber-50/30"}>
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => void playCall(c)} disabled={loadingId === c.id}
                        aria-label={isCurrent && !isPaused ? "Pause" : "Play"}
                        className="flex h-9 w-9 items-center justify-center rounded-full text-white disabled:opacity-60" style={{ background: BRAND }}>
                        {loadingId === c.id ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                          : isCurrent && !isPaused ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5"><div className="font-medium text-slate-800">{w.day}</div><div className="text-xs text-slate-500">{w.time}</div></td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-slate-800">{c.repName || "—"}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">{c.customer || c.phone}</div>
                      <div className="text-xs text-slate-500">
                        {c.orderId ? (
                          onOpenOrder ? <button type="button" className="font-semibold text-blue-600 hover:underline" onClick={() => onOpenOrder(c.orderId!)}>Order</button> : "Order"
                        ) : c.cartId ? (
                          onOpenCart ? <button type="button" className="font-semibold text-blue-600 hover:underline" onClick={() => onOpenCart(c.cartId!)}>Cart</button> : "Cart"
                        ) : null}
                        {c.recordStatus ? ` · ${c.recordStatus}` : ""}{c.product ? ` · ${c.product}` : ""}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${c.kind === "whatsapp" ? "bg-emerald-50 text-emerald-700" : c.kind === "iphone" ? "bg-slate-100 text-slate-700" : "bg-blue-50 text-blue-700"}`}>
                        <KindIcon size={12} /> {KIND_LABEL[c.kind]}{c.direction ? (c.direction === "in" ? " · in" : " · out") : ""}{c.method?.endsWith("_HEADSET") ? " · headset" : ""}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-slate-700">{clock(c.seconds)}</td>
                    <td className="px-3 py-2.5">
                      {c.heardBy.length ? (
                        <span className="text-xs text-slate-700" title={c.heardBy.map((h) => h.name).join(", ")}>
                          <Ear size={12} className="mr-1 inline text-emerald-600" />
                          {c.heardBy.slice(0, 2).map((h) => (h.userId === me.id ? "You" : h.name.split(" ")[0])).join(", ")}
                          {c.heardBy.length > 2 ? ` +${c.heardBy.length - 2}` : ""}
                        </span>
                      ) : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Not heard</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      {c.review ? (
                        <div title={c.review.notes ?? ""}>
                          <Stars value={c.review.stars} size={12} />
                          <div className="text-xs text-slate-500">{c.review.outcome} · {c.review.reviewer.split(" ")[0]}</div>
                        </div>
                      ) : <span className="text-xs text-slate-400">Not scored</span>}
                      {c.marks ? <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-700"><Bookmark size={11} /> {c.marks} marked</div> : null}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button type="button" onClick={() => openScore(c)}
                        className="whitespace-nowrap rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        {c.review ? "Change score" : "Score call"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <audio ref={audioRef} preload="none"
        onPlay={() => setIsPaused(false)} onPause={() => setIsPaused(true)} onEnded={onEnded}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration); }} />

      {playing ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void playCall(playing)} aria-label={isPaused ? "Play" : "Pause"}
              className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: BRAND }}>
              {isPaused ? <Play size={17} className="ml-0.5" /> : <Pause size={17} />}
            </button>
            <button type="button" onClick={() => skip(-10)} aria-label="Back 10 seconds" title="Back 10 seconds (←)" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"><RotateCcw size={18} /></button>
            <button type="button" onClick={() => skip(10)} aria-label="Forward 10 seconds" title="Forward 10 seconds (→)" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"><RotateCw size={18} /></button>
            <div className="min-w-[160px]">
              <div className="text-sm font-semibold text-slate-900">{playing.customer || playing.phone}</div>
              <div className="text-xs text-slate-500">{playing.repName} · {whenText(playing.startedAt).day} {whenText(playing.startedAt).time}</div>
            </div>
            <span className="text-xs tabular-nums text-slate-500">{clock(position)}</span>
            <div className="relative min-w-[140px] flex-1">
              <input type="range" min={0} max={Math.max(1, length)} step={0.5} value={Math.min(position, length)}
                onChange={(e) => { if (audioRef.current) audioRef.current.currentTime = Number(e.target.value); }}
                className="w-full accent-blue-500" aria-label="Where in the call" />
              {length > 0 && playMarks.map((m) => (
                <button key={m.id} type="button" title={`${clock(m.atSeconds)} · ${m.note}`} onClick={() => jumpTo(m.atSeconds)}
                  className="absolute -top-2.5 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-white bg-amber-500 shadow"
                  style={{ left: `${Math.min(100, (m.atSeconds / length) * 100)}%` }} aria-label={`Go to ${clock(m.atSeconds)}`} />
              ))}
            </div>
            <span className="text-xs tabular-nums text-slate-500">{clock(length)}</span>
            <div className="flex rounded-lg border border-slate-200 p-0.5">
              {[1, 1.5, 2].map((r) => (
                <button key={r} type="button" onClick={() => setRate(r)}
                  className={`rounded-md px-2 py-1 text-xs font-semibold ${speed === r ? "bg-slate-900 text-white" : "text-slate-600"}`}>{r}x</button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-600" title="When a call ends, play the next one you have not heard">
              <input type="checkbox" checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)} className="accent-blue-500" /> Play next unheard
            </label>
            <button type="button" onClick={startMark}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800"><Bookmark size={15} /> Mark moment</button>
            <button type="button" onClick={() => openScore(calls.find((c) => c.id === playing.id) ?? playing)}
              className="rounded-lg px-3 py-2 text-sm font-semibold text-white" style={{ background: BRAND }}>Score this call</button>
            <button type="button" aria-label="Close player" onClick={() => { audioRef.current?.pause(); setPlaying(null); }}
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
          </div>
          {markAt !== null ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-bold tabular-nums text-amber-800">At {clock(markAt)}</span>
              <input autoFocus value={markText} maxLength={500} onChange={(e) => setMarkText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void saveMark(); if (e.key === "Escape") setMarkAt(null); }}
                placeholder="What happened here? e.g. gave the wrong price" className="min-w-[220px] flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-amber-400" />
              <button type="button" disabled={markBusy} onClick={() => void saveMark()} className="rounded-lg bg-amber-500 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">{markBusy ? "Saving…" : "Save"}</button>
              <button type="button" onClick={() => setMarkAt(null)} className="rounded-lg px-2 py-1.5 text-sm text-slate-500">Cancel</button>
            </div>
          ) : null}
          {markError ? <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-red-700"><AlertTriangle size={13} /> {markError}</div> : null}
          {playMarks.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {playMarks.map((m) => (
                <span key={m.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-amber-50 py-0.5 pl-2.5 pr-1 text-xs text-amber-900 ring-1 ring-amber-200">
                  <button type="button" onClick={() => jumpTo(m.atSeconds)} className="truncate text-left"><b className="tabular-nums">{clock(m.atSeconds)}</b> {m.note}</button>
                  {m.byId === me.id ? (
                    <button type="button" aria-label="Remove this moment" onClick={() => void removeMark(m)} className="rounded-full p-0.5 text-amber-600 hover:bg-amber-100"><Trash2 size={12} /></button>
                  ) : <span className="pr-1.5 text-amber-700/70">· {m.by.split(" ")[0]}</span>}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {scoring ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !saving && setScoring(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between border-b border-slate-100 p-5">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Score this call</h2>
                <p className="text-sm text-slate-500">{scoring.repName} with {scoring.customer || scoring.phone} · {clock(scoring.seconds)}</p>
              </div>
              <button type="button" aria-label="Close" onClick={() => setScoring(null)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
            </div>
            <div className="space-y-4 p-5">
              {saveError ? (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertTriangle size={16} className="mt-0.5 shrink-0" /> {saveError}</div>
              ) : null}
              <div>
                <div className="mb-1.5 text-sm font-semibold text-slate-800">How good was the call?</div>
                <div className="flex gap-1">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" onClick={() => setStars(n)} aria-label={`${n} star${n === 1 ? "" : "s"}`} className="p-0.5">
                      <Star size={30} className={n <= stars ? "fill-amber-400 text-amber-400" : "text-slate-300"} />
                    </button>
                  ))}
                </div>
              </div>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-800">How did the call end?</span>
                <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">Pick one</option>
                  {[...OUTCOMES, ...(outcome && !OUTCOMES.includes(outcome) ? [outcome] : [])].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-800">Notes for the rep <span className="font-normal text-slate-400">(optional)</span></span>
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="What went well, and what to do better next time"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </label>
              <p className="text-xs text-slate-500">This score is also saved in Rep Coaching for {scoring.repName || "this rep"}.</p>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 p-4">
              <button type="button" onClick={() => setScoring(null)} disabled={saving} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button>
              <button type="button" onClick={() => void saveScore()} disabled={saving}
                className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" style={{ background: BRAND }}>{saving ? "Saving…" : "Save score"}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ── Phones: is each rep's recorder working? ────────────────────────────────
const HEALTH: Record<RecorderPhone["health"], { label: string; chip: string }> = {
  ok: { label: "Recording", chip: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  at_risk: { label: "Needs a fix", chip: "bg-amber-50 text-amber-800 ring-amber-200" },
  quiet: { label: "Not open", chip: "bg-orange-50 text-orange-700 ring-orange-200" },
  off: { label: "Recorder off", chip: "bg-red-50 text-red-700 ring-red-200" },
  paused: { label: "Paused", chip: "bg-slate-100 text-slate-600 ring-slate-200" }
};
const ago = (iso: string) => {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" });
};

function PhonesPanel({ api }: { api: CallListeningApi }) {
  const [phones, setPhones] = useState<RecorderPhone[] | null>(null);
  const [notSetUp, setNotSetUp] = useState<Array<{ userId: string; name: string; role: string; hasPage: boolean }>>([]);
  const [canGrant, setCanGrant] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [granting, setGranting] = useState(false);
  const [grantNote, setGrantNote] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    setError("");
    api.phones().then((r) => {
      setPhones(r.phones); setNotSetUp(r.notSetUp ?? []); setCanGrant(Boolean(r.canGrant));
      // Nobody set up yet: open the list so the Owner sees who to turn it on for.
      if (!r.phones.some((p) => !p.leader) && (r.notSetUp ?? []).length) setOpen(true);
    }).catch((err) => setError(err instanceof Error ? err.message : "Could not load the phones."));
  }, [api]);
  useEffect(() => { load(); }, [load]);
  const reps = (phones ?? []).filter((p) => !p.leader);
  const order: RecorderPhone["health"][] = ["off", "quiet", "at_risk", "paused", "ok"];
  const sorted = [...reps].sort((a, b) => order.indexOf(a.health) - order.indexOf(b.health) || a.name.localeCompare(b.name));
  const count = (h: RecorderPhone["health"]) => reps.filter((p) => p.health === h).length;
  const bad = count("off") + count("quiet");
  const grant = async (ids: string[]) => {
    if (!ids.length) return;
    setGranting(true);
    setGrantNote("");
    setError("");
    try {
      const r = await api.enableReps(ids);
      setGrantNote(`Done. ${r.told} rep${r.told === 1 ? " was" : "s were"} sent an alert to set it up on their phone.`);
      setPicked(new Set());
      load();
    } catch (err) {
      setError(popProblem(`Call Recording was not turned on: ${err instanceof Error ? err.message : "try again"}.`));
    } finally {
      setGranting(false);
    }
  };
  const withoutPage = notSetUp.filter((u) => !u.hasPage);
  return (
    <div className={`rounded-xl border bg-white ${bad ? "border-red-200" : "border-slate-200"}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left">
        <Smartphone size={16} className={bad ? "text-red-600" : "text-slate-600"} />
        <span className="text-sm font-semibold text-slate-800">Reps' phones</span>
        {phones === null && !error ? <span className="text-xs text-slate-400">Checking…</span> : null}
        {phones !== null ? (
          <span className="flex flex-wrap gap-1.5">
            {(["ok", "off", "quiet", "at_risk", "paused"] as const).filter((h) => count(h)).map((h) => (
              <span key={h} className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${HEALTH[h].chip}`}>{count(h)} {HEALTH[h].label.toLowerCase()}</span>
            ))}
            {!reps.length ? <span className="text-xs text-slate-500">No rep has opened the recorder on a phone yet.</span> : null}
            {notSetUp.length ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200">{notSetUp.length} not set up yet</span> : null}
          </span>
        ) : null}
        <ChevronDown size={16} className={`ml-auto text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {error ? (
        <div className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">
          <AlertTriangle size={15} className="shrink-0" /> <span className="flex-1">The phones did not load: {error}</span>
          <button type="button" onClick={load} className="font-semibold underline">Try again</button>
        </div>
      ) : null}
      {open && notSetUp.length ? (
        <div className="border-t border-slate-100 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <UserPlus size={15} className="text-slate-500" />
            <span className="text-sm font-semibold text-slate-800">Not set up on a phone yet</span>
            <span className="text-xs text-slate-500">Their calls are not recorded.</span>
            {canGrant && withoutPage.length ? (
              <span className="ml-auto flex gap-2">
                <button type="button" disabled={granting || !picked.size} onClick={() => void grant([...picked])}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-40">Turn on for {picked.size || "picked"}</button>
                <button type="button" disabled={granting} onClick={() => void grant(withoutPage.map((u) => u.userId))}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60" style={{ background: BRAND }}>{granting ? "Turning on…" : `Turn on for all ${withoutPage.length}`}</button>
              </span>
            ) : null}
          </div>
          {grantNote ? <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{grantNote}</p> : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {notSetUp.map((u) => (
              <label key={u.userId} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1 ${u.hasPage ? "bg-blue-50 text-blue-800 ring-blue-200" : "bg-white text-slate-700 ring-slate-200"}`}>
                {canGrant && !u.hasPage ? (
                  <input type="checkbox" className="accent-blue-500" checked={picked.has(u.userId)}
                    onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(u.userId); else n.delete(u.userId); return n; })} />
                ) : null}
                <span className="font-semibold">{u.name}</span>
                <span className="text-slate-500">{u.hasPage ? "has the page, phone not set up" : u.role}</span>
              </label>
            ))}
          </div>
          {!canGrant && withoutPage.length ? <p className="mt-2 text-xs text-slate-500">The Owner can turn Call Recording on for them here.</p> : null}
        </div>
      ) : null}
      {open && reps.length ? (
        <div className="overflow-x-auto border-t border-slate-100">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-2">Rep</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">What to fix</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Last seen</th><th className="px-3 py-2">Last call recorded</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map((p) => (
                <tr key={p.userId}>
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium text-slate-900">{p.name}</td>
                  <td className="px-3 py-2.5"><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${HEALTH[p.health].chip}`}>{HEALTH[p.health].label}</span></td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{p.reasons.length ? p.reasons.join(" · ") : "Nothing"}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{p.device || "—"}{p.appVersion ? ` · app ${p.appVersion}` : ""}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{ago(p.checkedAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{p.lastRecordingAt ? ago(p.lastRecordingAt) : "None yet"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Each phone checks in every 5 minutes while Protohub is open on it. You get an alert when a recorder is off, or a phone has not been open for 3 hours in working time (Settings › Alert routing).</p>
        </div>
      ) : null}
    </div>
  );
}

/** Last work day (Lagos): yesterday, or Saturday on a Monday. */
function lastWorkDay() {
  const today = new Date(`${lagosDay(0)}T12:00:00Z`).getUTCDay();
  return lagosDay(today === 1 ? 2 : today === 0 ? 1 : 1);
}

/**
 * Logged calls vs recorded calls (Bright, 7 Dec 2026): every customer a rep
 * logged a conversation with should have a recording that day. Missing ones
 * mean the call was made on a phone without the recorder.
 */
function CoveragePanel({ api, onOpenOrder, onOpenCart }: { api: CallListeningApi; onOpenOrder?: (id: string) => void; onOpenCart?: (id: string) => void }) {
  const [day, setDay] = useState(lastWorkDay);
  const [rows, setRows] = useState<CallCoverageRep[] | null>(null);
  const [error, setError] = useState("");
  const [openRep, setOpenRep] = useState<string | null>(null);
  const load = useCallback(() => {
    setRows(null);
    setError("");
    api.coverage(day).then((r) => setRows(r.reps)).catch((err) => setError(err instanceof Error ? err.message : "try again"));
  }, [api, day]);
  useEffect(() => { load(); }, [load]);
  const sorted = [...(rows ?? [])].sort((a, b) => (b.logged - b.recorded) - (a.logged - a.recorded) || a.repName.localeCompare(b.repName));
  const totalMissing = sorted.reduce((n, r) => n + (r.logged - r.recorded), 0);
  return (
    <div className={`rounded-xl border bg-white ${totalMissing ? "border-red-200" : "border-slate-200"}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <PhoneCall size={16} className={totalMissing ? "text-red-600" : "text-slate-600"} />
        <span className="text-sm font-semibold text-slate-800">Logged calls vs recorded calls</span>
        <span className="text-xs text-slate-500">Calls reps logged as a conversation that have no recording.</span>
        <input type="date" value={day} max={lagosDay(0)} onChange={(e) => e.target.value && setDay(e.target.value)}
          className="ml-auto rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700" aria-label="Day" />
      </div>
      {error ? (
        <div className="m-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">
          <AlertTriangle size={15} className="shrink-0" /> <span className="flex-1">The comparison did not load: {error}</span>
          <button type="button" onClick={load} className="font-semibold underline">Try again</button>
        </div>
      ) : rows === null ? <p className="px-4 py-3 text-xs text-slate-400">Checking…</p>
        : !rows.length ? <p className="px-4 py-3 text-xs text-slate-500">No rep has Call Recording on.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-500">
              <tr><th className="px-4 py-2">Rep</th><th className="px-4 py-2 text-right">Logged conversations</th><th className="px-4 py-2 text-right">Recorded</th><th className="px-4 py-2 text-right">Not recorded</th><th className="px-4 py-2" /></tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const missing = r.logged - r.recorded;
                const open = openRep === r.repId;
                return (
                  <Fragment key={r.repId}>
                    <tr className="border-t border-slate-100">
                      <td className="px-4 py-2 font-medium text-slate-800">{r.repName}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{r.logged}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{r.recorded}</td>
                      <td className={`px-4 py-2 text-right font-semibold ${missing ? "text-red-600" : "text-emerald-600"}`}>{missing || "None"}</td>
                      <td className="px-4 py-2 text-right">
                        {missing ? <button type="button" onClick={() => setOpenRep(open ? null : r.repId)} className="text-xs font-semibold text-blue-600 hover:underline">{open ? "Hide" : "See which"}</button> : null}
                      </td>
                    </tr>
                    {open ? (
                      <tr className="bg-red-50/40">
                        <td colSpan={5} className="px-4 py-2">
                          <ul className="space-y-1">
                            {r.missing.map((m) => {
                              const k = `${m.kind}|${m.id}`;
                              const t = new Date(m.at).toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true });
                              const openIt = m.kind === "order" ? onOpenOrder : onOpenCart;
                              return (
                                <li key={k} className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                                  <span className="w-16 text-slate-500">{t}</span>
                                  <span className="font-semibold">{r.customers[k] || "Customer"}</span>
                                  {openIt ? <button type="button" onClick={() => openIt(m.id)} className="font-semibold text-blue-600 hover:underline">{m.kind === "order" ? `Order ${m.id}` : "Cart"}</button> : <span>{m.kind === "order" ? `Order ${m.id}` : "Cart"}</span>}
                                  <span className="text-slate-500">logged: {m.outcome || "talked"}</span>
                                </li>
                              );
                            })}
                          </ul>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500">A logged conversation counts as recorded when that rep's phone sent a call with any of the customer's numbers that day. Managers get an alert at noon for the last work day when a rep has 3 or more not recorded.</p>
    </div>
  );
}

/**
 * Owner: call recording on or off, for everyone or one rep (Bright, 7 Dec 2026).
 * Off = paused: nothing is recorded, no setup lock, no fines, no alerts.
 */
function RecordingSwitchPanel({ api }: { api: CallListeningApi }) {
  const [reps, setReps] = useState<Array<{ userId: string; name: string; role: string; on: boolean }> | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const load = useCallback(() => {
    api.phones().then((r) => { setReps(r.recordingReps ?? []); setIsOwner(Boolean(r.canGrant)); })
      .catch((err) => setError(`Could not load who has call recording: ${err instanceof Error ? err.message : "try again"}.`));
  }, [api]);
  useEffect(() => { load(); }, [load]);
  if (!isOwner || !reps || !reps.length) return error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null;
  const onCount = reps.filter((r) => r.on).length;
  const change = async (targets: typeof reps, on: boolean, key: string) => {
    setBusy(key);
    setError("");
    setNote("");
    const results = await Promise.allSettled(targets.map((r) => api.setPaused(r.userId, !on)));
    const failed = targets.filter((_, i) => results[i].status === "rejected").map((r) => r.name);
    if (failed.length) setError(popProblem(`Not changed for ${failed.join(", ")}. Check the internet and try again.`));
    const done = targets.length - failed.length;
    if (done) setNote(`Call recording turned ${on ? "on" : "off"} for ${done === 1 ? targets.find((r) => !failed.includes(r.name))!.name : `${done} reps`}.`);
    setBusy(null);
    load();
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <PhoneCall size={16} className="text-slate-600" />
        <span className="text-sm font-semibold text-slate-800">Call recording on / off</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${onCount ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-600 ring-slate-200"}`}>On for {onCount} of {reps.length}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" disabled={busy !== null || onCount === reps.length} onClick={() => void change(reps.filter((r) => !r.on), true, "all-on")}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40" style={{ background: BRAND }}>{busy === "all-on" ? "Turning on…" : "Turn all on"}</button>
          <button type="button" disabled={busy !== null || onCount === 0} onClick={() => void change(reps.filter((r) => r.on), false, "all-off")}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-40">{busy === "all-off" ? "Turning off…" : "Turn all off"}</button>
        </span>
      </div>
      {error ? <p className="mx-4 mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">{error}</p> : null}
      {note ? <p className="mx-4 mb-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{note}</p> : null}
      <div className="flex flex-wrap gap-2 border-t border-slate-100 px-4 py-3">
        {reps.map((r) => (
          <button key={r.userId} type="button" disabled={busy !== null} onClick={() => void change([r], !r.on, r.userId)}
            aria-pressed={r.on} title={r.on ? `Turn off for ${r.name}` : `Turn on for ${r.name}`}
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 disabled:opacity-60 ${r.on ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-white text-slate-600 ring-slate-200"}`}>
            <span className={`relative h-4 w-7 rounded-full transition ${r.on ? "bg-emerald-500" : "bg-slate-300"}`}>
              <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${r.on ? "left-3.5" : "left-0.5"}`} />
            </span>
            {r.name} · {busy === r.userId ? "…" : r.on ? "On" : "Off"}
          </button>
        ))}
      </div>
      <p className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500">On: calls are recorded, Protohub stays locked until the phone is set up, and a work day with the recorder off for 1 hour or more is a ₦500 fine. Off: nothing is recorded, no lock, no fines.</p>
    </div>
  );
}
