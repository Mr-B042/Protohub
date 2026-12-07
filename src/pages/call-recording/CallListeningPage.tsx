import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Clock, Ear, EarOff, Headphones, MessageCircle, Pause, PhoneCall, Play, Search, Smartphone, Star, Users, X } from "lucide-react";
import { callRecordingsApi, type ListeningCall } from "../../lib/api";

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

export type CallListeningApi = Pick<typeof callRecordingsApi, "hub" | "play" | "listened" | "review">;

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
      await audio.play();
      markHeard(call.id);
    } catch (err) {
      setPlayError(`Could not play this call: ${err instanceof Error ? err.message : "try again"}. If it keeps failing, the file may have been removed after 60 days.`);
    } finally {
      setLoadingId(null);
    }
  };

  const setRate = (rate: number) => {
    setSpeed(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  };

  // ── Score window ──
  const [scoring, setScoring] = useState<ListeningCall | null>(null);
  const [stars, setStars] = useState(0);
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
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
                        <KindIcon size={12} /> {KIND_LABEL[c.kind]}{c.direction ? (c.direction === "in" ? " · in" : " · out") : ""}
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
        onPlay={() => setIsPaused(false)} onPause={() => setIsPaused(true)} onEnded={() => setIsPaused(true)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration); }} />

      {playing ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void playCall(playing)} aria-label={isPaused ? "Play" : "Pause"}
              className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: BRAND }}>
              {isPaused ? <Play size={17} className="ml-0.5" /> : <Pause size={17} />}
            </button>
            <div className="min-w-[160px]">
              <div className="text-sm font-semibold text-slate-900">{playing.customer || playing.phone}</div>
              <div className="text-xs text-slate-500">{playing.repName} · {whenText(playing.startedAt).day} {whenText(playing.startedAt).time}</div>
            </div>
            <span className="text-xs tabular-nums text-slate-500">{clock(position)}</span>
            <input type="range" min={0} max={Math.max(1, length)} step={0.5} value={Math.min(position, length)}
              onChange={(e) => { if (audioRef.current) audioRef.current.currentTime = Number(e.target.value); }}
              className="min-w-[140px] flex-1 accent-blue-500" aria-label="Where in the call" />
            <span className="text-xs tabular-nums text-slate-500">{clock(length)}</span>
            <div className="flex rounded-lg border border-slate-200 p-0.5">
              {[1, 1.5, 2].map((r) => (
                <button key={r} type="button" onClick={() => setRate(r)}
                  className={`rounded-md px-2 py-1 text-xs font-semibold ${speed === r ? "bg-slate-900 text-white" : "text-slate-600"}`}>{r}x</button>
              ))}
            </div>
            <button type="button" onClick={() => openScore(calls.find((c) => c.id === playing.id) ?? playing)}
              className="rounded-lg px-3 py-2 text-sm font-semibold text-white" style={{ background: BRAND }}>Score this call</button>
            <button type="button" aria-label="Close player" onClick={() => { audioRef.current?.pause(); setPlaying(null); }}
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
          </div>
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
