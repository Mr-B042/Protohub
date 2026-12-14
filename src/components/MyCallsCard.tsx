import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bookmark, Headphones, MessageCircle, Pause, PhoneCall, Play, Smartphone, Star } from "lucide-react";
import { callRecordingsApi, type MyCall } from "../lib/api";
import { popProblem } from "../lib/problem-popup";

// My calls (Bright, 7 Dec 2026): a rep's own recorded customer calls from the
// last 30 days, with the score, notes and marked moments leaders left, so the
// rep can listen again and learn from them. Shown on Call Recording.

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, Math.floor(secs % 60))).padStart(2, "0")}`;
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true })}`;
};
const KIND = { phone: { label: "Phone call", Icon: PhoneCall }, whatsapp: { label: "WhatsApp call", Icon: MessageCircle }, iphone: { label: "Added from an iPhone", Icon: Smartphone } };

type Source = { mine: () => Promise<{ calls: MyCall[] }>; play: (id: string) => Promise<{ url: string }> };

export function MyCallsCard({ source = callRecordingsApi }: { source?: Source }) {
  const [calls, setCalls] = useState<MyCall[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "feedback">("all");
  const [current, setCurrent] = useState<{ id: string; url: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = () => {
    setError("");
    source.mine().then((r) => setCalls(r.calls)).catch((err) => setError(err instanceof Error ? err.message : "Could not load your calls."));
  };
  // Once: the parent passes a fresh source object on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  const toggle = async (call: MyCall) => {
    if (current?.id === call.id && audioRef.current) {
      if (audioRef.current.paused) void audioRef.current.play(); else audioRef.current.pause();
      return;
    }
    setLoadingId(call.id);
    setError("");
    try {
      const { url } = await source.play(call.id);
      setPosition(0);
      setCurrent({ id: call.id, url });
    } catch (err) {
      setError(popProblem(`Could not play this call: ${err instanceof Error ? err.message : "try again"}.`));
    } finally {
      setLoadingId(null);
    }
  };
  const jump = (secs: number) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = secs;
    void audioRef.current.play();
  };

  const withFeedback = (calls ?? []).filter((c) => c.review || c.marks.length);
  const shown = filter === "feedback" ? withFeedback : calls ?? [];
  const scored = (calls ?? []).filter((c) => c.review?.stars);
  const avg = scored.length ? scored.reduce((s, c) => s + (c.review!.stars ?? 0), 0) / scored.length : null;

  return (
    <section className="rounded-2xl border border-gray-200/80 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 px-4 py-3.5 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-[#1F8FE0]"><Headphones className="h-4 w-4" /></span>
          <div>
            <h3 className="text-[15px] font-bold text-gray-900">My calls</h3>
            <p className="text-xs text-gray-500">Your customer calls from the last 30 days, and what your leaders said</p>
          </div>
        </div>
        {calls?.length ? (
          <div className="flex items-center gap-2">
            {avg ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700"><Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" /> {avg.toFixed(1)} average</span> : null}
            <div className="flex rounded-lg border border-gray-200 p-0.5 text-xs font-semibold">
              <button type="button" onClick={() => setFilter("all")} className={`!min-h-0 rounded-md px-2.5 py-1 ${filter === "all" ? "bg-gray-900 text-white" : "text-gray-600"}`}>All {calls.length}</button>
              <button type="button" onClick={() => setFilter("feedback")} className={`!min-h-0 rounded-md px-2.5 py-1 ${filter === "feedback" ? "bg-gray-900 text-white" : "text-gray-600"}`}>With feedback {withFeedback.length}</button>
            </div>
          </div>
        ) : null}
      </div>
      {error ? (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 sm:mx-5">
          <AlertTriangle className="h-4 w-4 shrink-0" /><span className="flex-1">{error}</span>
          <button type="button" onClick={load} className="!min-h-0 underline">Try again</button>
        </div>
      ) : null}
      {calls === null && !error ? <p className="p-5 text-sm text-gray-500">Loading your calls…</p> : null}
      {calls && !shown.length ? (
        <p className="p-5 text-sm text-gray-500">{calls.length ? "No feedback on your calls yet." : "No customer calls in Protohub yet. Once your phone sends them, they show here."}</p>
      ) : null}
      {shown.length ? (
        <ul className="divide-y divide-gray-100">
          {shown.map((c) => {
            const active = current?.id === c.id;
            const { label, Icon } = KIND[c.kind];
            return (
              <li key={c.id} className={`px-4 py-3 sm:px-5 ${active ? "bg-blue-50/40" : ""}`}>
                <div className="flex items-center gap-3">
                  <button type="button" aria-label={active && playing ? "Pause" : "Play"} disabled={loadingId === c.id} onClick={() => void toggle(c)}
                    className="!min-h-0 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#1F8FE0] to-[#1565a8] text-white shadow-md disabled:opacity-60">
                    {active && playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-gray-900">{c.customer || c.phone}</p>
                    <p className="flex items-center gap-1 text-[11px] text-gray-500"><Icon className="h-3 w-3" /> {label} · {when(c.startedAt)} · {clock(c.seconds)}</p>
                  </div>
                  {c.review?.stars ? (
                    <span className="flex shrink-0 items-center gap-0.5" aria-label={`${c.review.stars} out of 5`}>
                      {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={`h-3.5 w-3.5 ${n <= c.review!.stars! ? "fill-amber-400 text-amber-400" : "text-gray-300"}`} />)}
                    </span>
                  ) : null}
                </div>
                {active && c.seconds ? (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-200">
                    <span className="block h-full rounded-full bg-[#1F8FE0] transition-[width] duration-200" style={{ width: `${Math.min(100, (position / c.seconds) * 100)}%` }} />
                  </div>
                ) : null}
                {c.review ? (
                  <div className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-700">
                    <b>{c.review.outcome}</b>{c.review.notes ? ` — ${c.review.notes}` : ""}
                    <span className="text-gray-400"> · {c.review.reviewer || "Leader"}</span>
                  </div>
                ) : null}
                {c.marks.length ? (
                  <ul className="mt-1.5 space-y-1">
                    {c.marks.map((m) => (
                      <li key={m.id}>
                        <button type="button" disabled={!active} onClick={() => jump(m.atSeconds)}
                          className="!min-h-0 flex w-full items-start gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-left text-xs text-amber-900 enabled:hover:bg-amber-100">
                          <Bookmark className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span className="font-bold tabular-nums">{clock(m.atSeconds)}</span>
                          <span className="flex-1">{m.note}<span className="text-amber-700/70"> · {m.by}</span></span>
                        </button>
                      </li>
                    ))}
                    {!active ? <li className="text-[11px] text-gray-400">Play the call, then tap a note to jump to that moment.</li> : null}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {current ? (
        <audio ref={audioRef} src={current.url} autoPlay className="hidden"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setPosition(0); }}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
          onError={() => { setPlaying(false); setError(popProblem("This call could not be played. Try again in a minute.")); }} />
      ) : null}
    </section>
  );
}
