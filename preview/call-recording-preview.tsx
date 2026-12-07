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
  microphone: true, phone: true, callLog: true, notifications: setupDone, accessibility: setupDone, enabled: true, source: 0,
  sources: ["VOICE_RECOGNITION", "MIC", "VOICE_COMMUNICATION", "VOICE_CALL"], device: "samsung SM-A155F", androidVersion: "14", whatsAppOk: Number(params.get("waok") ?? 2), whatsAppSilent: Number(params.get("wasilent") ?? 0),
  batteryOk: params.get("battery") === "1", brand: params.get("brand") ?? "tecno", appVersion: "1.6",
  // ?pr=0: "music and audio" not allowed yet; ?pf=0: no phone recording found yet
  phoneRecordings: params.get("pr") !== "0"
} as any;
const phoneFiles: any[] = params.get("pf") === "0" ? [] : [
  { id: 41, name: "08168580493(08168580493)_20261206143210.mp3", bytes: 2_270_000, mimeType: "audio/mpeg", savedAt: Date.now() - 40 * 60_000, seconds: 286, folder: "MIUI/sound_recorder/call_rec/" }
];
let recordings: any[] = params.get("empty") === "1" ? [] : [
  { name: "wa_20261207_093010_VOICE_RECOGNITION.m4a", bytes: 640_000, seconds: 158, savedAt: 0, phone: "+2348031234567", direction: "", app: "whatsapp", upload: { state: "uploaded", orderId: "6021" } },
  { name: "wa_20261207_090244_VOICE_RECOGNITION.m4a", bytes: 90_000, seconds: 22, savedAt: 0, phone: "", direction: "", app: "whatsapp", silent: true },
  { name: "call_20261206_151502_VOICE_RECOGNITION.m4a", bytes: 220_000, seconds: 52, savedAt: Date.now() - 5000, phone: "08031234567", direction: "out", headset: "bluetooth" },
  { name: "call_20261206_143212_VOICE_RECOGNITION.m4a", bytes: 1_184_000, seconds: 284, savedAt: 0, phone: "08168580493", direction: "out", upload: { state: "uploaded", orderId: "5918" }, ...(phoneFiles[0] ? { phoneFile: phoneFiles[0] } : {}) },
  { name: "call_20261206_112045_MIC.m4a", bytes: 402_000, seconds: 97, savedAt: 0, phone: "07012345678", direction: "in", upload: { state: "uploaded", cartId: "c1" } },
  { name: "call_20261205_164730_VOICE_RECOGNITION.m4a", bytes: 61_000, seconds: 15, savedAt: 0, phone: "08099998888", direction: "in", upload: { state: "not_customer" } }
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
  clearLog: () => ok(undefined),
  setPendingCall: () => ok(undefined),
  markUploaded: () => ok(undefined),
  askBatteryExemption: () => { status = { ...status, batteryOk: true }; return ok(status); },
  openAutoStart: () => ok({ opened: "autostart" }),
  listPhoneRecordings: () => ok({ allowed: !!status.phoneRecordings, recordings: status.phoneRecordings ? phoneFiles : [] }),
  openCallSettings: () => ok({ opened: "settings" })
};
// ?rep=1 shows what a rep sees (no switch, no team panel).
const leader = params.get("rep") !== "1";
const pausedIds = new Set(["u3"]);
const myCalls: any[] = [
  { id: "a", repId: "me", repName: "Amaka", phone: "08031234567", direction: "out", startedAt: new Date(Date.now() - 3 * 3600e3).toISOString(), seconds: 284, bytes: 0, method: "VOICE_RECOGNITION", orderId: "o1", cartId: null, matchedBy: "rep_order", deleteAfter: "", kind: "phone", customer: "Ngozi Eze",
    review: { stars: 4, outcome: "Order confirmed", notes: "Good tone. Ask for the delivery day before you end the call.", reviewer: "Bright", at: "" },
    marks: [{ id: "m1", atSeconds: 64, note: "Good: confirmed the address and landmark", by: "Bright", byId: "b", at: "" }, { id: "m2", atSeconds: 201, note: "Offer the 2-pack here", by: "Divine", byId: "d", at: "" }] },
  { id: "b", repId: "me", repName: "Amaka", phone: "07012345678", direction: null, startedAt: new Date(Date.now() - 26 * 3600e3).toISOString(), seconds: 158, bytes: 0, method: "WHATSAPP_VOICE_RECOGNITION", orderId: "o2", cartId: null, matchedBy: "rep_order", deleteAfter: "", kind: "whatsapp", customer: "Ibrahim Musa", review: null, marks: [] }
];
const account: any = {
  mine: () => ok({ calls: params.get("nocalls") === "1" ? [] : myCalls }),
  play: () => Promise.reject(new Error("sample calls have no sound")),
  me: () => ok({ paused: false, leader }),
  sync: () => ok({ uploaded: 1, kept: 0, waiting: 0, failed: 0, lastError: "" }),
  people: () => ok([
    { id: "u1", name: "Amaka Obi", role: "Sales Rep" }, { id: "u2", name: "Tunde Bello", role: "Sales Rep" },
    { id: "u3", name: "Chioma Eze", role: "Recovery Rep" }, { id: "u4", name: "Bright", role: "Owner" }
  ]),
  pauses: () => ok([...pausedIds]),
  setPaused: (id: string, p: boolean) => { if (p) pausedIds.add(id); else pausedIds.delete(id); return ok({ ok: true }); },
  customerSearch: async (q: string) => [
    { kind: "order", id: "6900", customer: "Ngozi Okafor", phone: "09017432877", whatsapp: "07061304234", product: "5-in-1 Tool Set", status: "confirmed", createdAt: "2026-12-04" },
    { kind: "order", id: "6874", customer: "Ibrahim Musa", phone: "08033334444", whatsapp: "", product: "Shelf", status: "delivered", createdAt: "2026-12-01" },
    { kind: "cart", id: "c-91", customer: "Ada", phone: "08122223333", whatsapp: "09055556666", product: "Drill Kit", status: "open", createdAt: "2026-12-05" }
  ].filter((o) => !q || `${o.customer} ${o.phone} ${o.whatsapp}`.toLowerCase().includes(q.toLowerCase())),
  sendTo: () => new Promise((r) => setTimeout(r, 600))
};
// ?real=1 (emulator test): the phone's real recorder, but no Protohub login, so
// "Send now" marks each recording with a known number as sent to order TEST-1.
const realPhoneAccount: any = {
  me: () => ok({ paused: false, leader: true }),
  sync: async () => {
    const { recordings: list } = await CallRecorder.listRecordings();
    let uploaded = 0, waiting = 0;
    for (const r of list) {
      if (r.upload) continue;
      if (r.phone === undefined) { waiting += 1; continue; }
      await CallRecorder.markUploaded({ name: r.name, state: r.phone ? "uploaded" : "not_customer", orderId: "TEST-1" });
      uploaded += 1;
    }
    return { uploaded, kept: 0, waiting, failed: 0, lastError: "" };
  },
  people: () => ok([]),
  pauses: () => ok([]),
  setPaused: () => ok({ ok: true })
};
const web = params.get("web") === "1";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {real
      ? <CallRecordingPage onToast={(m) => console.log("toast:", m)} account={realPhoneAccount} />
      : <CallRecordingPage onToast={(m) => console.log("toast:", m)} recorder={sample} available={!web} account={account} />}
  </React.StrictMode>
);
