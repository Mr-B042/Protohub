/**
 * New bonus rules (Bright, chosen 25 Dec 2026, rules page
 * https://claude.ai/artifact/3x8MmpREeNjpr4dh1FdLz5). PREVIEW ONLY: these
 * numbers sit next to today's pay on Staff Bonuses. Nothing here pays anyone.
 * Weeks before 3 Jan 2027 are paid on the old rules (last year's bonuses are
 * still being cleared), so they are only ever shown as a test.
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
