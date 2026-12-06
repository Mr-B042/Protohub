import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { humanFirstMessage } from "../lib/validation-message.js";
import { DECISION_PRIORITIES, DECISION_STATUSES, listDecisions, loadFinanceIntelStock, saveDecision } from "../lib/finance-intel-data.js";

// ── Finance & Accounting › financial intelligence tabs ─────────────────────
// GET /api/finance-intel/stock       stock log by day (from 1 Sep 2026), stock now
//                                    (network + per hub), supplier buys, cash remitted
// GET /api/finance-intel/decisions   Decision Center: decisions recorded so far
// PUT /api/finance-intel/decisions   record / update one decision (Owner, Admin, Manager)
//
// Same roles as the finance summary, minus Logistics (no money).

const router = Router();
router.use(requireAuth, requireRole("Owner", "Admin", "Manager", "Viewer"));

const branchOf = (req: any, res: any) => {
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch first." }); return null; }
  return branchId as string;
};

router.get("/stock", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    res.json(await loadFinanceIntelStock(req.user!.orgId, branchId));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not load the stock log." });
  }
});

router.get("/decisions", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    res.json({ decisions: await listDecisions(req.user!.orgId, branchId) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not load decisions." });
  }
});

const decisionBody = z.object({
  key: z.string().trim().min(1, "The recommendation is missing its key.").max(200),
  title: z.string().max(300).default(""),
  subject: z.string().max(200).default(""),
  priority: z.enum(DECISION_PRIORITIES).default("medium"),
  status: z.enum(DECISION_STATUSES, { errorMap: () => ({ message: "Pick a status from the list." }) }),
  reason: z.string().max(2000).default(""),
  expectedOutcome: z.string().max(2000).default(""),
  actualOutcome: z.string().max(2000).default(""),
  evidence: z.string().max(2000).default("")
});

router.put("/decisions", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = decisionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFirstMessage(parsed.error) }); return; }
  try {
    const decision = await saveDecision({ orgId: req.user!.orgId, branchId, userId: req.user!.id, userName: req.user!.name || req.user!.email, body: parsed.data });
    res.json({ decision });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not save the decision." });
  }
});

export default router;
