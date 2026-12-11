// ── Logistics weekly bonus: the rules (Bright, 2 Dec 2026) ─────────────────
// Pure: no database here, so it can be tested. lib/logistics-bonus.ts loads
// the deliveries and saves the charges.
//
// Bright's choices:
//  - The Inventory & Logistics person earns ₦7,500 a week (Sunday–Saturday).
//  - Every delivered order must be logged in Delivered Stock Reconciliation
//    by 8 AM the next working day (Sundays and days off never count, so
//    Saturday's deliveries are due Monday 8 AM).
//  - Late: ₦50 per piece of the order's MAIN product, charged at the deadline
//    and again at 8 AM every working day after, until it is logged.
//  - Waybill follow-up fines come off this bonus too.
//  - A week that ends below zero is owed to the company and comes off the next
//    week, and the week after, until it is paid back.
//  - Only deliveries from Mon 7 Dec 2026 count; the old backlog is never charged.

export type BonusSettings = {
  weeklyAmount: number;
  perPiece: number;
  /** Hour of the day (Lagos) the log is due, e.g. 9 = 9 AM (a warning hour). */
  deadlineHour: number;
  /** Hour the charge is made if it is still not logged (Bright, 2 Dec 2026: due 9 AM, charged 10 AM). */
  chargeHour: number;
  /** 0 = Sunday ... 6 = Saturday. */
  workingDays: number[];
  /** Extra days off (YYYY-MM-DD) that never count as a working day. */
  daysOff: string[];
  /** No delivery before this day (Lagos) is ever charged; no week before its Sunday is counted. */
  chargesFrom: string;
  responsibleUserId: string | null;
  /** Daily Stock Check (2 Dec 2026): paste every hub's count by this hour. */
  stockCheckHour: number;
  stockCheckFixMinutes: number;
  stockCheckAmount: number;
  stockCheckFrom: string;
  /** Weekly review (11 Dec 2026): Accuracy + Speed out of 100, each below 100 takes this off. */
  reviewDeduction: number;
  /** First week (its Sunday or any day in it) that needs a locked review before it is paid. */
  reviewFrom: string;
  /** Waybill checks (11 Dec 2026): received too fast, entered late, sent with no waybill. */
  waybillCheckAmount: number;
  waybillChecksFrom: string;
};

export const DEFAULT_BONUS_SETTINGS: BonusSettings = {
  weeklyAmount: 7500, perPiece: 50, deadlineHour: 9, chargeHour: 10, workingDays: [1, 2, 3, 4, 5, 6],
  daysOff: ["2026-12-25", "2026-12-26", "2027-01-01"], chargesFrom: "2026-12-07", responsibleUserId: null,
  stockCheckHour: 12, stockCheckFixMinutes: 30, stockCheckAmount: 100, stockCheckFrom: "2026-12-07",
  reviewDeduction: 1000, reviewFrom: "2026-12-13", waybillCheckAmount: 200, waybillChecksFrom: "2026-12-13"
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const intIn = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(value));
  return value !== undefined && value !== null && value !== "" && Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

export function cleanBonusSettings(raw: Record<string, unknown> | null | undefined): BonusSettings {
  const r = raw ?? {};
  const pick = (snake: string, camel: string) => r[snake] ?? r[camel];
  const money = (value: unknown, fallback: number) => { const n = Number(value); return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback; };
  const days = Array.isArray(pick("working_days", "workingDays")) ? pick("working_days", "workingDays") as unknown[] : DEFAULT_BONUS_SETTINGS.workingDays;
  const off = Array.isArray(pick("days_off", "daysOff")) ? pick("days_off", "daysOff") as unknown[] : DEFAULT_BONUS_SETTINGS.daysOff;
  const from = String(pick("charges_from", "chargesFrom") ?? "");
  const hour = Math.round(Number(pick("deadline_hour", "deadlineHour")));
  const responsible = pick("responsible_user_id", "responsibleUserId");
  return {
    weeklyAmount: money(pick("weekly_amount", "weeklyAmount"), DEFAULT_BONUS_SETTINGS.weeklyAmount),
    perPiece: money(pick("per_piece", "perPiece"), DEFAULT_BONUS_SETTINGS.perPiece),
    deadlineHour: Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_BONUS_SETTINGS.deadlineHour,
    // Never before the due hour.
    chargeHour: Math.max(Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_BONUS_SETTINGS.deadlineHour, intIn(pick("charge_hour", "chargeHour"), 0, 23, DEFAULT_BONUS_SETTINGS.chargeHour)),
    workingDays: [...new Set(days.map((day) => Math.round(Number(day))).filter((day) => day >= 0 && day <= 6))].sort(),
    daysOff: [...new Set(off.map(String).filter((day) => DATE_RE.test(day)))].sort(),
    chargesFrom: DATE_RE.test(from) ? from : DEFAULT_BONUS_SETTINGS.chargesFrom,
    responsibleUserId: typeof responsible === "string" && responsible ? responsible : null,
    stockCheckHour: intIn(pick("stock_check_hour", "stockCheckHour"), 0, 23, DEFAULT_BONUS_SETTINGS.stockCheckHour),
    stockCheckFixMinutes: intIn(pick("stock_check_fix_minutes", "stockCheckFixMinutes"), 5, 240, DEFAULT_BONUS_SETTINGS.stockCheckFixMinutes),
    stockCheckAmount: money(pick("stock_check_amount", "stockCheckAmount"), DEFAULT_BONUS_SETTINGS.stockCheckAmount),
    stockCheckFrom: DATE_RE.test(String(pick("stock_check_from", "stockCheckFrom") ?? "")) ? String(pick("stock_check_from", "stockCheckFrom")) : DEFAULT_BONUS_SETTINGS.stockCheckFrom,
    reviewDeduction: money(pick("review_deduction", "reviewDeduction"), DEFAULT_BONUS_SETTINGS.reviewDeduction),
    reviewFrom: DATE_RE.test(String(pick("review_from", "reviewFrom") ?? "")) ? String(pick("review_from", "reviewFrom")) : DEFAULT_BONUS_SETTINGS.reviewFrom,
    waybillCheckAmount: money(pick("waybill_check_amount", "waybillCheckAmount"), DEFAULT_BONUS_SETTINGS.waybillCheckAmount),
    waybillChecksFrom: DATE_RE.test(String(pick("waybill_checks_from", "waybillChecksFrom") ?? "")) ? String(pick("waybill_checks_from", "waybillChecksFrom")) : DEFAULT_BONUS_SETTINGS.waybillChecksFrom
  };
}

// ── Lagos days ──────────────────────────────────────────────────────────────

const LAGOS_MS = 60 * 60_000;
export const lagosDay = (ms: number) => new Date(ms + LAGOS_MS).toISOString().slice(0, 10);
export const addDays = (dateKey: string, days: number) => new Date(Date.parse(`${dateKey}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (dateKey: string) => new Date(`${dateKey}T12:00:00Z`).getUTCDay();
/** The Sunday a week starts on. */
export const weekStartOf = (dateKey: string) => addDays(dateKey, -weekdayOf(dateKey));
/** `hour`:00 Lagos time on that day, as epoch ms. */
export const atHourMs = (dateKey: string, hour: number) => Date.parse(`${dateKey}T${String(hour).padStart(2, "0")}:00:00+01:00`);

export const isWorkingDay = (dateKey: string, settings: Pick<BonusSettings, "workingDays" | "daysOff">) =>
  settings.workingDays.includes(weekdayOf(dateKey)) && !settings.daysOff.includes(dateKey);

export function nextWorkingDay(dateKey: string, settings: Pick<BonusSettings, "workingDays" | "daysOff">) {
  let day = addDays(dateKey, 1);
  // A guard, in case every day were switched off.
  for (let i = 0; i < 60 && !isWorkingDay(day, settings); i += 1) day = addDays(day, 1);
  return day;
}

/** When a delivery must be logged by (deadlineHour, next working day) and when it is first charged (chargeHour, same day). */
export function deadlineFor(deliveredAtMs: number, settings: BonusSettings) {
  const day = nextWorkingDay(lagosDay(deliveredAtMs), settings);
  return { dateKey: day, ms: atHourMs(day, settings.deadlineHour), chargeMs: atHourMs(day, settings.chargeHour) };
}

/**
 * Every charge a delivery owes up to `untilMs` (when it was logged, or now):
 * one at chargeHour on the due day, then one at chargeHour each working day
 * after, for as long as it stays unlogged. Due at 9 AM, but a log made by
 * 9:59 AM still stops that day's charge.
 */
export function chargeDays(deliveredAtMs: number, untilMs: number, settings: BonusSettings): string[] {
  if (lagosDay(deliveredAtMs) < settings.chargesFrom) return [];
  const days: string[] = [];
  let day = deadlineFor(deliveredAtMs, settings).dateKey;
  for (let i = 0; i < 400 && atHourMs(day, settings.chargeHour) <= untilMs; i += 1) {
    days.push(day);
    day = nextWorkingDay(day, settings);
  }
  return days;
}

// ── The week's statement ────────────────────────────────────────────────────

export type WeekStatement = {
  weekStart: string;
  weekEnd: string;
  bonus: number;
  /** Owed from earlier weeks, taken off first. */
  broughtForward: number;
  lateLogCharges: number;
  waybillFines: number;
  /** Daily Stock Check: missed or not fixed in time. */
  stockCheckCharges: number;
  /** Waybill checks: received too fast, entered late, sent with no waybill. */
  waybillCheckFines: number;
  /** Weekly review: Accuracy / Speed below 100. */
  reviewDeduction: number;
  /** bonus − broughtForward − charges; below zero means money owed. */
  net: number;
  /** What is paid for the week (never below zero). */
  payout: number;
  /** Owed into next week (zero or more). */
  carriedForward: number;
};

/**
 * Weeks in order, each one's owed amount carried into the next.
 * `charges` maps weekStart → { lateLog, waybill } in naira.
 */
export type WeekCharges = { lateLog: number; waybill: number; stockCheck?: number; waybillCheck?: number; review?: number };
export function weekStatements(weekStarts: string[], charges: Map<string, WeekCharges>, weeklyAmount: number): WeekStatement[] {
  let owed = 0;
  return [...weekStarts].sort().map((weekStart) => {
    const c = charges.get(weekStart) ?? { lateLog: 0, waybill: 0 };
    const stockCheck = c.stockCheck ?? 0;
    const waybillCheck = c.waybillCheck ?? 0;
    const review = c.review ?? 0;
    const net = weeklyAmount - owed - c.lateLog - c.waybill - stockCheck - waybillCheck - review;
    const statement: WeekStatement = {
      weekStart, weekEnd: addDays(weekStart, 6), bonus: weeklyAmount, broughtForward: owed,
      lateLogCharges: c.lateLog, waybillFines: c.waybill, stockCheckCharges: stockCheck, waybillCheckFines: waybillCheck, reviewDeduction: review, net, payout: Math.max(0, net), carriedForward: Math.max(0, -net)
    };
    owed = statement.carriedForward;
    return statement;
  });
}

/** Every Sunday from the first counted week up to the week holding `todayKey`. */
export function weeksUpTo(chargesFrom: string, todayKey: string) {
  const out: string[] = [];
  for (let week = weekStartOf(chargesFrom); week <= weekStartOf(todayKey) && out.length < 520; week = addDays(week, 7)) out.push(week);
  return out;
}
