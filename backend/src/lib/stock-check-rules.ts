// ── Daily Stock Check: the rules (Bright, 2 Dec 2026) ──────────────────────
// Pure. Every working day the Logistics person pastes the stock count of
// every agent hub (one agent in one state) that holds stock.
//  - Nothing pasted for a hub by 12:00 → ₦100.
//  - A paste that doesn't match the system opens 30 minutes to fix it (paste
//    again after checking, or the Owner/Admin corrects the system stock).
//    Still not matching when the 30 minutes end → ₦100. Once a hub, once a day.
//  - The 30 minutes start at the FIRST paste that didn't match, so pasting
//    again and again never moves the deadline.
// Both charges come off the Logistics weekly bonus.

import { atHourMs, isWorkingDay } from "./logistics-bonus-rules.js";

export type StockCheckSettings = {
  hour: number; fixMinutes: number; amount: number; from: string;
  workingDays: number[]; daysOff: string[];
};

export const DEFAULT_STOCK_CHECK = { hour: 12, fixMinutes: 30, amount: 100, from: "2026-12-07" };

export type Paste = { atMs: number; matched: boolean };

export type HubDayStatus =
  | "rest"          // not a working day (or before the start): nothing owed
  | "todo"          // no paste yet, before the deadline
  | "missed"        // no paste by the deadline
  | "matched"       // the last paste matches (or the system was corrected to it)
  | "fixing"        // didn't match; the 30 minutes are running
  | "not_fixed"     // didn't match when the 30 minutes ended
  | "not_due";      // got stock after the deadline: not due today

export type HubDay = {
  status: HubDayStatus;
  deadlineMs: number;
  /** End of the 30 minutes, when a paste didn't match. */
  fixByMs: number | null;
  /** Charges owed so far for this hub today. */
  owesMissed: boolean;
  owesMismatch: boolean;
  /** Pasted after the deadline (still useful: it shows the true count). */
  late: boolean;
};

/**
 * One hub on one day. `pastes` in time order. `systemMatchesLast` = the
 * system stock, read now, equals the last paste (the system was corrected).
 */
export function hubDay(dateKey: string, pastes: Paste[], systemMatchesLast: boolean, nowMs: number, s: StockCheckSettings, required = true): HubDay {
  const deadlineMs = atHourMs(dateKey, s.hour);
  // A working day before the start is a practice day: statuses as normal, nothing charged.
  const working = isWorkingDay(dateKey, s);
  const counts = working && dateKey >= s.from;
  const first = pastes[0];
  const late = !!first && first.atMs > deadlineMs;
  const owesMissed = counts && required && nowMs >= deadlineMs && (!first || late);

  const firstBad = pastes.find((paste) => !paste.matched);
  const fixByMs = firstBad ? firstBad.atMs + s.fixMinutes * 60_000 : null;
  // At the end of the 30 minutes: the last paste made by then decides.
  const judged = fixByMs !== null ? [...pastes].reverse().find((paste) => paste.atMs <= fixByMs) ?? null : null;
  const last = pastes[pastes.length - 1];
  const fixedInTime = !!judged && (judged.matched || (judged === last && systemMatchesLast));
  const owesMismatch = counts && fixByMs !== null && nowMs >= fixByMs && !fixedInTime;

  let status: HubDayStatus;
  if (last && (last.matched || systemMatchesLast)) status = "matched";
  else if (last && fixByMs !== null && nowMs < fixByMs) status = "fixing";
  else if (last) status = working ? "not_fixed" : "fixing";
  else if (!working) status = "rest";
  else if (nowMs < deadlineMs) status = "todo";
  else status = required ? "missed" : "not_due";
  return { status, deadlineMs, fixByMs, owesMissed, owesMismatch, late };
}
