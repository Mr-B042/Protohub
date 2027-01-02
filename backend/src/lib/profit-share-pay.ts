import { featureSwitchOn } from "./feature-switches.js";
import { previewWeek } from "./profit-share-week.js";
import { PROFIT_SHARE_FIRST_WEEK } from "./profit-share-bonus.js";

/**
 * Is a week PAID on the new bonus rules? Only weeks from 3 Jan 2027, and only
 * while the Owner's "Pay on the new bonus rules" switch is on (step 3, Bright,
 * 2 Jan 2027). Weeks before 3 Jan 2027 are always paid on the old rules: last
 * year's bonuses are still being cleared.
 */
export const PAY_SWITCH = "bonus.new_rules_pay" as const;

export const isNewRulesWeek = (weekStart: string) => weekStart >= PROFIT_SHARE_FIRST_WEEK;

export async function newRulesPayOn(orgId: string, weekStart: string): Promise<boolean> {
  if (!isNewRulesWeek(weekStart)) return false;
  return featureSwitchOn(orgId, PAY_SWITCH);
}

/** The week's new-rules money when the week is paid on the new rules, else null. */
export async function newRulesPayWeek(orgId: string, branchId: string, weekStart: string, onlyRepId?: string) {
  if (!(await newRulesPayOn(orgId, weekStart))) return null;
  return previewWeek(orgId, branchId, weekStart, onlyRepId);
}

/** What the weekly report pages get: every rep's money (or one rep's) plus the team's last 4 weeks. */
export async function newRulesWeekFor(orgId: string, branchId: string, weekStart: string, onlyRepId?: string) {
  const week = await newRulesPayWeek(orgId, branchId, weekStart, onlyRepId);
  if (!week) return null;
  return { weekStart: week.weekStart, reportDay: week.reportDay, currency: week.currency, previousAddOnProfit: week.previousAddOnProfit, reps: week.reps };
}
