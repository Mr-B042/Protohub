import { useEffect, useRef, useState } from "react";
import { Bookmark, Headphones, Pause, PhoneIncoming, PhoneOutgoing, Play, Plus } from "lucide-react";
import { callRecordingsApi, type CallMark, type CallRecordingRow } from "../lib/api";
import { useProblemPopup } from "../lib/problem-popup";

// Recorded calls on an order or cart (Bright, 6 Dec 2026). Leaders hear every
// call, a rep only their own; the server decides. Hidden for everyone else.
// iPhone reps record with the iPhone's own record button and add the file here.

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, Math.floor(secs % 60))).padStart(2, "0")}`;
// iPhones often give no file type for a shared recording: go by the file name.
const TYPE_BY_EXT: Record<string, string> = { m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", mp3: "audio/mpeg", wav: "audio/wav", caf: "audio/x-caf", webm: "audio/webm", ogg: "audio/ogg", "3gp": "audio/3gpp", amr: "audio/amr" };
function audioType(file: File) {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (file.type.startsWith("audio/")) return file.type === "audio/x-m4a" ? "audio/mp4" : file.type;
  if (file.type === "video/mp4" && ext === "m4a") return "audio/mp4";
  return TYPE_BY_EXT[ext] ?? "";
}

/** How long the recording is, read by the browser (0 if it cannot tell within 4 s). */
function lengthOf(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (secs: number) => { URL.revokeObjectURL(url); resolve(Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0); };
    const timer = window.setTimeout(() => done(0), 4000);
    audio.onloadedmetadata = () => { window.clearTimeout(timer); done(audio.duration); };
    audio.onerror = () => { window.clearTimeout(timer); done(0); };
    audio.preload = "metadata";
    audio.src = url;
  });
}

const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-NG", { day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", hour12: true })}`;
};

export function CallRecordingsList({ orderId, cartId }: { orderId?: string; cartId?: string }) {
  const [rows, setRows] = useState<CallRecordingRow[]>([]);
  const [canListen, setCanListen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [reload, setReload] = useState(0);
  const [showHow, setShowHow] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  const [current, setCurrent] = useState<{ id: string; url: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Moments a leader marked in Call Listening, shown under the call being played.
  const [marks, setMarks] = useState<Record<string, CallMark[]>>({});

  useEffect(() => {
    let live = true;
    if (!orderId && !cartId) return undefined;
    callRecordingsApi.list(orderId ? { orderId } : { cartId: cartId! })
      .then((r) => { if (live) { setCanListen(r.canListen); setRows(r.canListen ? r.recordings : []); } })
      .catch(() => { /* No calls block if the list cannot load; the order itself is unaffected. */ });
    return () => { live = false; };
  }, [orderId, cartId, reload]);

  useEffect(() => { setRows([]); setCanListen(false); setCurrent(null); setError(null); }, [orderId, cartId]);

  if (!canListen) return null;

  const addFile = async (file: File) => {
    setError(null);
    const type = audioType(file);
    if (!type) { setError("That file is not a call recording. Pick the recording you saved from Notes (it ends in .m4a)."); return; }
    if (file.size > 25 * 1024 * 1024) { setError("That recording is bigger than 25 MB. Pick a shorter one."); return; }
    setAdding(true);
    try {
      const seconds = await lengthOf(file);
      const startedAt = new Date((file.lastModified || Date.now()) - seconds * 1000).toISOString();
      const { id, uploadUrl } = await callRecordingsApi.startAdded({ ...(orderId ? { orderId } : { cartId }), mimeType: type, bytes: file.size, seconds, startedAt });
      const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "true" }, body: file });
      if (!put.ok) throw new Error(`the upload stopped (${put.status})`);
      await callRecordingsApi.done(id);
      setReload((n) => n + 1);
    } catch (err: any) {
      setError(`Could not add the recording: ${err?.message || "unknown problem"}. Check the internet and try again.`);
    } finally {
      setAdding(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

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
      if (!marks[row.id]) {
        callRecordingsApi.marks(row.id)
          .then((r) => setMarks((m) => ({ ...m, [row.id]: r.marks })))
          .catch(() => { /* the call still plays; marks are extra */ });
      }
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
        <span className="ml-auto hidden text-[11px] text-slate-400 sm:inline">Kept 60 days</span>
        <button type="button" disabled={adding} onClick={() => fileRef.current?.click()}
          className="!min-h-0 ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-[#1F8FE0] transition hover:border-[#1F8FE0] disabled:opacity-60 sm:ml-2 dark:border-slate-700">
          <Plus className="h-3.5 w-3.5" />{adding ? "Adding…" : "Add call recording"}
        </button>
        <input ref={fileRef} type="file" accept="audio/*,.m4a,.caf,.aac,.mp3,.wav" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void addFile(f); }} />
      </div>
      {(
        <p className={`text-xs text-slate-500 ${rows.length ? "mb-2" : ""}`}>
          {rows.length === 0 ? "No recorded calls yet. Android records phone and WhatsApp calls by itself. On an iPhone, record the call, then add it here. " : "Every call with this customer, newest first, from all their orders and carts. On an iPhone? "}
          <button type="button" className="!min-h-0 font-bold text-[#1F8FE0]" onClick={() => setShowHow((v) => !v)}>{showHow ? "Hide steps" : "How to record"}</button>
        </p>
      )}
      {showHow && <div className="mb-2"><IphoneHow /></div>}
      {error && <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>}
      {rows.length > 0 && <ul className="space-y-2">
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
                  <p className="text-[11px] text-slate-500">{row.method?.startsWith("WHATSAPP") ? "WhatsApp call" : row.direction === "out" ? "Rep called the customer" : row.direction === "in" ? "Customer called" : row.matchedBy === "added" ? "Added from an iPhone" : "Call"}{row.seconds ? ` · ${clock(row.seconds)}` : ""}{row.method?.startsWith("PHONE_RECORDER") ? " · both voices" : ""}{row.method?.endsWith("_HEADSET") ? " · on a headset" : ""}</p>
                  {row.elsewhere && (
                    <span className="mt-1 inline-flex max-w-full items-center gap-1 truncate rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                      {row.elsewhere.kind === "order" ? `From their order ${row.elsewhere.id}` : "From their cart"}
                      {row.elsewhere.createdAt ? ` · ${new Date(row.elsewhere.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Lagos" })}` : ""}
                    </span>
                  )}
                </div>
              </div>
              {active && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <span className="block h-full rounded-full bg-[#1F8FE0] transition-[width] duration-200" style={{ width: `${progress}%` }} />
                </div>
              )}
              {active && (marks[row.id]?.length ?? 0) > 0 && (
                <ul className="mt-2 space-y-1">
                  {marks[row.id]!.map((m) => (
                    <li key={m.id}>
                      <button type="button" onClick={() => { if (audioRef.current) { audioRef.current.currentTime = m.atSeconds; void audioRef.current.play(); } }}
                        className="!min-h-0 flex w-full items-start gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-left text-xs text-amber-900 hover:bg-amber-100 dark:bg-amber-900/20 dark:text-amber-100">
                        <Bookmark className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="font-bold tabular-nums">{clock(m.atSeconds)}</span>
                        <span className="flex-1">{m.note}{m.by ? <span className="text-amber-700/70"> · {m.by}</span> : null}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>}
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

/** The iPhone steps, in plain words. iOS 18.1 or later. */
export function IphoneHow() {
  return (
    <ol className="mt-2 list-decimal space-y-1 rounded-xl bg-slate-50 p-3 pl-7 text-xs leading-relaxed text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
      <li>During the call, tap the <strong>record</strong> button on the call screen (iOS 18.1 or later). The iPhone tells you both the call is being recorded.</li>
      <li>After the call, open <strong>Notes</strong>, then the <strong>Call Recordings</strong> folder, and open the call.</li>
      <li>Tap <strong>⋯</strong> on the recording and save the audio to <strong>Files</strong>.</li>
      <li>Come back here, tap <strong>Add call recording</strong> and pick it from Files.</li>
    </ol>
  );
}
