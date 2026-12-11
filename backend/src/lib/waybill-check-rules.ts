// ── Waybill checks + weekly review: the rules (Bright, 11 Dec 2026) ─────────
// Pure: no database here, so it can be tested. lib/inventory-review.ts loads
// the waybills and writes the flags.
//
// Bright's choices:
//  - Marked Received too soon after the waybill was saved = ₦200. "Use
//    distance to judge": same state or nearby may arrive the same day, but
//    anything within 1 hour is too obvious. So every trip needs at least
//    1 hour, and a long trip needs longer (road distance at a steady speed).
//  - Saved on a later day than the date it was sent = ₦200 (entered late).
//  - Stock sent to an agent hub with no waybill = ₦200 per hub per day.
//  - Weekly review: Accuracy and Speed out of 100. Each one below 100 takes
//    ₦1,000 off the week's bonus.

import { lagosDay } from "./logistics-bonus-rules.js";

/** State capitals (lat, lng). A hub is judged by its state. */
const CAPITALS: Record<string, [number, number]> = {
  abia: [5.525, 7.4922], adamawa: [9.2035, 12.4954], "akwa ibom": [5.0377, 7.9128], anambra: [6.212, 7.071],
  bauchi: [10.3158, 9.8442], bayelsa: [4.9267, 6.2676], benue: [7.7322, 8.5391], borno: [11.8311, 13.151],
  "cross river": [4.9757, 8.3417], delta: [6.198, 6.7319], ebonyi: [6.3249, 8.1137], edo: [6.335, 5.6037],
  ekiti: [7.6211, 5.2214], enugu: [6.4584, 7.5464], fct: [9.0765, 7.3986], gombe: [10.2897, 11.1673],
  imo: [5.4836, 7.0333], jigawa: [11.7562, 9.3389], kaduna: [10.5105, 7.4165], kano: [12.0022, 8.592],
  katsina: [12.9908, 7.6018], kebbi: [12.4539, 4.1975], kogi: [7.8023, 6.7333], kwara: [8.4966, 4.5421],
  lagos: [6.6018, 3.3515], nasarawa: [8.4939, 8.5153], niger: [9.5836, 6.5463], ogun: [7.1475, 3.3619],
  ondo: [7.2571, 5.2058], osun: [7.7827, 4.5418], oyo: [7.3775, 3.947], plateau: [9.8965, 8.8583],
  rivers: [4.8156, 7.0498], sokoto: [13.0059, 5.2476], taraba: [8.8937, 11.3596], yobe: [11.747, 11.9608],
  zamfara: [12.1628, 6.6614]
};
/** Other ways a place is written. Checked as whole words. */
const ALIASES: Array<[RegExp, string]> = [
  [/\b(fct|abuja)\b/, "fct"], [/\bnassarawa\b/, "nasarawa"], [/\bport harcourt\b/, "rivers"], [/\basaba\b/, "delta"],
  [/\bbenin\b/, "edo"], [/\bibadan\b/, "oyo"], [/\bowerri\b/, "imo"], [/\bcalabar\b/, "cross river"], [/\buyo\b/, "akwa ibom"],
  [/\bjos\b/, "plateau"], [/\bikeja\b/, "lagos"], [/\babeokuta\b/, "ogun"], [/\bakure\b/, "ondo"], [/\bilorin\b/, "kwara"]
];

/** The Nigerian state a place name is in, or null when it can't be told. */
export function stateOf(place: string | null | undefined): string | null {
  const text = String(place ?? "").toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  for (const [pattern, state] of ALIASES) if (pattern.test(text)) return state;
  // Longest names first, so "cross river" wins over "rivers"-like overlaps.
  const names = Object.keys(CAPITALS).sort((a, b) => b.length - a.length);
  for (const name of names) if (new RegExp(`\\b${name}\\b`).test(text)) return name;
  return null;
}

/** Straight-line km between two states' capitals; null if either is unknown. */
export function distanceKm(fromState: string | null, toState: string | null): number | null {
  if (!fromState || !toState || !CAPITALS[fromState] || !CAPITALS[toState]) return null;
  if (fromState === toState) return 0;
  const [lat1, lng1] = CAPITALS[fromState];
  const [lat2, lng2] = CAPITALS[toState];
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/** Roads are longer than a straight line, and a bus averages about 70 km/h. */
export const ROAD_FACTOR = 1.3;
export const ROAD_KMH = 70;
export const MIN_TRIP_MINUTES = 60;

/** The shortest a trip between two places can take, in minutes (never under 1 hour). */
export function minTripMinutes(from: string | null | undefined, to: string | null | undefined) {
  const km = distanceKm(stateOf(from), stateOf(to));
  const minutes = km === null ? MIN_TRIP_MINUTES : Math.max(MIN_TRIP_MINUTES, Math.round(((km * ROAD_FACTOR) / ROAD_KMH) * 60));
  return { km, minutes };
}

/** Received sooner than the trip can take? */
export function receivedTooFast(savedAtMs: number, receivedAtMs: number, from: string | null | undefined, to: string | null | undefined) {
  const { km, minutes } = minTripMinutes(from, to);
  const took = Math.max(0, Math.round((receivedAtMs - savedAtMs) / 60_000));
  return { flag: took < minutes, tookMinutes: took, minMinutes: minutes, km };
}

/**
 * A form opened before midnight and saved just after keeps the earlier date,
 * so a waybill saved before 3 AM the next morning is not late.
 */
export const LATE_ENTRY_GRACE_MS = 3 * 60 * 60_000;

/** Saved on a later (Lagos) day than the date it was sent? Days late, or 0. */
export function daysEnteredLate(savedAtMs: number, dispatchedDate: string | null | undefined) {
  if (!dispatchedDate || !/^\d{4}-\d{2}-\d{2}$/.test(dispatchedDate)) return 0;
  const saved = lagosDay(savedAtMs - LATE_ENTRY_GRACE_MS);
  if (saved <= dispatchedDate) return 0;
  return Math.round((Date.parse(`${saved}T12:00:00Z`) - Date.parse(`${dispatchedDate}T12:00:00Z`)) / 86_400_000);
}

/** "2 h 30 min", "45 min". */
export function minutesText(total: number) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

// ── Weekly review ───────────────────────────────────────────────────────────

/** Each score below 100 takes `perScore` off. */
export function reviewDeduction(accuracy: number, speed: number, perScore: number) {
  return (accuracy < 100 ? perScore : 0) + (speed < 100 ? perScore : 0);
}

export type ReviewInput = { accuracy: number; accuracyNote?: string | null; speed: number; speedNote?: string | null };

/** A problem with the scores, or "" when they can be saved. */
export function reviewProblem(input: ReviewInput) {
  for (const [label, score, note] of [["Accuracy", input.accuracy, input.accuracyNote], ["Speed", input.speed, input.speedNote]] as const) {
    if (!Number.isInteger(score) || score < 0 || score > 100) return `${label} must be a whole number from 0 to 100.`;
    if (score < 100 && String(note ?? "").trim().length < 5) return `${label} is below 100: write what went wrong (at least 5 letters).`;
  }
  return "";
}
