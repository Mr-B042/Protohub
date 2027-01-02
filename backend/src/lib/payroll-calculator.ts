import { ordersInNaira } from "./pay-currency.js";
import { supabase } from "./supabase.js";
import { calculateSalesBonusPayroll } from "./sales-bonus-engine.js";
import { reviewBonusByRepForMonth } from "./customer-reviews.js";
import { approvedPayoutChanges } from "./weekly-payout-changes.js";
import { REPORT_ROW_CEILING } from "./query-limits.js";
import { WAYBILL_PENALTY_TYPE, bonusPayrollFor } from "./logistics-bonus.js";
import { featureSwitchOn } from "./feature-switches.js";
import { PAY_SWITCH } from "./profit-share-pay.js";
import { PROFIT_SHARE_FIRST_WEEK } from "./profit-share-bonus.js";
import { legacyOrderBonusApplies, newRulesBonusByRep, newRulesWeeksForMonth, type NewRulesPayrollRep } from "./profit-share-payroll.js";

type BonusRule = { quantity: number; amount: number };
type UpgradeBonusRule = { fromQty: number; toQty: number; amount: number };
type ThresholdBonusRule = { threshold: number; amount: number };
type DeliveryRateBonusRule = { ratePercent: number; amount: number };

export type ProductBonusConfig = {
  baseDelivered?: BonusRule[];
  manualOrderBonuses?: BonusRule[];
  upgradeBonuses?: UpgradeBonusRule[];
  crossSellPercent?: number;
  crossSellFixed?: number;
  freeGiftBonus?: number;
  poorDeliveryRatePercent?: number;
  deliveryRateMinOrders?: number;
  upgradeRequiresMinDeliveryRate?: number;
  aovRequiresMinDeliveryRate?: number;
  aovBonuses?: ThresholdBonusRule[];
  deliveryRateBonuses?: DeliveryRateBonusRule[];
};

type PayrollUser = {
  id: string;
  name: string;
  role: string;
};

export type PayStructure = {
  user_id: string;
  type: "Per Delivered Order" | "Fixed Salary" | "Hybrid" | "Performance Bonus";
  fixed_salary?: number | null;
  commission_pct?: number | null;
  bonus_tiers?: ThresholdBonusRule[] | null;
};

type PayrollPenalty = {
  rep_id: string;
  amount?: number | null;
  period?: string | null;
  created_at?: string | null;
  type?: string | null;
};

export type PayrollOrder = {
  id: string;
  assigned_rep_id?: string | null;
  status?: string | null;
  amount?: number | null;
  product_id?: string | null;
  quantity?: number | null;
  source?: string | null;
  upsell_from_qty?: number | null;
  upsell_to_qty?: number | null;
  manual_bonus_override?: number | null;
  bonus_manually_adjusted?: boolean | null;
  cross_sell_lines?: unknown;
  free_gift_lines?: unknown;
  delivered_date?: string | null;
  created_at?: string | null;
  date?: string | null;
};

export type ProductRecord = {
  id: string;
  bonus_config?: ProductBonusConfig | null;
};

export type PayrollEntry = {
  userId: string;
  name: string;
  delivered: number;
  fixedSalary: number;
  commission: number;
  autoBonus: number;
  bonusBreakdown?: unknown;
  deductions: number;
  total: number;
};

export type PayrollTopPerformer = {
  names: string[];
  amountEach: number;
  delivered: number;
};

export type PayrollPreview = {
  period: string;
  rows: PayrollEntry[];
  total: number;
  topPerformer?: PayrollTopPerformer;
};

type PeriodBounds = {
  periodStartDate: string;
  periodEndDate: string;
  periodStartTs: string;
  periodEndTs: string;
};

export const defaultBonusConfig = (): Required<ProductBonusConfig> => ({
  baseDelivered: [
    { quantity: 3, amount: 200 },
    { quantity: 5, amount: 200 },
    { quantity: 7, amount: 200 },
    { quantity: 10, amount: 200 },
    { quantity: 15, amount: 200 },
    { quantity: 20, amount: 200 }
  ],
  manualOrderBonuses: [
    { quantity: 3, amount: 500 },
    { quantity: 5, amount: 800 },
    { quantity: 7, amount: 1_000 },
    { quantity: 12, amount: 1_200 },
    { quantity: 15, amount: 1_500 }
  ],
  upgradeBonuses: [
    { fromQty: 3, toQty: 5, amount: 1_000 },
    { fromQty: 3, toQty: 7, amount: 1_500 },
    { fromQty: 3, toQty: 10, amount: 2_000 },
    { fromQty: 3, toQty: 12, amount: 2_500 },
    { fromQty: 3, toQty: 15, amount: 3_000 },
    { fromQty: 5, toQty: 7, amount: 1_500 },
    { fromQty: 5, toQty: 10, amount: 2_000 },
    { fromQty: 5, toQty: 12, amount: 2_500 },
    { fromQty: 5, toQty: 15, amount: 3_000 },
    { fromQty: 7, toQty: 10, amount: 2_000 },
    { fromQty: 7, toQty: 12, amount: 2_500 },
    { fromQty: 7, toQty: 15, amount: 3_000 },
    { fromQty: 10, toQty: 12, amount: 2_500 },
    { fromQty: 10, toQty: 15, amount: 3_000 },
    { fromQty: 12, toQty: 15, amount: 3_000 }
  ],
  crossSellPercent: 10,
  crossSellFixed: 0,
  freeGiftBonus: 0,
  poorDeliveryRatePercent: 55,
  deliveryRateMinOrders: 50,
  upgradeRequiresMinDeliveryRate: 60,
  aovRequiresMinDeliveryRate: 60,
  aovBonuses: [
    { threshold: 33_000, amount: 10_000 },
    { threshold: 35_000, amount: 20_000 }
  ],
  deliveryRateBonuses: [
    { ratePercent: 60, amount: 5_000 },
    { ratePercent: 70, amount: 10_000 },
    { ratePercent: 80, amount: 20_000 }
  ]
});

const parsePayrollPeriod = (period: string): PeriodBounds | null => {
  const trimmed = period.trim().replace(/\s+Payroll$/i, "");
  const isoMonthMatch = trimmed.match(/^(\d{4})-(\d{2})$/);
  const isoMonthNumber = isoMonthMatch ? Number(isoMonthMatch[2]) : 0;
  if (isoMonthMatch && (isoMonthNumber < 1 || isoMonthNumber > 12)) {
    return null;
  }
  const periodDate = isoMonthMatch
    ? new Date(Number(isoMonthMatch[1]), isoMonthNumber - 1, 1)
    : new Date(`${trimmed} 1`);
  if (Number.isNaN(periodDate.getTime())) {
    return null;
  }

  const start = new Date(periodDate.getFullYear(), periodDate.getMonth(), 1);
  const end = new Date(periodDate.getFullYear(), periodDate.getMonth() + 1, 1);
  const periodStartDate = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-01`;
  const periodEndDate = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-01`;
  return {
    periodStartDate,
    periodEndDate,
    periodStartTs: `${periodStartDate}T00:00:00`,
    periodEndTs: `${periodEndDate}T00:00:00`
  };
};

export const payrollPeriodKey = (period: string) => parsePayrollPeriod(period)?.periodStartDate.slice(0, 7) ?? "";

export const normalizeDateKey = (value?: string | null) => {
  if (!value) return "";
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  return "";
};

export const orderCreatedKey = (order: PayrollOrder) => normalizeDateKey(order.created_at ?? order.date);
export const orderDeliveredKey = (order: PayrollOrder) =>
  order.delivered_date ? normalizeDateKey(order.delivered_date) : (order.status ?? "New") === "Delivered" ? orderCreatedKey(order) : "";

export const weekKeyForDateKey = (dateKey: string) => {
  if (!dateKey) return "";
  const date = new Date(`${dateKey}T00:00:00`);
  const yearStart = new Date(date.getFullYear(), 0, 1);
  const weekIdx = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + yearStart.getDay() + 1) / 7);
  return `${date.getFullYear()}-W${weekIdx}`;
};

export const sundayWeekStartForDateKey = (dateKey: string) => {
  if (!dateKey) return "";
  const date = new Date(`${dateKey}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
};

const addDaysToDateKey = (dateKey: string, days: number) => {
  const date = new Date(`${dateKey}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

type WeeklyBonusContext = { placed: number; delivered: number; finalized: number; amount: number };

export const buildWeeklyBonusContextMap = (orders: PayrollOrder[]) => {
  const contexts = new Map<string, WeeklyBonusContext>();
  for (const order of orders) {
    const weekStart = sundayWeekStartForDateKey(orderCreatedKey(order));
    if (!weekStart) continue;
    const key = `${order.assigned_rep_id ?? "__none__"}::${weekStart}`;
    const current = contexts.get(key) ?? { placed: 0, delivered: 0, finalized: 0, amount: 0 };
    current.placed += 1;
    if (order.status === "Delivered") {
      current.delivered += 1;
      current.amount += Number(order.amount ?? 0);
    }
    if (["Delivered", "Cancelled", "Failed", "Rejected"].includes(order.status ?? "")) {
      current.finalized += 1;
    }
    contexts.set(key, current);
  }
  return contexts;
};

export const weeklyBonusContextForOrder = (order: PayrollOrder, contexts: Map<string, WeeklyBonusContext>) => {
  const weekStart = sundayWeekStartForDateKey(orderCreatedKey(order));
  const context = contexts.get(`${order.assigned_rep_id ?? "__none__"}::${weekStart}`);
  if (!context || context.placed === 0) return { rate: 100, count: 0, aov: 0 };
  return {
    rate: context.finalized > 0 ? Math.round((context.delivered / context.finalized) * 100) : 100,
    count: context.placed,
    aov: context.delivered > 0 ? Math.round(context.amount / context.delivered) : 0
  };
};

const quantityForOrder = (order: PayrollOrder) => {
  const quantity = Number(order.quantity ?? 1);
  return Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity) : 1;
};

const normalizedLineAmount = (line: unknown) => {
  if (!line || typeof line !== "object") return 0;
  const raw = (line as Record<string, unknown>).amount;
  const amount = Number(raw ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

const normalizedLineCount = (lines: unknown) => Array.isArray(lines) ? lines.length : 0;
const normalizedLineTotal = (lines: unknown) => Array.isArray(lines) ? lines.reduce((sum, line) => sum + normalizedLineAmount(line), 0) : 0;
const normalizedLineSelectionSource = (line: unknown) => {
  if (!line || typeof line !== "object") return "";
  const record = line as Record<string, unknown>;
  const raw = record.selectionSource ?? record.selection_source;
  return typeof raw === "string" ? raw : "";
};
const normalizedCustomerSelectedCrossSellCount = (lines: unknown) =>
  Array.isArray(lines)
    ? lines.filter((line) => {
        const source = normalizedLineSelectionSource(line);
        return source === "public_form" || source === "public_upsell";
      }).length
    : 0;
const normalizedRepDrivenCrossSellLines = (lines: unknown) =>
  Array.isArray(lines)
    ? lines.filter((line) => {
        const source = normalizedLineSelectionSource(line);
        return source !== "public_form" && source !== "public_upsell" && source !== "auto_include";
      })
    : [];

export const buildProductBonusConfigMap = (products: ProductRecord[]) => {
  const productMap = new Map<string, Required<ProductBonusConfig>>();
  for (const product of products) {
    productMap.set(product.id, {
      ...defaultBonusConfig(),
      ...(product.bonus_config ?? {})
    });
  }
  return productMap;
};

// ── Weekly delivery-rate rule (Bright, 14 Oct 2026) ─────────────────────────
// Same rule as the weekly report (src/pages/weekly-report-model.ts), for orders
// delivered from the week of 4 Oct 2026. Earlier orders keep the old
// per-product gates. Under 20 orders in the week: paid in full.
//   65%+: full · 60-64%: upsell, cross-sell and gifts at half · under 60%: all at half
// From the week of 4 Oct 2026; halving the base under 60% only from 11 Oct.
export const WEEKLY_RATE_RULE_FROM = "2026-10-04";
export const WEEKLY_RATE_BASE_CUT_FROM = "2026-10-11";
export function weeklyRateFactors(deliveredKey: string | null | undefined, rate: number, orders: number) {
  const week = deliveredKey ? sundayWeekStartForDateKey(deliveredKey.slice(0, 10)) : "";
  if (!week || week < WEEKLY_RATE_RULE_FROM) return null;
  if (orders < 20 || rate >= 65) return { base: 1, extras: 1 };
  if (rate >= 60 || week < WEEKLY_RATE_BASE_CUT_FROM) return { base: 1, extras: 0.5 };
  return { base: 0.5, extras: 0.5 };
}

export const computeOrderBonus = (
  order: PayrollOrder,
  productMap: Map<string, Required<ProductBonusConfig>>,
  repWeeklyDeliveryRate: number,
  repWeeklyAov: number,
  repWeeklyOrderCount: number
) => {
  const manualOverride = Number(order.manual_bonus_override);
  if (order.bonus_manually_adjusted && Number.isFinite(manualOverride)) {
    return manualOverride;
  }
  if ((order.status ?? "New") !== "Delivered") {
    return 0;
  }

  const cfg = productMap.get(order.product_id ?? "") ?? defaultBonusConfig();
  const qty = quantityForOrder(order);
  const isManualSourced = order.source === "WhatsApp";
  const newRule = weeklyRateFactors(order.delivered_date, repWeeklyDeliveryRate, repWeeklyOrderCount);

  let base = 0;
  if (isManualSourced) {
    const manualRule = cfg.manualOrderBonuses.find((rule) => rule.quantity === qty)
      ?? cfg.manualOrderBonuses.slice().sort((a, b) => Math.abs(a.quantity - qty) - Math.abs(b.quantity - qty))[0];
    base = Number(manualRule?.amount ?? 0);
  } else {
    const baseRule = cfg.baseDelivered.find((rule) => rule.quantity === qty)
      ?? cfg.baseDelivered.slice().sort((a, b) => Math.abs(a.quantity - qty) - Math.abs(b.quantity - qty))[0];
    base = Number(baseRule?.amount ?? 0);
  }

  let upgrade = 0;
  if (
    typeof order.upsell_from_qty === "number"
    && typeof order.upsell_to_qty === "number"
    && order.upsell_to_qty > order.upsell_from_qty
  ) {
    const rule = cfg.upgradeBonuses.find((entry) => entry.fromQty === order.upsell_from_qty && entry.toQty === order.upsell_to_qty);
    const full = Number(rule?.amount ?? 0);
    if (full > 0) {
      const meetsGate = Boolean(newRule) || repWeeklyDeliveryRate >= cfg.upgradeRequiresMinDeliveryRate;
      upgrade = meetsGate ? full : Math.round(full / 2);
    }
  }

  const selfSelectedCrossSell = normalizedCustomerSelectedCrossSellCount(order.cross_sell_lines) * 100;
  const repDrivenCrossSellLines = normalizedRepDrivenCrossSellLines(order.cross_sell_lines);
  const crossSell = selfSelectedCrossSell
    + Math.round(normalizedLineTotal(repDrivenCrossSellLines) * (cfg.crossSellPercent / 100))
    + (cfg.crossSellFixed * normalizedLineCount(repDrivenCrossSellLines));

  const freeGift = cfg.freeGiftBonus * normalizedLineCount(order.free_gift_lines);

  if (newRule) {
    void repWeeklyAov;
    return Math.round(base * newRule.base) + Math.round((upgrade + crossSell + freeGift) * newRule.extras);
  }

  if (repWeeklyOrderCount >= cfg.deliveryRateMinOrders && repWeeklyDeliveryRate < cfg.poorDeliveryRatePercent) {
    return base;
  }

  void repWeeklyAov;
  return base + upgrade + crossSell + freeGift;
};

export const calculatePayrollPreview = async (orgId: string, period: string): Promise<PayrollPreview> => {
  const bounds = parsePayrollPeriod(period);
  if (!bounds) {
    throw new Error(`Invalid period format. Use "Month Year", e.g. "May 2026".`);
  }

  const [
    usersResult,
    structuresResult,
    orgResult,
    deliveredOrdersResult,
    deliveredFallbackOrdersResult,
    pendingOrdersResult,
    penaltiesResult,
    productsResult
  ] = await Promise.all([
    // Demo accounts are not people and are not paid.
    supabase.from("users").select("id, name, role").eq("org_id", orgId).eq("active", true).eq("is_demo", false),
    supabase.from("pay_structures").select("*").eq("org_id", orgId),
    supabase.from("organizations").select("top_performer_bonus_enabled, top_performer_bonus_amount").eq("id", orgId).maybeSingle(),
    supabase
      .from("orders")
      .select("id, assigned_rep_id, status, amount, product_id, quantity, source, upsell_from_qty, upsell_to_qty, manual_bonus_override, bonus_manually_adjusted, cross_sell_lines, free_gift_lines, delivered_date, created_at, date, currency").neq("launch_stage", "silent")
      .limit(REPORT_ROW_CEILING)
      .eq("org_id", orgId)
      .eq("status", "Delivered")
      .gte("delivered_date", bounds.periodStartDate)
      .lt("delivered_date", bounds.periodEndDate),
    supabase
      .from("orders")
      .select("id, assigned_rep_id, status, amount, product_id, quantity, source, upsell_from_qty, upsell_to_qty, manual_bonus_override, bonus_manually_adjusted, cross_sell_lines, free_gift_lines, delivered_date, created_at, date, currency").neq("launch_stage", "silent")
      .limit(REPORT_ROW_CEILING)
      .eq("org_id", orgId)
      .eq("status", "Delivered")
      .is("delivered_date", null)
      .gte("created_at", bounds.periodStartTs)
      .lt("created_at", bounds.periodEndTs),
    supabase
      .from("orders")
      .select("id, assigned_rep_id, status, amount, product_id, quantity, source, upsell_from_qty, upsell_to_qty, manual_bonus_override, bonus_manually_adjusted, cross_sell_lines, free_gift_lines, delivered_date, created_at, date, currency").neq("launch_stage", "silent")
      .limit(REPORT_ROW_CEILING)
      .eq("org_id", orgId)
      .neq("status", "Delivered")
      .gte("created_at", bounds.periodStartTs)
      .lt("created_at", bounds.periodEndTs),
    supabase.from("rep_penalties").select("rep_id, amount, period, created_at, type").eq("org_id", orgId),
    supabase.from("products").select("id, bonus_config").eq("org_id", orgId)
  ]);

  const settled = [usersResult, structuresResult, orgResult, deliveredOrdersResult, deliveredFallbackOrdersResult, pendingOrdersResult, penaltiesResult, productsResult];
  const firstError = settled.find((result) => result.error);
  if (firstError?.error) {
    throw new Error(firstError.error.message);
  }

  const users = (usersResult.data ?? []) as PayrollUser[];
  const structures = (structuresResult.data ?? []) as PayStructure[];
  const org = orgResult.data as { top_performer_bonus_enabled?: boolean | null; top_performer_bonus_amount?: number | null } | null;
  const selectedPeriodKey = bounds.periodStartDate.slice(0, 7);
  const penalties = ((penaltiesResult.data ?? []) as PayrollPenalty[]).filter((penalty) => {
    const savedPeriodKey = penalty.period ? payrollPeriodKey(penalty.period) : "";
    if (savedPeriodKey) return savedPeriodKey === selectedPeriodKey;
    const createdKey = normalizeDateKey(penalty.created_at);
    return createdKey >= bounds.periodStartDate && createdKey < bounds.periodEndDate;
  });

  const deliveredOrders = new Map<string, PayrollOrder>();
  for (const order of await ordersInNaira(orgId, [...(deliveredOrdersResult.data ?? []), ...(deliveredFallbackOrdersResult.data ?? [])] as PayrollOrder[])) {
    deliveredOrders.set(order.id, order);
  }
  const payrollMonthDelivered = Array.from(deliveredOrders.values());
  const productMap = buildProductBonusConfigMap((productsResult.data ?? []) as ProductRecord[]);

  // Logistics weekly bonus (Bright, 2 Dec 2026): its finished weeks pay into
  // this month, and waybill fines from its start day are already taken off
  // that bonus, so they must not come off the salary too.
  const logisticsBonus = await bonusPayrollFor(orgId, selectedPeriodKey);
  const insideLogisticsBonus = (penalty: PayrollPenalty) => !!logisticsBonus
    && penalty.rep_id === logisticsBonus.userId
    && penalty.type === WAYBILL_PENALTY_TYPE
    && String(penalty.created_at ?? "").slice(0, 10) >= logisticsBonus.waybillFinesInsideBonusFrom;

  const deliveredCohortWeekStarts = payrollMonthDelivered
    .map((order) => sundayWeekStartForDateKey(orderCreatedKey(order)))
    .filter(Boolean)
    .sort();
  let weeklyContextOrders = [
    ...payrollMonthDelivered,
    ...(await ordersInNaira(orgId, (pendingOrdersResult.data ?? []) as PayrollOrder[]))
  ];
  if (deliveredCohortWeekStarts.length > 0) {
    const cohortStart = deliveredCohortWeekStarts[0]!;
    const cohortEnd = addDaysToDateKey(deliveredCohortWeekStarts[deliveredCohortWeekStarts.length - 1]!, 7);
    const { data: cohortData, error: cohortError } = await supabase
      .from("orders")
      .select("id, assigned_rep_id, status, amount, product_id, quantity, source, upsell_from_qty, upsell_to_qty, manual_bonus_override, bonus_manually_adjusted, cross_sell_lines, free_gift_lines, delivered_date, created_at, date, currency").neq("launch_stage", "silent")
      .limit(REPORT_ROW_CEILING)
      .eq("org_id", orgId)
      .gte("created_at", `${cohortStart}T00:00:00`)
      .lt("created_at", `${cohortEnd}T00:00:00`);
    if (cohortError) throw new Error(cohortError.message);
    weeklyContextOrders = (cohortData ?? []) as PayrollOrder[];
  }
  const weeklyBonusContexts = buildWeeklyBonusContextMap(weeklyContextOrders);

  // New bonus rules (step 3, 2 Jan 2027): with the Owner's pay switch on,
  // weeks from 3 Jan 2027 are paid from the locked weekly reports and the old
  // engine only pays earlier weeks. Switch off = exactly as before.
  const newRulesPay = await featureSwitchOn(orgId, PAY_SWITCH);
  const salesBonusByRep = await calculateSalesBonusPayroll(orgId, {
    periodStartDate: bounds.periodStartDate,
    periodEndDate: bounds.periodEndDate
  }, newRulesPay ? { weeksBefore: PROFIT_SHARE_FIRST_WEEK } : {});
  let newRulesByRep = new Map<string, NewRulesPayrollRep>();
  const newRulesWeeks = newRulesPay ? newRulesWeeksForMonth(bounds.periodStartDate, bounds.periodEndDate) : [];
  if (newRulesWeeks.length > 0) {
    const { data: newRulesRows, error: newRulesError } = await supabase.from("rep_weekly_reports")
      .select("rep_id, week_start, status, snapshot")
      .eq("org_id", orgId).in("week_start", newRulesWeeks).limit(REPORT_ROW_CEILING);
    if (newRulesError) throw new Error(newRulesError.message);
    newRulesByRep = newRulesBonusByRep((newRulesRows ?? []) as any[], newRulesWeeks);
  }

  // Payout changes the Owner approved on the weekly reports (migration 299).
  // The bonus on record for a rep's week is the system figure plus the
  // change, so payroll adds it: a bonus a manager took off is not paid, one
  // they added is. Each change counts in the month its week ENDS in.
  const approvedChanges = await approvedPayoutChanges(orgId, {
    from: bounds.periodStartDate,
    to: addDaysToDateKey(bounds.periodEndDate, -1)
  });
  const approvedChangeByRep = new Map<string, number>();
  for (const change of approvedChanges) {
    approvedChangeByRep.set(change.repId, (approvedChangeByRep.get(change.repId) ?? 0) + change.amount);
  }

  // Customer review bonus (migration 329): paid in the weekly report of the
  // week a review was approved, so it counts in the month that week ends in,
  // like the payout changes above. Each amount is in exactly one month.
  const reviewBonusByRep = await reviewBonusByRepForMonth(orgId, bounds.periodStartDate.slice(0, 7));

  const rows: PayrollEntry[] = users
    .map((user): PayrollEntry | null => {
      const structure = structures.find((entry) => entry.user_id === user.id);
      if (!structure) return null;

      const delivered = payrollMonthDelivered.filter((order) => order.assigned_rep_id === user.id).length;
      const fixedSalary = structure.type === "Per Delivered Order" ? 0 : Number(structure.fixed_salary ?? 0);
      const commissionRate = Number(structure.commission_pct ?? 0);
      const commission = (structure.type === "Per Delivered Order" || structure.type === "Hybrid")
        ? commissionRate * delivered
        : 0;
      const tierBonus = structure.type === "Performance Bonus" && Array.isArray(structure.bonus_tiers)
        ? (structure.bonus_tiers
          .filter((tier) => delivered >= Number(tier.threshold ?? 0))
          .sort((a, b) => Number(b.threshold ?? 0) - Number(a.threshold ?? 0))[0]?.amount ?? 0)
        : 0;
      const bonusSnapshot = user.role === "Sales Rep" ? salesBonusByRep.get(user.id) : undefined;
      const complianceWeeks = ((bonusSnapshot?.bonusBreakdown as any)?.weeks ?? [])
        .map((week: any) => week.salesExpansionCompliance)
        .filter((value: any) => value && Number.isFinite(Number(value.bonusMultiplier)));
      const legacyComplianceMultiplier = complianceWeeks.length > 0
        ? complianceWeeks.reduce((sum: number, value: any) => sum + Number(value.bonusMultiplier), 0) / complianceWeeks.length
        : 1;
      const adjustedTierBonus = Math.round(Number(tierBonus ?? 0) * legacyComplianceMultiplier);
      const engineManualAdjustments = Number((bonusSnapshot?.bonusBreakdown as any)?.manualAdjustments ?? 0);
      const engineRuleBonus = Math.max(0, Number(bonusSnapshot?.autoBonus ?? 0) - engineManualAdjustments);
      const legacyOrderBonus = payrollMonthDelivered
        .filter((order) => order.assigned_rep_id === user.id)
        .filter((order) => !newRulesPay || legacyOrderBonusApplies(orderCreatedKey(order), orderDeliveredKey(order)))
        .reduce((sum, order) => {
          const context = weeklyBonusContextForOrder(order, weeklyBonusContexts);
          return sum + computeOrderBonus(order, productMap, context.rate, context.aov, context.count);
        }, 0);
      // Locked weekly reports on the new rules (weeks ending this month).
      const newRules = user.role === "Sales Rep" ? newRulesByRep.get(user.id) : undefined;
      const newRulesBonus = newRules?.total ?? 0;
      const systemBonus = engineRuleBonus + legacyOrderBonus + adjustedTierBonus + newRulesBonus;
      // Never below nothing: a change cannot take more than the bonus there is.
      const approvedPayoutChange = Math.max(-systemBonus, approvedChangeByRep.get(user.id) ?? 0);
      const customerReviewBonus = reviewBonusByRep.get(user.id) ?? 0;
      const logisticsWeeklyBonus = logisticsBonus?.userId === user.id ? logisticsBonus.payout : 0;
      const autoBonus = systemBonus + approvedPayoutChange + customerReviewBonus + logisticsWeeklyBonus;
      const deductions = penalties
        .filter((penalty) => penalty.rep_id === user.id && !insideLogisticsBonus(penalty))
        .reduce((sum, penalty) => sum + Number(penalty.amount ?? 0), 0);
      const total = Math.max(0, fixedSalary + commission + autoBonus - deductions);
      return {
        userId: user.id,
        name: user.name,
        delivered,
        fixedSalary,
        commission,
        autoBonus,
        bonusBreakdown: {
          ...((bonusSnapshot?.bonusBreakdown as Record<string, unknown> | undefined) ?? {}),
          engineRuleBonus,
          engineManualAdjustmentsExcludedFromEngine: engineManualAdjustments,
          legacyOrderBonus,
          combinedSalesBonus: engineRuleBonus + legacyOrderBonus + newRulesBonus,
          // New bonus rules: locked weekly reports of weeks ending this month, already inside autoBonus.
          newRulesBonus,
          newRulesWeeks: newRules?.weeks ?? [],
          newRulesWeeksNotLocked: newRules?.notLocked ?? 0,
          // Owner-approved changes from the weekly reports, already inside autoBonus.
          approvedPayoutChange,
          // Approved customer reviews, already inside autoBonus.
          customerReviewBonus,
          // Logistics weekly bonus after its charges, already inside autoBonus.
          logisticsWeeklyBonus,
          bonusBeforeApprovedPayoutChange: systemBonus,
          legacyPerformanceTierBeforeCompliance: Number(tierBonus ?? 0),
          legacyPerformanceTierAfterCompliance: adjustedTierBonus,
          legacyPerformanceTierComplianceReduction: Math.max(0, Number(tierBonus ?? 0) - adjustedTierBonus)
        },
        deductions,
        total
      };
    })
    .filter((entry): entry is PayrollEntry => !!entry);

  let topPerformer: PayrollTopPerformer | undefined;
  const topPerformerBonusEnabled = !!org?.top_performer_bonus_enabled;
  const topPerformerBonusAmount = Math.max(0, Number(org?.top_performer_bonus_amount ?? 0));
  if (topPerformerBonusEnabled && topPerformerBonusAmount > 0) {
    const salesRepRows = rows.filter((row) => users.find((user) => user.id === row.userId)?.role === "Sales Rep");
    if (salesRepRows.length > 0) {
      const maxDelivered = Math.max(...salesRepRows.map((row) => row.delivered));
      if (maxDelivered > 0) {
        const winners = salesRepRows.filter((row) => row.delivered === maxDelivered);
        const amountEach = Math.round(topPerformerBonusAmount / winners.length);
        winners.forEach((winner) => {
          winner.autoBonus += amountEach;
          winner.total += amountEach;
        });
        topPerformer = {
          names: winners.map((winner) => winner.name),
          amountEach,
          delivered: maxDelivered
        };
      }
    }
  }

  return {
    period,
    rows,
    total: rows.reduce((sum, row) => sum + row.total, 0),
    topPerformer
  };
};
