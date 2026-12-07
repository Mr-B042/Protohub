// Pure rules for "is this rep's call recorder working?" (Bright, 7 Dec 2026).
// No database here, so it can be unit-tested. Used by the check-in alert job
// and by Call Listening's phone list.

export type PhoneCheck = {
  recorderOn: boolean;
  switchedOn: boolean;
  micOk: boolean;
  phoneOk: boolean;
  callLogOk: boolean;
  batteryOk: boolean | null;
  autostartDone: boolean;
  failed: number;
  checkedAt: string;
};

export type PhoneHealth = "ok" | "off" | "quiet" | "at_risk" | "paused";

const LAGOS_MS = 60 * 60_000;
/** A phone that has not checked in for this long during working hours is "quiet". */
export const QUIET_AFTER_MS = 3 * 60 * 60_000;
/** Phones silent for longer than this are treated as no longer used (no alert). */
export const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;

/** Mon–Sat, 9:00 to 18:00 Lagos. */
export function workingHoursNow(ms: number) {
  const d = new Date(ms + LAGOS_MS);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  return d.getUTCDay() !== 0 && minute >= 9 * 60 && minute < 18 * 60;
}

export function lagosDay(ms: number) {
  return new Date(ms + LAGOS_MS).toISOString().slice(0, 10);
}

/** What is wrong (if anything), in the words a leader sees. */
export function phoneHealth(p: PhoneCheck, paused: boolean, now: number): { health: PhoneHealth; reasons: string[] } {
  if (paused) return { health: "paused", reasons: ["A leader paused recording for this rep"] };
  const off: string[] = [];
  if (!p.recorderOn) off.push("The recorder switch (Accessibility) is off");
  if (!p.switchedOn) off.push("Recording is turned off on the phone");
  if (!p.micOk) off.push("Microphone not allowed");
  if (!p.phoneOk) off.push("Phone permission not allowed");
  if (off.length) return { health: "off", reasons: off };
  const age = now - Date.parse(p.checkedAt);
  if (age > QUIET_AFTER_MS) return { health: "quiet", reasons: ["Protohub has not been open on this phone for a while, so calls are not being sent"] };
  const risk: string[] = [];
  if (!p.callLogOk) risk.push("Call history not allowed: calls cannot be matched to customers");
  if (p.batteryOk === false) risk.push("Battery saver can stop the recorder");
  if (!p.autostartDone) risk.push("Auto-start not confirmed");
  if (p.failed > 0) risk.push(`${p.failed} recording${p.failed === 1 ? "" : "s"} failed to send`);
  return risk.length ? { health: "at_risk", reasons: risk } : { health: "ok", reasons: [] };
}

/** The alert to send now, if any. Only "off" and "quiet", only in working hours. */
export function alertFor(p: PhoneCheck, paused: boolean, now: number): null | { kind: "off" | "quiet" } {
  if (!workingHoursNow(now)) return null;
  if (now - Date.parse(p.checkedAt) > FORGET_AFTER_MS) return null;
  const { health } = phoneHealth(p, paused, now);
  if (health === "off") return { kind: "off" };
  // "Quiet" only when the phone already checked in today: a rep on a day off
  // (no check-in today at all) is not chased.
  if (health === "quiet" && lagosDay(Date.parse(p.checkedAt)) === lagosDay(now)) return { kind: "quiet" };
  return null;
}
