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
};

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
  /** What Protohub did with it. */
  upload?: { state: "uploaded" | "not_customer" | "silent"; orderId?: string; cartId?: string; at?: number };
};

type CallRecorderPlugin = {
  getStatus(): Promise<CallRecorderStatus>;
  requestAccess(options: { name: "microphone" | "phone" | "notifications" | "callLog" }): Promise<CallRecorderStatus>;
  openAccessibilitySettings(): Promise<void>;
  openAppInfo(): Promise<void>;
  setEnabled(options: { enabled: boolean }): Promise<CallRecorderStatus>;
  setSource(options: { index: number }): Promise<CallRecorderStatus>;
  listRecordings(): Promise<{ recordings: CallRecording[] }>;
  readRecording(options: { name: string }): Promise<{ base64: string; mimeType: string }>;
  shareRecording(options: { name: string }): Promise<void>;
  deleteRecording(options: { name: string }): Promise<void>;
  markUploaded(options: { name: string; state: "uploaded" | "not_customer" | "silent"; orderId?: string; cartId?: string }): Promise<void>;
  setPendingCall(options: { phone: string }): Promise<void>;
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
