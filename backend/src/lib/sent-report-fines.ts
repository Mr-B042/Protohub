import { supabase } from "./supabase.js";
import { snapshotWithFine } from "./fine-appeal-rules.js";

export type SnapshotFine = { id: string; label: string; amount: number; date: string };

/**
 * A report the rep already sent holds its figures (snapshot). A fine charged
 * or removed after that - an appeal, or a late send / no-fee order charged at
 * review - must change those figures too, or the final payout ignores it.
 */
export async function reflectFineInSentReport(orgId: string, branchId: string, repId: string, weekStart: string, fine: SnapshotFine, include: boolean) {
  const { data: report, error } = await supabase.from("rep_weekly_reports").select("id, status, snapshot")
    .eq("org_id", orgId).eq("branch_id", branchId).eq("rep_id", repId).eq("week_start", weekStart).maybeSingle();
  if (error) throw error;
  if (!report || !report.snapshot || !["submitted", "manager_approved", "returned"].includes(String(report.status))) return;
  const next = snapshotWithFine(report.snapshot, fine, include);
  if (next === report.snapshot) return;
  const { error: updateError } = await supabase.from("rep_weekly_reports").update({ snapshot: next, updated_at: new Date().toISOString() }).eq("id", report.id);
  if (updateError) throw updateError;
}
