// Sample data only. ?web=1 shows the computer reminder; ?old=1 an old app.
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import { CallSetupGate } from "../src/components/CallSetupGate";

const params = new URLSearchParams(location.search);
let status: any = {
  microphone: true, phone: true, callLog: false, notifications: true, accessibility: false, enabled: true,
  source: 0, sources: [], device: "TECNO KI7", androidVersion: "13", batteryOk: false, brand: "tecno", appVersion: "1.5"
};
const recorder: any = {
  getStatus: async () => status,
  requestAccess: async ({ name }: any) => { status = { ...status, [name]: true }; return status; },
  openAccessibilitySettings: async () => { status = { ...status, accessibility: true }; },
  setEnabled: async () => { status = { ...status, enabled: true }; return status; },
  askBatteryExemption: async () => { status = { ...status, batteryOk: true }; return status; },
  openAutoStart: async () => ({ opened: "autostart" })
};
const me = async () => ({
  paused: false, leader: false, mustRecord: true,
  phone: params.get("nophone") === "1" ? null : { health: "off", reasons: ["The recorder switch (Accessibility) is off"], checkedAt: new Date().toISOString(), device: "TECNO KI7" }
}) as any;

createRoot(document.getElementById("root")!).render(
  <div style={{ padding: 16, fontFamily: "sans-serif" }}>
    <p>Protohub pages would be here.</p>
    <CallSetupGate android={params.get("web") !== "1"} hasRecorder={params.get("old") !== "1"} recorder={recorder} loadMeFn={me} />
  </div>
);
