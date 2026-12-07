// Sample data only: the Calls block on an order page for a customer called
// many times over several weeks, across a cart and two orders.
import { createRoot } from "react-dom/client";
import React from "react";
import "../src/styles.css";
import { callRecordingsApi } from "../src/lib/api";
import { CallRecordingsList } from "../src/components/CallRecordingsList";

const row = (id: string, rep: string, at: string, secs: number, dir: "in" | "out", elsewhere: any = null, method = "VOICE_RECOGNITION") => ({
  id, repId: "u1", repName: rep, phone: "09017432877", direction: dir, startedAt: at, seconds: secs, bytes: secs * 4000,
  method, orderId: elsewhere?.kind === "cart" ? null : "6900", cartId: elsewhere?.kind === "cart" ? "c-91" : null,
  matchedBy: "rep_order", deleteAfter: "2027-02-01", elsewhere
});
(callRecordingsApi as any).list = async () => ({ canListen: true, leader: true, recordings: [
  row("r1", "Amaka Obi", "2026-12-06T15:42:00Z", 184, "out", null, "PHONE_RECORDER"),
  row("r2", "Amaka Obi", "2026-12-06T11:05:00Z", 47, "in", null, "VOICE_RECOGNITION_HEADSET"),
  row("r3", "Amaka Obi", "2026-12-06T09:31:00Z", 0, "out"),
  row("r4", "Tunde Bello", "2026-11-22T13:12:00Z", 262, "out", { kind: "order", id: "6511", createdAt: "2026-11-20T10:00:00Z" }),
  row("r5", "Tunde Bello", "2026-11-19T16:40:00Z", 95, "out", { kind: "cart", id: "c-91", createdAt: "2026-11-19T15:58:00Z" })
] });
(callRecordingsApi as any).marks = async () => ({ marks: [] });

createRoot(document.getElementById("root")!).render(
  <div style={{ maxWidth: 560, margin: "16px auto", padding: "0 12px" }}>
    <div className="rounded-2xl border border-slate-200 bg-white p-4"><CallRecordingsList orderId="6900" /></div>
  </div>
);
