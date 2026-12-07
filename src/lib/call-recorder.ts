import { Capacitor, registerPlugin } from "@capacitor/core";

// Bridge to the Android call recorder (native/call-recorder). Android app only:
// A browser cannot record calls, and no iPhone app can hear call audio on the
// phone (Cube ACR on iPhone merges the call into its own recording line).

export type CallRecorderStatus = {
  microphone: boolean;
  phone: boolean;
  /** Call history: which number each call was with (app 1.3 and later). */
  callLog?: boolean;
  notifications: boolean;
  accessibility: boolean;
  enabled: boolean;
  source: number;
  sources: string[];
  device: string;
  androidVersion: string;
  /** WhatsApp calls recorded on this phone so far: with sound / silent (app 1.4+). */
  whatsAppOk?: number;
  whatsAppSilent?: number;
  /** Protohub may run without battery limits (app 1.5+; undefined on older apps). */
  batteryOk?: boolean;
  /** Phone maker, lower case, e.g. "tecno", "infinix", "samsung" (app 1.5+). */
  brand?: string;
  appVersion?: string;
  /** App 1.6+: Protohub may read the phone's own call recordings (undefined on older apps). */
  phoneRecordings?: boolean;
};

/** App 1.6+: a recording the phone's own Phone app saved (both voices). */
export type PhoneFile = { id: number; name: string; bytes: number; mimeType: string; savedAt: number; seconds: number; folder: string };

export type CallRecording = {
  name: string;
  bytes: number;
  seconds: number;
  savedAt: number;
  /** When the call started (ms), app 1.3 and later. */
  startedAt?: number;
  /** The other number, from call history; "" for a hidden number. */
  phone?: string;
  direction?: "in" | "out" | "";
  /** "whatsapp" for a WhatsApp call (app 1.4+). */
  app?: "phone" | "whatsapp";
  /** Never got loud: the phone blocked the microphone. Not sent to Protohub. */
  silent?: boolean;
  /** App 1.7+: the call went through a headset; Protohub's own recording hears only the rep. */
  headset?: "bluetooth" | "wired";
  /** App 1.6+: the phone's own recording of the same call; sent instead of ours. */
  phoneFile?: PhoneFile;
  /** What Protohub did with it. */
  upload?: { state: "uploaded" | "not_customer" | "silent"; orderId?: string; cartId?: string; at?: number };
};

type CallRecorderPlugin = {
  getStatus(): Promise<CallRecorderStatus>;
  requestAccess(options: { name: "microphone" | "phone" | "notifications" | "callLog" | "phoneRecordings" }): Promise<CallRecorderStatus>;
  openAccessibilitySettings(): Promise<void>;
  openAppInfo(): Promise<void>;
  setEnabled(options: { enabled: boolean }): Promise<CallRecorderStatus>;
  setSource(options: { index: number }): Promise<CallRecorderStatus>;
  listRecordings(): Promise<{ recordings: CallRecording[] }>;
  /** phoneFile: read the phone's own recording paired with this call (app 1.6+). */
  readRecording(options: { name: string; phoneFile?: boolean }): Promise<{ base64: string; mimeType: string }>;
  shareRecording(options: { name: string }): Promise<void>;
  deleteRecording(options: { name: string }): Promise<void>;
  markUploaded(options: { name: string; state: "uploaded" | "not_customer" | "silent"; orderId?: string; cartId?: string }): Promise<void>;
  setPendingCall(options: { phone: string }): Promise<void>;
  /** App 1.5+: asks Android to let Protohub run without battery limits. */
  askBatteryExemption(): Promise<CallRecorderStatus>;
  /** App 1.5+: opens the phone maker's auto-start screen (or app info). */
  openAutoStart(): Promise<{ opened: "autostart" | "appinfo" }>;
  /** App 1.6+: the phone's own call recordings from the last 7 days, newest first. */
  listPhoneRecordings(): Promise<{ allowed: boolean; recordings: PhoneFile[] }>;
  /** App 1.6+: opens the Phone app's call settings (its own auto-record switch). */
  openCallSettings(): Promise<{ opened: "settings" | "dialer" }>;
  getLog(): Promise<{ log: string }>;
  clearLog(): Promise<void>;
};

export const CallRecorder = registerPlugin<CallRecorderPlugin>("CallRecorder");

/** True inside the Protohub Android app once it has the recorder (app 1.2 and later). */
export function callRecorderAvailable(): boolean {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("CallRecorder");
}

/** True inside the Android app, recorder or not (an older app shows "update the app"). */
export function inAndroidApp(): boolean {
  return Capacitor.getPlatform() === "android";
}

/**
 * The rep is opening WhatsApp for this customer: if a WhatsApp call follows within
 * 5 minutes and WhatsApp shows no number (a saved contact), the recording is linked
 * to this number. Does nothing outside the Android app or on an older app.
 */
export function rememberWhatsAppCall(phone: string | null | undefined) {
  if (!phone || !callRecorderAvailable()) return;
  CallRecorder.setPendingCall({ phone }).catch(() => { /* app 1.3 or older */ });
}

// Auto-start cannot be read back from the phone, so the rep confirms it once.
const AUTOSTART_KEY = "protohub.callRecorder.autostartDone";
export function autostartDone(): boolean {
  try { return localStorage.getItem(AUTOSTART_KEY) === "1"; } catch { return false; }
}
export function setAutostartDone(done: boolean) {
  try { if (done) localStorage.setItem(AUTOSTART_KEY, "1"); else localStorage.removeItem(AUTOSTART_KEY); } catch { /* private mode */ }
}

/** Phone makers, for "your Tecno" style copy and their auto-start steps. */
export const BRAND_NAMES: Record<string, string> = {
  tecno: "Tecno", infinix: "Infinix", itel: "itel", xiaomi: "Xiaomi", redmi: "Redmi", poco: "Poco", oppo: "Oppo", realme: "Realme",
  vivo: "Vivo", huawei: "Huawei", honor: "Honor", samsung: "Samsung", oneplus: "OnePlus", asus: "Asus"
};
export const AUTOSTART_HOW: Record<string, string> = {
  tecno: "Find Protohub in the list and switch it on. If you see \"Allow background running\", switch that on too.",
  infinix: "Find Protohub in the list and switch it on. If you see \"Allow background running\", switch that on too.",
  itel: "Find Protohub in the list and switch it on. If you see \"Allow background running\", switch that on too.",
  xiaomi: "Switch Protohub on under Autostart. Then in Battery saver, pick \"No restrictions\" for Protohub.",
  redmi: "Switch Protohub on under Autostart. Then in Battery saver, pick \"No restrictions\" for Protohub.",
  poco: "Switch Protohub on under Autostart. Then in Battery saver, pick \"No restrictions\" for Protohub.",
  samsung: "Under Background usage limits, make sure Protohub is not in \"Sleeping apps\" or \"Deep sleeping apps\".",
};

// The phone's own recorder: where its "record every call" switch is (Bright, 7 Dec 2026).
// Turned on once; after that the phone records every call by itself and Protohub
// sends the customer ones (both voices) with the call.
const AUTO_RECORD_HOW: Record<string, string> = {
  xiaomi: "Phone app › Settings › Call recording › switch on \"Record calls automatically\" › All numbers.",
  samsung: "Phone app › ⋮ › Settings › Record calls › switch on \"Auto record calls\" › All calls.",
  tecno: "Phone app › Settings › Call recording › switch on \"Auto call recording\" › All calls.",
  oppo: "Phone app › Settings › Call recording › switch on \"Auto record calls\" › All calls."
};
const SAME_STEPS: Record<string, keyof typeof AUTO_RECORD_HOW> = {
  redmi: "xiaomi", poco: "xiaomi", infinix: "tecno", itel: "tecno", realme: "oppo", oneplus: "oppo", vivo: "oppo"
};
export function autoRecordHow(brand: string): string {
  const key = (brand || "").toLowerCase();
  return AUTO_RECORD_HOW[key] ?? AUTO_RECORD_HOW[SAME_STEPS[key] ?? ""] ?? "Phone app › Settings › Call recording › switch on automatic recording for all calls.";
}

// No phone recording can be seen yet, so the rep confirms the switch once (like auto-start).
const AUTO_RECORD_KEY = "protohub.callRecorder.autoRecordDone";
export function autoRecordDone(): boolean {
  try { return localStorage.getItem(AUTO_RECORD_KEY) === "1"; } catch { return false; }
}
export function setAutoRecordDone(done: boolean) {
  try { if (done) localStorage.setItem(AUTO_RECORD_KEY, "1"); else localStorage.removeItem(AUTO_RECORD_KEY); } catch { /* private mode */ }
}
