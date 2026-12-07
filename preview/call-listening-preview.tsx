// Design preview for the Call Listening page (not part of the app build). Sample data only.
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import CallListeningPage, { type CallListeningApi } from "../src/pages/call-recording/CallListeningPage";
import type { CallMark, ListeningCall, RecorderPhone } from "../src/lib/api";

const now = Date.now();
const ago = (mins: number) => new Date(now - mins * 60_000).toISOString();
const base = { bytes: 0, method: "VOICE_RECOGNITION", matchedBy: "rep_order" as const, deleteAfter: ago(-60 * 24 * 60), amount: null, cartId: null };
const calls: ListeningCall[] = [
  { ...base, id: "1", repId: "r1", repName: "Chioma Okafor", phone: "08031234567", direction: "out", startedAt: ago(35), seconds: 284, orderId: "o1", kind: "phone", customer: "Ngozi Eze", product: "5-in-1 Kitchen Shelf", recordStatus: "Confirmed", heardBy: [], heardByMe: false, review: null },
  { ...base, id: "2", repId: "r2", repName: "Tunde Bello", phone: "08168580493", direction: null, startedAt: ago(80), seconds: 158, orderId: "o2", kind: "whatsapp", customer: "Ibrahim Musa", product: "Cordless Drill Set", recordStatus: "Follow-up", heardBy: [{ userId: "me", name: "Bright", at: ago(20) }], heardByMe: true, review: { id: "v1", stars: 4, outcome: "Follow-up needed", notes: "Good tone. Ask for delivery day before ending.", reviewer: "Bright", at: ago(18) } },
  { ...base, id: "3", repId: "r1", repName: "Chioma Okafor", phone: "07012345678", direction: "in", startedAt: ago(190), seconds: 97, orderId: null, cartId: "c1", kind: "phone", customer: "Blessing Adeyemi", product: "Shoe Rack", recordStatus: "Contacted", heardBy: [{ userId: "m2", name: "Divine Manager", at: ago(100) }], heardByMe: false, review: null },
  { ...base, id: "4", repId: "r3", repName: "Amaka Nwosu", phone: "09055556666", direction: "out", startedAt: ago(60 * 26), seconds: 412, orderId: "o4", kind: "phone", customer: "Femi Ogunleye", product: "5-in-1 Kitchen Shelf", recordStatus: "Delivered", heardBy: [{ userId: "me", name: "Bright", at: ago(600) }, { userId: "m2", name: "Divine Manager", at: ago(500) }, { userId: "m3", name: "Grace Admin", at: ago(400) }], heardByMe: true, marks: 2, review: { id: "v2", stars: 5, outcome: "Upsold", notes: "Sold the 2-pack. Great example for the team.", reviewer: "Bright", at: ago(590) } },
  { ...base, id: "5", repId: "r2", repName: "Tunde Bello", phone: "08099998888", direction: null, startedAt: ago(60 * 30), seconds: 63, orderId: "o5", kind: "iphone", matchedBy: "added", customer: "Kemi Lawal", product: "Wall Clock", recordStatus: "Cancelled", heardBy: [], heardByMe: false, review: null },
  { ...base, id: "6", repId: "r3", repName: "Amaka Nwosu", phone: "08122223333", direction: "out", startedAt: ago(60 * 50), seconds: 205, orderId: "o6", kind: "phone", customer: "Yusuf Abdullahi", product: "Cordless Drill Set", recordStatus: "Dispatched", heardBy: [{ userId: "me", name: "Bright", at: ago(60 * 40) }], heardByMe: true, review: { id: "v3", stars: 2, outcome: "Order confirmed", notes: "Rushed the address. Confirm the landmark.", reviewer: "Bright", at: ago(60 * 40) } }
];
// A short quiet tone so the player works in the preview.
function toneUrl() {
  const rate = 8000, secs = 300, n = rate * secs;
  const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i += 1) v.setInt16(44 + i * 2, Math.sin(i / 6) * 1200, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
const params = new URLSearchParams(location.search);
const phone = (over: Partial<RecorderPhone>): RecorderPhone => ({
  userId: "x", name: "", role: "Sales Rep", device: "TECNO KJ5", androidVersion: "14", appVersion: "1.5", recorderOn: true, switchedOn: true, micOk: true, phoneOk: true,
  callLogOk: true, batteryOk: true, autostartDone: true, failed: 0, waiting: 0, lastError: null, lastRecordingAt: ago(40), checkedAt: ago(3), firstSeenAt: ago(9000),
  health: "ok", reasons: [], leader: false, ...over
});
const recReps = ["Chelsea", "Chidinma", "Delight Ogbonna", "Esther", "Precious"].map((name, i) => ({ userId: `r${i}`, name, role: "Sales Rep", on: false }));
const phones: RecorderPhone[] = [
  phone({ userId: "r1", name: "Chioma Okafor" }),
  phone({ userId: "r2", name: "Tunde Bello", device: "Infinix X6831", recorderOn: false, health: "off", reasons: ["The recorder switch (Accessibility) is off"], checkedAt: ago(12) }),
  phone({ userId: "r3", name: "Amaka Nwosu", device: "samsung SM-A155F", checkedAt: ago(220), health: "quiet", reasons: ["Protohub has not been open on this phone for a while, so calls are not being sent"] }),
  phone({ userId: "r4", name: "Joy Eke", device: "Redmi 13C", batteryOk: false, autostartDone: false, health: "at_risk", reasons: ["Battery saver can stop the recorder", "Auto-start not confirmed"] })
];
let marks: CallMark[] = [
  { id: "m1", atSeconds: 64, note: "Good: confirmed the address and landmark", by: "Bright", byId: "me", at: ago(500) },
  { id: "m2", atSeconds: 241, note: "Offered the 2-pack here. Use this line!", by: "Divine Manager", byId: "m2", at: ago(400) }
];
const api: CallListeningApi = {
  phones: async () => ({ phones, canGrant: true, recordingReps: recReps.map((r) => ({ ...r })), notSetUp: [
    { userId: "n1", name: "Emeka Obi", role: "Sales Rep", hasPage: false }, { userId: "n2", name: "Fatima Sani", role: "Recovery Rep", hasPage: false },
    { userId: "n3", name: "Grace Udo", role: "Sales Rep", hasPage: true }
  ] }),
  setPaused: async (id, paused) => { const r = recReps.find((x) => x.userId === id); if (r) r.on = !paused; return { ok: true, paused }; },
  enableReps: async (ids) => ({ ok: true, added: ids.length, told: ids.length }),
  coverage: async (day) => ({ day, reps: [
    { repId: "u1", repName: "Chelsea", day, logged: 14, recorded: 6, customers: { "order|6900": "Ngozi Okafor", "order|6911": "Ibrahim Musa", "cart|c-91": "Ada" },
      missing: [
        { kind: "order", id: "6900", at: `${day}T09:12:00+01:00`, outcome: "Ready", recorded: false },
        { kind: "cart", id: "c-91", at: `${day}T11:40:00+01:00`, outcome: "Not interested", recorded: false },
        { kind: "order", id: "6911", at: `${day}T15:05:00+01:00`, outcome: "Rescheduled", recorded: false }
      ] },
    { repId: "u2", repName: "Esther", day, logged: 12, recorded: 12, customers: {}, missing: [] },
    { repId: "u3", repName: "Precious", day, logged: 9, recorded: 8, customers: { "order|6950": "Bola" }, missing: [{ kind: "order", id: "6950", at: `${day}T13:20:00+01:00`, outcome: "Ready", recorded: false }] }
  ] }),
  marks: async (id) => ({ marks: id === "4" ? marks : [] }),
  addMark: async (_id, body) => { const m = { id: String(Math.random()), ...body, by: "Bright", byId: "me", at: new Date().toISOString() }; marks = [...marks, m]; return { mark: m }; },
  removeMark: async () => ({ ok: true }),
  hub: async () => (params.get("fail") === "1" ? Promise.reject(new Error("No internet connection.")) : { calls: params.get("empty") === "1" ? [] : calls, capped: false }),
  play: async () => ({ url: toneUrl() }),
  listened: async () => ({ ok: true }),
  review: async () => (params.get("savefail") === "1" ? Promise.reject(new Error("Server did not answer")) : { ok: true })
};
createRoot(document.getElementById("root")!).render(<React.StrictMode><CallListeningPage api={api} me={{ id: "me", name: "Bright" }} onOpenOrder={() => {}} onOpenCart={() => {}} /></React.StrictMode>);
