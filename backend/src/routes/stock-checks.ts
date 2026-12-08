import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { BonusError } from "../lib/logistics-bonus.js";
import { copiedFlags, decideCopied, hubHistory, openStockIssues, readHubPaste, stockCheckBoard, stockCheckRange, submitHubCount } from "../lib/stock-check.js";

/**
 * Daily Stock Check (Bright, 2 Dec 2026), under Inventory & Logistics
 * Operations. The Logistics person pastes each agent hub's count every
 * working day; the Owner and Admin watch it.
 */
const router = Router();
router.use(requireAuth);

// Items still off after the last check, per agent hub: the notice on the agent
// in Stock by Agent. Owner, Admin and Manager only (Bright, 8 Dec 2026).
router.get("/open-issues", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  try { res.json(await openStockIssues(req.user!.orgId)); }
  catch (error) {
    const message = error instanceof Error ? error.message : (error as any)?.message;
    res.status(500).json({ error: String(message || "Could not load the stock check results.") });
  }
});

// Counts changed to the system's numbers: Owner, Admin, Manager only. The
// person pasting is not told until a fine is written (Bright, 8 Dec 2026).
router.get("/copied", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  try { res.json(await copiedFlags(req.user!.orgId)); }
  catch (error) { fail(res, error, "Could not load the copied counts."); }
});
const decideSchema = z.object({ hubId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), fine: z.boolean(), note: z.string().max(500).default("") });
router.post("/copied/decide", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  const parsed = decideSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Pick the agent and the day, then Fine or Not fake." }); return; }
  try { res.json(await decideCopied(req.user!.orgId, { name: req.user!.name ?? null }, parsed.data)); }
  catch (error) { fail(res, error, "Could not save that decision."); }
});

router.use(requireRole("Owner", "Admin", "Inventory Manager", "Inventory Manager & Logistics Operations"));

const fail = (res: any, error: unknown, fallback: string) => {
  if (error instanceof BonusError) { res.status(error.status).json({ error: error.message }); return; }
  const message = error instanceof Error ? error.message : (error as any)?.message ?? fallback;
  res.status(500).json({ error: String(message || fallback) });
};

router.get("/", async (req, res) => {
  try { res.json(await stockCheckBoard(req.user!.orgId, typeof req.query.date === "string" ? req.query.date : null)); }
  catch (error) { fail(res, error, "Could not load today's stock check."); }
});

const dayRe = /^\d{4}-\d{2}-\d{2}$/;
router.get("/range", async (req, res) => {
  const from = String(req.query.from ?? ""), to = String(req.query.to ?? "");
  if (!dayRe.test(from) || !dayRe.test(to)) { res.status(400).json({ error: "Pick a start and an end date." }); return; }
  try { res.json(await stockCheckRange(req.user!.orgId, from, to)); }
  catch (error) { fail(res, error, "Could not load the stock checks for those dates."); }
});

router.get("/hubs/:id", async (req, res) => {
  try { res.json(await hubHistory(req.user!.orgId, String(req.params.id).slice(0, 40), typeof req.query.date === "string" ? req.query.date : null)); }
  catch (error) { fail(res, error, "Could not load this agent's counts."); }
});

const readSchema = z.object({ hubId: z.string().uuid(), text: z.string().min(1).max(20_000) });
router.post("/read", async (req, res) => {
  const parsed = readSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Paste the agent's count first." }); return; }
  try { res.json(await readHubPaste(req.user!.orgId, parsed.data.hubId, parsed.data.text)); }
  catch (error) { fail(res, error, "Could not read the paste."); }
});

const submitSchema = z.object({
  hubId: z.string().uuid(),
  text: z.string().max(20_000),
  note: z.string().max(500).optional(),
  lines: z.array(z.object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(0).max(1_000_000),
    raw: z.string().max(500).optional(),
    phrase: z.string().max(200).optional(),
    picked: z.boolean().optional()
  })).max(300)
});
router.post("/submit", async (req, res) => {
  const parsed = submitSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Every line needs a product and a whole number. Check the lines and save again." }); return; }
  try { res.status(201).json(await submitHubCount(req.user!.orgId, { id: req.user!.id, name: req.user!.name ?? null }, parsed.data)); }
  catch (error) { fail(res, error, "Could not save the count."); }
});

export default router;
