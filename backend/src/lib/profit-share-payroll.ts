import { NEW_RULES_ID, PROFIT_SHARE_FIRST_WEEK } from "./profit-share-bonus.js";

/**
 * Payroll on the new bonus rules (step 3, Bright, 2 Jan 2027). Pure, so the
 * split between old and new weeks can be tested on its own.
 *
 * - Weeks before 3 Jan 2027 stay on the old rules exactly as before.
 * - The old ₦200-per-delivered-order bonus stops for orders placed from 3 Jan
 *   2027, and for older orders delivered after 5 Jan 2027 (the last old report
 *   day); those are paid as late deliveries on the new rules instead.
 * - New-rules weeks pay the bonus frozen on the rep's LOCKED weekly report,
 *   in the month the week ENDS in (like payout changes and review bonuses),
 *   so every week is paid in exactly one month.
 */
export const LAST_OLD_REPORT_DAY = "2027-01-05";

const addDays = (dateKey: string, days: number) => {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Still paid the old per-order bonus? (placed before 3 Jan 2027 and delivered by 5 Jan 2027). */
export function legacyOrderBonusApplies(createdKey: string, deliveredKey: string): boolean {
  if (!createdKey || createdKey >= PROFIT_SHARE_FIRST_WEEK) return false;
  return !!deliveredKey && deliveredKey <= LAST_OLD_REPORT_DAY;
}

/** New-rules week starts whose week ends inside [periodStart, periodEnd). */
export function newRulesWeeksForMonth(periodStartDate: string, periodEndDate: string): string[] {
  const weeks: string[] = [];
  for (let ws = PROFIT_SHARE_FIRST_WEEK; ws < periodEndDate; ws = addDays(ws, 7)) {
    const end = addDays(ws, 6);
    if (end >= periodStartDate && end < periodEndDate) weeks.push(ws);
  }
  return weeks;
}

export type NewRulesReportRow = { rep_id: string; week_start: string; status: string; snapshot: any };
export type NewRulesPayrollRep = {
  total: number;
  weeks: Array<{ weekStart: string; total: number; status: string; paid: boolean }>;
  /** Weeks on the new rules that are not locked yet, so not paid in this run. */
  notLocked: number;
};

/** The new-rules bonus per rep for a month: only locked reports count. */
export function newRulesBonusByRep(rows: NewRulesReportRow[], weekStarts: string[]): Map<string, NewRulesPayrollRep> {
  const wanted = new Set(weekStarts);
  const byRep = new Map<string, NewRulesPayrollRep>();
  for (const row of rows) {
    if (!wanted.has(row.week_start)) continue;
    if (row.snapshot?.rules !== NEW_RULES_ID) continue;
    const amount = Math.max(0, Math.round(Number(row.snapshot?.newRules?.pay?.total ?? 0)) || 0);
    const paid = row.status === "locked";
    const entry = byRep.get(row.rep_id) ?? { total: 0, weeks: [], notLocked: 0 };
    entry.weeks.push({ weekStart: row.week_start, total: amount, status: row.status, paid });
    if (paid) entry.total += amount; else entry.notLocked += 1;
    byRep.set(row.rep_id, entry);
  }
  for (const entry of byRep.values()) entry.weeks.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  return byRep;
}
