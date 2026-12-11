import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { BonusError, bonusPage, bonusSettingsFor, bonusPersonFor, cancelCharge, reviewPage, saveBonusSettings } from "../lib/logistics-bonus.js";
import { ReviewError, decideReview, saveReview } from "../lib/inventory-review.js";

/**
 * Logistics weekly bonus (Bright, 2 Dec 2026), under Inventory & Logistics
 * Operations. The Logistics person sees their own week; the Owner and Admin
 * see it too, change the settings (Owner) and cancel a charge (Owner).
 */
const router = Router();
router.use(requireAuth);

const VIEW = ["Owner", "Admin", "Inventory Manager", "Inventory Manager & Logistics Operations"] as const;

const fail = (res: any, error: unknown, fallback: string) => {
  if (error instanceof BonusError || error instanceof ReviewError) { res.status(error.status).json({ error: error.message }); return; }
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
  responsibleUserId: z.string().uuid().nullable().optional(),
  reviewDeduction: z.number().int().min(0).max(1_000_000).optional(),
  waybillCheckAmount: z.number().int().min(0).max(100_000).optional()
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
  const table = req.query.kind === "stock_check" ? "stock_check_charges" : req.query.kind === "waybill_check" ? "waybill_check_flags" : "logistics_log_charges";
  try { res.json(await cancelCharge(req.user!.orgId, String(req.params.id).slice(0, 40), { name: req.user!.name ?? null }, parsed.data.note, table)); }
  catch (error) { fail(res, error, "Could not cancel the charge."); }
});

// ── Weekly review (Bright, 11 Dec 2026) ─────────────────────────────────────
// The bonus passes through the weekly report: a Manager or Admin scores
// Accuracy and Speed out of 100; the Owner may change them, then locks the
// week (or returns it). The person on the bonus may read her own week.

const REVIEWERS = ["Owner", "Admin", "Manager"] as const;

router.get("/review", requireRole(...REVIEWERS, "Inventory Manager", "Inventory Manager & Logistics Operations"), async (req, res) => {
  try {
    const page = await reviewPage(req.user!.orgId, typeof req.query.week === "string" ? req.query.week : null);
    const role = req.user!.role;
    const isReviewer = (REVIEWERS as readonly string[]).includes(role);
    if (!isReviewer && page.person?.id !== req.user!.id) { res.status(403).json({ error: "Only the person on the bonus and leadership can see this review." }); return; }
    const locked = page.review?.status === "locked";
    res.json({ ...page, canScore: isReviewer && !locked && !page.weekProblem && !!page.person, canDecide: role === "Owner", isOwner: role === "Owner" });
  } catch (error) { fail(res, error, "Could not load the weekly review."); }
});

const scoreSchema = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  accuracy: z.number(), accuracyNote: z.string().max(1000).nullable().optional(),
  speed: z.number(), speedNote: z.string().max(1000).nullable().optional()
});

router.post("/review", requireRole(...REVIEWERS), async (req, res) => {
  const parsed = scoreSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Give both scores (0 to 100) and the week, then save again." }); return; }
  try {
    const settings = await bonusSettingsFor(req.user!.orgId);
    const person = await bonusPersonFor(req.user!.orgId, settings);
    const { week, ...input } = parsed.data;
    res.json({ review: await saveReview(req.user!.orgId, settings, person, { id: req.user!.id, name: req.user!.name ?? null, role: req.user!.role }, week, input) });
  } catch (error) { fail(res, error, "Could not save the scores."); }
});

const decideSchema = z.object({ week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), action: z.enum(["lock", "return", "reopen"]), note: z.string().max(1000).optional() });

router.post("/review/decide", requireRole("Owner"), async (req, res) => {
  const parsed = decideSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Choose lock, return or reopen for a week." }); return; }
  try {
    res.json({ review: await decideReview(req.user!.orgId, { id: req.user!.id, name: req.user!.name ?? null, role: req.user!.role }, parsed.data.week, parsed.data.action, String(parsed.data.note ?? "").trim()) });
  } catch (error) { fail(res, error, "Could not save that."); }
});

export default router;
