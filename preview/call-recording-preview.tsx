// Design preview for the Call Recording page (not part of the app build).
// ?real=1 uses the phone's recorder (for emulator testing); otherwise sample data.
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import CallRecordingPage from "../src/pages/call-recording/CallRecordingPage";
import { CallRecorder } from "../src/lib/call-recorder";

const params = new URLSearchParams(location.search);
const real = params.get("real") === "1";
const setupDone = params.get("setup") !== "0";
let status = {
  microphone: true, phone: true, notifications: setupDone, accessibility: setupDone, enabled: true, source: 0,
  sources: ["VOICE_RECOGNITION", "MIC", "VOICE_COMMUNICATION", "VOICE_CALL"], device: "samsung SM-A155F", androidVersion: "14"
};
let recordings = params.get("empty") === "1" ? [] : [
  { name: "call_20261206_143212_VOICE_RECOGNITION.m4a", bytes: 1_184_000, seconds: 284, savedAt: 0 },
  { name: "call_20261206_112045_MIC.m4a", bytes: 402_000, seconds: 97, savedAt: 0 },
  { name: "call_20261205_164730_VOICE_RECOGNITION.m4a", bytes: 61_000, seconds: 15, savedAt: 0 }
];
const log = [
  "06 Dec 14:37:01  Saved call_20261206_143212_VOICE_RECOGNITION.m4a (284s, 1156 KB)",
  "06 Dec 14:37:00  Call ended",
  "06 Dec 14:32:13  Recording with VOICE_RECOGNITION",
  "06 Dec 14:32:12  Call started",
  "06 Dec 11:20:44  Recording with MIC",
  "06 Dec 11:20:44  Falling back to MIC",
  "06 Dec 11:20:43  PROBLEM: VOICE_CALL refused: RuntimeException start failed.",
  "06 Dec 11:20:42  Call started",
  "06 Dec 11:20:39  Phone ringing",
  "06 Dec 09:02:10  Recorder switched on (Android 14, samsung SM-A155F)"
].join("\n");
const ok = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 60));
const sample: any = {
  getStatus: () => ok(status),
  requestAccess: ({ name }: any) => { status = { ...status, [name]: true }; return ok(status); },
  openAccessibilitySettings: () => { status = { ...status, accessibility: true }; return ok(undefined); },
  openAppInfo: () => ok(undefined),
  setEnabled: ({ enabled }: any) => { status = { ...status, enabled }; return ok(status); },
  setSource: ({ index }: any) => { status = { ...status, source: index }; return ok(status); },
  listRecordings: () => ok({ recordings }),
  readRecording: () => Promise.reject(new Error("sample recordings have no sound")),
  shareRecording: () => ok(undefined),
  deleteRecording: ({ name }: any) => { recordings = recordings.filter((r) => r.name !== name); return ok(undefined); },
  getLog: () => ok({ log }),
  clearLog: () => ok(undefined)
};
const web = params.get("web") === "1";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {real
      ? <CallRecordingPage onToast={(m) => console.log("toast:", m)} />
      : <CallRecordingPage onToast={(m) => console.log("toast:", m)} recorder={sample} available={!web} />}
  </React.StrictMode>
);
