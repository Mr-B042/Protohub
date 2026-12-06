import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { loadFinanceIntelStock } from "../lib/finance-intel-data.js";

// ── Finance & Accounting › financial intelligence tabs ─────────────────────
// GET /api/finance-intel/stock   stock log by day (from 1 Sep 2026), stock now,
//                                supplier buys on the way, cash remitted by day
//
// Read-only. Same roles as the finance summary, minus Logistics (no money).

const router = Router();
router.use(requireAuth, requireRole("Owner", "Admin", "Manager", "Viewer"));

router.get("/stock", async (req, res) => {
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch first." }); return; }
  try {
    res.json(await loadFinanceIntelStock(req.user!.orgId, branchId));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not load the stock log." });
  }
});

export default router;
