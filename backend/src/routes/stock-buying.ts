import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { humanFirstMessage } from "../lib/validation-message.js";
import { lagosTodayKey } from "../lib/salary-spread.js";
import { REPORT_ROW_CEILING } from "../lib/query-limits.js";
import { isMissingTable, loadBuyPlan } from "../lib/stock-buy-data.js";
import { checkBuy, EXTRA_REASONS } from "../lib/stock-buy-model.js";

// ── Stock Buying (Owner) ────────────────────────────────────────────────────
// GET    /api/stock-buying/plan          Buy Plan: safe to buy per product
// GET    /api/stock-buying/buys          every supplier buy recorded
// POST   /api/stock-buying/buys          record a buy (extra above safe needs a reason)
// PATCH  /api/stock-buying/buys/:id      mark arrived / back to on the way
// DELETE /api/stock-buying/buys/:id      remove a buy typed by mistake
// PUT    /api/stock-buying/settings      months averaged / covered / overstock line
//
// Owner only, like Cash Flow: it shows what the business pays for stock.
// Never moves stock and never writes an expense (see migration 376).

const router = Router();
router.use(requireAuth);
router.use(requireRole("Owner"));

const NOT_READY = "Stock Buying is still being set up on the database. Try again in a few minutes.";

const branchOf = (req: Request, res: Response) => {
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch first." }); return null; }
  return branchId;
};

const buyDto = (row: any) => ({
  id: String(row.id), productId: String(row.product_id), productName: String(row.product_name ?? ""),
  supplier: String(row.supplier ?? ""), pieces: Number(row.pieces ?? 0), costPerPiece: Number(row.cost_per_piece ?? 0),
  totalCost: Number(row.total_cost ?? 0), boughtOn: String(row.bought_on ?? ""), status: String(row.status ?? "on_the_way"),
  receivedOn: row.received_on ? String(row.received_on) : null,
  safeToBuy: Number(row.safe_to_buy ?? 0), extraPieces: Number(row.extra_pieces ?? 0),
  extraReason: row.extra_reason ? String(row.extra_reason) : null, extraNote: row.extra_note ? String(row.extra_note) : null,
  createdByName: String(row.created_by_name ?? ""), createdAt: String(row.created_at ?? "")
});

router.get("/plan", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    res.json(await loadBuyPlan({ orgId: req.user!.orgId, branchId }));
  } catch (error: any) {
    console.error("[stock-buying plan]", error?.message ?? error);
    res.status(500).json({ error: error?.message ?? "Could not work out the buy plan." });
  }
});

router.get("/buys", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const { data, error } = await supabase.from("stock_buys").select("*")
    .eq("org_id", req.user!.orgId).eq("branch_id", branchId)
    .order("bought_on", { ascending: false }).order("created_at", { ascending: false }).limit(REPORT_ROW_CEILING);
  if (error && isMissingTable(error)) return res.json({ buys: [], ready: false });
  if (error) return res.status(500).json({ error: `Could not load stock buys: ${error.message}` });
  res.json({ buys: (data ?? []).map(buyDto), ready: true });
});

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const buySchema = z.object({
  productId: z.string().uuid({ message: "Pick a product." }),
  supplier: z.string().trim().min(1, "Type who you bought from.").max(120),
  pieces: z.number().int("Pieces must be a whole number.").positive("Type how many pieces you bought.").max(1_000_000),
  costPerPiece: z.number().min(0, "Cost per piece can't be below ₦0.").max(100_000_000),
  boughtOn: z.string().regex(DATE, "Pick the date you bought it."),
  arrived: z.boolean().optional(),
  extraReason: z.enum(EXTRA_REASONS).nullable().optional(),
  extraNote: z.string().trim().max(500).nullable().optional()
});

router.post("/buys", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = buySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const body = parsed.data;
  if (body.boughtOn > lagosTodayKey()) return res.status(400).json({ error: "The buy date can't be in the future." });
  try {
    // The server works out the safe amount itself: the browser's copy may be old.
    const plan = await loadBuyPlan({ orgId: req.user!.orgId, branchId });
    if (!plan.ready) return res.status(503).json({ error: NOT_READY });
    const { data: product, error: productError } = await supabase.from("products").select("id, name")
      .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", body.productId).maybeSingle();
    if (productError) throw new Error(productError.message);
    if (!product) return res.status(404).json({ error: "That product isn't in this branch." });
    const row = plan.rows.find((r) => r.productId === body.productId);
    const check = checkBuy({ pieces: body.pieces, costPerPiece: body.costPerPiece, safeToBuy: row?.safeToBuy ?? 0, soldPerMonth: row?.soldPerMonth ?? 0 });
    if (check.extraPieces > 0 && !body.extraReason) {
      return res.status(400).json({ error: `This is ${check.extraPieces.toLocaleString("en-NG")} pieces more than you need. Pick why you are buying more, or buy only ${check.safeToBuy.toLocaleString("en-NG")}.` });
    }
    if (check.extraPieces > 0 && !body.extraNote) {
      return res.status(400).json({ error: "Type the reason for buying more, so it is on record." });
    }
    const today = lagosTodayKey();
    const { data, error } = await supabase.from("stock_buys").insert({
      org_id: req.user!.orgId, branch_id: branchId, product_id: body.productId, product_name: String(product.name ?? ""),
      supplier: body.supplier, pieces: body.pieces, cost_per_piece: body.costPerPiece,
      total_cost: Math.round(body.pieces * body.costPerPiece * 100) / 100, bought_on: body.boughtOn,
      status: body.arrived ? "received" : "on_the_way", received_on: body.arrived ? today : null,
      safe_to_buy: check.safeToBuy, extra_pieces: check.extraPieces,
      extra_reason: check.extraPieces > 0 ? body.extraReason : null,
      extra_note: check.extraPieces > 0 ? (body.extraNote || null) : null,
      created_by: req.user!.id, created_by_name: req.user!.name ?? ""
    }).select("*").single();
    if (error && isMissingTable(error)) return res.status(503).json({ error: NOT_READY });
    if (error) throw new Error(error.message);
    res.status(201).json({ buy: buyDto(data) });
  } catch (error: any) {
    console.error("[stock-buying record]", error?.message ?? error);
    res.status(500).json({ error: `The buy was not saved: ${error?.message ?? "unknown problem"}. Try again.` });
  }
});

const patchSchema = z.object({ arrived: z.boolean() });
router.patch("/buys/:id", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const { data, error } = await supabase.from("stock_buys")
    .update({ status: parsed.data.arrived ? "received" : "on_the_way", received_on: parsed.data.arrived ? lagosTodayKey() : null, updated_at: new Date().toISOString() })
    .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", req.params.id).select("*").maybeSingle();
  if (error) return res.status(500).json({ error: `Could not update the buy: ${error.message}` });
  if (!data) return res.status(404).json({ error: "That buy was not found. Refresh the page." });
  res.json({ buy: buyDto(data) });
});

router.delete("/buys/:id", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const { data, error } = await supabase.from("stock_buys").delete()
    .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", req.params.id).select("id");
  if (error) return res.status(500).json({ error: `Could not remove the buy: ${error.message}` });
  if (!data?.length) return res.status(404).json({ error: "That buy was not found. Refresh the page." });
  res.json({ ok: true });
});

const settingsSchema = z.object({
  monthsToAverage: z.number().int().min(1, "Average at least 1 month.").max(12, "Average 12 months at most."),
  monthsToCover: z.number().positive("Cover more than 0 months.").max(6, "Cover 6 months at most."),
  overstockMonths: z.number().positive("The overstock line must be above 0.").max(12)
});
router.put("/settings", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const { error } = await supabase.from("stock_buy_settings").upsert({
    branch_id: branchId, org_id: req.user!.orgId,
    months_to_average: parsed.data.monthsToAverage, months_to_cover: parsed.data.monthsToCover, overstock_months: parsed.data.overstockMonths,
    updated_by_name: req.user!.name ?? "", updated_at: new Date().toISOString()
  }, { onConflict: "branch_id" });
  if (error && isMissingTable(error)) return res.status(503).json({ error: NOT_READY });
  if (error) return res.status(500).json({ error: `Could not save the settings: ${error.message}` });
  res.json({ ok: true });
});

export default router;
