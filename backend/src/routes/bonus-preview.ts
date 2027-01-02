import { Router } from "express";
import { z } from "zod";
import { humanFieldErrors } from "../lib/validation-message.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { featureSwitchOn } from "../lib/feature-switches.js";
import { previewWeek } from "../lib/profit-share-week.js";
import { newRulesPayOn } from "../lib/profit-share-pay.js";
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

/** Shown to staff while the preview switch is on, or once the week is paid on the new rules. */
async function staffView(orgId: string, weekStart: string) {
  if (weekStart < FIRST_WEEK) return { on: false, paid: false };
  const [preview, paid] = await Promise.all([featureSwitchOn(orgId, STAFF_SWITCH), newRulesPayOn(orgId, weekStart)]);
  return { on: preview || paid, paid };
}

const fail = (res: any, error: any) => {
  if (error instanceof BadRequest) { res.status(400).json({ error: error.body }); return; }
  res.status(500).json({ error: error?.message ?? "Could not work out the new-rules preview." });
};

router.get("/week", requireRole("Owner"), async (req, res) => {
  try {
    const { weekStart, orgId, branchId } = weekFrom(req);
    const [week, paid] = await Promise.all([previewWeek(orgId, branchId, weekStart), newRulesPayOn(orgId, weekStart)]);
    res.json({ ...week, paid });
  } catch (error: any) { fail(res, error); }
});

/** A sales rep's own week (or the rep the Owner is viewing as). Nothing about other reps. */
router.get("/mine", async (req, res) => {
  try {
    const scope = scopeOf(req);
    if (scope.role !== "Sales Rep") { res.status(403).json({ error: "Only a sales rep has this page." }); return; }
    const { weekStart, orgId, branchId } = weekFrom(req);
    const view = await staffView(orgId, weekStart);
    if (!view.on) { res.json({ on: false, paid: false, weekStart }); return; }
    const week = await previewWeek(orgId, branchId, weekStart, scope.id);
    const rep = week.reps.find((row) => row.repId === scope.id) ?? null;
    res.json({ on: true, paid: view.paid, weekStart, weekEnd: week.weekEnd, currency: week.currency, reportDay: week.reportDay, adPerOrder: week.adPerOrder, rep });
  } catch (error: any) { fail(res, error); }
});

/** The manager's team week: every rep's money plus the team's last 4 weeks of add-on profit. */
router.get("/team", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  try {
    const { weekStart, orgId, branchId } = weekFrom(req);
    const view = await staffView(orgId, weekStart);
    if (!view.on) { res.json({ on: false, paid: false, weekStart }); return; }
    res.json({ on: true, paid: view.paid, ...(await previewWeek(orgId, branchId, weekStart)) });
  } catch (error: any) { fail(res, error); }
});

export default router;
