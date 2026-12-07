// Pure rules for the call recorder fine (Bright, 7 Dec 2026). No database, so it
// can be unit-tested. ₦500 for a work day when the recorder was off for 1 hour
// or more, or the phone never checked in while the rep worked in Protohub.
import { lagosDay, phoneHealth, workingHoursNow, type PhoneCheck } from "./call-recorder-health-model.js";

export const RECORDER_FINE_TYPE = "call_recorder_off";
export const RECORDER_FINE_AMOUNT = 500;
export const RECORDER_FINE_OFF_MINUTES = 60;
export const SLOT_MINUTES = 15;
/** Nothing is charged for days before this (Lagos). */
export const RECORDER_FINE_FROM = "2026-12-07";

const LAGOS_MS = 60 * 60_000;

/** The 15-minute work slot `now` falls in (9:00 = 0 … 17:45 = 35), or null outside work hours. */
export function workSlot(now: number): number | null {
  if (!workingHoursNow(now)) return null;
  const d = new Date(now + LAGOS_MS);
  return Math.floor((d.getUTCHours() * 60 + d.getUTCMinutes() - 9 * 60) / SLOT_MINUTES);
}

export type SlotState = "ok" | "off" | "none";

/**
 * What the rep's recorder looks like now, from the phone's last check-in.
 * "none": no phone, or the phone has not checked in yet today.
 * The app only checks in while it is open, so the last state is kept until the next.
 */
export function slotState(phone: PhoneCheck | null, now: number): SlotState {
  if (!phone || lagosDay(Date.parse(phone.checkedAt)) !== lagosDay(now)) return "none";
  // "quiet" (app closed for a while) is not a fault: the recorder still records.
  return phoneHealth(phone, false, now).health === "off" ? "off" : "ok";
}

export type DayVerdict = { fine: boolean; offMinutes: number; noPhone: boolean; reason: string };

/** Judge one closed work day from its slots. */
export function judgeDay(states: SlotState[], workedInProtohub: boolean): DayVerdict {
  const offMinutes = states.filter((s) => s === "off").length * SLOT_MINUTES;
  const checkedIn = states.some((s) => s !== "none");
  if (offMinutes >= RECORDER_FINE_OFF_MINUTES) {
    const h = Math.floor(offMinutes / 60);
    const m = offMinutes % 60;
    return { fine: true, offMinutes, noPhone: false, reason: `Call recorder off for ${h ? `${h} h` : ""}${h && m ? " " : ""}${m ? `${m} min` : ""} in work hours` };
  }
  if (!checkedIn && workedInProtohub) {
    return { fine: true, offMinutes, noPhone: true, reason: "Worked in Protohub, but the phone with the call recorder never checked in" };
  }
  return { fine: false, offMinutes, noPhone: !checkedIn, reason: "" };
}
