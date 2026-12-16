import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { humanFirstMessage } from "../lib/validation-message.js";
import { cleanCosts, isMissingTable, loadLoanBook, loadWaybillOptions, unitCostSnapshot } from "../lib/loan-data.js";
import { interestTotal, planProblem } from "../lib/loan-model.js";

// ── Loan Turnover (Owner) ───────────────────────────────────────────────────
// GET    /api/loans                              every loan with its full picture
// GET    /api/loans/waybill-options?days=        waybills to agent hubs that can be ticked
// POST   /api/loans                              new loan: lender, amount, interest, payment dates
// PUT    /api/loans/:id                          change the terms / payment dates
// DELETE /api/loans/:id                          remove a loan typed by mistake
// POST   /api/loans/:id/status                   close (paid off / stop tracking) or reopen
// POST   /api/loans/:id/waybills                 tick waybills to the loan, for one round
// PATCH  /api/loans/:id/waybills/:waybillId      move a ticked waybill to another round
// DELETE /api/loans/:id/waybills/:waybillId      untick
// PUT    /api/loans/:id/costs                    cost of one piece per "<round>:<product>" for this loan (null = back to the system cost)
// POST   /api/loans/:id/repayments               record money paid back
// DELETE /api/loans/:id/repayments/:repaymentId  remove a payment typed by mistake
// PUT    /api/loans/transfers/:waybillId/choice  hub-to-hub waybill: loan stock, old stock, or not sure (null)
//
// Owner only. Records only (Bright: "loan page only"): never moves stock,
// never writes an expense, never touches a bank account.

const router = Router();
router.use(requireAuth);
router.use(requireRole("Owner"));

const NOT_READY = "Loan Turnover is still being set up on the database. Try again in a few minutes.";
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");

const branchOf = (req: Request, res: Response) => {
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch first." }); return null; }
  return branchId;
};

const fail = (res: Response, where: string, what: string, error: any) => {
  if (isMissingTable(error)) return res.status(503).json({ error: NOT_READY });
  console.error(`[loans ${where}]`, error?.message ?? error);
  return res.status(500).json({ error: `${what}: ${error?.message ?? "unknown problem"}. Try again.` });
};

async function ownLoan(req: Request, branchId: string, id: string) {
  const { data, error } = await supabase.from("loans").select("id, lender, amount, received_on")
    .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", id).maybeSingle();
  if (error) throw error;
  return data as { id: string; lender: string; amount: number; received_on: string } | null;
}

router.get("/", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try { res.json(await loadLoanBook({ orgId: req.user!.orgId, branchId })); }
  catch (error) { fail(res, "book", "Loans did not load", error); }
});

router.get("/waybill-options", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try { res.json({ waybills: await loadWaybillOptions({ orgId: req.user!.orgId, branchId, days: Number(req.query.days ?? 90) || 90 }) }); }
  catch (error) { fail(res, "options", "Waybills did not load", error); }
});

const termsSchema = z.object({
  lender: z.string().trim().min(2, "Type who lent the money.").max(120),
  amount: z.number().positive("Type the amount you borrowed."),
  receivedOn: day,
  interestMode: z.enum(["amount", "percent", "percent_month"]),
  interestValue: z.number().min(0, "Interest can't be below zero."),
  targetTurnovers: z.number().int().min(1).max(12),
  note: z.string().trim().max(500).optional().nullable(),
  installments: z.array(z.object({ dueOn: day, amount: z.number().positive("Each payment needs an amount above zero.") })).min(1, "Add at least one payment date.").max(24)
});

function checkTerms(body: z.infer<typeof termsSchema>) {
  const installments = [...body.installments].sort((a, b) => a.dueOn.localeCompare(b.dueOn)).map((i, idx) => ({ position: idx + 1, ...i }));
  const interest = interestTotal({ amount: body.amount, receivedOn: body.receivedOn, interestMode: body.interestMode, interestValue: body.interestValue, installments });
  return { installments, interest, problem: planProblem({ amount: body.amount, receivedOn: body.receivedOn, interest, installments }) };
}

async function writeInstallments(orgId: string, loanId: string, installments: Array<{ position: number; dueOn: string; amount: number }>) {
  const del = await supabase.from("loan_installments").delete().eq("loan_id", loanId);
  if (del.error) throw del.error;
  const ins = await supabase.from("loan_installments").insert(installments.map((i) => ({ org_id: orgId, loan_id: loanId, position: i.position, due_on: i.dueOn, amount: i.amount })));
  if (ins.error) throw ins.error;
}

router.post("/", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = termsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const body = parsed.data;
  const { installments, interest, problem } = checkTerms(body);
  if (problem) return res.status(400).json({ error: problem });
  try {
    const { data, error } = await supabase.from("loans").insert({
      org_id: req.user!.orgId, branch_id: branchId, lender: body.lender, amount: body.amount, received_on: body.receivedOn,
      interest_mode: body.interestMode, interest_value: body.interestValue, interest_total: interest,
      target_turnovers: body.targetTurnovers, note: body.note || null,
      created_by: req.user!.id, created_by_name: req.user!.name ?? ""
    }).select("id").single();
    if (error) throw error;
    try { await writeInstallments(req.user!.orgId, String(data.id), installments); }
    catch (instError) { await supabase.from("loans").delete().eq("id", data.id); throw instError; }
    res.status(201).json({ id: String(data.id) });
  } catch (error) { fail(res, "create", "The loan was not saved", error); }
});

router.put("/:id", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = termsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const body = parsed.data;
  const { installments, interest, problem } = checkTerms(body);
  if (problem) return res.status(400).json({ error: problem });
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const { error } = await supabase.from("loans").update({
      lender: body.lender, amount: body.amount, received_on: body.receivedOn, interest_mode: body.interestMode,
      interest_value: body.interestValue, interest_total: interest, target_turnovers: body.targetTurnovers,
      note: body.note || null, updated_at: new Date().toISOString()
    }).eq("id", req.params.id);
    if (error) throw error;
    await writeInstallments(req.user!.orgId, req.params.id, installments);
    res.json({ ok: true });
  } catch (error) { fail(res, "update", "The changes were not saved", error); }
});

router.delete("/:id", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const { error } = await supabase.from("loans").delete().eq("id", req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (error) { fail(res, "delete", "The loan was not removed", error); }
});

router.post("/:id/status", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ status: z.enum(["active", "closed"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const closed = parsed.data.status === "closed";
    const { error } = await supabase.from("loans").update({ status: parsed.data.status, closed_at: closed ? new Date().toISOString() : null, updated_at: new Date().toISOString() }).eq("id", req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (error) { fail(res, "status", "The loan was not updated", error); }
});

const roundSchema = z.number().int().min(1, "Round must be 1 or more.").max(12, "Round can't be above 12.");

router.post("/:id/waybills", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ waybillIds: z.array(z.string().min(1)).min(1, "Tick at least one waybill.").max(200), round: roundSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  const { waybillIds, round } = parsed.data;
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const ids = [...new Set(waybillIds)];
    const snaps = await unitCostSnapshot(req.user!.orgId, ids);
    const bad = ids.filter((id) => { const s = snaps.find((x) => x.id === id); return !s || s.branchId !== branchId || !s.toAgent || s.status === "Cancelled"; });
    if (bad.length) return res.status(400).json({ error: `${bad.join(", ")} can't be ticked: only waybills to an agent in this branch that are not cancelled.` });
    // Stock moved hub to hub is not new stock: loan stock follows those waybills by
    // itself, so ticking one would count the same pieces twice (13 Dec 2026).
    const relayed = ids.filter((id) => snaps.find((x) => x.id === id)?.fromAgent);
    if (relayed.length) return res.status(400).json({ error: `${relayed.join(", ")} ${relayed.length === 1 ? "was" : "were"} sent from another agent's hub. Tick only the waybill that brought the loan stock from your store: the page follows it to the next hub by itself.` });
    const { data: taken, error: takenError } = await supabase.from("loan_waybills").select("waybill_id, loan_id").eq("org_id", req.user!.orgId).in("waybill_id", ids);
    if (takenError) throw takenError;
    if ((taken ?? []).length) {
      const list = (taken as any[]).map((t) => t.waybill_id).join(", ");
      return res.status(409).json({ error: `${list} ${taken!.length === 1 ? "is" : "are"} already ticked to a loan. Untick ${taken!.length === 1 ? "it" : "them"} there first, so stock is never counted twice.` });
    }
    const { error } = await supabase.from("loan_waybills").insert(ids.map((id) => ({
      org_id: req.user!.orgId, branch_id: branchId, loan_id: req.params.id, waybill_id: id, round,
      unit_costs: snaps.find((s) => s.id === id)!.unitCosts, added_by: req.user!.id, added_by_name: req.user!.name ?? ""
    })));
    if (error) {
      if ((error as any).code === "23505") return res.status(409).json({ error: "One of those waybills was just ticked to a loan. Refresh and try again." });
      throw error;
    }
    res.status(201).json({ ok: true, added: ids.length });
  } catch (error) { fail(res, "tick", "The waybills were not ticked", error); }
});

router.patch("/:id/waybills/:waybillId", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ round: roundSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try {
    const { data, error } = await supabase.from("loan_waybills").update({ round: parsed.data.round })
      .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("loan_id", req.params.id).eq("waybill_id", req.params.waybillId).select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "That waybill isn't ticked to this loan." });
    res.json({ ok: true });
  } catch (error) { fail(res, "round", "The round was not changed", error); }
});

// Loan stock or old stock on a hub-to-hub waybill (16 Dec 2026). null = not sure (the guess).
router.put("/transfers/:waybillId/choice", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ choice: z.enum(["loan", "old"]).nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Pick loan stock, old stock or not sure." });
  try {
    const waybillId = String(req.params.waybillId);
    const { data: w, error: wError } = await supabase.from("waybill_records").select("id, from_agent_id, status")
      .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", waybillId).maybeSingle();
    if (wError) throw wError;
    if (!w) return res.status(404).json({ error: "That waybill was not found in this branch." });
    if (!w.from_agent_id) return res.status(400).json({ error: "Only waybills sent from one hub to another can be marked." });
    if (parsed.data.choice === null) {
      const { error } = await supabase.from("loan_transfer_choices").delete().eq("org_id", req.user!.orgId).eq("waybill_id", waybillId);
      if (error) throw error;
    } else {
      const { error } = await supabase.from("loan_transfer_choices").upsert({
        org_id: req.user!.orgId, branch_id: branchId, waybill_id: waybillId, choice: parsed.data.choice,
        set_by: req.user!.id, set_by_name: req.user!.name ?? null, set_at: new Date().toISOString()
      }, { onConflict: "org_id,waybill_id" });
      if (error) throw error;
    }
    res.json({ ok: true });
  } catch (error) { fail(res, "transfer-choice", "The mark was not saved", error); }
});

// Own money put into a round (Bright, 16 Dec 2026): 0 clears it.
router.put("/:id/rounds/:round/own-money", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ amount: z.coerce.number().min(0).max(1_000_000_000), note: z.string().max(300).nullable().optional() }).safeParse(req.body);
  const round = Number(req.params.round);
  if (!parsed.success || !Number.isInteger(round) || round < 1 || round > 12) {
    return res.status(400).json({ error: "Type how much of your own money went into this round (0 or more)." });
  }
  try {
    const loanId = String(req.params.id);
    const { data: loan, error: loanError } = await supabase.from("loans").select("id")
      .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("id", loanId).maybeSingle();
    if (loanError) throw loanError;
    if (!loan) return res.status(404).json({ error: "That loan was not found in this branch." });
    if (parsed.data.amount <= 0) {
      const { error } = await supabase.from("loan_round_funding").delete().eq("org_id", req.user!.orgId).eq("loan_id", loanId).eq("round", round);
      if (error) throw error;
    } else {
      const { error } = await supabase.from("loan_round_funding").upsert({
        org_id: req.user!.orgId, branch_id: branchId, loan_id: loanId, round, own_money: Math.round(parsed.data.amount * 100) / 100,
        note: parsed.data.note?.trim() || null, set_by: req.user!.id, set_by_name: req.user!.name ?? null, set_at: new Date().toISOString()
      }, { onConflict: "loan_id,round" });
      if (error) throw error;
    }
    res.json({ ok: true });
  } catch (error) { fail(res, "own-money", "Your own money was not saved", error); }
});

router.delete("/:id/waybills/:waybillId", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    const { data, error } = await supabase.from("loan_waybills").delete()
      .eq("org_id", req.user!.orgId).eq("branch_id", branchId).eq("loan_id", req.params.id).eq("waybill_id", req.params.waybillId).select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "That waybill isn't ticked to this loan." });
    res.json({ ok: true });
  } catch (error) { fail(res, "untick", "The waybill was not unticked", error); }
});

router.put("/:id/costs", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ costs: z.record(z.string().regex(/^(\d{1,2}:)?[\w-]+$/, "Unknown product."), z.number().min(0, "A cost can't be below zero.").max(100_000_000).nullable()) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const { data: row, error: readError } = await supabase.from("loans").select("product_costs").eq("id", req.params.id).single();
    if (readError) throw readError;
    const next = cleanCosts(row?.product_costs);
    for (const [productId, cost] of Object.entries(parsed.data.costs)) {
      if (cost === null) delete next[productId]; else next[productId] = Math.round(cost * 100) / 100;
    }
    const { error } = await supabase.from("loans").update({ product_costs: next, updated_at: new Date().toISOString() }).eq("id", req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (error) { fail(res, "costs", "The costs were not saved", error); }
});

router.post("/:id/repayments", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  const parsed = z.object({ paidOn: day, amount: z.number().positive("Type how much you paid back."), note: z.string().trim().max(300).optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: humanFirstMessage(parsed.error) });
  try {
    const loan = await ownLoan(req, branchId, req.params.id);
    if (!loan) return res.status(404).json({ error: "That loan isn't in this branch." });
    if (parsed.data.paidOn < String(loan.received_on)) return res.status(400).json({ error: "That date is before you got the loan." });
    const { error } = await supabase.from("loan_repayments").insert({
      org_id: req.user!.orgId, loan_id: req.params.id, paid_on: parsed.data.paidOn, amount: parsed.data.amount,
      note: parsed.data.note || null, created_by: req.user!.id, created_by_name: req.user!.name ?? ""
    });
    if (error) throw error;
    res.status(201).json({ ok: true });
  } catch (error) { fail(res, "repay", "The payment was not saved", error); }
});

router.delete("/:id/repayments/:repaymentId", async (req, res) => {
  const branchId = branchOf(req, res);
  if (!branchId) return;
  try {
    if (!(await ownLoan(req, branchId, req.params.id))) return res.status(404).json({ error: "That loan isn't in this branch." });
    const { data, error } = await supabase.from("loan_repayments").delete().eq("loan_id", req.params.id).eq("id", req.params.repaymentId).select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "That payment isn't on this loan." });
    res.json({ ok: true });
  } catch (error) { fail(res, "unrepay", "The payment was not removed", error); }
});

export default router;
