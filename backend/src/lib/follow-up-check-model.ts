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
export type FlagLog = { orderId: string; savedAt: string; savedTime: string; outcome: string; channels: string[]; self: boolean; customer?: string; slot: "morning" | "later" | null; shownTime: string };
export type Flag = { level: "red" | "amber"; code: "slot_late" | "other_day" | "burst" | "same_words" | "no_recording" | "late_hour" | "pair"; text: string; logs?: FlagLog[] };

const asFlagLog = (l: CheckLog, self: boolean): FlagLog => ({ orderId: l.orderId, savedAt: l.savedAt, savedTime: lagosTime(l.savedAt), outcome: l.outcome, channels: l.channels, self, slot: claimedSlot(l), shownTime: lagosTime(l.at) });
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
      flags.push({ level: "red", code: "slot_late", text: `Marked as the Morning chase, but saved at ${lagosTime(log.savedAt)} ${Number(lagosTime(log.savedAt).slice(0, 2)) >= 16 ? "in the evening" : "in the afternoon"}.` });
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

// ── Foul-play summary for every rep (Bright, 15 Dec 2026) ───────────────────
// Same rules as the per-order check, run over all of a rep's logs in a period,
// so leaders can see who games the follow-up most. Recordings are not used here
// (the recorder is off for most reps); the order window still checks them.

export type RepLog = CheckLog & { repId: string };
export type FoulExample = { orderId: string; savedAt: string; savedTime: string; day: string; why: string; level: "red" | "amber" };

export function repFoulPlay(logs: RepLog[]) {
  const sorted = [...logs].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const n = sorted.length;
  let morningLate = 0, otherDay = 0, burstRed = 0, burstAmber = 0, sameWords = 0, lateHour = 0, pairs = 0, evening = 0;
  const flagged = new Set<string>();
  const examples: FoulExample[] = [];
  const add = (l: CheckLog, level: "red" | "amber", why: string) => { flagged.add(l.id); examples.push({ orderId: l.orderId, savedAt: l.savedAt, savedTime: lagosTime(l.savedAt), day: lagosDay(l.at), why, level }); };

  // Words used per day → how many orders got them.
  const wordsByDay = new Map<string, Map<string, Set<string>>>();
  for (const l of sorted) {
    const k = sameWordsKey(l.outcome);
    if (k.length < 6) continue;
    const d = lagosDay(l.savedAt);
    const m = wordsByDay.get(d) ?? new Map<string, Set<string>>();
    m.set(k, (m.get(k) ?? new Set()).add(l.orderId));
    wordsByDay.set(d, m);
  }

  // Busiest 2-minute window of the period.
  let worstBurst: { count: number; from: string; to: string; day: string } | null = null;
  let lo = 0;
  for (let i = 0; i < n; i++) {
    const l = sorted[i];
    const t = Date.parse(l.savedAt);
    // other orders within ±2 min (two pointers over the sorted list)
    while (lo < n && Date.parse(sorted[lo].savedAt) < t - BURST_SECONDS * 1000) lo++;
    const others = new Set<string>();
    for (let j = lo; j < n && Date.parse(sorted[j].savedAt) <= t + BURST_SECONDS * 1000; j++) if (sorted[j].orderId !== l.orderId) others.add(sorted[j].orderId);
    const h = lagosHour(l.savedAt);
    if (h >= 16) evening++;

    const slot = claimedSlot(l);
    const late = minutesBetween(l.at, l.savedAt) > 5;
    if (slot && late && lagosDay(l.savedAt) !== lagosDay(l.at)) { otherDay++; add(l, "red", `Shows on ${lagosDay(l.at)}, saved ${lagosDay(l.savedAt)}`); }
    else if (slot === "morning" && late && h >= 12) { morningLate++; add(l, "red", `Morning chase saved at ${lagosTime(l.savedAt)}`); }
    if (others.size >= 4) { burstRed++; add(l, "red", `${others.size} other orders within 2 min`); }
    else if (others.size >= 2) { burstAmber++; add(l, "amber", `${others.size} other orders within 2 min`); }
    const k = sameWordsKey(l.outcome);
    if (k.length >= 6 && (wordsByDay.get(lagosDay(l.savedAt))?.get(k)?.size ?? 0) >= 5) { sameWords++; flagged.add(l.id); }
    if (h >= 21 || h < 7) { lateHour++; add(l, "amber", `Saved at ${lagosTime(l.savedAt)}`); }
    if (!worstBurst || others.size + 1 > worstBurst.count) {
      const win = sorted.filter((o) => Math.abs(Date.parse(o.savedAt) - t) <= BURST_SECONDS * 1000);
      if (others.size + 1 >= 3) worstBurst = { count: others.size + 1, from: lagosTime(win[0].savedAt), to: lagosTime(win[win.length - 1].savedAt), day: lagosDay(l.savedAt) };
    }
  }

  // Morning + later chase of one order and day, saved in one sitting.
  const byOrderDay = new Map<string, CheckLog[]>();
  for (const l of sorted) { const k = `${l.orderId}|${lagosDay(l.at)}`; byOrderDay.set(k, [...(byOrderDay.get(k) ?? []), l]); }
  for (const group of byOrderDay.values()) {
    const m = group.find((e) => claimedSlot(e) === "morning" || (!claimedSlot(e) && lagosHour(e.at) < 12));
    const later = group.find((e) => e !== m && (claimedSlot(e) === "later" || (!claimedSlot(e) && lagosHour(e.at) >= 12)));
    if (m && later && minutesBetween(m.savedAt, later.savedAt) < PAIR_MINUTES) {
      pairs++;
      add(later, "amber", `Morning + Afternoon saved ${Math.round(minutesBetween(m.savedAt, later.savedAt))} min apart`);
    }
  }

  // Hour of day most logs were saved in.
  const hours = new Map<number, number>();
  for (const l of sorted) hours.set(lagosHour(l.savedAt), (hours.get(lagosHour(l.savedAt)) ?? 0) + 1);
  const busiestHour = [...hours.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const red = morningLate + otherDay + burstRed;
  const amber = burstAmber + sameWords + lateHour + pairs;
  // Worst first: red before amber, newest first; one line per order+reason.
  const seen = new Set<string>();
  const worst = examples
    .sort((a, b) => (a.level === b.level ? b.savedAt.localeCompare(a.savedAt) : a.level === "red" ? -1 : 1))
    .filter((e) => { const k = `${e.orderId}|${e.day}|${e.why.split(" ")[0]}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 12);
  return {
    logs: n, flaggedLogs: flagged.size, flaggedPct: n ? Math.round((flagged.size / n) * 100) : 0,
    red, amber, morningLate: morningLate + otherDay, pairs, burstLogs: burstRed + burstAmber, burstRed, sameWords, lateHour,
    eveningPct: n ? Math.round((evening / n) * 100) : 0, busiestHour, worstBurst, worst
  };
}
