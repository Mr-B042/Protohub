import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { humanFirstMessage } from "../lib/validation-message.js";
import { lagosTodayKey } from "../lib/salary-spread.js";
import { sundayWeekStartForDateKey } from "../lib/sales-bonus-engine.js";
import { COST_KINDS } from "../lib/waybill-cost-rules.js";
import {
  WaybillCostError, checkWaybillWeek, costsFor, decideWaybillWeek, saveWaybillCosts, waybillCostWeek, waybillsForWallet, walletLinksFor
} from "../lib/waybill-cost-book.js";

// ── Waybill costs (Bright, 13 Dec 2026) ─────────────────────────────────────
// GET  /api/waybill-costs/week?start=      the weekly check (Manager review / Owner lock)
// POST /api/waybill-costs/week/check       Manager: all waybill costs are logged
// POST /api/waybill-costs/week/decide      Owner: lock / return / reopen
// GET  /api/waybill-costs/for-wallet       waybills a wallet payment can name
// GET  /api/waybill-costs/:waybillId       one waybill's costs + wallet payments
// PUT  /api/waybill-costs/:waybillId       save costs (delivery, storekeeper, pickup, other)

const router = Router();
router.use(requireAuth);

const COST_ROLES = ["Owner", "Admin", "Manager", "Inventory Manager"] as const;
const REVIEW_ROLES = ["Owner", "Admin", "Manager"] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const branchOf = (req: Request, res: Response) => {
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch first." }); return null; }
  return branchId;
};
const fail = (res: Response, where: string, what: string, error: any) => {
  if (error instanceof WaybillCostError) return res.status(error.status).json({ error: error.message });
  console.error(`[waybill-costs ${where}]`, error?.message ?? error);
  return res.status(500).json({ error: `${what}: ${error?.message ?? "unknown problem"}. Try again.` });
};
const me = (req: Request) => ({ id: req.user!.id, name: req.user!.name ?? "", role: req.user!.role });

router.get("/week", requireRole(...REVIEW_ROLES, "Inventory Manager"), async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const start = day.safeParse(req.query.start).success ? String(req.query.start) : sundayWeekStartForDateKey(lagosTodayKey());
  try {
    const week = await waybillCostWeek(req.user!.orgId, branchId, sundayWeekStartForDateKey(start));
    const role = req.user!.role;
    res.json({ ...week, canCheck: REVIEW_ROLES.includes(role as any), canDecide: role === "Owner", canLog: COST_ROLES.includes(role as any) || role === "Inventory Manager & Logistics Operations" });
  } catch (error) { fail(res, "week", "The week's waybill costs did not load", error); }
});

router.post("/week/check", requireRole(...REVIEW_ROLES), async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ weekStart: day, note: z.string().trim().max(500).optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try { await checkWaybillWeek(req.user!.orgId, branchId, sundayWeekStartForDateKey(parsed.data.weekStart), me(req), parsed.data.note || null); res.json({ ok: true }); }
  catch (error) { fail(res, "check", "The week was not checked", error); }
});

router.post("/week/decide", requireRole("Owner"), async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ weekStart: day, action: z.enum(["lock", "return", "reopen"]), note: z.string().trim().max(500).optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try { await decideWaybillWeek(req.user!.orgId, branchId, sundayWeekStartForDateKey(parsed.data.weekStart), me(req), parsed.data.action, parsed.data.note || null); res.json({ ok: true }); }
  catch (error) { fail(res, "decide", "That did not save", error); }
});

router.get("/for-wallet", requireRole(...COST_ROLES), async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try { res.json({ waybills: await waybillsForWallet(req.user!.orgId, branchId) }); }
  catch (error) { fail(res, "for-wallet", "Waybills did not load", error); }
});

router.get("/:waybillId", requireRole(...COST_ROLES), async (req, res) => {
  try {
    const id = String(req.params.waybillId);
    const [costs, links] = await Promise.all([costsFor(req.user!.orgId, [id]), walletLinksFor(req.user!.orgId, [id])]);
    res.json({ costs: costs.get(id) ?? [], wallet: links.map((l) => ({ txnId: l.txnId, amount: l.amount, description: l.description, byName: l.byName, sharedWith: l.waybillIds.length })) });
  } catch (error) { fail(res, "get", "The waybill's costs did not load", error); }
});

const entrySchema = z.object({ kind: z.enum(COST_KINDS), amount: z.number().min(0).max(10_000_000).nullable(), note: z.string().trim().max(300).optional().nullable() });

router.put("/:waybillId", requireRole(...COST_ROLES), async (req, res) => {
  const parsed = z.object({ entries: z.array(entrySchema).min(1).max(4) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try {
    const result = await saveWaybillCosts({ orgId: req.user!.orgId, user: me(req), waybillId: String(req.params.waybillId), entries: parsed.data.entries });
    res.json({ ok: true, ...result });
  } catch (error) { fail(res, "save", "The costs were not saved", error); }
});

export default router;
