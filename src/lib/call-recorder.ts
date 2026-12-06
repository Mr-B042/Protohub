import { Capacitor, registerPlugin } from "@capacitor/core";

// Bridge to the Android call recorder (native/call-recorder). Android app only:
// Apple lets no app record phone calls, and a browser cannot either.

export type CallRecorderStatus = {
  microphone: boolean;
  phone: boolean;
  notifications: boolean;
  accessibility: boolean;
  enabled: boolean;
  source: number;
  sources: string[];
  device: string;
  androidVersion: string;
};

export type CallRecording = {
  name: string;
  bytes: number;
  seconds: number;
  savedAt: number;
};

type CallRecorderPlugin = {
  getStatus(): Promise<CallRecorderStatus>;
  requestAccess(options: { name: "microphone" | "phone" | "notifications" }): Promise<CallRecorderStatus>;
  openAccessibilitySettings(): Promise<void>;
  openAppInfo(): Promise<void>;
  setEnabled(options: { enabled: boolean }): Promise<CallRecorderStatus>;
  setSource(options: { index: number }): Promise<CallRecorderStatus>;
  listRecordings(): Promise<{ recordings: CallRecording[] }>;
  readRecording(options: { name: string }): Promise<{ base64: string; mimeType: string }>;
  shareRecording(options: { name: string }): Promise<void>;
  deleteRecording(options: { name: string }): Promise<void>;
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
