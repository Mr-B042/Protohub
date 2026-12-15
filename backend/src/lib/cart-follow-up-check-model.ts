// Abandoned-cart follow-up check (Bright, 15 Dec 2026): the order follow-up
// check, for carts. Tap a log on the cart board to see everything the rep did
// on the cart, the timings and anything that looks like a log without real
// work; plus a foul-play summary for every rep. Owner / Admin / Manager only.
// Pure rules, unit-tested; no database here.
//
// Carts have no Morning / Afternoon slots (one log a day clears the cart), so
// the slot checks of orders don't apply. What carts have instead: every tap on
// Call / WhatsApp / SMS in Protohub is stored (cart_contact_taps, mig 365) and
// the log keeps the time of that tap, so "talked to the customer" saved 15
// seconds after tapping Call can be spotted.

import { BURST_SECONDS, lagosDay, lagosTime, sameWordsKey, workingDaysBetween } from "./follow-up-check-model.js";

/** Taps were first stored on this day; logs before it have no tap to check. */
export const TAP_RULE_START = "2026-11-24";
/** "Talked" on a call saved sooner than this after tapping Call is too short to be real. */
export const QUICK_CALL_SECONDS = 45;

export type CartLog = {
  id: string;
  cartId: string;
  savedAt: string;
  channel: string;
  /** "Interested", "Unresponsive", … */
  outcome: string;
  /** The rep's own words (custom outcome + note). Compared for copying. */
  words: string;
  reached: boolean | null;
  /** When the rep tapped Call / WhatsApp / SMS before this log, and on which. */
  tappedAt: string | null;
  tapChannel: string | null;
};

export type CartFlagLog = { cartId: string; savedAt: string; savedTime: string; outcome: string; words: string; channel: string; self: boolean; customer?: string };
export type CartFlag = { level: "red" | "amber"; code: "burst" | "same_words" | "late_hour" | "quick_tap" | "no_tap"; text: string; logs?: CartFlagLog[] };

const asFlagLog = (l: CartLog, self: boolean): CartFlagLog => ({ cartId: l.cartId, savedAt: l.savedAt, savedTime: lagosTime(l.savedAt), outcome: l.outcome, words: l.words, channel: l.channel, self });
const evidence = (log: CartLog, others: CartLog[]) => [asFlagLog(log, true), ...others.map((o) => asFlagLog(o, false))].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
const lagosHour = (iso: string) => new Date(Date.parse(iso) + 3_600_000).getUTCHours();
const secondsBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 1000;

/** Seconds from the Call / WhatsApp tap to the save, when there was a tap. */
export const tapGapSeconds = (l: Pick<CartLog, "tappedAt" | "savedAt">) =>
  l.tappedAt ? Math.max(0, Math.round((Date.parse(l.savedAt) - Date.parse(l.tappedAt)) / 1000)) : null;

/** Checks on one log that need nothing but the log itself. */
function ownFlags(log: CartLog): CartFlag[] {
  const flags: CartFlag[] = [];
  const gap = tapGapSeconds(log);
  const tapWord = log.tapChannel === "whatsapp" ? "WhatsApp" : log.tapChannel === "sms" ? "SMS" : "Call";
  if (log.reached && gap !== null && log.tapChannel === "call" && gap < QUICK_CALL_SECONDS) {
    flags.push({ level: "red", code: "quick_tap", text: `Says they talked to the customer, but it was saved ${gap} seconds after tapping ${tapWord}. A real call takes longer than that.` });
  }
  if (!log.tappedAt && log.channel !== "Email" && lagosDay(log.savedAt) >= TAP_RULE_START) {
    flags.push({ level: "amber", code: "no_tap", text: "No Call or WhatsApp tap in Protohub before this log, so there is no sign the customer was contacted from here." });
  }
  const h = lagosHour(log.savedAt);
  if (h >= 21 || h < 7) flags.push({ level: "amber", code: "late_hour", text: `Saved at ${lagosTime(log.savedAt)}, outside working hours.` });
  return flags;
}

export function checkCartLogs(args: {
  /** This rep's logs on this cart. */
  logs: CartLog[];
  /** This rep's logs on OTHER carts, on the same days. */
  others: CartLog[];
}) {
  const logs = [...args.logs].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const othersByDay = new Map<string, CartLog[]>();
  for (const o of args.others) {
    const d = lagosDay(o.savedAt);
    othersByDay.set(d, [...(othersByDay.get(d) ?? []), o]);
  }
  const timeline = logs.map((log) => {
    const flags = ownFlags(log);
    const day = lagosDay(log.savedAt);
    const sameDay = othersByDay.get(day) ?? [];
    const burst = sameDay.filter((o) => o.cartId !== log.cartId && secondsBetween(o.savedAt, log.savedAt) <= BURST_SECONDS);
    if (burst.length >= 2) {
      const times = [log, ...burst].map((l) => l.savedAt).sort();
      flags.unshift({
        level: burst.length >= 4 ? "red" : "amber", code: "burst",
        text: `${burst.length} other carts logged within 2 minutes (${lagosTime(times[0])}–${lagosTime(times[times.length - 1])}). Calling or messaging each customer takes longer than that.`,
        logs: evidence(log, burst)
      });
    }
    const key = sameWordsKey(log.words);
    if (key.length >= 6) {
      const sameLogs = sameDay.filter((o) => o.cartId !== log.cartId && sameWordsKey(o.words) === key);
      const n = new Set(sameLogs.map((o) => o.cartId)).size;
      if (n >= 4) flags.push({ level: "amber", code: "same_words", text: `The same words were written on ${n} other carts that day.`, logs: evidence(log, sameLogs) });
    }
    return { ...log, day, savedTime: lagosTime(log.savedAt), tapGapSeconds: tapGapSeconds(log), others: burst.length, flags };
  });
  const red = timeline.reduce((n, t) => n + t.flags.filter((f) => f.level === "red").length, 0);
  const amber = timeline.reduce((n, t) => n + t.flags.filter((f) => f.level === "amber").length, 0);
  const verdict: "clean" | "check" | "suspicious" = red > 0 ? "suspicious" : amber > 0 ? "check" : "clean";
  return { timeline, red, amber, verdict };
}

/** The time frame of the follow-up on this cart. */
export function cartTimeFrame(args: { assignedAt: string; logs: Array<Pick<CartLog, "savedAt">>; today: string; finishedDay?: string | null }) {
  const saved = args.logs.map((l) => l.savedAt).sort();
  const days = [...new Set(saved.map(lagosDay))].sort();
  const assignedDay = lagosDay(args.assignedAt);
  const end = args.finishedDay && args.finishedDay < args.today ? args.finishedDay : args.today;
  let longestGap = 0;
  for (let i = 1; i < days.length; i++) longestGap = Math.max(longestGap, workingDaysBetween(days[i - 1], days[i]) - 2);
  if (days.length) longestGap = Math.max(longestGap, workingDaysBetween(days[days.length - 1], end) - 2);
  const first = saved[0] ?? null;
  const workingDays = workingDaysBetween(assignedDay, end);
  return {
    assignedAt: args.assignedAt,
    firstLogAt: first,
    hoursToFirst: first ? Math.round(((Date.parse(first) - Date.parse(args.assignedAt)) / 3_600_000) * 10) / 10 : null,
    lastLogAt: saved[saved.length - 1] ?? null,
    logs: args.logs.length,
    daysLogged: days.length,
    workingDays,
    /** Working days since assigning with no log (today not counted until it's over). */
    missedDays: Math.max(0, workingDays - days.length - (days.includes(end) ? 0 : 1)),
    longestGapDays: days.length ? Math.max(0, longestGap) : workingDays
  };
}

// ── Foul-play summary for every rep ─────────────────────────────────────────

export type CartRepLog = CartLog & { repId: string };
export type CartFoulExample = { cartId: string; savedAt: string; savedTime: string; day: string; why: string; level: "red" | "amber" };

export function repCartFoulPlay(logs: CartRepLog[]) {
  const sorted = [...logs].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const n = sorted.length;
  let burstRed = 0, burstAmber = 0, sameWords = 0, lateHour = 0, quickTap = 0, noTap = 0, evening = 0;
  const flagged = new Set<string>();
  const examples: CartFoulExample[] = [];
  const add = (l: CartLog, level: "red" | "amber", why: string) => { flagged.add(l.id); examples.push({ cartId: l.cartId, savedAt: l.savedAt, savedTime: lagosTime(l.savedAt), day: lagosDay(l.savedAt), why, level }); };

  const wordsByDay = new Map<string, Map<string, Set<string>>>();
  for (const l of sorted) {
    const k = sameWordsKey(l.words);
    if (k.length < 6) continue;
    const d = lagosDay(l.savedAt);
    const m = wordsByDay.get(d) ?? new Map<string, Set<string>>();
    m.set(k, (m.get(k) ?? new Set()).add(l.cartId));
    wordsByDay.set(d, m);
  }

  let worstBurst: { count: number; from: string; to: string; day: string } | null = null;
  let lo = 0;
  for (let i = 0; i < n; i++) {
    const l = sorted[i];
    const t = Date.parse(l.savedAt);
    while (lo < n && Date.parse(sorted[lo].savedAt) < t - BURST_SECONDS * 1000) lo++;
    const others = new Set<string>();
    for (let j = lo; j < n && Date.parse(sorted[j].savedAt) <= t + BURST_SECONDS * 1000; j++) if (sorted[j].cartId !== l.cartId) others.add(sorted[j].cartId);
    if (lagosHour(l.savedAt) >= 16) evening++;
    if (others.size >= 4) { burstRed++; add(l, "red", `${others.size} other carts within 2 min`); }
    else if (others.size >= 2) { burstAmber++; add(l, "amber", `${others.size} other carts within 2 min`); }
    for (const f of ownFlags(l)) {
      if (f.code === "quick_tap") { quickTap++; add(l, "red", `"Talked", saved ${tapGapSeconds(l)} s after tapping Call`); }
      if (f.code === "no_tap") { noTap++; add(l, "amber", "No Call or WhatsApp tap first"); }
      if (f.code === "late_hour") { lateHour++; add(l, "amber", `Saved at ${lagosTime(l.savedAt)}`); }
    }
    const k = sameWordsKey(l.words);
    if (k.length >= 6 && (wordsByDay.get(lagosDay(l.savedAt))?.get(k)?.size ?? 0) >= 5) { sameWords++; flagged.add(l.id); }
    if (others.size + 1 >= 3 && (!worstBurst || others.size + 1 > worstBurst.count)) {
      const win = sorted.filter((o) => Math.abs(Date.parse(o.savedAt) - t) <= BURST_SECONDS * 1000);
      worstBurst = { count: others.size + 1, from: lagosTime(win[0].savedAt), to: lagosTime(win[win.length - 1].savedAt), day: lagosDay(l.savedAt) };
    }
  }

  const hours = new Map<number, number>();
  for (const l of sorted) hours.set(lagosHour(l.savedAt), (hours.get(lagosHour(l.savedAt)) ?? 0) + 1);
  const busiestHour = [...hours.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const red = burstRed + quickTap;
  const amber = burstAmber + sameWords + lateHour + noTap;
  const seen = new Set<string>();
  const worst = examples
    .sort((a, b) => (a.level === b.level ? b.savedAt.localeCompare(a.savedAt) : a.level === "red" ? -1 : 1))
    .filter((e) => { const k = `${e.cartId}|${e.day}|${e.why.split(" ")[0]}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 12);
  return {
    logs: n, flaggedLogs: flagged.size, flaggedPct: n ? Math.round((flagged.size / n) * 100) : 0,
    red, amber, burstLogs: burstRed + burstAmber, burstRed, sameWords, lateHour, quickTap, noTap,
    eveningPct: n ? Math.round((evening / n) * 100) : 0, busiestHour, worstBurst, worst
  };
}
