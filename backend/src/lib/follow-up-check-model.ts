// Follow-up check (Bright, 15 Dec 2026): tap a follow-up log on the Daily Log
// grid to see everything this rep did on the order, the timings, and anything
// that looks like a log without real work. Owner / Admin / Manager only.
// Pure rules, unit-tested; no database here.
//
// What Protohub can check: when each log was really saved (created_at, even
// when a slot pinned attempted_at to 09:30 / 13:30), what else the rep logged
// around it, the words used, and call recordings while the recorder is on.
// What it cannot: unanswered calls (no recording exists) and WhatsApp (order
// WhatsApp opens are not recorded).

import { talkedCall } from "./call-coverage-model.js";

export const LAGOS_OFFSET_MS = 60 * 60 * 1000;
/** Other orders logged within this many seconds either side count as one burst. */
export const BURST_SECONDS = 120;
/** Morning and later chase saved closer than this = probably one sitting. */
export const PAIR_MINUTES = 30;

export type CheckLog = {
  id: string;
  orderId: string;
  /** What the grid shows (a picked slot pins it to 09:30 / 13:30 Lagos). */
  at: string;
  /** When it was really saved. */
  savedAt: string;
  channels: string[];
  outcome: string;
  reached: boolean | null;
};

/** A log shown under a flag (the burst / same-words evidence). */
export type FlagLog = { orderId: string; savedAt: string; savedTime: string; outcome: string; channels: string[]; self: boolean; customer?: string };
export type Flag = { level: "red" | "amber"; code: "slot_late" | "other_day" | "burst" | "same_words" | "no_recording" | "late_hour" | "pair"; text: string; logs?: FlagLog[] };

const asFlagLog = (l: CheckLog, self: boolean): FlagLog => ({ orderId: l.orderId, savedAt: l.savedAt, savedTime: lagosTime(l.savedAt), outcome: l.outcome, channels: l.channels, self });
/** This log and the others, in save order. */
const evidence = (log: CheckLog, others: CheckLog[]) => [asFlagLog(log, true), ...others.map((o) => asFlagLog(o, false))].sort((a, b) => a.savedAt.localeCompare(b.savedAt));

const lagos = (iso: string) => new Date(Date.parse(iso) + LAGOS_OFFSET_MS);
export const lagosDay = (iso: string) => lagos(iso).toISOString().slice(0, 10);
export const lagosTime = (iso: string) => lagos(iso).toISOString().slice(11, 16);
const lagosHour = (iso: string) => lagos(iso).getUTCHours();

/** "morning" / "later" when a slot was picked (time pinned to 09:30 / 13:30 Lagos), else null. */
export function claimedSlot(log: Pick<CheckLog, "at">): "morning" | "later" | null {
  const t = lagos(log.at).toISOString().slice(11, 19);
  return t === "09:30:00" ? "morning" : t === "13:30:00" ? "later" : null;
}

/** Words compared without case, spaces or punctuation. */
export const sameWordsKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const minutesBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 60_000;

export function checkLogs(args: {
  /** This rep's logs on this order, any order. */
  logs: CheckLog[];
  /** This rep's logs on OTHER orders, on the same days. */
  others: CheckLog[];
  /** Start times of this rep's recorded calls with this customer. */
  recordings: string[];
  /** Days the rep's recorder was working (any recording that day). Empty + recorderOn false = can't check. */
  recorderOn: boolean;
}) {
  const logs = [...args.logs].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const recordedDays = new Set(args.recordings.map(lagosDay));
  const othersByDay = new Map<string, CheckLog[]>();
  for (const o of args.others) {
    const d = lagosDay(o.savedAt);
    othersByDay.set(d, [...(othersByDay.get(d) ?? []), o]);
  }

  const timeline = logs.map((log) => {
    const flags: Flag[] = [];
    const day = lagosDay(log.at);
    const savedDay = lagosDay(log.savedAt);
    const slot = claimedSlot(log);
    const late = minutesBetween(log.at, log.savedAt) > 5;

    // 1. A picked slot vs the real save time.
    if (slot && late && savedDay !== day) {
      flags.push({ level: "red", code: "other_day", text: `Shows on ${day} but was saved on ${savedDay} at ${lagosTime(log.savedAt)}.` });
    } else if (slot === "morning" && late && lagosHour(log.savedAt) >= 12) {
      flags.push({ level: "red", code: "slot_late", text: `Marked as the Morning chase, but saved at ${lagosTime(log.savedAt)} in the afternoon.` });
    }

    // 2. Many orders logged in the same couple of minutes.
    const sameDay = othersByDay.get(savedDay) ?? [];
    const burst = sameDay.filter((o) => o.orderId !== log.orderId && minutesBetween(o.savedAt, log.savedAt) * 60 <= BURST_SECONDS);
    if (burst.length >= 2) {
      const times = [log, ...burst].map((l) => l.savedAt).sort();
      flags.push({
        level: burst.length >= 4 ? "red" : "amber", code: "burst",
        text: `${burst.length} other orders logged within 2 minutes (${lagosTime(times[0])}–${lagosTime(times[times.length - 1])}). Calling and messaging each customer takes longer than that.`,
        logs: evidence(log, burst)
      });
    }

    // 3. The same words on many orders that day.
    const key = sameWordsKey(log.outcome);
    if (key.length >= 6) {
      const sameLogs = sameDay.filter((o) => o.orderId !== log.orderId && sameWordsKey(o.outcome) === key);
      const same = new Set(sameLogs.map((o) => o.orderId));
      if (same.size >= 4) flags.push({ level: "amber", code: "same_words", text: `The same words were logged on ${same.size} other orders that day.`, logs: evidence(log, sameLogs) });
    }

    // 4. Says they talked on a call, recorder on, no recording with this customer that day.
    if (args.recorderOn && talkedCall({ channels: log.channels, reached: log.reached, outcome: log.outcome }) && !recordedDays.has(savedDay)) {
      flags.push({ level: "red", code: "no_recording", text: "Logged as a call where they talked, but there is no recorded call with this customer that day." });
    }

    // 5. Saved outside working hours.
    const h = lagosHour(log.savedAt);
    if (h >= 21 || h < 7) flags.push({ level: "amber", code: "late_hour", text: `Saved at ${lagosTime(log.savedAt)}, outside working hours.` });

    return { ...log, day, savedDay, slot, savedTime: lagosTime(log.savedAt), shownTime: lagosTime(log.at), others: burst.length, flags };
  });

  // 6. Morning and later chase of one day saved in one sitting.
  const byDay = new Map<string, typeof timeline>();
  for (const t of timeline) byDay.set(t.day, [...(byDay.get(t.day) ?? []), t]);
  for (const entries of byDay.values()) {
    const morning = entries.find((e) => e.slot === "morning" || (!e.slot && lagosHour(e.at) < 12));
    const later = entries.find((e) => e !== morning && (e.slot === "later" || (!e.slot && lagosHour(e.at) >= 12)));
    if (morning && later && minutesBetween(morning.savedAt, later.savedAt) < PAIR_MINUTES) {
      const gap = Math.round(minutesBetween(morning.savedAt, later.savedAt));
      later.flags.push({ level: "amber", code: "pair", text: `Morning and Afternoon/Evening chases were saved ${gap} minute${gap === 1 ? "" : "s"} apart, not hours apart.` });
    }
  }

  const red = timeline.reduce((n, t) => n + t.flags.filter((f) => f.level === "red").length, 0);
  const amber = timeline.reduce((n, t) => n + t.flags.filter((f) => f.level === "amber").length, 0);
  const verdict: "clean" | "check" | "suspicious" = red > 0 ? "suspicious" : amber > 0 ? "check" : "clean";
  return { timeline, red, amber, verdict };
}

/** Mon–Sat days from `from` to `to` (Lagos day keys), both included. */
export function workingDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = Date.parse(`${from}T12:00:00Z`); d <= Date.parse(`${to}T12:00:00Z`); d += 86_400_000) if (new Date(d).getUTCDay() !== 0) n++;
  return n;
}

/** The time frame of the follow-up on this order. */
export function timeFrame(args: { assignedAt: string; logs: Array<Pick<CheckLog, "at" | "savedAt">>; missedDays: number; today: string }) {
  const saved = args.logs.map((l) => l.savedAt).sort();
  const days = [...new Set(args.logs.map((l) => lagosDay(l.at)))].sort();
  const assignedDay = lagosDay(args.assignedAt);
  let longestGap = 0;
  // Working days strictly between two logged days; after the last log, up to yesterday (today isn't over).
  for (let i = 1; i < days.length; i++) longestGap = Math.max(longestGap, workingDaysBetween(days[i - 1], days[i]) - 2);
  if (days.length) longestGap = Math.max(longestGap, workingDaysBetween(days[days.length - 1], args.today) - 2);
  const first = saved[0] ?? null;
  return {
    assignedAt: args.assignedAt,
    firstLogAt: first,
    hoursToFirst: first ? Math.round(((Date.parse(first) - Date.parse(args.assignedAt)) / 3_600_000) * 10) / 10 : null,
    lastLogAt: saved[saved.length - 1] ?? null,
    logs: args.logs.length,
    daysLogged: days.length,
    workingDays: workingDaysBetween(assignedDay, args.today),
    missedDays: args.missedDays,
    /** Most working days in a row with no log (up to today). */
    longestGapDays: days.length ? longestGap : workingDaysBetween(assignedDay, args.today)
  };
}
