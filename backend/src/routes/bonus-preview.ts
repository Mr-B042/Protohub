import { Router } from "express";
import { z } from "zod";
import { humanFieldErrors } from "../lib/validation-message.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { supabase } from "../lib/supabase.js";
import { REPORT_ROW_CEILING } from "../lib/query-limits.js";
import { expectedRepIdsForWeek } from "../lib/weekly-report-data.js";
import { addDays, repMoneyForWeek, type PreviewOrder } from "../lib/profit-share-inputs.js";
import { featureSwitchOn } from "../lib/feature-switches.js";
import { scopeOf } from "../middleware/auth.js";

/**
 * New bonus rules, side by side with today's pay (Bright, 2 Jan 2027).
 * Read-only: nothing here is saved or paid. Weeks before 3 Jan 2027 stay on
 * the old rules. Step 1: the Owner's view (/week). Step 2: each rep's own
 * week (/mine) and the manager's team (/team), shown only while the Owner's
 * "New bonus rules on staff pages" switch is on and only from 3 Jan 2027.
 */
const router = Router();
router.use(requireAuth);

const FIRST_WEEK = "2027-01-03";
const STAFF_SWITCH = "bonus.new_rules_staff" as const;

const QuerySchema = z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

const lagosStart = (key: string) => new Date(`${key}T00:00:00.000+01:00`).toISOString();
const lagosEnd = (key: string) => new Date(`${key}T23:59:59.999+01:00`).toISOString();
const lagosKey = (iso: string) => new Date(new Date(iso).getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);
const num = (value: unknown) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };

class BadRequest extends Error { constructor(public body: unknown) { super(typeof body === "string" ? body : "Bad request"); } }

function weekFrom(req: any): { weekStart: string; orgId: string; branchId: string } {
  const parsed = QuerySchema.safeParse(req.query);
  if (!parsed.success) throw new BadRequest(humanFieldErrors(parsed.error));
  const { weekStart } = parsed.data;
  if (new Date(`${weekStart}T12:00:00Z`).getUTCDay() !== 0) throw new BadRequest("Weeks start on a Sunday.");
  const branchId = req.user!.branchId;
  if (!branchId) throw new BadRequest("Open a branch first.");
  return { weekStart, orgId: req.user!.orgId, branchId };
}

const fail = (res: any, error: any) => {
  if (error instanceof BadRequest) { res.status(400).json({ error: error.body }); return; }
  res.status(500).json({ error: error?.message ?? "Could not work out the new-rules preview." });
};

router.get("/week", requireRole("Owner"), async (req, res) => {
  try {
    const { weekStart, orgId, branchId } = weekFrom(req);
    res.json(await previewWeek(orgId, branchId, weekStart));
  } catch (error: any) { fail(res, error); }
});

/** A sales rep's own week (or the rep the Owner is viewing as). Nothing about other reps. */
router.get("/mine", async (req, res) => {
  try {
    const scope = scopeOf(req);
    if (scope.role !== "Sales Rep") { res.status(403).json({ error: "Only a sales rep has this page." }); return; }
    const { weekStart, orgId, branchId } = weekFrom(req);
    if (weekStart < FIRST_WEEK || !(await featureSwitchOn(orgId, STAFF_SWITCH))) { res.json({ on: false, weekStart }); return; }
    const week = await previewWeek(orgId, branchId, weekStart, scope.id);
    const rep = week.reps.find((row) => row.repId === scope.id) ?? null;
    res.json({ on: true, weekStart, weekEnd: week.weekEnd, currency: week.currency, reportDay: week.reportDay, adPerOrder: week.adPerOrder, rep });
  } catch (error: any) { fail(res, error); }
});

/** The manager's team week: every rep's money plus the team's last 4 weeks of add-on profit. */
router.get("/team", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  try {
    const { weekStart, orgId, branchId } = weekFrom(req);
    if (weekStart < FIRST_WEEK || !(await featureSwitchOn(orgId, STAFF_SWITCH))) { res.json({ on: false, weekStart }); return; }
    res.json({ on: true, ...(await previewWeek(orgId, branchId, weekStart)) });
  } catch (error: any) { fail(res, error); }
});

async function previewWeek(orgId: string, branchId: string, weekStart: string, onlyRepId?: string) {
  {
    const earliest = addDays(weekStart, -56); // late deliveries from up to 8 weeks back
    const growthFrom = addDays(weekStart, -28); // the 4 weeks the manager's add-on growth compares with
    const weekEnd = addDays(weekStart, 6);

    const [ordersResult, expensesResult, membersResult, repsResult, expected] = await Promise.all([
      supabase.from("orders")
        .select("id, assigned_rep_id, status, amount, original_amount, quantity, product_id, cogs_snapshot, logistics_cost, upsell_from_qty, upsell_to_qty, cross_sell_lines, created_at, delivered_date, review_hold, currency")
        .neq("launch_stage", "silent")
        .eq("org_id", orgId).eq("branch_id", branchId)
        .gte("created_at", lagosStart(earliest)).lte("created_at", lagosEnd(weekEnd))
        .limit(REPORT_ROW_CEILING),
      supabase.from("expenses").select("date, amount, currency")
        .eq("org_id", orgId).eq("branch_id", branchId).eq("category", "Ad Spend")
        .gte("date", growthFrom).lte("date", weekEnd)
        .limit(REPORT_ROW_CEILING),
      supabase.from("branch_memberships").select("user_id").eq("branch_id", branchId),
      supabase.from("users").select("id, name, active").eq("org_id", orgId).eq("role", "Sales Rep").eq("is_demo", false),
      expectedRepIdsForWeek(orgId, branchId, weekStart)
    ]);
    for (const r of [ordersResult, expensesResult, membersResult, repsResult]) if (r.error) throw r.error;

    const members = new Set((membersResult.data ?? []).map((row: any) => row.user_id as string));
    const branchReps = (repsResult.data ?? []).filter((row: any) => members.has(row.id));
    const nameOf = new Map(branchReps.map((row: any) => [row.id as string, String(row.name ?? "Rep")]));
    const branchRepIds = branchReps.map((row: any) => row.id as string);

    const orders: PreviewOrder[] = (ordersResult.data ?? [])
      .filter((row: any) => row.review_hold !== true)
      .map((row: any) => ({ ...row, placedKey: lagosKey(row.created_at) }));

    const productIds = new Set<string>();
    for (const order of orders) {
      if (order.product_id) productIds.add(order.product_id);
      if (Array.isArray(order.cross_sell_lines)) for (const line of order.cross_sell_lines as any[]) if (typeof line?.productId === "string") productIds.add(line.productId);
    }
    const currency = String((ordersResult.data ?? []).find((row: any) => row.currency)?.currency ?? "NGN");
    const costs = new Map<string, number>();
    if (productIds.size) {
      const { data, error } = await supabase.from("product_pricings").select("product_id, currency, unit_cost, is_primary, created_at").in("product_id", Array.from(productIds));
      if (error) throw error;
      const rank = (row: any) => (row.currency === currency ? 2 : 0) + (row.is_primary ? 1 : 0);
      const best = new Map<string, any>();
      for (const row of data ?? []) {
        const cur = best.get(row.product_id);
        if (!cur || rank(row) > rank(cur) || (rank(row) === rank(cur) && String(row.created_at) > String(cur.created_at))) best.set(row.product_id, row);
      }
      for (const [id, row] of best) costs.set(id, num(row.unit_cost));
    }
    const costOf = (id: string | null | undefined) => (id ? costs.get(id) ?? 0 : 0);

    const currentRepIds = Array.from(new Set([
      ...expected,
      ...orders.filter((o) => o.placedKey >= weekStart && o.placedKey <= weekEnd && o.assigned_rep_id && nameOf.has(o.assigned_rep_id)).map((o) => o.assigned_rep_id as string)
    ])).filter((id) => !onlyRepId || id === onlyRepId);

    const spendFor = (ws: string) => (expensesResult.data ?? [])
      .filter((row: any) => row.date >= ws && row.date <= addDays(ws, 6))
      .reduce((sum: number, row: any) => sum + num(row.amount), 0);
    const placedFor = (ws: string) => orders.filter((o) => o.placedKey >= ws && o.placedKey <= addDays(ws, 6)).length;

    const current = repMoneyForWeek({ weekStart, orders, placedAll: placedFor(weekStart), adSpend: spendFor(weekStart), costOf, repIds: currentRepIds });
    const previousAddOnProfit = onlyRepId ? [] : [4, 3, 2, 1].map((back) => {
      const ws = addDays(weekStart, -7 * back);
      const week = repMoneyForWeek({ weekStart: ws, orders, placedAll: placedFor(ws), adSpend: spendFor(ws), costOf, repIds: branchRepIds });
      return Math.round(week.reps.reduce((sum, rep) => sum + rep.addOnProfit, 0));
    });

    const { data: pay, error: payError } = currentRepIds.length
      ? await supabase.from("pay_structures").select("user_id, fixed_salary").eq("org_id", orgId).in("user_id", currentRepIds)
      : { data: [], error: null };
    if (payError) throw payError;
    const salaryOf = new Map((pay ?? []).map((row: any) => [row.user_id as string, num(row.fixed_salary)]));

    return {
      weekStart, weekEnd, currency,
      reportDay: addDays(weekStart, 9),
      adSpend: Math.round(spendFor(weekStart)),
      placedAll: placedFor(weekStart),
      adPerOrder: Math.round(current.adPerOrder),
      previousAddOnProfit,
      reps: current.reps.map((rep) => ({
        ...rep,
        name: nameOf.get(rep.repId) ?? "Rep",
        monthlySalary: salaryOf.get(rep.repId) ?? 0,
        deliveredProfit: Math.round(rep.deliveredProfit), adCost: Math.round(rep.adCost),
        upsellProfit: Math.round(rep.upsellProfit), crossSellProfit: Math.round(rep.crossSellProfit),
        addOnProfit: Math.round(rep.addOnProfit), lateProfit: Math.round(rep.lateProfit)
      })).sort((a, b) => a.name.localeCompare(b.name))
    };
  }
}

export default router;
