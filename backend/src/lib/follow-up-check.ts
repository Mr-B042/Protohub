// Loads one order's follow-up for the leaders' check window. Rules live in
// follow-up-check-model.ts (unit-tested).

import { supabase } from "./supabase.js";
import { REPORT_ROW_CEILING } from "./query-limits.js";
import { phoneVariants } from "./call-phone-variants.js";
import { lagosDateKey, lagosStartOfDayUtc, addDays } from "./follow-up-kpi.js";
import { checkLogs, repFoulPlay, timeFrame, type CheckLog, type RepLog } from "./follow-up-check-model.js";

const toLog = (a: any): CheckLog => ({
  id: String(a.id),
  orderId: String(a.order_id),
  at: String(a.attempted_at),
  savedAt: String(a.created_at ?? a.attempted_at),
  channels: Array.isArray(a.channels) && a.channels.length ? a.channels.map(String) : a.channel ? [String(a.channel)] : [],
  outcome: String(a.outcome_code ?? a.outcome_note ?? "").trim(),
  reached: a.customer_reached ?? null
});

export async function followUpCheck(orgId: string, orderId: string, repIdArg: string | null, silentStage: string) {
  const { data: order, error } = await supabase.from("orders")
    .select("id, customer, phone, whatsapp, product_name, package_name, status, created_at, revealed_at, assigned_at, assigned_rep_id, next_follow_up_at, buyer_health")
    .eq("org_id", orgId).eq("id", orderId).neq("launch_stage", silentStage).maybeSingle();
  if (error) throw new Error(`Could not load the order: ${error.message}`);
  if (!order) throw Object.assign(new Error("That order was not found."), { status: 404 });
  const o = order as any;
  const repId: string | null = repIdArg || o.assigned_rep_id || null;
  if (!repId) throw Object.assign(new Error("This order has no rep, so there is no follow-up to check."), { status: 400 });

  const [rep, attempts, misses, pause, page] = await Promise.all([
    supabase.from("users").select("id, name, role").eq("org_id", orgId).eq("id", repId).maybeSingle(),
    supabase.from("order_contact_attempts").select("id, order_id, rep_id, attempted_at, created_at, channel, channels, outcome_code, outcome_note, customer_reached")
      .eq("org_id", orgId).eq("order_id", orderId).order("created_at", { ascending: true }).limit(500),
    supabase.from("follow_up_misses").select("miss_date, slot").eq("org_id", orgId).eq("order_id", orderId),
    supabase.from("call_recording_pauses").select("paused").eq("org_id", orgId).eq("user_id", repId).maybeSingle(),
    supabase.from("users").select("extra_pages").eq("org_id", orgId).eq("id", repId).maybeSingle()
  ]);
  for (const r of [rep, attempts, misses]) if (r.error) throw new Error(`Could not load the follow-up: ${r.error.message}`);

  // This rep's logs on the order. Old logs with no rep count as the assigned rep's.
  const all = ((attempts.data ?? []) as any[]);
  const mine = all.filter((a) => (a.rep_id ?? o.assigned_rep_id) === repId).map(toLog);
  const byOthers = all.filter((a) => a.rep_id && a.rep_id !== repId).length;

  // The rep's other logs on the same days (bursts, same words).
  const days = [...new Set(mine.map((l) => lagosDateKey(l.savedAt)))].sort();
  let others: CheckLog[] = [];
  if (days.length) {
    const { data, error: e2 } = await supabase.from("order_contact_attempts")
      .select("id, order_id, attempted_at, created_at, channel, channels, outcome_code, outcome_note, customer_reached")
      .eq("org_id", orgId).eq("rep_id", repId).neq("order_id", orderId)
      .gte("created_at", lagosStartOfDayUtc(days[0])).lt("created_at", lagosStartOfDayUtc(addDays(days[days.length - 1], 1)))
      .limit(REPORT_ROW_CEILING);
    if (e2) throw new Error(`Could not load the rep's other logs: ${e2.message}`);
    const daySet = new Set(days);
    others = ((data ?? []) as any[]).map(toLog).filter((l) => daySet.has(lagosDateKey(l.savedAt)));
  }

  // Recorded calls with this customer (this order, or their phone / WhatsApp).
  const recorderOn = Boolean((page.data as any)?.extra_pages?.includes?.("Call Recording")) && !(pause.data as any)?.paused;
  const numbers = [...new Set([o.phone, o.whatsapp].filter(Boolean).flatMap((p: string) => phoneVariants(String(p))))];
  let recordings: Array<{ started_at: string; duration_seconds: number }> = [];
  if (mine.length) {
    const from = lagosStartOfDayUtc(days[0] ?? lagosDateKey(o.created_at));
    const or = [`order_id.eq.${orderId}`, ...(numbers.length ? [`phone.in.(${numbers.map((n) => `"${n}"`).join(",")})`] : [])].join(",");
    const { data, error: e3 } = await supabase.from("call_recordings").select("started_at, duration_seconds")
      .eq("org_id", orgId).eq("rep_id", repId).gte("started_at", from).or(or).limit(500);
    if (e3) throw new Error(`Could not load call recordings: ${e3.message}`);
    recordings = (data ?? []) as any[];
  }

  const today = lagosDateKey(new Date());
  const checked = checkLogs({ logs: mine, others, recordings: recordings.map((r) => r.started_at), recorderOn });
  // Name the customers behind each flag's logs, so leaders can see whose orders they were.
  const flagged = [...new Set(checked.timeline.flatMap((t) => t.flags.flatMap((f) => (f.logs ?? []).map((l) => l.orderId))))].filter((id) => id !== orderId);
  if (flagged.length) {
    const names = new Map<string, string>();
    for (let i = 0; i < flagged.length; i += 200) {
      const { data } = await supabase.from("orders").select("id, customer").eq("org_id", orgId).in("id", flagged.slice(i, i + 200));
      for (const row of (data ?? []) as any[]) names.set(String(row.id), String(row.customer ?? ""));
    }
    for (const t of checked.timeline) for (const f of t.flags) for (const l of f.logs ?? []) l.customer = l.self ? (o.customer ?? "") : names.get(l.orderId) ?? "";
  }
  const missDays = new Set(((misses.data ?? []) as any[]).map((m) => String(m.miss_date)));
  const assignedAt = String(o.assigned_at ?? o.revealed_at ?? o.created_at);

  return {
    order: { id: o.id, customer: o.customer ?? "", phone: o.phone ?? "", product: [o.product_name, o.package_name].filter(Boolean).join(" · "), status: o.status, buyerHealth: o.buyer_health ?? null, nextFollowUpAt: o.next_follow_up_at ?? null },
    rep: { id: repId, name: (rep.data as any)?.name ?? "Rep" },
    frame: timeFrame({ assignedAt, logs: mine, missedDays: missDays.size, today }),
    ...checked,
    recorderOn,
    recordedCalls: recordings.length,
    talkTimeSeconds: recordings.reduce((s, r) => s + (Number(r.duration_seconds) || 0), 0),
    logsByOtherReps: byOthers
  };
}

/** Foul-play summary for every rep who logged follow-ups between two Lagos days (both included). */
export async function foulPlaySummary(orgId: string, from: string, to: string) {
  const { data, error } = await supabase.from("order_contact_attempts")
    .select("id, order_id, rep_id, attempted_at, created_at, channel, channels, outcome_code, outcome_note, customer_reached")
    .eq("org_id", orgId).not("rep_id", "is", null)
    .gte("created_at", lagosStartOfDayUtc(from)).lt("created_at", lagosStartOfDayUtc(addDays(to, 1)))
    .order("created_at", { ascending: true }).limit(REPORT_ROW_CEILING);
  if (error) throw new Error(`Could not load follow-up logs: ${error.message}`);
  const byRep = new Map<string, RepLog[]>();
  for (const a of (data ?? []) as any[]) {
    const repId = String(a.rep_id);
    byRep.set(repId, [...(byRep.get(repId) ?? []), { ...toLog(a), repId }]);
  }
  const repIds = [...byRep.keys()];
  const names = new Map<string, { name: string; role: string }>();
  if (repIds.length) {
    const { data: users } = await supabase.from("users").select("id, name, role").eq("org_id", orgId).in("id", repIds);
    for (const u of (users ?? []) as any[]) names.set(String(u.id), { name: String(u.name ?? "Rep"), role: String(u.role ?? "") });
  }
  const reps = repIds.map((repId) => ({ repId, name: names.get(repId)?.name ?? "Rep", role: names.get(repId)?.role ?? "", ...repFoulPlay(byRep.get(repId)!) }));

  // Name the customers in each rep's worst examples.
  const ids = [...new Set(reps.flatMap((r) => r.worst.map((w) => w.orderId)))];
  const customers = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: rows } = await supabase.from("orders").select("id, customer").eq("org_id", orgId).in("id", ids.slice(i, i + 200));
    for (const o of (rows ?? []) as any[]) customers.set(String(o.id), String(o.customer ?? ""));
  }
  return {
    from, to, truncated: (data ?? []).length >= REPORT_ROW_CEILING,
    reps: reps
      .map((r) => ({ ...r, worst: r.worst.map((w) => ({ ...w, customer: customers.get(w.orderId) ?? "" })) }))
      .sort((a, b) => b.red - a.red || b.flaggedPct - a.flaggedPct || b.logs - a.logs)
  };
}
