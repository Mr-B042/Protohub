import { Router } from "express";
import { humanFieldErrors } from "../lib/validation-message.js";
import { z } from "zod";
import { supabase } from "../lib/supabase.js";
import { requireAuth, requireRole, invalidateUserProfile } from "../middleware/auth.js";
import { loadAssignedAgentIdsByUser } from "../lib/user-agent-assignments.js";
import { sanitizeMarketingAttributionTags } from "../lib/marketing-attribution.js";
import { listUserBranches, setUserBranches, BranchMembershipError } from "../lib/branch-membership.js";

const router = Router();
router.use(requireAuth);

// ── GET /api/users ───────────────────────────────────────
// Returns all users in the caller's org.
router.get("/", async (req, res) => {
  let query = supabase
    .from("users")
    .select("id, name, email, phone, role, active, round_robin_excluded, is_demo, is_head_of_sales_rep, head_of_sales_rep_appointed_at, created_at, last_seen_at, agent_balance_scope_mode, agent_balance_state_scope, agent_balance_agent_ids, marketing_attribution_tags, read_only")
    .eq("org_id", req.user!.orgId)
    .order("created_at", { ascending: true });

  // ⚠️ A PERSON IS NOT SPLIT PER BRANCH - THEIR MEMBERSHIPS ARE.
  //
  // `users` deliberately has no branch_id and never will. One human is one row,
  // because the whole point is that somebody working in Lagos and Accra signs
  // in once and switches, rather than keeping two accounts and two passwords.
  //
  // The separation Bright asked for is delivered here instead: the staff list
  // shows the people who work in the branch you are looking at. Accra's
  // directory is Accra's team, even though the underlying person may also
  // appear in Nigeria's.
  //
  // The caller is always included. Vanishing from your own staff list because
  // nobody has assigned you yet reads as a broken screen, not a permission.
  if (req.user!.branchId) {
    const { data: memberRows, error: memberError } = await supabase
      .from("branch_memberships")
      .select("user_id")
      .eq("branch_id", req.user!.branchId);
    if (memberError) { res.status(500).json({ error: memberError.message }); return; }
    const memberIds = new Set<string>((memberRows ?? []).map((row: any) => row.user_id));
    memberIds.add(req.user!.id);
    query = query.in("id", [...memberIds]);
  }

  if (req.user!.role === "Marketer") {
    query = query.eq("id", req.user!.id);
  } else if (req.user!.role === "Inventory Manager & Logistics Operations") {
    // The operations workspace needs the signed-in profile, not the staff
    // directory, salaries, roles, presence or marketing assignments.
    query = query.eq("id", req.user!.id);
  }

  const { data, error } = await query;
  if (error) { res.status(500).json({ error: error.message }); return; }
  try {
    const assignedAgentIdsByUser = await loadAssignedAgentIdsByUser(req.user!.orgId, (data ?? []).map((row) => row.id));
    res.json((data ?? []).map((row) => ({
      ...row,
      marketing_attribution_tags: sanitizeMarketingAttributionTags(row.marketing_attribution_tags),
      assigned_agent_ids: assignedAgentIdsByUser.get(row.id) ?? []
    })));
  } catch (assignmentError: any) {
    res.status(500).json({ error: assignmentError?.message ?? "Failed to load assigned agents." });
  }
});

// ── GET /api/users/presence ──────────────────────────────
// Compact presence snapshot for the management screen. Keeping this separate
// from GET /api/users avoids repeatedly sending profiles, permissions, and
// agent assignments just to recover from a missed realtime event.
router.get("/presence", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  // Allow two missed one-minute heartbeats before expiring a session. Explicit
  // visibility/page-hide updates still mark sessions offline immediately.
  const activeWindowSeconds = 150;
  const cutoff = new Date(Date.now() - activeWindowSeconds * 1000).toISOString();
  const [{ data, error }, { data: sessions, error: sessionsError }] = await Promise.all([
    supabase.from("users").select("id, active, last_seen_at")
      .eq("org_id", req.user!.orgId)
      .order("last_seen_at", { ascending: false, nullsFirst: false }),
    supabase.from("user_presence_sessions").select("user_id")
      .eq("org_id", req.user!.orgId)
      .eq("visible", true)
      .gte("last_seen_at", cutoff)
  ]);

  if (error || sessionsError) {
    res.status(500).json({ error: error?.message ?? sessionsError?.message });
    return;
  }

  const onlineIds = new Set((sessions ?? []).map((row) => row.user_id));

  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    serverTime: new Date().toISOString(),
    activeWindowSeconds,
    users: (data ?? []).map((row) => ({ ...row, online: row.active && onlineIds.has(row.id) }))
  });
});

// ── PATCH /api/users/:id ─────────────────────────────────
// Owner/Admin can update name, email, active status of any org member.
const UserPatchSchema = z.object({
  name:   z.string().min(1).max(120).optional(),
  email:  z.string().email().optional(),
  phone:  z.string().trim().max(40).optional(),
  active: z.boolean().optional(),
  // Marks an account as a testing one: still fully usable in-app, removed from
  // payroll, round-robin, bonuses, leaderboards, assignment and headcounts.
  isDemo: z.boolean().optional(),
  // Org-wide leadership oversight of ALL sales reps, independent of
  // sales_teams.lead_id. Owner only - unlocks the Head of Sales Rep dashboard.
  isHeadOfSalesRep: z.boolean().optional()
}).strict();

router.patch("/:id",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const parsed = UserPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (parsed.data.name !== undefined)   updates.name   = parsed.data.name;
    if (parsed.data.email !== undefined)  updates.email  = parsed.data.email;
    if (parsed.data.phone !== undefined)  updates.phone  = parsed.data.phone.trim() || null;
    if (parsed.data.active !== undefined) updates.active = parsed.data.active;
    // Owner only. Turning a real person into a demo account would silently take
    // them out of payroll and their own bonuses, so an Admin cannot do it.
    if (parsed.data.isDemo !== undefined) {
      if (req.user!.role !== "Owner") {
        res.status(403).json({ error: "Only the Owner can mark an account as a demo account." });
        return;
      }
      updates.is_demo = parsed.data.isDemo;
    }
    // Owner only, and only ever granted to a Sales Rep - the whole dashboard
    // this unlocks assumes the person is one of the reps being led.
    // head_of_sales_rep_appointed_at is set once, on the false->true edge, and
    // never touched again while the flag stays true, so re-toggling later
    // cannot quietly restart someone's 90-day appointment clock.
    if (parsed.data.isHeadOfSalesRep !== undefined) {
      if (req.user!.role !== "Owner") {
        res.status(403).json({ error: "Only the Owner can grant or remove Head of Sales Rep." });
        return;
      }
      const { data: target, error: targetError } = await supabase
        .from("users")
        .select("role, is_head_of_sales_rep, head_of_sales_rep_appointed_at")
        .eq("id", req.params.id)
        .eq("org_id", req.user!.orgId)
        .maybeSingle();
      if (targetError) { res.status(500).json({ error: targetError.message }); return; }
      if (!target) { res.status(404).json({ error: "User not found." }); return; }
      if (parsed.data.isHeadOfSalesRep && target.role !== "Sales Rep") {
        res.status(400).json({ error: "Only a Sales Rep can be made Head of Sales Rep." });
        return;
      }
      updates.is_head_of_sales_rep = parsed.data.isHeadOfSalesRep;
      if (parsed.data.isHeadOfSalesRep && !target.is_head_of_sales_rep && !target.head_of_sales_rep_appointed_at) {
        updates.head_of_sales_rep_appointed_at = new Date().toISOString();
      }
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No fields to update." });
      return;
    }

    // ⚠️ THE LOGIN EMAIL LIVES IN auth.users, NOT HERE. Writing the new address
    // to this table alone left the sign-in identity on the old one, so the
    // person typed the address their profile showed, Supabase had never heard
    // of it, and they were told "invalid password" - with a password that was
    // perfectly correct. Ihuoma Favour was locked out that way after her
    // account was renamed from its previous owner's details.
    //
    // Auth goes FIRST on purpose. If it fails we stop, and the profile keeps
    // the address the person can still log in with. The other order is what
    // caused the lockout: profile updated, auth stale, no way back in.
    if (typeof updates.email === "string") {
      const nextEmail = updates.email.trim().toLowerCase();
      const { data: existing, error: lookupError } = await supabase
        .from("users")
        .select("email")
        .eq("id", req.params.id)
        .eq("org_id", req.user!.orgId)
        .maybeSingle();
      if (lookupError) { res.status(500).json({ error: lookupError.message }); return; }
      if (!existing) { res.status(404).json({ error: "User not found." }); return; }

      if (String(existing.email ?? "").trim().toLowerCase() !== nextEmail) {
        const { error: authError } = await supabase.auth.admin.updateUserById(String(req.params.id), {
          email: nextEmail,
          // Already a working account being renamed, not a new signup - making
          // them re-confirm by email would lock them out just as effectively.
          email_confirm: true
        });
        if (authError) {
          res.status(400).json({
            error: `Could not change the sign-in email: ${authError.message}. Nothing was changed, so they can still sign in with ${existing.email}.`
          });
          return;
        }
      }
      updates.email = nextEmail;
    }

    // Ensure target user belongs to caller's org
    const { data, error } = await supabase
      .from("users")
      .update(updates)
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data) { res.status(404).json({ error: "User not found." }); return; }
    // Role/permission edits must bite now, not after the profile cache expires.
    invalidateUserProfile(String(req.params.id));
    res.json(data);
  }
);

// ── Which branches somebody works in ────────────────────────────────────────
// Bright asked for one person to work in two or more branches "without getting
// to sign in as a new user". So this is not a second account - it is a list of
// the branches one account may open, switched from the picker already in the
// top bar. The rules all live in ../lib/branch-membership.js.

router.get("/:id/branches", requireRole("Owner", "Admin"), async (req, res) => {
  // Read through `users` first: it is filtered by organisation, so an id from
  // another company returns nothing rather than that person's branches.
  const { data: person } = await supabase
    .from("users").select("id").eq("id", req.params.id).eq("org_id", req.user!.orgId).maybeSingle();
  if (!person) { res.status(404).json({ error: "That person is not in your team." }); return; }
  try {
    res.json(await listUserBranches(String(req.params.id), req.user!.orgId));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put("/:id/branches", requireRole("Owner", "Admin"), async (req, res) => {
  const parsed = z.object({
    branchIds: z.array(z.string().uuid()).min(1),
    defaultBranchId: z.string().uuid().optional().nullable()
  }).strict().safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }

  const { data: person } = await supabase
    .from("users").select("id").eq("id", req.params.id).eq("org_id", req.user!.orgId).maybeSingle();
  if (!person) { res.status(404).json({ error: "That person is not in your team." }); return; }

  try {
    const branches = await setUserBranches(
      String(req.params.id), req.user!.orgId, parsed.data.branchIds, parsed.data.defaultBranchId ?? null
    );
    // Their branch is resolved from the cached profile, so a change made here
    // would otherwise not reach them until it expired.
    invalidateUserProfile(String(req.params.id));
    res.json(branches);
  } catch (error: any) {
    if (error instanceof BranchMembershipError) { res.status(error.status).json({ error: error.message }); return; }
    res.status(500).json({ error: error.message });
  }
});

export default router;
