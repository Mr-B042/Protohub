import { useEffect, useRef, useState } from "react";
import { Headphones, Pause, PhoneIncoming, PhoneOutgoing, Play } from "lucide-react";
import { callRecordingsApi, type CallRecordingRow } from "../lib/api";

// Recorded calls on an order or cart (Bright, 6 Dec 2026). Leaders hear every
// call, a rep only their own; the server decides. Shows nothing when there are
// no calls this person may hear, so Order Details looks the same as before.

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, Math.floor(secs % 60))).padStart(2, "0")}`;
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-NG", { day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", hour12: true })}`;
};

export function CallRecordingsList({ orderId, cartId }: { orderId?: string; cartId?: string }) {
  const [rows, setRows] = useState<CallRecordingRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ id: string; url: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let live = true;
    setRows([]);
    setCurrent(null);
    if (!orderId && !cartId) return undefined;
    callRecordingsApi.list(orderId ? { orderId } : { cartId: cartId! })
      .then((r) => { if (live) setRows(r.canListen ? r.recordings : []); })
      .catch(() => { /* No calls block if the list cannot load; the order itself is unaffected. */ });
    return () => { live = false; };
  }, [orderId, cartId]);

  if (rows.length === 0) return null;

  const toggle = async (row: CallRecordingRow) => {
    if (current?.id === row.id && audioRef.current) {
      if (audioRef.current.paused) void audioRef.current.play(); else audioRef.current.pause();
      return;
    }
    setLoadingId(row.id);
    setError(null);
    try {
      const { url } = await callRecordingsApi.play(row.id);
      setPosition(0);
      setCurrent({ id: row.id, url });
    } catch (err: any) {
      setError(`Could not play this call: ${err?.message || "unknown problem"}. Try again.`);
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-[#0f1822]">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-[#1F8FE0] dark:bg-sky-900/40"><Headphones className="h-4 w-4" /></span>
        <h3 className="text-base font-bold text-slate-900 dark:text-white">Calls</h3>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{rows.length}</span>
        <span className="ml-auto text-[11px] text-slate-400">Kept 60 days</span>
      </div>
      {error && <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>}
      <ul className="space-y-2">
        {rows.map((row) => {
          const active = current?.id === row.id;
          const progress = active && row.seconds ? Math.min(100, (position / row.seconds) * 100) : 0;
          return (
            <li key={row.id} className={`rounded-xl border px-3 py-2.5 ${active ? "border-[#1F8FE0]/40 bg-blue-50/40 dark:bg-sky-900/20" : "border-slate-200 dark:border-slate-700"}`}>
              <div className="flex items-center gap-3">
                <button type="button" aria-label={active && playing ? "Pause" : "Play"} disabled={loadingId === row.id} onClick={() => void toggle(row)}
                  className="!min-h-0 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#1F8FE0] to-[#1565a8] text-white shadow-md transition hover:scale-105 disabled:opacity-60">
                  {active && playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
                </button>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {row.direction === "out" ? <PhoneOutgoing className="h-3.5 w-3.5 text-slate-400" /> : row.direction === "in" ? <PhoneIncoming className="h-3.5 w-3.5 text-slate-400" /> : null}
                    <span className="truncate">{row.repName || "A rep"} · {when(row.startedAt)}</span>
                  </p>
                  <p className="text-[11px] text-slate-500">{row.direction === "out" ? "Rep called the customer" : row.direction === "in" ? "Customer called" : "Call"} · {clock(row.seconds)}</p>
                </div>
              </div>
              {active && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <span className="block h-full rounded-full bg-[#1F8FE0] transition-[width] duration-200" style={{ width: `${progress}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {current && (
        <audio ref={audioRef} src={current.url} autoPlay className="hidden"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setPosition(0); }}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
          onError={() => { setPlaying(false); setError("This call could not be played. Try again in a minute."); }} />
      )}
    </section>
  );
}
