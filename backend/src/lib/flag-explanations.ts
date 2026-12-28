import { supabase } from "./supabase.js";

// ── A rep's explanation for a flagged order (Bright, 28 Dec 2026) ───────────
// Late-send and no-fee orders are charged at the manager's review, after the
// rep sends the report, so the rep had nothing to see or appeal before
// sending. The rep now sees the flagged orders and explains each one; the
// manager reads it beside Charge / Don't charge. Table: migration 401.

export type FlagKind = "late_send" | "missing_fee";
export type FlagExplanation = { text: string; at: string };

/** The table is not there yet (code shipped before migration 401 reached the database). */
const tableMissing = (error: any) => error?.code === "42P01" || error?.code === "PGRST205" || /weekly_flag_explanations/.test(String(error?.message ?? ""));

/** Explanations for these orders, keyed "kind:orderId". Empty when the table is missing. */
export async function explanationsFor(orgId: string, orderIds: string[]): Promise<Map<string, FlagExplanation>> {
  const out = new Map<string, FlagExplanation>();
  const ids = [...new Set(orderIds)];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("weekly_flag_explanations").select("kind, order_id, explanation, updated_at")
      .eq("org_id", orgId).in("order_id", ids.slice(i, i + 200));
    if (error) { if (tableMissing(error)) return out; throw error; }
    for (const row of data ?? []) out.set(`${row.kind}:${row.order_id}`, { text: String(row.explanation), at: String(row.updated_at) });
  }
  return out;
}

type Listed = Record<string, { orders: Array<{ orderId: string; repExplanation?: FlagExplanation | null }> }>;

/** Puts each order's explanation (or null) on the two lists, in place. */
export async function attachExplanations(orgId: string, missingFees: Listed, lateSends: Listed) {
  const ids = [...Object.values(missingFees), ...Object.values(lateSends)].flatMap((week) => week.orders.map((order) => order.orderId));
  const found = await explanationsFor(orgId, ids);
  for (const week of Object.values(missingFees)) for (const order of week.orders) order.repExplanation = found.get(`missing_fee:${order.orderId}`) ?? null;
  for (const week of Object.values(lateSends)) for (const order of week.orders) order.repExplanation = found.get(`late_send:${order.orderId}`) ?? null;
}

/** Saves (or replaces) the rep's explanation. */
export async function saveExplanation(input: { orgId: string; branchId: string; weekStart: string; repId: string; kind: FlagKind; orderId: string; text: string }) {
  const now = new Date().toISOString();
  const { error } = await supabase.from("weekly_flag_explanations").upsert({
    org_id: input.orgId, branch_id: input.branchId, week_start: input.weekStart, rep_id: input.repId,
    kind: input.kind, order_id: input.orderId, explanation: input.text, updated_at: now
  }, { onConflict: "org_id,kind,order_id" });
  if (error) {
    if (tableMissing(error)) throw Object.assign(new Error("Explanations are not switched on yet. Try again later."), { status: 503 });
    throw error;
  }
}
