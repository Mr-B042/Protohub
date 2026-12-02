import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { BonusError, bonusPage, bonusSettingsFor, bonusPersonFor, cancelCharge, saveBonusSettings } from "../lib/logistics-bonus.js";

/**
 * Logistics weekly bonus (Bright, 2 Dec 2026), under Inventory & Logistics
 * Operations. The Logistics person sees their own week; the Owner and Admin
 * see it too, change the settings (Owner) and cancel a charge (Owner).
 */
const router = Router();
router.use(requireAuth);

const VIEW = ["Owner", "Admin", "Inventory Manager", "Inventory Manager & Logistics Operations"] as const;

const fail = (res: any, error: unknown, fallback: string) => {
  if (error instanceof BonusError) { res.status(error.status).json({ error: error.message }); return; }
  const message = error instanceof Error ? error.message : (error as any)?.message ?? fallback;
  res.status(500).json({ error: String(message || fallback) });
};

router.get("/", requireRole(...VIEW), async (req, res) => {
  try {
    const week = typeof req.query.week === "string" ? req.query.week : null;
    const from = typeof req.query.from === "string" ? req.query.from : "";
    const to = typeof req.query.to === "string" ? req.query.to : "";
    const page = await bonusPage(req.user!.orgId, week, Date.now(), from && to ? { from, to } : null);
    const isLeader = req.user!.role === "Owner" || req.user!.role === "Admin";
    // Only the person on the bonus (and leadership) may read it.
    if (!isLeader && page.person?.id !== req.user!.id) {
      res.status(403).json({ error: "This bonus page is for the person on the Logistics bonus." });
      return;
    }
    res.json({ ...page, canManage: req.user!.role === "Owner" });
  } catch (error) { fail(res, error, "Could not load the bonus."); }
});

const settingsSchema = z.object({
  weeklyAmount: z.number().int().min(0).max(1_000_000).optional(),
  perPiece: z.number().int().min(0).max(100_000).optional(),
  deadlineHour: z.number().int().min(0).max(23).optional(),
  chargeHour: z.number().int().min(0).max(23).optional(),
  daysOff: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100).optional(),
  stockCheckAmount: z.number().int().min(0).max(100_000).optional(),
  stockCheckHour: z.number().int().min(0).max(23).optional(),
  stockCheckFixMinutes: z.number().int().min(5).max(240).optional(),
  responsibleUserId: z.string().uuid().nullable().optional()
});

router.put("/settings", requireRole("Owner"), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Check the amounts and dates, then save again." }); return; }
  try {
    const settings = await saveBonusSettings(req.user!.orgId, req.user!.name ?? null, parsed.data);
    res.json({ settings, person: await bonusPersonFor(req.user!.orgId, settings) });
  } catch (error) { fail(res, error, "Could not save the bonus settings."); }
});

router.get("/settings", requireRole("Owner", "Admin"), async (req, res) => {
  try { res.json(await bonusSettingsFor(req.user!.orgId)); } catch (error) { fail(res, error, "Could not load the bonus settings."); }
});

const cancelSchema = z.object({ note: z.string().trim().min(3).max(500) });

router.post("/charges/:id/cancel", requireRole("Owner"), async (req, res) => {
  const parsed = cancelSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Write why this charge is cancelled (at least 3 letters)." }); return; }
  const table = req.query.kind === "stock_check" ? "stock_check_charges" : "logistics_log_charges";
  try { res.json(await cancelCharge(req.user!.orgId, String(req.params.id).slice(0, 40), { name: req.user!.name ?? null }, parsed.data.note, table)); }
  catch (error) { fail(res, error, "Could not cancel the charge."); }
});

export default router;
