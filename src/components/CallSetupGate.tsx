// Strict call recording setup (Bright, 7 Dec 2026).
// A rep the Owner turned Call Recording on for cannot use the Protohub Android
// app until every step is done: the whole app is covered by this checklist.
// If a step is switched off later, the lock comes back. On a computer or web
// browser (which cannot record calls) the rep sees a red reminder instead.
// A leader can pause recording for a rep (Call Recording page) to lift the lock.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Lock, Smartphone } from "lucide-react";
import { callRecordingsApi } from "../lib/api";
import {
  AUTOSTART_HOW, BRAND_NAMES, CallRecorder, autoRecordDone, autoRecordHow, autostartDone, callRecorderAvailable, inAndroidApp, setAutoRecordDone, setAutostartDone,
  type CallRecorderStatus
} from "../lib/call-recorder";
import { useProblemPopup } from "../lib/problem-popup";

type Me = Awaited<ReturnType<typeof callRecordingsApi.me>>;
type Step = { key: string; title: string; why: string; done: boolean; button: string; act: () => Promise<unknown> };

/** Every step the recorder needs, in the order a rep should do them. */
type Recorder = Pick<typeof CallRecorder, "getStatus" | "requestAccess" | "openAccessibilitySettings" | "setEnabled" | "askBatteryExemption" | "openAutoStart">
  & Partial<Pick<typeof CallRecorder, "listPhoneRecordings" | "openCallSettings">>;

/** autoRecord: the phone's own recorder is on (a recording of it was found, or the rep confirmed). */
export function setupSteps(status: CallRecorderStatus, autostart: boolean, openedAutostart: boolean, CallRecorder: Recorder,
  autoRecord = true, openedCallSettings = false): Step[] {
  const brandKey = (status.brand || status.device.split(" ")[0] || "").toLowerCase();
  const brand = BRAND_NAMES[brandKey] ?? "";
  const steps: Step[] = [
    { key: "microphone", title: "Allow the microphone", why: "So the call can be heard.", done: status.microphone, button: "Allow",
      act: () => CallRecorder.requestAccess({ name: "microphone" }) },
    { key: "phone", title: "Allow phone calls", why: "So Protohub knows when a call starts and ends.", done: status.phone, button: "Allow",
      act: () => CallRecorder.requestAccess({ name: "phone" }) },
    { key: "callLog", title: "Allow call history", why: "So each call goes to the right customer.", done: status.callLog !== false, button: "Allow",
      act: () => CallRecorder.requestAccess({ name: "callLog" }) },
    { key: "notifications", title: "Allow notifications", why: "Android needs this to keep the recorder running.", done: status.notifications, button: "Allow",
      act: () => CallRecorder.requestAccess({ name: "notifications" }) },
    { key: "accessibility", title: "Switch on the recorder", why: "In Accessibility, open Protohub and switch it on.", done: status.accessibility, button: "Open",
      act: () => CallRecorder.openAccessibilitySettings() },
    { key: "enabled", title: "Turn recording on", why: "Recording is switched off in this app.", done: status.enabled, button: "Turn on",
      act: () => CallRecorder.setEnabled({ enabled: true }) }
  ];
  if (typeof status.batteryOk === "boolean") {
    steps.push({ key: "battery", title: "Remove battery limits", why: `So ${brand ? `your ${brand}` : "the phone"} does not stop the recorder.`, done: status.batteryOk,
      button: "Allow", act: () => CallRecorder.askBatteryExemption() });
    steps.push({ key: "autostart", title: "Allow auto-start", why: AUTOSTART_HOW[brandKey] ?? "Find Protohub and switch on Auto-start or \"Allow background activity\".",
      done: autostart, button: openedAutostart ? "I have allowed it" : "Open", act: async () => { /* handled by the gate */ } });
  }
  // App 1.6 (Bright, 7 Dec 2026): the phone's own recorder hears the customer; Protohub sends its file.
  if (typeof status.phoneRecordings === "boolean") {
    steps.push({ key: "phoneRecordings", title: "Allow music and audio", why: "So Protohub can find the phone's call recordings (both voices).", done: status.phoneRecordings,
      button: "Allow", act: () => CallRecorder.requestAccess({ name: "phoneRecordings" }) });
    steps.push({ key: "autoRecord", title: "Record every call automatically", why: autoRecordHow(brandKey),
      done: autoRecord, button: openedCallSettings ? "I switched it on" : "Open", act: async () => { /* handled by the gate */ } });
  }
  return steps;
}

const RECHECK_LOCKED_MS = 10_000;
const RECHECK_OPEN_MS = 5 * 60_000;
const ME_EVERY_MS = 10 * 60_000;
const WEB_RECHECK_MS = 20_000;
// Short link for typing on a phone; vercel.json sends it to the app file (the website build drops the .apk).
const APK_URL = "https://app.protoolshardwareventures.com.ng/protohub.apk";

/** The props are for the design preview only; the app passes none. */
export function CallSetupGate({ android = inAndroidApp(), hasRecorder = callRecorderAvailable(), recorder = CallRecorder, loadMeFn = callRecordingsApi.me }: {
  android?: boolean; hasRecorder?: boolean; recorder?: Recorder; loadMeFn?: () => Promise<Me>;
} = {}) {
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<CallRecorderStatus | null>(null);
  const [autostart, setAutostart] = useState(autostartDone());
  const [openedAutostart, setOpenedAutostart] = useState(false);
  const [autoRecordConfirmed, setAutoRecordConfirmed] = useState(autoRecordDone());
  const [phoneRecordingSeen, setPhoneRecordingSeen] = useState(false);
  const [openedCallSettings, setOpenedCallSettings] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  useProblemPopup(error);
  const meAt = useRef(0);

  const loadMe = useCallback(async () => {
    try { setMe(await loadMeFn()); meAt.current = Date.now(); }
    catch { /* offline or not allowed: never lock on a failed check */ }
  }, [loadMeFn]);
  const loadStatus = useCallback(async () => {
    if (!hasRecorder) return;
    try {
      const next = await recorder.getStatus();
      setStatus(next);
      // A phone recording from the last 7 days proves its auto-record is on.
      if (next.phoneRecordings && recorder.listPhoneRecordings) {
        const found = await recorder.listPhoneRecordings().catch(() => null);
        if (found) setPhoneRecordingSeen(found.recordings.length > 0);
      }
    } catch { /* keep the last status */ }
  }, [hasRecorder, recorder]);

  useEffect(() => { void loadMe(); void loadStatus(); }, [loadMe, loadStatus]);

  const steps = status ? setupSteps(status, autostart, openedAutostart, recorder, phoneRecordingSeen || autoRecordConfirmed, openedCallSettings) : [];
  const missing = steps.filter((s) => !s.done);
  const locked = android && !!me?.mustRecord && (!hasRecorder || (status !== null && missing.length > 0));
  // Computer / phone browser (cannot record calls): locked too, until the rep's
  // Android phone has checked in today with the recorder working (Bright, 7 Dec
  // 2026: "strict, no manoeuvre"). The phone checks in each time the app is opened.
  const lagosToday = new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);
  const phoneToday = !!me?.phone && new Date(Date.parse(me.phone.checkedAt) + 60 * 60_000).toISOString().slice(0, 10) === lagosToday;
  const webLocked = !android && !!me?.mustRecord && (!phoneToday || me?.phone?.health === "off");

  // Back from Android settings: check again at once. While locked, check often.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== "visible") return;
      void loadStatus();
      if (webLocked || Date.now() - meAt.current > ME_EVERY_MS) void loadMe();
    };
    document.addEventListener("visibilitychange", again);
    const t = window.setInterval(again, locked ? RECHECK_LOCKED_MS : webLocked ? WEB_RECHECK_MS : RECHECK_OPEN_MS);
    return () => { document.removeEventListener("visibilitychange", again); window.clearInterval(t); };
  }, [locked, webLocked, loadMe, loadStatus]);

  const act = async (step: Step) => {
    setBusy(step.key);
    setError("");
    try {
      if (step.key === "autostart") {
        if (openedAutostart) { setAutostartDone(true); setAutostart(true); }
        else { await recorder.openAutoStart(); setOpenedAutostart(true); }
      } else if (step.key === "autoRecord") {
        if (openedCallSettings || !recorder.openCallSettings) { setAutoRecordDone(true); setAutoRecordConfirmed(true); }
        else { await recorder.openCallSettings(); setOpenedCallSettings(true); }
      } else {
        await step.act();
      }
      await loadStatus();
    } catch (err: any) {
      setError(`That did not open: ${err?.message || "unknown problem"}. Try again, or ask your manager for help.`);
    } finally {
      setBusy(null);
    }
  };

  // Computer / phone browser: the whole of Protohub waits for the phone.
  if (!android) {
    if (!webLocked || !me) return null;
    const off = me.phone?.health === "off";
    return (
      <div className="fixed inset-0 z-[200] overflow-y-auto bg-[#F5F7FB]" role="dialog" aria-modal="true" aria-label="Set up call recording on your phone first">
        <div className="mx-auto w-full max-w-xl px-4 pb-10 pt-10">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-rose-600"><Lock className="h-6 w-6" /></span>
            <div>
              <p className="text-lg font-bold text-gray-900">{off ? "Your call recorder is off" : "Set up call recording on your phone first"}</p>
              <p className="text-xs text-gray-500">Protohub opens here as soon as your Android phone's recorder is working today.</p>
            </div>
          </div>
          {off ? (
            <div className="mt-5 rounded-2xl border border-rose-100 bg-white p-4 text-sm text-gray-700 shadow-sm">
              <p className="font-bold text-gray-900">What your phone shows</p>
              <ul className="mt-1 list-disc pl-5">{me.phone!.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              <p className="mt-2">Open the Protohub app on your phone and finish the red steps.</p>
            </div>
          ) : (
            <ol className="mt-5 space-y-2">
              {[
                me.phone ? "Open the Protohub app on your Android phone." : <>On your Android phone, open <span className="break-all font-semibold text-[#1F8FE0]">{APK_URL}</span> and install the Protohub app.</>,
                me.phone ? "If it asks, finish every call recording step." : "Open the app and sign in with your Protohub email and password.",
                me.phone ? "Come back here: Protohub opens by itself." : "Finish every call recording step on the screen (about 2 minutes). Then come back here."
              ].map((text, n) => (
                <li key={n} className="flex items-start gap-3 rounded-2xl border border-gray-100 bg-white p-3 text-sm text-gray-700 shadow-sm">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-[#1F8FE0]">{n + 1}</span>
                  <span className="pt-1">{text}</span>
                </li>
              ))}
            </ol>
          )}
          <button type="button" onClick={() => void loadMe()} className="!min-h-0 mt-4 rounded-xl bg-[#1F8FE0] px-4 py-2.5 text-sm font-bold text-white">Check again</button>
          <p className="mt-5 text-[11px] text-gray-500">Your manager turned on call recording for you, so Protohub only works while your phone records your calls. A work day with the recorder off for 1 hour or more is a ₦500 fine. If your phone cannot do it (for example an iPhone), ask your manager: they can pause recording for you.</p>
        </div>
      </div>
    );
  }
  if (!locked) return null;

  const doneCount = steps.length - missing.length;
  return (
    <div className="fixed inset-0 z-[200] overflow-y-auto bg-[#F5F7FB]" role="dialog" aria-modal="true" aria-label="Finish call recording setup">
      <div className="mx-auto w-full max-w-lg px-4 pb-10 pt-[max(1.5rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-rose-600"><Lock className="h-6 w-6" /></span>
          <div>
            <p className="text-lg font-bold text-gray-900">Finish call recording setup</p>
            <p className="text-xs text-gray-500">Protohub opens again when every step is done.</p>
          </div>
        </div>

        {!hasRecorder ? (
          <div className="mt-5 rounded-2xl border border-gray-100 bg-white p-4 text-sm text-gray-700 shadow-sm">
            <p className="flex items-center gap-2 font-bold text-gray-900"><Smartphone className="h-4 w-4 text-[#1F8FE0]" /> Update the Protohub app</p>
            <p className="mt-1">This app is too old to record calls. Install the latest Protohub app, then open it again.</p>
            <a href={APK_URL} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex rounded-xl bg-[#1F8FE0] px-4 py-2.5 text-sm font-bold text-white">Download the latest app</a>
          </div>
        ) : (
          <>
            <div className="mt-5 h-2 overflow-hidden rounded-full bg-gray-200">
              <span className="block h-full rounded-full bg-[#1F8FE0] transition-[width]" style={{ width: `${steps.length ? (doneCount / steps.length) * 100 : 0}%` }} />
            </div>
            <p className="mt-1.5 text-xs font-semibold text-gray-500">{doneCount} of {steps.length} done</p>
            {error && <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>}
            <ul className="mt-3 space-y-2">
              {steps.map((step) => (
                <li key={step.key} className={`flex items-center gap-3 rounded-2xl border bg-white p-3 shadow-sm ${step.done ? "border-emerald-100" : "border-rose-100"}`}>
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${step.done ? "bg-emerald-50 text-emerald-600" : "bg-rose-50 text-rose-600"}`}>
                    {step.done ? <Check className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-gray-900">{step.title}</span>
                    {!step.done && <span className="block text-[11px] text-gray-500">{step.why}</span>}
                  </span>
                  {!step.done && (
                    <button type="button" disabled={busy !== null} onClick={() => void act(step)}
                      className="!min-h-0 shrink-0 rounded-xl bg-[#1F8FE0] px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60">
                      {busy === step.key ? "…" : step.button}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="mt-5 text-[11px] text-gray-500">Your manager turned on call recording for you. A work day with the recorder off for 1 hour or more is a ₦500 fine. If a step will not work on this phone, ask your manager: they can pause recording for you while it is sorted out.</p>
      </div>
    </div>
  );
}
