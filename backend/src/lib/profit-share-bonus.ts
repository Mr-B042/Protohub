/**
 * New bonus rules (Bright, chosen 25 Dec 2026, rules page
 * https://claude.ai/artifact/3x8MmpREeNjpr4dh1FdLz5). Shown side by side with
 * today's pay, and PAID for weeks from 3 Jan 2027 while the Owner's "Pay on
 * the new bonus rules" switch is on. Weeks before 3 Jan 2027 are always paid
 * on the old rules (last year's bonuses are still being cleared).
 *
 * Pure maths, no app state, so the same figures come out in tests and on screen.
 */

export const PROFIT_SHARE_FIRST_WEEK = "2027-01-03";

/** Money the server works out for one rep's week (branch currency). */
export type RepWeekInputs = {
  repId: string;
  name: string;
  /** Orders placed in the week (not held for review). */
  placed: number;
  /** Of those, delivered by the report Tuesday. */
  delivered: number;
  /** Price − product cost − delivery fee of those delivered orders. */
  deliveredProfit: number;
  /** Week's ad spend ÷ all orders placed that week × this rep's orders. */
  adCost: number;
  /** Extra profit the rep's upsells and cross-sells brought (never below 0 per kind). */
  addOnProfit: number;
  /** Delivered orders with an add-on worth ₦3,000+ extra profit. */
  addOnOrders: number;
  /** Earlier weeks' orders delivered after their own report day, inside this week's window. */
  lateProfit: number;
  lateOrders: number;
  /** Monthly fixed salary (pay structure), for the salary gate. */
  monthlySalary: number;
};

export type RepNewPay = {
  repId: string;
  name: string;
  rate: number;
  profitAfterAds: number;
  baseShare: number;
  base: number;
  late: number;
  addOnRate: number;
  addOnShare: number;
  addOnFactor: number;
  addOns: number;
  beforeCap: number;
  cap: number;
  capped: boolean;
  gateMet: boolean;
  weeklySalary: number;
  total: number;
  notes: string[];
};

export const weeklySalaryOf = (monthly: number) => (monthly * 12) / 52;

/** Base share of profit by the week's delivery rate. */
export function repBaseShare(rate: number) {
  if (rate >= 70) return 0.0375;
  if (rate >= 65) return 0.0275;
  if (rate >= 60) return 0.015;
  if (rate >= 55) return 0.005;
  return 0;
}

/** Add-on share rises with the share of delivered orders that carried a ₦3,000+ add-on. */
export function repAddOnShare(addOnRatePct: number) {
  if (addOnRatePct >= 16) return 0.3;
  if (addOnRatePct >= 12) return 0.25;
  if (addOnRatePct >= 8) return 0.2;
  return 0.15;
}

const round = (value: number) => Math.round(value);

export function repNewPay(input: RepWeekInputs, rate: number): RepNewPay {
  const notes: string[] = [];
  const profitAfterAds = input.deliveredProfit - input.adCost;
  const weeklySalary = weeklySalaryOf(input.monthlySalary);
  const gateMet = input.monthlySalary <= 0 || profitAfterAds >= weeklySalary;
  const baseShare = repBaseShare(rate);
  const addOnRate = input.delivered > 0 ? (input.addOnOrders / input.delivered) * 100 : 0;
  // 60%+: rising share in full. 55–59%: the basic 15%, halved. Under 55%: nothing.
  const addOnShare = rate >= 60 ? repAddOnShare(addOnRate) : rate >= 55 ? 0.15 : 0;
  const addOnFactor = rate >= 60 ? 1 : rate >= 55 ? 0.5 : 0;
  let base = 0;
  let late = 0;
  let addOns = 0;
  if (gateMet) {
    base = baseShare * Math.max(0, profitAfterAds - input.addOnProfit);
    late = baseShare * Math.max(0, input.lateProfit);
    addOns = addOnShare * addOnFactor * Math.max(0, input.addOnProfit);
  } else {
    notes.push("Profit after ads is below the weekly salary, so no bonus this week.");
  }
  if (rate < 55) notes.push("Delivery rate under 55%: no bonus.");
  else if (rate < 60) notes.push("Delivery rate 55–59%: add-ons at half of the basic 15%.");
  const beforeCap = base + late + addOns;
  const cap = 0.08 * Math.max(0, profitAfterAds + Math.max(0, input.lateProfit));
  const capped = beforeCap > cap;
  if (capped) notes.push("Limited to 8% of the week's profit.");
  const total = Math.min(beforeCap, cap);
  return {
    repId: input.repId, name: input.name, rate,
    profitAfterAds: round(profitAfterAds), baseShare, base: round(base), late: round(late),
    addOnRate: Math.round(addOnRate * 10) / 10, addOnShare, addOnFactor, addOns: round(addOns),
    beforeCap: round(beforeCap), cap: round(cap), capped, gateMet, weeklySalary: round(weeklySalary),
    total: round(total), notes
  };
}

export function managerProfitShare(rate: number) {
  if (rate >= 70) return 0.03;
  if (rate >= 65) return 0.022;
  if (rate >= 60) return 0.012;
  if (rate >= 55) return 0.004;
  return 0;
}

export type ManagerNewPay = {
  rate: number;
  teamProfitAfterAds: number;
  teamAddOnProfit: number;
  addOnAverage: number;
  share: number;
  teamShare: number;
  addOns: number;
  weakestRate: number | null;
  weakestName: string | null;
  weakestBonus: number;
  beforeCap: number;
  cap: number;
  capped: boolean;
  total: number;
  notes: string[];
};

/**
 * Manager: share of the team's profit (add-on profit taken out), add-ons as
 * 3% plus 10% of growth over the last 4 weeks' average, a weakest-rep bonus,
 * capped at 7% of the team's profit. Reps with under 10 orders count as under 55%.
 */
export function managerNewPay(input: {
  rate: number;
  teamProfitAfterAds: number;
  teamAddOnProfit: number;
  previousAddOnProfit: number[];
  reps: Array<{ name: string; rate: number; placed: number }>;
}): ManagerNewPay {
  const notes: string[] = [];
  const { rate } = input;
  const share = managerProfitShare(rate);
  const teamShare = share * Math.max(0, input.teamProfitAfterAds - input.teamAddOnProfit);
  const prev = input.previousAddOnProfit.filter((value) => Number.isFinite(value));
  const addOnAverage = prev.length ? prev.reduce((sum, value) => sum + value, 0) / prev.length : input.teamAddOnProfit;
  const extra = Math.max(0, input.teamAddOnProfit);
  let addOns = 0;
  if (rate >= 60) addOns = 0.03 * extra + 0.1 * Math.max(0, extra - addOnAverage);
  else if (rate >= 55) { addOns = 0.03 * extra * 0.5; notes.push("Team delivery rate 55–59%: add-ons at half of 3%, no growth part."); }
  else notes.push("Team delivery rate under 55%: no add-on bonus.");
  let weakestRate: number | null = null;
  let weakestName: string | null = null;
  for (const rep of input.reps) {
    const counted = rep.placed < 10 ? Math.min(rep.rate, 54.9) : rep.rate;
    if (weakestRate === null || counted < weakestRate) { weakestRate = counted; weakestName = rep.name; }
  }
  const weakestBonus = weakestRate === null ? 0 : weakestRate >= 60 ? 30000 : weakestRate >= 55 ? 15000 : 0;
  if (input.reps.some((rep) => rep.placed < 10)) notes.push("A rep with under 10 orders counts as under 55% for the weakest-rep bonus.");
  const beforeCap = teamShare + addOns + weakestBonus;
  const cap = 0.07 * Math.max(0, input.teamProfitAfterAds);
  const capped = beforeCap > cap;
  if (capped) notes.push("Limited to 7% of the team's profit.");
  return {
    rate, teamProfitAfterAds: round(input.teamProfitAfterAds), teamAddOnProfit: round(extra), addOnAverage: round(addOnAverage),
    share, teamShare: round(teamShare), addOns: round(addOns), weakestRate, weakestName, weakestBonus,
    beforeCap: round(beforeCap), cap: round(cap), capped, total: round(Math.min(beforeCap, cap)), notes
  };
}

// ── Paying on the new rules (step 3, Bright, 2 Jan 2027) ─────────────────────
// Weeks from 3 Jan 2027 are paid on these rules once the Owner's "Pay on the
// new bonus rules" switch is on. This file is copied word for word to
// backend/src/lib/profit-share-bonus.ts (a test checks the two match), so the
// report a rep sees, the figure the server freezes and payroll all agree.

/** Marks a weekly report (or the manager's snapshot) worked out on these rules. */
export const NEW_RULES_ID = "profit_share_2027";

/** Money for a rep with no orders this week (so the report still shows the new rules). */
export const emptyRepWeek = (repId: string, name: string, monthlySalary = 0): RepWeekInputs => ({
  repId, name, placed: 0, delivered: 0, deliveredProfit: 0, adCost: 0, addOnProfit: 0,
  addOnOrders: 0, lateProfit: 0, lateOrders: 0, monthlySalary
});

const num = (value: unknown) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };

/**
 * A weekly report's bonus lines on the new rules. The old extras go (₦200 per
 * delivered order, upsell and cross-sell rule bonuses, the weekly delivery
 * bonus, the delivery-rate cut). These stay exactly as before: customer review
 * bonus, adjustments, fines and fines carried from earlier weeks. A payout
 * change is laid on afterwards, as on the old rules.
 *
 * baseBonus = profit share (base + late deliveries), crossSellBonus = add-on
 * share. When the 8% limit applies, both are scaled down so they still add up
 * to the bonus, and rateCut shows what the limit took off.
 */
export function newRulesReportTotals<T extends Record<string, any>>(totals: T, pay: RepNewPay): T {
  const earned = pay.total;
  const baseBefore = pay.base + pay.late;
  const base = pay.beforeCap > 0 ? Math.round(baseBefore * (earned / pay.beforeCap)) : 0;
  const addOns = earned - base;
  const extraOnTop = num(totals.adjustments) + num(totals.reviewBonus);
  const fines = Math.round(num(totals.fines));
  const carried = Math.round(num(totals.carriedFines));
  const next: Record<string, any> = {
    ...totals,
    baseBonus: base,
    upsellBonus: 0,
    crossSellBonus: addOns,
    deliveryBonus: 0,
    bonusBeforeRateCut: pay.beforeCap,
    rateCut: Math.max(0, pay.beforeCap - earned),
    finalBonus: Math.max(0, earned + extraOnTop - fines - carried),
    unpaidFines: Math.max(0, fines + carried - earned - extraOnTop)
  };
  if (pay.capped) next.rateCutLabel = "8% limit"; else delete next.rateCutLabel;
  delete next.systemFinalBonus;
  delete next.payoutChange;
  return next as T;
}

/** A rep's weekly report snapshot moved onto the new rules. */
export function withNewRulesPay<T extends { totals: Record<string, any> }>(snapshot: T, money: RepWeekInputs): T & { rules: string; newRules: { money: RepWeekInputs; pay: RepNewPay } } {
  const pay = repNewPay(money, num(snapshot.totals.deliveryRate));
  return { ...snapshot, rules: NEW_RULES_ID, newRules: { money, pay }, totals: newRulesReportTotals(snapshot.totals, pay) };
}

/**
 * The manager's week on the new rules, as the weekly company report stores it
 * (same shape as before so every page that reads the total keeps working).
 * teamRate = the team delivery rate the report already uses; repRates = each
 * rep's own report rate.
 */
export function managerNewRulesSnapshot(input: {
  teamRate: number;
  reps: RepWeekInputs[];
  repRates: Record<string, number>;
  previousAddOnProfit: number[];
}) {
  const pays = input.reps.map((money) => ({ money, pay: repNewPay(money, num(input.repRates[money.repId])) }));
  const manager = managerNewPay({
    rate: input.teamRate,
    teamProfitAfterAds: pays.reduce((sum, row) => sum + row.pay.profitAfterAds, 0),
    teamAddOnProfit: pays.reduce((sum, row) => sum + row.money.addOnProfit, 0),
    previousAddOnProfit: input.previousAddOnProfit,
    reps: pays.filter((row) => row.money.placed > 0).map((row) => ({ name: row.money.name, rate: row.pay.rate, placed: row.money.placed }))
  });
  // Scale the three parts to the 7% limit so they still add up to the total.
  const scale = manager.beforeCap > 0 ? manager.total / manager.beforeCap : 0;
  const performanceBonus = Math.round(manager.teamShare * scale);
  const supportBonus = Math.round(manager.weakestBonus * scale);
  const upsellBonus = manager.total - performanceBonus - supportBonus;
  return {
    performanceBonus,
    performanceNote: `New rules: ${(manager.share * 100).toFixed(1)}% of the team's profit after ads (add-on profit taken out) at a ${manager.rate}% team delivery rate.`,
    supportBonus,
    supportNote: manager.weakestName ? `Weakest-rep bonus: ${manager.weakestName} at ${manager.weakestRate}%.` : "Weakest-rep bonus: no reps with orders.",
    upsellBonus,
    upsellNote: "New rules: 3% of the team's add-on profit plus 10% of growth over the last 4 weeks.",
    total: manager.total,
    deliveryRate: manager.rate,
    rules: NEW_RULES_ID,
    newRules: manager
  };
}
