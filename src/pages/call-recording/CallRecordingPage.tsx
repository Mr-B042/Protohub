import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accessibility, AlertTriangle, AudioLines, BatteryCharging, FolderOpen, Power, Search, ShoppingCart, UserSearch, MessageCircle, Bell, Check, ChevronRight, Clock, CloudUpload, Ear, Headphones, History, Info, Lock, Mic, Pause,
  PhoneCall, PhoneIncoming, PhoneOff, PhoneOutgoing, Play, Send, ShieldCheck, Smartphone, Trash2, Users, Volume2, Waves, X
} from "lucide-react";
import { AUTOSTART_HOW, BRAND_NAMES, CallRecorder, autoRecordDone, autoRecordHow, autostartDone, callRecorderAvailable, inAndroidApp, setAutoRecordDone, setAutostartDone, type CallRecorderStatus, type CallRecording, type PhoneFile } from "../../lib/call-recorder";
import { callRecordingsApi, usersApi, type CallCustomerOption, type MyCall } from "../../lib/api";
import { sendToCustomer, syncCallRecordings, type CallSyncResult } from "../../lib/call-uploader";
import { IphoneHow } from "../../components/CallRecordingsList";
import { MyCallsCard } from "../../components/MyCallsCard";
import { askConfirm } from "../../lib/ask-confirm";
import { popProblem } from "../../lib/problem-popup";

// Call Recording (Bright, 6 Dec 2026). The Android app records a rep's calls.
// A call with a customer (the number is on an order or cart) is sent to
// Protohub and linked to it; any other call stays on the phone. Leaders hear
// every call, a rep only their own. Only leaders can pause recording for a rep.
// The Owner turns the page on for reps in User Management > Page access.

const BRAND = "#1F8FE0";

// The four Android recording methods, in the order the recorder tries them.
const METHODS: Record<string, { title: string; hint: string; badge?: string }> = {
  VOICE_RECOGNITION: { title: "Standard", hint: "Works on most phones", badge: "Start here" },
  MIC: { title: "Microphone", hint: "Try if the customer sounds quiet" },
  VOICE_COMMUNICATION: { title: "Call mode", hint: "Clearer voice on some phones" },
  VOICE_CALL: { title: "Direct line", hint: "Most phones refuse this one" }
};
const methodTitle = (name: string) => METHODS[name]?.title ?? name.replace(/_/g, " ").toLowerCase();

const SETUP_STEPS: { key: "microphone" | "phone" | "callLog" | "notifications"; label: string; why: string; icon: typeof Mic }[] = [
  { key: "microphone", label: "Microphone", why: "Records the call", icon: Mic },
  { key: "phone", label: "Phone", why: "Notices when a call starts and ends", icon: PhoneCall },
  { key: "callLog", label: "Call history", why: "Finds which customer each call was with", icon: History },
  { key: "notifications", label: "Notifications", why: "Shows \"Recording call\" during a call", icon: Bell }
];

const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, Math.floor(secs % 60))).padStart(2, "0")}`;

/** call_20261206_215032_VOICE_RECOGNITION.m4a -> date + method */
function describe(rec: CallRecording) {
  const m = /^(?:call|wa)_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_([A-Z_]+)\.m4a$/.exec(rec.name);
  const date = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : new Date(rec.savedAt);
  return {
    day: date.toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short" }),
    time: date.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", hour12: true }),
    method: m ? m[7] : ""
  };
}

function base64ToBlobUrl(base64: string, mimeType: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

// The phone writes its log in its own words; show them in plain ones.
function plainLogText(raw: string) {
  let text = raw.replace(/^PROBLEM: /, "");
  text = text.replace(/^Saved (call|wa)_\S+\.m4a \((\d+)s, (\d+) KB\)$/, (_m, kind, s, k) => `${kind === "wa" ? "WhatsApp recording" : "Recording"} saved (${clock(+s)}, ${kb(+k * 1024)})`);
  text = text.replace(/ refused: .*$/, " did not work on this phone");
  text = text.replace(/^Recorder switched on \(.*\)$/, "Recorder switched on");
  text = text.replace(/^Falling back to /, "Switched to ");
  for (const [key, m] of Object.entries(METHODS)) text = text.split(key).join(`"${m.title}"`);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// "06 Dec 21:50:45  Saved call_... (10s, 42 KB)" -> time + text + tone
type LogTone = "bad" | "good" | "call" | "plain";
function parseLog(log: string) {
  return log.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const m = /^(\d{2} \w{3}) (\d{2}):(\d{2}):\d{2}\s+(.*)$/.exec(line);
    const text = m ? m[4] : line;
    const tone: LogTone = /PROBLEM|NOT recorded|NOT allowed/i.test(text) ? "bad"
      : /^Saved|allowed$|switched on|Recording with/i.test(text) ? "good"
      : /^Call |ringing|^WhatsApp( Business)? call/i.test(text) ? "call" : "plain";
    const hour = m ? +m[2] : 0;
    const time = m ? `${m[1]}, ${((hour + 11) % 12) + 1}:${m[3]} ${hour < 12 ? "am" : "pm"}` : "";
    return { time, text: plainLogText(text), tone };
  });
}
const TONE_DOT: Record<LogTone, string> = { bad: "bg-rose-500", good: "bg-emerald-500", call: "bg-[#1F8FE0]", plain: "bg-gray-300" };

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-gray-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.08)] ${className}`}>{children}</section>;
}

function CardHead({ icon: Icon, title, sub, right }: { icon: typeof Mic; title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-4 py-3.5 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#1F8FE0]"><Icon className="h-[18px] w-[18px]" /></span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold text-gray-900">{title}</h2>
          {sub && <p className="text-xs text-gray-500">{sub}</p>}
        </div>
      </div>
      {right}
    </div>
  );
}

function Switch({ on, disabled, onChange, label }: { on: boolean; disabled?: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onChange}
      className={`!min-h-0 relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-50 ${on ? "bg-emerald-500" : "bg-gray-300"}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-md transition-all duration-200 ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

function PageHeader() {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-gray-900">
          Call Recording
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">Test</span>
        </h1>
        <p className="mt-1 text-sm text-gray-600">Customer calls, phone and WhatsApp, are recorded and added to their order or cart. Calls to anyone else stay on this phone.</p>
      </div>
    </div>
  );
}

function NotOnThisDevice({ oldApp }: { oldApp: boolean }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-6">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-[#1F8FE0]"><Smartphone className="h-6 w-6" /></span>
          <div className="space-y-1.5 text-sm text-gray-700">
            <p className="text-base font-bold text-gray-900">{oldApp ? "Update the Protohub app" : "Open this on an Android phone"}</p>
            <p>{oldApp
              ? "This phone has an older Protohub app without the call recorder. Install the latest app, then open this page again."
              : "Call recording works only inside the Protohub app on Android. A computer or a web browser cannot record phone calls."}</p>
          </div>
        </div>
      </Card>
      <Card className="p-6">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-amber-50 text-amber-600"><Info className="h-6 w-6" /></span>
          <div className="space-y-1.5 text-sm text-gray-700">
            <p className="text-base font-bold text-gray-900">iPhones</p>
            <p>An iPhone app cannot hear a phone call, so the Protohub app cannot record calls on an iPhone by itself.</p>
            <p>Use the iPhone's own recorder instead (free). Then add the recording to the order or cart from its <strong>Calls</strong> section:</p>
            <IphoneHow />
          </div>
        </div>
      </Card>
    </div>
  );
}

type Recorder = typeof CallRecorder;

type Person = { id: string; name: string; role: string; active?: boolean };
type Account = {
  me: () => Promise<{ paused: boolean; leader: boolean }>;
  sync: () => Promise<CallSyncResult>;
  people: () => Promise<Person[]>;
  pauses: () => Promise<string[]>;
  setPaused: (userId: string, paused: boolean) => Promise<unknown>;
  /** A call that matched nobody: find the customer and put it on them. */
  customerSearch?: (q: string) => Promise<CallCustomerOption[]>;
  sendTo?: (rec: CallRecording, target: { orderId?: string; cartId?: string }) => Promise<unknown>;
  /** My calls card; the emulator test account has none. */
  mine?: () => Promise<{ calls: MyCall[] }>;
  play?: (id: string) => Promise<{ url: string }>;
};

const REAL_ACCOUNT: Account = {
  me: () => callRecordingsApi.me(),
  sync: () => syncCallRecordings(),
  people: async () => (await usersApi.list()).map((u: any) => ({ id: u.id, name: u.name, role: u.role, active: u.active })),
  pauses: async () => (await callRecordingsApi.pauses()).paused.map((p) => p.userId),
  setPaused: (userId, paused) => callRecordingsApi.setPaused(userId, paused),
  customerSearch: async (q) => (await callRecordingsApi.customerSearch(q)).results,
  sendTo: (rec, target) => sendToCustomer(rec, target),
  mine: () => callRecordingsApi.mine(),
  play: (id) => callRecordingsApi.play(id)
};

const CALLER_ROLES = ["Sales Rep", "Recovery Rep", "Sales Closer"];

/**
 * WhatsApp holds the microphone in a private mode, so some phones record WhatsApp
 * calls silent. The recorder checks the loudness; this card says what it found.
 */
function WhatsAppCheck({ ok, silent }: { ok?: number; silent?: number }) {
  if (ok === undefined || silent === undefined) return null; // app 1.3 or older
  const tone = ok > 0 && silent === 0 ? "good" : silent > 0 && ok === 0 ? "bad" : silent > 0 ? "mixed" : "none";
  const text = {
    none: { title: "Not checked yet", body: "Make a WhatsApp call to someone and talk for 30 seconds. Protohub then shows here whether this phone records WhatsApp calls." },
    good: { title: "Recorded with sound", body: `${ok} WhatsApp ${ok === 1 ? "call" : "calls"} recorded with sound on this phone.` },
    mixed: { title: "Some came out silent", body: `${ok} with sound, ${silent} silent. Pick "Call mode" below, then make another WhatsApp call.` },
    bad: { title: "Silent on this phone", body: "This phone blocks recording WhatsApp calls with this method. Pick \"Call mode\" or \"Microphone\" below and try one more WhatsApp call. Still silent? Call customers by normal phone call; those are recorded." }
  }[tone];
  const colours = { good: "bg-emerald-50 text-emerald-700", bad: "bg-rose-50 text-rose-700", mixed: "bg-amber-50 text-amber-700", none: "bg-gray-100 text-gray-600" }[tone];
  return (
    <Card>
      <div className="flex items-start gap-4 p-4 sm:p-5">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><MessageCircle className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[15px] font-bold text-gray-900">WhatsApp calls</p>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${colours}`}>{text.title}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-gray-600">{text.body}</p>
          <p className="mt-1.5 text-[11px] text-gray-500">Open WhatsApp from the customer's order in Protohub before calling, so the call is added to that order.</p>
        </div>
      </div>
    </Card>
  );
}

/** Where this recording is: in Protohub (on which order/cart), kept on the phone, or waiting. */
function UploadChip({ rec, callLogAllowed }: { rec: CallRecording; callLogAllowed: boolean }) {
  if (rec.silent || rec.upload?.state === "silent") {
    return <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 text-rose-700"><AlertTriangle className="h-3 w-3" />Silent · not sent</span>;
  }
  if (rec.upload?.state === "uploaded") {
    const where = rec.upload.orderId ? `Order ${rec.upload.orderId}` : rec.upload.cartId ? "Cart" : "";
    return <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700"><Check className="h-3 w-3" />In Protohub{where ? ` · ${where}` : ""}</span>;
  }
  if (rec.upload?.state === "not_customer") {
    return <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-500"><Lock className="h-3 w-3" />Not a customer · stays on phone</span>;
  }
  if (rec.app === "whatsapp" && !rec.phone) {
    return <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-500"><Lock className="h-3 w-3" />No number shown · stays on phone</span>;
  }
  if (rec.phone === undefined && !callLogAllowed) {
    return <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-amber-700">Allow call history to send</span>;
  }
  return <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-1.5 py-0.5 text-[#1565a8]"><CloudUpload className="h-3 w-3" />Waiting to send</span>;
}

/** Leaders: pause or resume recording for a rep. Reps cannot turn it off themselves. */
function PausePanel({ account, onToast }: { account: Account; onToast: (message: string) => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [paused, setPaused] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([account.people(), account.pauses()])
      .then(([list, ids]) => {
        setPeople(list.filter((p) => p.active !== false && CALLER_ROLES.includes(p.role)).sort((a, b) => a.name.localeCompare(b.name)));
        setPaused(new Set(ids));
      })
      .catch((err: any) => setError(`Could not load the team: ${err?.message || "unknown problem"}. Refresh the page.`));
  }, [account]);

  const toggle = async (person: Person) => {
    const next = !paused.has(person.id);
    setBusyId(person.id);
    setError(null);
    try {
      await account.setPaused(person.id, next);
      setPaused((old) => { const s = new Set(old); if (next) s.add(person.id); else s.delete(person.id); return s; });
      onToast(next ? `Recording paused for ${person.name}` : `Recording back on for ${person.name}`);
    } catch (err: any) {
      setError(popProblem(`Could not change recording for ${person.name}: ${err?.message || "unknown problem"}. Try again.`));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <CardHead icon={Users} title="Recording for your team" sub="Reps cannot turn recording off. Pause it here when needed."
        right={people ? <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-bold text-gray-600">{people.length - [...paused].filter((id) => people.some((p) => p.id === id)).length} on</span> : undefined} />
      {error && <p className="mx-4 mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 sm:mx-5">{error}</p>}
      {!people ? (
        <p className="px-5 py-6 text-sm text-gray-500">Loading…</p>
      ) : people.length === 0 ? (
        <p className="px-5 py-6 text-sm text-gray-500">No sales reps yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100 px-4 py-2 sm:px-5">
          {people.map((p) => {
            const on = !paused.has(p.id);
            return (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-[#1F8FE0]">{p.name.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-gray-900">{p.name}</p>
                  <p className="text-[11px] text-gray-500">{p.role} · {on ? "Recording" : "Paused"}</p>
                </div>
                <Switch on={on} disabled={busyId !== null} label={`Record calls for ${p.name}`} onChange={() => void toggle(p)} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export default function CallRecordingPage({ onToast, recorder = CallRecorder, available = callRecorderAvailable(), account = REAL_ACCOUNT }: {
  onToast: (message: string) => void;
  /** Only the design preview passes these (sample data); the app uses the phone's recorder. */
  recorder?: Recorder;
  available?: boolean;
  account?: Account;
}) {
  const CallRecorder = recorder;
  const [me, setMe] = useState<{ paused: boolean; leader: boolean } | null>(null);
  const [lastSync, setLastSync] = useState<CallSyncResult | null>(null);
  const [status, setStatus] = useState<CallRecorderStatus | null>(null);
  const [recordings, setRecordings] = useState<CallRecording[]>([]);
  const [log, setLog] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [player, setPlayer] = useState<{ name: string; url: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(0);
  const [showAllLog, setShowAllLog] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const refresh = useCallback(async () => {
    if (!available) return;
    try {
      const [s, list, l] = await Promise.all([CallRecorder.getStatus(), CallRecorder.listRecordings(), CallRecorder.getLog()]);
      setStatus(s);
      setRecordings(list.recordings ?? []);
      setLog(l.log ?? "");
      setError(null);
    } catch (err: any) {
      setError(`The recorder on this phone did not answer: ${err?.message || "unknown problem"}. Close the app fully and open it again.`);
    }
  }, [available]);

  // Refresh on open, when coming back from phone Settings, and every 3 s while
  // the page is open (a call can end while the rep is looking at the list).
  useEffect(() => {
    if (!available) return undefined;
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 3000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [available, refresh]);

  useEffect(() => () => { if (player) URL.revokeObjectURL(player.url); }, [player]);

  // Am I a leader (own switch) or a rep (a leader pauses me)?
  useEffect(() => {
    if (!available) return;
    account.me().then(setMe).catch(() => setMe(null));
  }, [available, account]);

  const sendNow = async () => {
    setBusy("sync");
    try {
      const result = await account.sync();
      setLastSync(result);
      await refresh();
      if (result.failed > 0) setError(popProblem(`${result.failed} ${result.failed === 1 ? "recording" : "recordings"} could not be sent: ${result.lastError}. Check the internet and tap Send now again.`));
      else onToast(result.uploaded > 0 ? `${result.uploaded} sent to Protohub` : "Nothing new to send");
    } catch (err: any) {
      setError(popProblem(`Could not send recordings: ${err?.message || "unknown problem"}. Check the internet and try again.`));
    } finally {
      setBusy(null);
    }
  };

  const [linking, setLinking] = useState<CallRecording | null>(null);

  const run = async (key: string, action: () => Promise<unknown>, failMessage: string) => {
    setBusy(key);
    try {
      await action();
      await refresh();
    } catch (err: any) {
      const message = `${failMessage}: ${err?.message || "unknown problem"}. Try again.`;
      setError(popProblem(message));
      onToast(message);
    } finally {
      setBusy(null);
    }
  };

  const togglePlay = async (rec: CallRecording) => {
    const audio = audioRef.current;
    if (player?.name === rec.name && audio) {
      if (audio.paused) void audio.play(); else audio.pause();
      return;
    }
    setBusy(`play:${rec.name}`);
    try {
      // The phone's own recording (both voices) when it saved one.
      const { base64, mimeType } = await CallRecorder.readRecording(rec.phoneFile ? { name: rec.name, phoneFile: true } : { name: rec.name });
      setPosition(0);
      setLength(rec.phoneFile?.seconds || rec.seconds);
      setPlayer({ name: rec.name, url: base64ToBlobUrl(base64, mimeType || "audio/mp4") });
    } catch (err: any) {
      setError(popProblem(`Could not play this recording: ${err?.message || "unknown problem"}. Use Send to hear it in another app.`));
    } finally {
      setBusy(null);
    }
  };

  const seek = (rec: CallRecording, fraction: number) => {
    const audio = audioRef.current;
    if (!audio || player?.name !== rec.name || !length) return;
    audio.currentTime = Math.max(0, Math.min(length, fraction * length));
  };

  const steps = useMemo(() => {
    const done = [status?.microphone, status?.phone, status?.callLog, status?.notifications, status?.accessibility].filter(Boolean).length;
    return { done, total: 5 };
  }, [status]);
  const ready = !!status && steps.done === steps.total;
  const recording = ready && !!status?.enabled;
  const totalSeconds = recordings.reduce((sum, r) => sum + r.seconds, 0);
  const entries = useMemo(() => parseLog(log), [log]);
  const problems = entries.filter((e) => e.tone === "bad").length;
  const sentCount = recordings.filter((r) => r.upload?.state === "uploaded").length;
  const waitingCount = recordings.filter((r) => !r.upload && !r.silent).length;
  const leader = me?.leader ?? false;

  if (!available) {
    return (
      <div className="w-full space-y-5 p-4 sm:p-6">
        <PageHeader />
        <NotOnThisDevice oldApp={inAndroidApp()} />
        {account.mine && account.play ? <MyCallsCard source={{ mine: account.mine, play: account.play }} /> : null}
      </div>
    );
  }

  return (
    <div className="w-full space-y-5 p-4 sm:p-6">
      <PageHeader />

      {error && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="flex-1">{error}</p>
          <button type="button" className="!min-h-0 text-rose-500 hover:text-rose-700" aria-label="Close" onClick={() => setError(null)}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* ── Status panel ─────────────────────────────── */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0B1520] via-[#10263b] to-[#14406a] p-5 text-white shadow-xl sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-[#1F8FE0]/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 left-10 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-4">
            <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
              {recording && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/30" />}
              <span className={`relative flex h-16 w-16 items-center justify-center rounded-full ring-4 ${recording ? "bg-emerald-500 ring-emerald-400/30" : ready ? "bg-amber-500 ring-amber-400/30" : "bg-white/10 ring-white/10"}`}>
                {recording ? <Waves className="h-7 w-7" /> : ready ? <Pause className="h-7 w-7" /> : <ShieldCheck className="h-7 w-7" />}
              </span>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-blue-200/80">This phone</p>
              <p className="mt-0.5 text-xl font-bold sm:text-2xl">
                {!status ? "Checking…" : recording ? "Recording every call" : ready ? "Recording paused" : `${steps.total - steps.done} set-up ${steps.total - steps.done === 1 ? "step" : "steps"} left`}
              </p>
              <p className="mt-0.5 text-sm text-blue-100/70">{status ? `${status.device} · Android ${status.androidVersion}` : " "}</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:min-w-[420px]">
            {[
              { label: "Recordings", value: String(recordings.length) },
              { label: "In Protohub", value: String(sentCount) },
              { label: "Total time", value: clock(totalSeconds) }
            ].map((stat) => (
              <div key={stat.label} className="rounded-2xl border border-white/10 bg-white/[0.06] px-3 py-3 backdrop-blur-sm">
                <p className="text-[11px] font-medium text-blue-100/70">{stat.label}</p>
                <p className="mt-0.5 truncate text-lg font-bold">{stat.value}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="space-y-5">
          {/* ── Set-up checklist ─────────────────────── */}
          <Card>
            <CardHead icon={ShieldCheck} title="Set up this phone" sub="Do every step once"
              right={<span className={`rounded-full px-2.5 py-1 text-xs font-bold ${ready ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>{steps.done} of {steps.total}</span>} />
            <div className="px-4 pt-3 sm:px-5">
              <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
                <div className="h-full rounded-full bg-gradient-to-r from-[#1F8FE0] to-emerald-500 transition-all duration-500" style={{ width: `${(steps.done / steps.total) * 100}%` }} />
              </div>
            </div>
            <ul className="space-y-2 p-4 sm:p-5">
              {SETUP_STEPS.map((s) => {
                const ok = !!status?.[s.key];
                const Icon = s.icon;
                return (
                  <li key={s.key} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors ${ok ? "border-emerald-100 bg-emerald-50/40" : "border-gray-200 bg-white"}`}>
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${ok ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}`}><Icon className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-gray-900">{s.label}</p>
                      <p className="text-xs text-gray-500">{s.why}</p>
                    </div>
                    {ok ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</span>
                    ) : (
                      <button type="button" disabled={busy !== null} onClick={() => run(`perm:${s.key}`, () => CallRecorder.requestAccess({ name: s.key }), `Could not ask for ${s.label}`)}
                        className="!min-h-0 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">Allow</button>
                    )}
                  </li>
                );
              })}
              <li className={`rounded-xl border px-3 py-2.5 ${status?.accessibility ? "border-emerald-100 bg-emerald-50/40" : "border-[#1F8FE0]/30 bg-blue-50/40"}`}>
                <div className="flex items-center gap-3">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${status?.accessibility ? "bg-emerald-100 text-emerald-700" : "bg-blue-100 text-[#1F8FE0]"}`}><Accessibility className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-gray-900">Switch on the recorder</p>
                    <p className="text-xs text-gray-500">In the phone's Accessibility settings</p>
                  </div>
                  {status?.accessibility ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</span>
                  ) : (
                    <button type="button" onClick={() => run("a11y", () => CallRecorder.openAccessibilitySettings(), "Could not open Accessibility settings")}
                      className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8]">Open <ChevronRight className="h-3.5 w-3.5" /></button>
                  )}
                </div>
                {!status?.accessibility && (
                  <div className="mt-3 space-y-2.5 border-t border-blue-100 pt-3 text-xs leading-relaxed text-gray-700">
                    <ol className="list-decimal space-y-1 pl-4">
                      <li>Open <strong>Installed apps</strong> or <strong>Downloaded apps</strong>.</li>
                      <li>Tap <strong>Protohub call recording</strong> and switch it on.</li>
                      <li>Come back to this page.</li>
                    </ol>
                    <div className="rounded-lg bg-white/80 p-2.5 ring-1 ring-blue-100">
                      <p>Switch grey, or it says <strong>Restricted setting</strong>? Tap <strong>App info</strong>, then the <strong>⋮</strong> menu at the top right, then <strong>Allow restricted settings</strong>. Try again.</p>
                      <button type="button" onClick={() => run("appinfo", () => CallRecorder.openAppInfo(), "Could not open app info")}
                        className="!min-h-0 mt-2 inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 font-bold text-gray-700">App info <ChevronRight className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>
                )}
              </li>
            </ul>
          </Card>

          {/* ── Keep it running (app 1.5) ─────────────── */}
          <KeepRunning status={status} busy={busy} run={run} />

          {/* ── The phone's own recorder: both voices (app 1.6) ── */}
          <PhoneRecorderCard status={status} busy={busy} run={run} recorder={CallRecorder} />

          {/* ── On / off ─────────────────────────────── */}
          <Card>
            <div className="flex items-center gap-4 p-4 sm:p-5">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${status?.enabled ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600"}`}>
                {status?.enabled ? <PhoneCall className="h-5 w-5" /> : <PhoneOff className="h-5 w-5" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-bold text-gray-900">Record my calls</p>
                <p className="text-xs text-gray-500">{status?.enabled ? (ready ? "Every phone call is recorded." : "On. Finish the set-up to start.") : leader ? "Paused. Calls are not recorded." : "Paused by your manager. Calls are not recorded."}</p>
              </div>
              {leader ? (
                <Switch on={!!status?.enabled} disabled={!status || busy !== null} label="Record my calls"
                  onChange={() => run("toggle", () => CallRecorder.setEnabled({ enabled: !status?.enabled }), "Could not change recording")} />
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-[11px] font-bold text-gray-600"><Lock className="h-3 w-3" /> Set by your manager</span>
              )}
            </div>
          </Card>

          {/* ── WhatsApp calls ───────────────────────── */}
          <WhatsAppCheck ok={status?.whatsAppOk} silent={status?.whatsAppSilent} />

          {/* ── Method ───────────────────────────────── */}
          <Card>
            <CardHead icon={Ear} title="How to record" sub="Can't hear the customer well? Pick the next one and call again." />
            <div className="grid grid-cols-2 gap-2.5 p-4 sm:p-5">
              {(status?.sources ?? []).map((name, i) => {
                const chosen = status?.source === i;
                const m = METHODS[name];
                return (
                  <button key={name} type="button" disabled={busy !== null}
                    onClick={() => !chosen && run(`source:${i}`, () => CallRecorder.setSource({ index: i }), "Could not change how calls are recorded")}
                    className={`!min-h-0 group relative rounded-xl border-2 p-3.5 text-left transition-all ${chosen ? "border-[#1F8FE0] bg-gradient-to-br from-blue-50 to-white shadow-sm" : "border-gray-200 bg-white hover:border-gray-300"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`flex h-5 w-5 items-center justify-center rounded-full border-2 ${chosen ? "border-[#1F8FE0] bg-[#1F8FE0]" : "border-gray-300"}`}>
                        {chosen && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                      </span>
                      {m?.badge && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">{m.badge}</span>}
                    </div>
                    <p className="mt-2.5 text-sm font-bold text-gray-900">{i + 1}. {m?.title ?? name}</p>
                    <p className="text-xs text-gray-500">{m?.hint ?? ""}</p>
                  </button>
                );
              })}
            </div>
          </Card>
          {leader && <PausePanel account={account} onToast={onToast} />}
          {linking && account.customerSearch && account.sendTo && (
            <CustomerPicker rec={linking} search={account.customerSearch} onClose={() => setLinking(null)}
              onPick={async (target, label) => {
                await account.sendTo!(linking, target);
                setLinking(null);
                await refresh();
                onToast(`Call added to ${label}. Next time this number calls, it is added by itself.`);
              }} />
          )}
        </div>

        <div className="min-w-0 space-y-5">
          {account.mine && account.play ? <MyCallsCard source={{ mine: account.mine, play: account.play }} /> : null}

          {/* ── Recordings ───────────────────────────── */}
          <Card>
            <CardHead icon={Headphones} title="Recordings" sub="Customer calls go to their order or cart. Other calls stay on this phone."
              right={
                <button type="button" disabled={busy !== null} onClick={() => void sendNow()}
                  className="!min-h-0 inline-flex items-center gap-1.5 rounded-lg bg-[#1F8FE0] px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">
                  <CloudUpload className="h-3.5 w-3.5" />{busy === "sync" ? "Sending…" : waitingCount > 0 ? `Send now (${waitingCount})` : "Send now"}
                </button>
              } />
            {lastSync && lastSync.failed === 0 && (
              <p className="mx-4 mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 sm:mx-5">
                {lastSync.uploaded} sent · {lastSync.kept} not customers (kept on phone){lastSync.waiting ? ` · ${lastSync.waiting} still waiting` : ""}
              </p>
            )}
            {recordings.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-12 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-[#1F8FE0]"><PhoneCall className="h-7 w-7" /></span>
                <p className="mt-3 text-sm font-bold text-gray-900">No recordings yet</p>
                <p className="mt-1 max-w-xs text-xs text-gray-500">Make or take a phone call. Talk for 30 seconds, hang up, and the recording appears here.</p>
              </div>
            ) : (
              <ul className="space-y-2.5 p-4 sm:p-5">
                {recordings.map((rec) => {
                  const d = describe(rec);
                  const active = player?.name === rec.name;
                  const isPlaying = active && playing;
                  const progress = active && length ? Math.min(100, (position / length) * 100) : 0;
                  return (
                    <li key={rec.name} className={`rounded-xl border p-3 transition-all ${active ? "border-[#1F8FE0]/40 bg-blue-50/40 shadow-sm" : "border-gray-200 bg-white"}`}>
                      <div className="flex items-center gap-3">
                        <button type="button" aria-label={isPlaying ? "Pause" : "Play"} disabled={busy === `play:${rec.name}`} onClick={() => togglePlay(rec)}
                          className="!min-h-0 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white shadow-md transition hover:scale-105 disabled:opacity-60"
                          style={{ background: `linear-gradient(135deg, ${BRAND}, #1565a8)` }}>
                          {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-1.5 truncate text-sm font-bold text-gray-900">
                            {rec.direction === "out" ? <PhoneOutgoing className="h-3.5 w-3.5 shrink-0 text-gray-400" /> : rec.direction === "in" ? <PhoneIncoming className="h-3.5 w-3.5 shrink-0 text-gray-400" /> : null}
                            <span className="truncate">{rec.phone ? `${rec.phone} · ` : ""}{d.day} · {d.time}</span>
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-gray-500">
                            <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5"><Clock className="h-3 w-3" />{clock(rec.seconds)}</span>
                            <span className="rounded-md bg-gray-100 px-1.5 py-0.5">{kb(rec.bytes)}</span>
                            {rec.app === "whatsapp" && <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700">WhatsApp</span>}
                            {rec.phoneFile
                              ? <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700"><AudioLines className="h-3 w-3" />Phone recorder · both voices</span>
                              : d.method && <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[#1565a8]">{methodTitle(d.method)}</span>}
                            {rec.headset && <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-amber-700"><Headphones className="h-3 w-3" />{rec.headset === "bluetooth" ? "Bluetooth headset" : "Wired headset"}</span>}
                            <UploadChip rec={rec} callLogAllowed={!!status?.callLog} />
                          </div>
                          {rec.headset && !rec.phoneFile && (
                            <p className="mt-1.5 text-[11px] leading-snug text-amber-800">On a headset Protohub hears only you. Switch on your phone's automatic call recording (in "Record both voices" above) so the customer is recorded too.</p>
                          )}
                          {rec.upload?.state === "not_customer" && !rec.silent && account.customerSearch && (
                            <button type="button" onClick={() => setLinking(rec)}
                              className="!min-h-0 mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-[#1F8FE0]">
                              <UserSearch className="h-3.5 w-3.5" /> Add to a customer
                            </button>
                          )}
                        </div>
                        <button type="button" aria-label="Send recording" onClick={() => run(`send:${rec.name}`, () => CallRecorder.shareRecording({ name: rec.name }), "Could not send the recording")}
                          className="!min-h-0 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-600 transition hover:border-[#1F8FE0] hover:text-[#1F8FE0]"><Send className="h-4 w-4" /></button>
                        <button type="button" aria-label="Delete recording"
                          onClick={async () => {
                            if (!await askConfirm("Delete this recording from this phone? It cannot be brought back.")) return;
                            if (active) { audioRef.current?.pause(); setPlayer(null); }
                            void run(`del:${rec.name}`, () => CallRecorder.deleteRecording({ name: rec.name }), "Could not delete the recording");
                          }}
                          className="!min-h-0 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-400 transition hover:border-rose-300 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                      </div>
                      {active && (
                        <div className="mt-3 flex items-center gap-2.5">
                          <span className="w-9 text-right text-[11px] font-semibold tabular-nums text-gray-500">{clock(position)}</span>
                          <button type="button" aria-label="Jump to a point in the recording"
                            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seek(rec, (e.clientX - r.left) / r.width); }}
                            className="!min-h-0 relative h-2 flex-1 overflow-hidden rounded-full bg-gray-200">
                            <span className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#1F8FE0] to-[#5bb4f0] transition-[width] duration-200" style={{ width: `${progress}%` }} />
                          </button>
                          <span className="w-9 text-[11px] font-semibold tabular-nums text-gray-500">{clock(length)}</span>
                          <Volume2 className="h-4 w-4 text-gray-400" />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {player && (
              <audio ref={audioRef} src={player.url} autoPlay className="hidden"
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                onEnded={() => { setPlaying(false); setPosition(0); }}
                onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) setLength(e.currentTarget.duration); }}
                onError={() => { setPlaying(false); setError(popProblem("This recording could not be played here. Use Send to hear it in another app.")); }} />
            )}
          </Card>

          {/* ── Activity ─────────────────────────────── */}
          <Card>
            <CardHead icon={Clock} title="What happened" sub="Send a screenshot of this with your recordings"
              right={problems > 0
                ? <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700"><AlertTriangle className="h-3.5 w-3.5" />{problems}</span>
                : undefined} />
            {entries.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-gray-500">Nothing yet. Make a test call.</p>
            ) : (
              <div className="p-4 sm:p-5">
                <ol className="relative space-y-3 border-l-2 border-gray-100 pl-5">
                  {(showAllLog ? entries : entries.slice(0, 12)).map((e, i) => (
                    <li key={`${e.time}-${i}`} className="relative">
                      <span className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full ring-4 ring-white ${TONE_DOT[e.tone]}`} />
                      <p className={`text-sm ${e.tone === "bad" ? "font-semibold text-rose-700" : "text-gray-800"}`}>{e.text}</p>
                      <p className="text-[11px] text-gray-400">{e.time}</p>
                    </li>
                  ))}
                </ol>
                <div className="mt-4 flex flex-wrap gap-2">
                  {entries.length > 12 && (
                    <button type="button" onClick={() => setShowAllLog((v) => !v)} className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-bold text-gray-700">
                      {showAllLog ? "Show less" : `Show all ${entries.length}`}
                    </button>
                  )}
                  <button type="button" onClick={() => run("clearlog", () => CallRecorder.clearLog(), "Could not clear the list")}
                    className="!min-h-0 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-bold text-gray-500">Clear</button>
                </div>
              </div>
            )}
          </Card>

          {/* ── How to test ──────────────────────────── */}
          <Card className="p-4 sm:p-5">
            <p className="text-[15px] font-bold text-gray-900">How to test</p>
            <ol className="mt-3 space-y-2.5">
              {[
                "Call someone and talk for 30 seconds with the phone at your ear.",
                "Make a second call on speaker.",
                "Play both. Can you hear both people clearly?",
                "Customer quiet? Pick the next way to record and try again.",
                "Call a customer: a minute after you hang up, the recording shows \"In Protohub\" and is on their order.",
                "Open WhatsApp from a customer's order and make a WhatsApp call. Check the WhatsApp calls card says \"Recorded with sound\"."
              ].map((text, i) => (
                <li key={text} className="flex gap-3 text-sm text-gray-700">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-[#1F8FE0]">{i + 1}</span>
                  <span className="pt-0.5">{text}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </div>
  );
}

// Phones like Tecno, Infinix, itel and Xiaomi close apps in the background to
// save battery, which switches the recorder off without anyone noticing.
/**
 * App 1.6 (Bright, 7 Dec 2026): Android lets no app record the customer's voice
 * from the call on many phones, but the phone's OWN Phone app can. Switched on
 * once, it records every call; Protohub finds that recording after each call
 * and sends it (both voices) instead of its own microphone recording.
 */
function PhoneRecorderCard({ status, busy, run, recorder }: {
  status: CallRecorderStatus | null; busy: string | null; run: (key: string, action: () => Promise<unknown>, failMessage: string) => Promise<void>;
  recorder: Recorder;
}) {
  const CallRecorder = recorder;
  const [found, setFound] = useState<PhoneFile[] | null>(null);
  const [confirmed, setConfirmed] = useState(autoRecordDone());
  const [opened, setOpened] = useState(false);
  const allowed = !!status?.phoneRecordings;
  useEffect(() => {
    if (!allowed) return;
    CallRecorder.listPhoneRecordings().then((r) => setFound(r.recordings)).catch(() => setFound([]));
  }, [allowed, status]);
  if (!status || typeof status.phoneRecordings !== "boolean") return null;
  const brandKey = (status.brand || status.device.split(" ")[0] || "").toLowerCase();
  const brand = BRAND_NAMES[brandKey] ?? "";
  const newest = found?.[0] ?? null;
  const autoOk = !!newest || confirmed;
  const done = (allowed ? 1 : 0) + (autoOk ? 1 : 0);
  return (
    <Card>
      <CardHead icon={AudioLines} title="Record both voices" sub={`${brand ? `Your ${brand}` : "Your phone"} records the customer clearly. Protohub sends that recording.`}
        right={<span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${done === 2 ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>{done} of 2</span>} />
      <ul className="space-y-2 p-4 sm:p-5">
        <li className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${allowed ? "border-emerald-100 bg-emerald-50/40" : "border-gray-200 bg-white"}`}>
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${allowed ? "bg-emerald-100 text-emerald-700" : "bg-amber-50 text-amber-600"}`}><FolderOpen className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-gray-900">Allow music and audio</p>
            <p className="text-xs text-gray-500">So Protohub can find the phone's call recordings. Only customer calls are sent.</p>
          </div>
          {allowed ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</span>
          ) : (
            <button type="button" disabled={busy !== null} onClick={() => run("perm:phoneRecordings", () => CallRecorder.requestAccess({ name: "phoneRecordings" }), "Could not ask for music and audio")}
              className="!min-h-0 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">Allow</button>
          )}
        </li>
        <li className={`rounded-xl border px-3 py-2.5 ${autoOk ? "border-emerald-100 bg-emerald-50/40" : "border-gray-200 bg-white"}`}>
          <div className="flex items-center gap-3">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${autoOk ? "bg-emerald-100 text-emerald-700" : "bg-amber-50 text-amber-600"}`}><PhoneCall className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-gray-900">Record every call automatically</p>
              <p className="text-xs text-gray-500">{newest ? `Working: last phone recording ${describeTime(newest.savedAt)}` : "Switch it on once in the Phone app. No tapping on each call."}</p>
            </div>
            {autoOk ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</span>
            ) : opened ? (
              <button type="button" onClick={() => { setAutoRecordDone(true); setConfirmed(true); }}
                className="!min-h-0 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-sm">I switched it on</button>
            ) : (
              <button type="button" disabled={busy !== null} onClick={() => run("callsettings", async () => { await CallRecorder.openCallSettings(); setOpened(true); }, "Could not open the Phone app's settings")}
                className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">Open <ChevronRight className="h-3.5 w-3.5" /></button>
            )}
          </div>
          {!newest && (
            <div className="mt-3 space-y-1.5 border-t border-gray-100 pt-3 text-xs leading-relaxed text-gray-700">
              <p><strong>{brand ? `On your ${brand}:` : "How:"}</strong> {autoRecordHow(brandKey)}</p>
              <p className="text-gray-500">Then make one call. When the phone's recording shows here, this step ticks itself.</p>
            </div>
          )}
          {newest && newest.folder && <p className="mt-2 text-[11px] text-gray-500">Saved in {newest.folder}</p>}
        </li>
      </ul>
    </Card>
  );
}

function describeTime(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
  return d.toDateString() === today.toDateString() ? `today ${time}` : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}

function KeepRunning({ status, busy, run }: {
  status: CallRecorderStatus | null;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>, failMessage: string) => Promise<void>;
}) {
  const [autoDone, setAutoDone] = useState(autostartDone());
  const [opened, setOpened] = useState(false);
  if (!status) return null;
  const oldApp = typeof status.batteryOk !== "boolean";
  const brandKey = (status.brand || status.device.split(" ")[0] || "").toLowerCase();
  const brand = BRAND_NAMES[brandKey] ?? "";
  const howTo = AUTOSTART_HOW[brandKey] ?? "Find Protohub and switch on Auto-start or \"Allow background activity\". If you only see App info, tap Battery and pick \"Unrestricted\".";
  const done = (oldApp ? 0 : status.batteryOk ? 1 : 0) + (autoDone ? 1 : 0);
  return (
    <Card>
      <CardHead icon={Power} title="Keep the recorder running" sub={`So ${brand ? `your ${brand}` : "the phone"} does not switch it off to save battery`}
        right={<span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${done === 2 ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{done} of 2</span>} />
      <ul className="space-y-2 p-4 sm:p-5">
        <li className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${status.batteryOk ? "border-emerald-100 bg-emerald-50/40" : "border-gray-200 bg-white"}`}>
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${status.batteryOk ? "bg-emerald-100 text-emerald-700" : "bg-amber-50 text-amber-600"}`}><BatteryCharging className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-gray-900">No battery limits</p>
            <p className="text-xs text-gray-500">{oldApp ? "Update the Protohub app to do this step" : "Tap Allow on the message that opens"}</p>
          </div>
          {status.batteryOk ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</span>
          ) : oldApp ? (
            <a href="https://raw.githubusercontent.com/Mr-B042/Protohub/main/public/protohub.apk" target="_blank" rel="noopener noreferrer" className="!min-h-0 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm">Update</a>
          ) : (
            <button type="button" disabled={busy !== null} onClick={() => run("battery", () => CallRecorder.askBatteryExemption(), "Could not open battery settings")}
              className="!min-h-0 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">Allow</button>
          )}
        </li>
        <li className={`rounded-xl border px-3 py-2.5 ${autoDone ? "border-emerald-100 bg-emerald-50/40" : "border-gray-200 bg-white"}`}>
          <div className="flex items-center gap-3">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${autoDone ? "bg-emerald-100 text-emerald-700" : "bg-amber-50 text-amber-600"}`}><Power className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-gray-900">Auto-start</p>
              <p className="text-xs text-gray-500">Lets the recorder start again after the phone restarts</p>
            </div>
            {autoDone ? (
              <button type="button" onClick={() => { setAutostartDone(false); setAutoDone(false); }}
                className="!min-h-0 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check className="h-3.5 w-3.5" /> Done</button>
            ) : oldApp ? null : (
              <button type="button" disabled={busy !== null} onClick={() => run("autostart", async () => { await CallRecorder.openAutoStart(); setOpened(true); }, "Could not open the auto-start screen")}
                className="!min-h-0 inline-flex items-center gap-1 rounded-lg bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#1873b8] disabled:opacity-50">Open <ChevronRight className="h-3.5 w-3.5" /></button>
            )}
          </div>
          {!autoDone && !oldApp && (
            <div className="mt-3 space-y-2 border-t border-gray-100 pt-3 text-xs leading-relaxed text-gray-700">
              <p>{howTo}</p>
              <button type="button" disabled={!opened} onClick={() => { setAutostartDone(true); setAutoDone(true); }}
                className="!min-h-0 inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-bold text-emerald-700 disabled:opacity-40">
                <Check className="h-3.5 w-3.5" /> I've switched it on
              </button>
              {!opened && <p className="text-[11px] text-gray-400">Tap Open first.</p>}
            </div>
          )}
        </li>
      </ul>
    </Card>
  );
}

/**
 * A call whose number is on no order or cart (the customer called from a third
 * number). The rep finds the customer and puts the call on them; Protohub then
 * remembers the number for that customer.
 */
function CustomerPicker({ rec, search, onPick, onClose }: {
  rec: CallRecording;
  search: (q: string) => Promise<CallCustomerOption[]>;
  onPick: (target: { orderId?: string; cartId?: string }, label: string) => Promise<void>;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<CallCustomerOption[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      setError("");
      search(q).then((r) => { if (live) setResults(r); }).catch((err) => { if (live) setError(`Search did not work: ${err?.message || "try again"}.`); });
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, search]);
  const pick = async (o: CallCustomerOption) => {
    setSaving(o.id);
    setError("");
    try {
      await onPick(o.kind === "order" ? { orderId: o.id } : { cartId: o.id }, `${o.customer || "the customer"}'s ${o.kind}`);
    } catch (err: any) {
      setError(popProblem(`The call was not added: ${err?.message || "unknown problem"}. Check the internet and try again.`));
      setSaving(null);
    }
  };
  const d = describe(rec);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !saving && onClose()}>
      <div className="max-h-[85vh] w-full max-w-lg overflow-hidden rounded-t-3xl bg-white shadow-xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 p-4">
          <div>
            <p className="text-[15px] font-bold text-gray-900">Which customer was this?</p>
            <p className="text-xs text-gray-500">{rec.phone ? `${rec.phone} · ` : rec.app === "whatsapp" ? "WhatsApp, no number shown · " : ""}{d.day} {d.time} · {clock(rec.seconds)}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="!min-h-0 rounded-lg p-1 text-gray-400"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer name or any of their numbers"
              className="w-full rounded-xl border border-gray-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-[#1F8FE0]" />
          </div>
          <p className="mt-2 text-[11px] text-gray-500">Your orders and carts from the last 90 days. Protohub remembers this number for the customer you pick.</p>
          {error && <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>}
        </div>
        <ul className="max-h-[50vh] overflow-y-auto border-t border-gray-100">
          {results === null && !error ? <li className="p-4 text-sm text-gray-500">Looking…</li> : null}
          {results?.length === 0 ? <li className="p-4 text-sm text-gray-500">No order or cart found. Try the name, or another number they gave.</li> : null}
          {results?.map((o) => (
            <li key={`${o.kind}:${o.id}`}>
              <button type="button" disabled={saving !== null} onClick={() => void pick(o)}
                className="!min-h-0 flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-blue-50/50 disabled:opacity-60">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${o.kind === "order" ? "bg-blue-50 text-[#1F8FE0]" : "bg-amber-50 text-amber-600"}`}>
                  {o.kind === "order" ? <Check className="h-4 w-4" /> : <ShoppingCart className="h-4 w-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-gray-900">{o.customer || "No name"} <span className="font-normal text-gray-400">· {o.kind === "order" ? `Order ${o.id}` : "Cart"}</span></span>
                  <span className="block truncate text-[11px] text-gray-500">{o.phone}{o.whatsapp && o.whatsapp !== o.phone ? ` · WhatsApp ${o.whatsapp}` : ""}{o.product ? ` · ${o.product}` : ""}{o.status ? ` · ${o.status}` : ""}</span>
                </span>
                {saving === o.id ? <span className="text-xs font-semibold text-[#1F8FE0]">Adding…</span> : <ChevronRight className="h-4 w-4 text-gray-300" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
