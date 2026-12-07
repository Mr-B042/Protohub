import { auth } from "./auth";
import { callRecordingsApi } from "./api";
import { CallRecorder, autostartDone, callRecorderAvailable, type CallRecorderStatus, type CallRecording } from "./call-recorder";

// Sends finished call recordings from the phone to Protohub (Bright, 6 Dec 2026).
// Customers only: the server checks the number against orders and carts, and a
// call to anyone else is marked "stays on this phone" and never uploaded.
// A rep cannot turn recording off; a leader's pause from Protohub is applied here.

export type CallSyncResult = { uploaded: number; kept: number; waiting: number; failed: number; lastError: string };

type Recorder = typeof CallRecorder;

// A file still being written keeps changing; leave it until the call is over.
const SETTLE_MS = 20_000;
let running: Promise<CallSyncResult> | null = null;
// The phone tells Protohub it is alive and how the recorder is set up, so
// leaders see a recorder that is off (Call Listening › Phones) and get an alert.
const CHECKIN_MS = 5 * 60_000;
let lastCheckin = 0;
const RECHECK_MS = 3 * 86_400_000;
// App 1.6: the phone's own recorder saves its file a moment after the call; wait
// this long for it before sending Protohub's own recording instead.
const PHONE_FILE_WAIT_MS = 3 * 60_000;
const rechecked = new Set<string>();

function base64ToBlob(base64: string, type: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

async function putFile(url: string, blob: Blob, type: string) {
  // x-upsert true: a retry after a dropped connection replaces the half-sent file.
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "true" }, body: blob });
  if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
}

function methodOf(name: string) {
  const m = name.match(/_([A-Z_]+)\.m4a$/);
  if (!m) return undefined;
  // WhatsApp calls are marked so the order shows "WhatsApp call".
  return name.startsWith("wa_") ? `WHATSAPP_${m[1]}` : m[1];
}

function withHeadset(method: string | undefined, headset: CallRecording["headset"]) {
  return headset && method ? `${method}_HEADSET` : method;
}

async function sendOne(recorder: Recorder, rec: CallRecording, device: string, target?: { orderId?: string; cartId?: string }): Promise<"uploaded" | "kept"> {
  const phone = rec.phone ?? "";
  if (!phone && !target) {
    // A hidden number cannot belong to an order or cart.
    await recorder.markUploaded({ name: rec.name, state: "not_customer" });
    return "kept";
  }
  // The phone's own recording has both voices: send it instead of ours (app 1.6).
  const pf = rec.phoneFile;
  const answer = await callRecordingsApi.startUpload({
    clientKey: rec.name,
    phone: phone || "unknown",
    ...(target ?? {}),
    direction: rec.direction === "in" || rec.direction === "out" ? rec.direction : null,
    startedAt: new Date(rec.startedAt ?? rec.savedAt).toISOString(),
    seconds: Math.max(0, Math.round(pf?.seconds || rec.seconds)),
    bytes: Math.max(1, pf?.bytes || rec.bytes),
    // "_HEADSET" marks a call made on a headset (app 1.7), so leaders know why it may be quiet.
    method: withHeadset(pf ? "PHONE_RECORDER" : methodOf(rec.name), rec.headset),
    ...(pf?.mimeType ? { mimeType: pf.mimeType } : {}),
    device
  });
  if ("skip" in answer) {
    await recorder.markUploaded({ name: rec.name, state: "not_customer" });
    return "kept";
  }
  if ("already" in answer) {
    await recorder.markUploaded({ name: rec.name, state: "uploaded", orderId: answer.orderId ?? "", cartId: answer.cartId ?? "" });
    return "uploaded";
  }
  const file = await recorder.readRecording(pf ? { name: rec.name, phoneFile: true } : { name: rec.name });
  const type = file.mimeType || "audio/mp4";
  await putFile(answer.uploadUrl, base64ToBlob(file.base64, type), type);
  await callRecordingsApi.done(answer.id);
  await recorder.markUploaded({ name: rec.name, state: "uploaded", orderId: answer.orderId ?? "", cartId: answer.cartId ?? "" });
  return "uploaded";
}

async function run(recorder: Recorder): Promise<CallSyncResult> {
  const result: CallSyncResult = { uploaded: 0, kept: 0, waiting: 0, failed: 0, lastError: "" };
  const status = await recorder.getStatus();

  // Apply a leader's pause. Leaders themselves keep their own switch.
  try {
    const me = await callRecordingsApi.me();
    if (!me.leader && status.enabled === me.paused) await recorder.setEnabled({ enabled: !me.paused });
  } catch {
    // Offline: keep whatever the phone had.
  }

  const { recordings } = await recorder.listRecordings();
  const now = Date.now();
  for (const rec of recordings) {
    // "Not a customer" is asked again once per app start for 3 days: the order
    // may come in after the call, and calls now also match WhatsApp numbers.
    if (rec.upload?.state === "not_customer" && rec.phone && !rechecked.has(rec.name)
      && now - (rec.startedAt ?? rec.savedAt) < RECHECK_MS) {
      rechecked.add(rec.name);
      try {
        const done = await sendOne(recorder, rec, status.device);
        if (done === "uploaded") result.uploaded += 1;
      } catch { /* next app start */ }
      continue;
    }
    if (rec.upload) continue;
    // App 1.6: give the phone's own recorder a few minutes to save its file (both voices).
    const phoneCall = rec.app !== "whatsapp" && !rec.name.startsWith("wa_");
    if (phoneCall && status.phoneRecordings && !rec.phoneFile && now - rec.savedAt < PHONE_FILE_WAIT_MS) { result.waiting += 1; continue; }
    // A silent file has nothing to hear: keep it off Protohub (the page says why),
    // unless the phone's own recorder caught the call.
    if (rec.silent && !rec.phoneFile) {
      try { await recorder.markUploaded({ name: rec.name, state: "silent" }); } catch { /* next pass */ }
      result.kept += 1;
      continue;
    }
    if (now - rec.savedAt < SETTLE_MS) { result.waiting += 1; continue; }
    // No number yet: call history not allowed, or not written yet. Try again later.
    if (rec.phone === undefined) { result.waiting += 1; continue; }
    try {
      const done = await sendOne(recorder, rec, status.device);
      result[done] += 1;
    } catch (error) {
      result.failed += 1;
      result.lastError = error instanceof Error ? error.message : String(error);
    }
  }
  if (Date.now() - lastCheckin >= CHECKIN_MS) {
    lastCheckin = Date.now();
    const newest = recordings.reduce((max, r) => Math.max(max, r.startedAt ?? r.savedAt ?? 0), 0);
    void checkIn(status, result, newest);
  }
  return result;
}

async function checkIn(status: CallRecorderStatus, result: CallSyncResult, newestMs: number) {
  try {
    await callRecordingsApi.checkin({
      device: status.device ?? "",
      androidVersion: status.androidVersion ?? "",
      appVersion: status.appVersion ?? "",
      recorderOn: !!status.accessibility,
      switchedOn: !!status.enabled,
      micOk: !!status.microphone,
      phoneOk: !!status.phone,
      callLogOk: !!status.callLog,
      batteryOk: typeof status.batteryOk === "boolean" ? status.batteryOk : null,
      autostartDone: autostartDone(),
      waiting: result.waiting,
      failed: result.failed,
      lastError: result.lastError || undefined,
      lastRecordingAt: newestMs > 0 ? new Date(newestMs).toISOString() : null
    });
  } catch {
    lastCheckin = 0; // offline: try again next minute
  }
}

/**
 * The rep puts a call on the right customer by hand: a number that is on
 * neither the order's phone nor its WhatsApp. Protohub remembers the number for
 * that customer, so their next call from it is added by itself.
 */
export async function sendToCustomer(rec: CallRecording, target: { orderId?: string; cartId?: string }, recorder: Recorder = CallRecorder) {
  const status = await recorder.getStatus();
  return sendOne(recorder, rec, status.device, target);
}

/** One pass over the phone's recordings. Safe to call often: only one pass runs at a time. */
export function syncCallRecordings(recorder: Recorder = CallRecorder): Promise<CallSyncResult> {
  if (running) return running;
  running = run(recorder).finally(() => { running = null; });
  return running;
}

/** Every minute and whenever the app comes back to the front, while someone is signed in. */
export function startCallUploader(): () => void {
  if (!callRecorderAvailable()) return () => {};
  const tick = () => {
    if (!auth.getAccessToken()) return;
    void syncCallRecordings().catch(() => {});
  };
  const onVisible = () => { if (document.visibilityState === "visible") tick(); };
  const first = window.setTimeout(tick, 8_000);
  const timer = window.setInterval(tick, 60_000);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
