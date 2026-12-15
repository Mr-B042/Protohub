// Loads one abandoned cart's follow-up for the leaders' check window, and the
// foul-play summary for every rep. Rules: cart-follow-up-check-model.ts.
// The answer has the same shape as the order check (follow-up-check.ts), so
// the app shows both in one window: "orderId" carries the cart id.

import { supabase } from "./supabase.js";
import { REPORT_ROW_CEILING } from "./query-limits.js";
import { lagosDateKey, lagosStartOfDayUtc, addDays } from "./follow-up-kpi.js";
import { cartTimeFrame, checkCartLogs, repCartFoulPlay, type CartLog, type CartRepLog } from "./cart-follow-up-check-model.js";

const FIELDS = "id, cart_id, rep_id, channel, outcome_code, custom_outcome, outcome_note, customer_reached, next_action_at, created_at, attempted_at, tapped_at, tap_channel";

const toLog = (a: any): CartLog => ({
  id: String(a.id),
  cartId: String(a.cart_id),
  savedAt: String(a.created_at ?? a.attempted_at),
  channel: String(a.channel ?? "Call"),
  outcome: String(a.outcome_code ?? "").trim(),
  words: [a.custom_outcome, a.outcome_note].filter((s) => s && String(s).trim()).map((s) => String(s).trim()).join(" · "),
  reached: a.customer_reached ?? null,
  tappedAt: a.tapped_at ?? null,
  tapChannel: a.tap_channel ?? null
});

const said = (l: { outcome: string; words: string }) => [l.outcome, l.words].filter(Boolean).join(" · ");

async function customerNames(orgId: string, ids: string[]) {
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from("abandoned_carts").select("id, customer").eq("org_id", orgId).in("id", ids.slice(i, i + 200));
    for (const row of (data ?? []) as any[]) names.set(String(row.id), String(row.customer ?? ""));
  }
  return names;
}

export async function cartFollowUpCheck(orgId: string, cartId: string, repIdArg: string | null) {
  const { data: cart, error } = await supabase.from("abandoned_carts")
    .select("id, customer, phone, product_name, package_name, status, assigned_rep_id, assigned_at, closed_at, created_at")
    .eq("org_id", orgId).eq("id", cartId).maybeSingle();
  if (error) throw new Error(`Could not load the cart: ${error.message}`);
  if (!cart) throw Object.assign(new Error("That cart was not found."), { status: 404 });
  const c = cart as any;
  const repId: string | null = repIdArg || c.assigned_rep_id || null;
  if (!repId) throw Object.assign(new Error("This cart has no rep, so there is no follow-up to check."), { status: 400 });

  const [rep, attempts] = await Promise.all([
    supabase.from("users").select("id, name").eq("org_id", orgId).eq("id", repId).maybeSingle(),
    supabase.from("cart_contact_attempts").select(FIELDS).eq("org_id", orgId).eq("cart_id", cartId).order("created_at", { ascending: true }).limit(500)
  ]);
  for (const r of [rep, attempts]) if (r.error) throw new Error(`Could not load the follow-up: ${r.error.message}`);

  // This rep's logs on the cart. Old logs with no rep count as the assigned rep's.
  const all = (attempts.data ?? []) as any[];
  const mineRows = all.filter((a) => (a.rep_id ?? c.assigned_rep_id) === repId);
  const mine = mineRows.map(toLog);
  const byOthers = all.length - mineRows.length;

  // The rep's logs on other carts on the same days (speed runs, copied words).
  const days = [...new Set(mine.map((l) => lagosDateKey(l.savedAt)))].sort();
  let others: CartLog[] = [];
  if (days.length) {
    const { data, error: e2 } = await supabase.from("cart_contact_attempts").select(FIELDS)
      .eq("org_id", orgId).eq("rep_id", repId).neq("cart_id", cartId)
      .gte("created_at", lagosStartOfDayUtc(days[0])).lt("created_at", lagosStartOfDayUtc(addDays(days[days.length - 1], 1)))
      .limit(REPORT_ROW_CEILING);
    if (e2) throw new Error(`Could not load the rep's other logs: ${e2.message}`);
    const daySet = new Set(days);
    others = ((data ?? []) as any[]).map(toLog).filter((l) => daySet.has(lagosDateKey(l.savedAt)));
  }

  const checked = checkCartLogs({ logs: mine, others });
  const flaggedIds = [...new Set(checked.timeline.flatMap((t) => t.flags.flatMap((f) => (f.logs ?? []).map((l) => l.cartId))))].filter((id) => id !== cartId);
  const names = flaggedIds.length ? await customerNames(orgId, flaggedIds) : new Map<string, string>();
  const lastNext = [...mineRows].reverse().find((a) => a.next_action_at)?.next_action_at ?? null;
  const today = lagosDateKey(new Date());

  return {
    kind: "cart" as const,
    order: { id: c.id, customer: c.customer ?? "", phone: c.phone ?? "", product: [c.product_name, c.package_name].filter(Boolean).join(" · "), status: c.status ?? "", buyerHealth: null, nextFollowUpAt: lastNext },
    rep: { id: repId, name: (rep.data as any)?.name ?? "Rep" },
    frame: cartTimeFrame({ assignedAt: String(c.assigned_at ?? c.created_at), logs: mine, today, finishedDay: c.closed_at ? lagosDateKey(c.closed_at) : null }),
    timeline: checked.timeline.map((t) => ({
      id: t.id, orderId: t.cartId, at: t.savedAt, savedAt: t.savedAt, day: t.day, savedDay: t.day, slot: null,
      savedTime: t.savedTime, shownTime: t.savedTime, channels: [t.channel], outcome: said(t), reached: t.reached, others: t.others,
      tapGapSeconds: t.tapGapSeconds, tapChannel: t.tapChannel,
      flags: t.flags.map((f) => ({
        level: f.level, code: f.code, text: f.text,
        logs: f.logs?.map((l) => ({ orderId: l.cartId, savedAt: l.savedAt, savedTime: l.savedTime, outcome: said(l), channels: [l.channel], self: l.self, customer: l.self ? (c.customer ?? "") : names.get(l.cartId) ?? "", slot: null, shownTime: l.savedTime }))
      }))
    })),
    red: checked.red, amber: checked.amber, verdict: checked.verdict,
    recorderOn: false, recordedCalls: 0, talkTimeSeconds: 0,
    logsByOtherReps: byOthers
  };
}

/** Foul-play summary for every rep who logged cart follow-ups between two Lagos days (both included). */
export async function cartFoulPlaySummary(orgId: string, from: string, to: string) {
  const { data, error } = await supabase.from("cart_contact_attempts").select(`${FIELDS}`)
    .eq("org_id", orgId).not("rep_id", "is", null)
    .gte("created_at", lagosStartOfDayUtc(from)).lt("created_at", lagosStartOfDayUtc(addDays(to, 1)))
    .order("created_at", { ascending: true }).limit(REPORT_ROW_CEILING);
  if (error) throw new Error(`Could not load cart follow-up logs: ${error.message}`);
  const byRep = new Map<string, CartRepLog[]>();
  for (const a of (data ?? []) as any[]) {
    const repId = String(a.rep_id);
    byRep.set(repId, [...(byRep.get(repId) ?? []), { ...toLog(a), repId }]);
  }
  const repIds = [...byRep.keys()];
  const users = new Map<string, { name: string; role: string }>();
  if (repIds.length) {
    const { data: rows } = await supabase.from("users").select("id, name, role").eq("org_id", orgId).in("id", repIds);
    for (const u of (rows ?? []) as any[]) users.set(String(u.id), { name: String(u.name ?? "Rep"), role: String(u.role ?? "") });
  }
  const reps = repIds.map((repId) => {
    const s = repCartFoulPlay(byRep.get(repId)!);
    return {
      repId, name: users.get(repId)?.name ?? "Rep", role: users.get(repId)?.role ?? "",
      ...s, morningLate: 0, pairs: 0,
      worst: s.worst.map((w) => ({ orderId: w.cartId, savedAt: w.savedAt, savedTime: w.savedTime, day: w.day, why: w.why, level: w.level, customer: "" }))
    };
  });
  const names = await customerNames(orgId, [...new Set(reps.flatMap((r) => r.worst.map((w) => w.orderId)))]);
  for (const r of reps) for (const w of r.worst) w.customer = names.get(w.orderId) ?? "";
  return {
    from, to, truncated: (data ?? []).length >= REPORT_ROW_CEILING,
    reps: reps.sort((a, b) => b.red - a.red || b.flaggedPct - a.flaggedPct || b.logs - a.logs)
  };
}
