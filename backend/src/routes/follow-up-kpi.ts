import { Router } from "express";
import { supabase } from "../lib/supabase.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireRole, scopeOf } from "../middleware/auth.js";
import { isFrontlineRepRole } from "../lib/roles.js";
import { FOLLOW_UP_KPI_START_DATE, approveFollowUpMiss, getFollowUpBoard, getFollowUpGrid, lagosHourNow, logFollowUpEntry, reflectApprovedFollowUpMisses, runFollowUpClose } from "../lib/follow-up-kpi.js";
import { sendUnreachableFollowUpSms } from "../lib/sms.js";
import { FOLLOW_UP_ROLES } from "../lib/follow-up-kpi.js";
import { silentFilterFor } from "../lib/product-launch.js";
import { followUpCheck, foulPlaySummary } from "../lib/follow-up-check.js";

const router = Router();
router.use(requireAuth);

// ── GET /api/follow-up-kpi/board ─────────────────────────
// Daily scoreboard: attended / due / unattended today, with the per-order Day-N and
// the follow-up/chase-slot requirement. Sales Reps always see their own; Owner/Admin/Manager may
// scope to a rep via ?repId= (omit for the whole org).
router.get("/board", async (req, res) => {
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  const userId = req.user!.effectiveUserId ?? req.user!.id;
  const isPrivileged = role === "Owner" || role === "Admin" || role === "Manager";
  const repId = isPrivileged ? (typeof req.query.repId === "string" ? req.query.repId : null) : userId;
  const date = typeof req.query.date === "string" ? req.query.date : undefined;
  try {
    const board = await getFollowUpBoard(req.user!.orgId, repId, date);
    res.json(board);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ── GET /api/follow-up-kpi/grid ──────────────────────────
// Day-by-day log grid (orders × the week's working days). Sales Reps see their own;
// Owner/Admin/Manager may scope to a rep via ?repId=. ?weekStart=YYYY-MM-DD (Monday)
// for older weeks; defaults to the current week.
router.get("/grid", async (req, res) => {
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  const userId = req.user!.effectiveUserId ?? req.user!.id;
  const isPrivileged = role === "Owner" || role === "Admin" || role === "Manager";
  const repId = isPrivileged ? (typeof req.query.repId === "string" ? req.query.repId : null) : userId;
  const weekStart = typeof req.query.weekStart === "string" ? req.query.weekStart : undefined;
  try {
    const grid = await getFollowUpGrid(req.user!.orgId, repId, weekStart);
    res.json(grid);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ── GET /api/follow-up-kpi/foul-play?from=&to= ───────────
// Leaders' summary (Bright, 15 Dec 2026): every rep's follow-up logs in a period run
// through the same checks, ranked by who games the most. Owner / Admin / Manager only.
router.get("/foul-play", async (req, res) => {
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  if (!["Owner", "Admin", "Manager"].includes(role)) {
    res.status(403).json({ error: "Only the Owner, Admins and Managers can see the foul-play summary." });
    return;
  }
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = String(req.query.from ?? ""), to = String(req.query.to ?? "");
  if (!day.test(from) || !day.test(to) || from > to) {
    res.status(400).json({ error: "Pick a start and end day (the start can't be after the end)." });
    return;
  }
  try {
    res.json(await foulPlaySummary(req.user!.orgId, from, to));
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || "Could not load the foul-play summary." });
  }
});

// ── GET /api/follow-up-kpi/check/:orderId ────────────────
// Leaders' check of one order's follow-up (Bright, 15 Dec 2026): every log by the
// rep with its real save time, the time frame, and signs of logs without real work.
// Owner / Admin / Manager only (view-as aware). ?repId= defaults to the assigned rep.
router.get("/check/:orderId", async (req, res) => {
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  if (!["Owner", "Admin", "Manager"].includes(role)) {
    res.status(403).json({ error: "Only the Owner, Admins and Managers can open the follow-up check." });
    return;
  }
  try {
    const repId = typeof req.query.repId === "string" && req.query.repId ? req.query.repId : null;
    res.json(await followUpCheck(req.user!.orgId, String(req.params.orderId), repId, silentFilterFor(scopeOf(req).role)));
  } catch (err) {
    const status = Number((err as any)?.status) || 500;
    res.status(status).json({ error: (err as Error).message || "Could not load the follow-up check." });
  }
});

// ── POST /api/follow-up-kpi/log ──────────────────────────
// Grid cell logging: append a dated line to the order's call_outcome + record a
// structured attempt + optional promised date (auto-schedules the next follow-up).
router.post("/log", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const orderId = typeof req.body?.orderId === "string" ? req.body.orderId : "";
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const channels = Array.isArray(req.body?.channels) ? req.body.channels.filter((c: unknown) => typeof c === "string") : [];
  const promisedDate = typeof req.body?.promisedDate === "string" && req.body.promisedDate ? req.body.promisedDate : null;
  const promisedTime = typeof req.body?.promisedTime === "string" && /^\d{2}:\d{2}$/.test(req.body.promisedTime) ? req.body.promisedTime : null;
  const followUpSlot = req.body?.slot === "morning" || req.body?.slot === "later" ? req.body.slot : null;
  // Anti-gaming: the "later" (Afternoon or Evening) chase slot unlocks at 12:00 PM
  // Lagos so a rep can't clear both same-day slots in one early-morning sitting.
  // Morning stays open all day. The log endpoint always records for "today", so a
  // simple current-hour check is sufficient.
  if (followUpSlot === "later" && lagosHourNow() < 12) {
    res.status(400).json({ error: "The Afternoon or Evening follow-up unlocks at 12:00 PM (Lagos). Log the Morning slot now — come back after noon for the later chase.", code: "SLOT_LOCKED" });
    return;
  }
  const VALID_BUCKETS = ["ready_now", "call_tomorrow", "call_in_2_3_days", "salary_wait", "spouse_approval", "wants_discount", "asked_for_whatsapp", "no_answer", "switched_off", "line_busy", "not_interested", "wrong_number", "out_of_coverage"];
  const VALID_GROUPS = ["progress", "recoverable", "unreachable", "closed_loss", "other"];
  const recoveryBucket = typeof req.body?.recoveryBucket === "string" && VALID_BUCKETS.includes(req.body.recoveryBucket) ? req.body.recoveryBucket : null;
  const outcomeGroup = typeof req.body?.outcomeGroup === "string" && VALID_GROUPS.includes(req.body.outcomeGroup) ? req.body.outcomeGroup : null;
  if (!orderId || !text) { res.status(400).json({ error: "Order and a note are required." }); return; }

  const { data: order } = await supabase
    .from("orders")
    .select("id, assigned_rep_id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", orderId)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();
  if (!order) { res.status(404).json({ error: "Order not found." }); return; }
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  const userId = req.user!.effectiveUserId ?? req.user!.id;
  if (isFrontlineRepRole(role) && order.assigned_rep_id !== userId) {
    res.status(403).json({ error: "You can only log follow-ups on your own orders." });
    return;
  }
  try {
    const repId = isFrontlineRepRole(role) ? userId : (order.assigned_rep_id ?? userId);
    await logFollowUpEntry(req.user!.orgId, orderId, repId, text, channels, promisedDate, recoveryBucket, outcomeGroup, promisedTime, followUpSlot);
    res.status(201).json({ ok: true });

    // Unreachable customers get ~0% call pickup — turn this logged dead call into a
    // text. Fire-and-forget (already responded), skipped if the rep already texted
    // this round; the helper caps total sends per order + enforces a cooldown so a
    // multi-day-unreachable order isn't texted every single day.
    if (outcomeGroup === "unreachable" && !channels.includes("sms")) {
      void (async () => {
        const { data: full } = await supabase
          .from("orders")
          .select("id, customer, phone, assigned_rep_id, product_name, package_name, amount, currency, status").neq("launch_stage", silentFilterFor(scopeOf(req).role))
          .eq("id", orderId).eq("org_id", req.user!.orgId).maybeSingle();
        if (!full?.phone) return;
        if (["Delivered", "Cancelled", "Failed"].includes(String(full.status))) return;
        await sendUnreachableFollowUpSms(req.user!.orgId, {
          id: full.id,
          customer: full.customer,
          phone: full.phone,
          assignedRepId: full.assigned_rep_id,
          product_name: full.product_name,
          package_name: full.package_name,
          amount: Number(full.amount ?? 0),
          currency: full.currency ?? "NGN"
        }, recoveryBucket);
      })().catch((err) => logger.warn("unreachable follow-up sms failed", { orderId, error: (err as Error).message }));
    }
    return;
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// ── GET /api/follow-up-kpi/misses ────────────────────────
// Miss queue. Owner/Admin can review everyone; Sales Reps can only see their
// own pending/approved/waived misses so their personal debt is visible.
router.get("/misses", requireRole("Owner", "Admin", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const state = typeof req.query.state === "string" ? req.query.state : "pending";
  const role = req.user!.effectiveUserRole ?? req.user!.role;
  const userId = req.user!.effectiveUserId ?? req.user!.id;
  // An inactive rep is no longer responsible for follow-ups. Clear any old
  // pending misses as a waiver so they cannot later become payroll charges.
  //
  // ⚠️ SAME FOR SOMEBODY WHOSE JOB WAS NEVER TO CALL CUSTOMERS. The board used
  // to charge anybody holding an open order, whatever they actually do, so an
  // inventory manager with one stray order ran up N3,650 over 37 days for work
  // that was never hers. The charge is now limited to customer-facing roles,
  // and the misses already sitting against everybody else are cleared here -
  // otherwise they would stay pending forever, waiting to be approved into a
  // payroll deduction nobody ever intended.
  if (state === "pending" || state === "all") {
    const { data: notResponsible } = await supabase
      .from("users").select("id, active, role").eq("org_id", req.user!.orgId);
    const clearIds = (notResponsible ?? [])
      .filter((rep: any) => rep.active === false || !FOLLOW_UP_ROLES.has(String(rep.role)))
      .map((rep: any) => rep.id);
    if (clearIds.length > 0) {
      await supabase.from("follow_up_misses").update({
        state: "waived",
        reviewed_by: "System — not a follow-up role",
        reviewed_at: new Date().toISOString()
      }).eq("org_id", req.user!.orgId).eq("state", "pending").in("rep_id", clearIds);
    }
  }
  let query = supabase
    .from("follow_up_misses")
    .select("*")
    .eq("org_id", req.user!.orgId)
    .gte("miss_date", FOLLOW_UP_KPI_START_DATE) // never surface pre-go-live misses
    .order("miss_date", { ascending: false })
    .order("rep_name", { ascending: true });
  if (state !== "all") query = query.eq("state", state);
  if (isFrontlineRepRole(role)) query = query.eq("rep_id", userId);
  const { data, error } = await query;
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json(data ?? []);
});

// ── POST /api/follow-up-kpi/misses/:id/approve ───────────
// Materialise the ₦50 charge as a rep_penalties row (the existing payroll/bonus
// deduction path), in the payroll month of the miss.
router.post("/misses/:id/approve", requireRole("Owner", "Admin"), async (req, res) => {
  const { data: miss, error: loadErr } = await supabase
    .from("follow_up_misses")
    .select("*")
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();
  if (loadErr) { res.status(500).json({ error: loadErr.message }); return; }
  if (!miss) { res.status(404).json({ error: "Miss not found." }); return; }
  if (miss.state !== "pending") { res.status(409).json({ error: `Already ${miss.state}.` }); return; }
  if (!miss.rep_id) { res.status(400).json({ error: "Miss has no rep to charge." }); return; }

  try {
    // Same path as the automatic approval (lib/follow-up-kpi.ts): claimed first,
    // and a report already sent for that week takes the charge too.
    const done = await approveFollowUpMiss(req.user!.orgId, miss, req.user!.name);
    if (!done) { res.status(409).json({ error: "Already decided." }); return; }
    await reflectApprovedFollowUpMisses(req.user!.orgId, [miss]);
  } catch (error: any) {
    res.status(Number(error?.status) || 500).json({ error: error?.message ?? "Could not approve." });
    return;
  }
  const { data: updated, error: updErr } = await supabase
    .from("follow_up_misses")
    .select("*")
    .eq("id", miss.id)
    .eq("org_id", req.user!.orgId)
    .single();
  if (updErr) { res.status(500).json({ error: updErr.message }); return; }
  res.json(updated);
});

// ── POST /api/follow-up-kpi/misses/:id/waive ─────────────
router.post("/misses/:id/waive", requireRole("Owner", "Admin"), async (req, res) => {
  const { data, error } = await supabase
    .from("follow_up_misses")
    .update({ state: "waived", reviewed_by: req.user!.name, reviewed_at: new Date().toISOString() })
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .eq("state", "pending")
    .select()
    .maybeSingle();
  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!data) { res.status(409).json({ error: "Nothing to waive (not pending or not found)." }); return; }
  res.json(data);
});

// ── POST /api/follow-up-kpi/close ────────────────────────
// Manual trigger of the nightly close for a date (Owner/Admin; mainly for testing).
router.post("/close", requireRole("Owner", "Admin"), async (req, res) => {
  const date = typeof req.body?.date === "string" ? req.body.date : undefined;
  const result = await runFollowUpClose(req.user!.orgId, date);
  res.json(result);
});

export default router;
