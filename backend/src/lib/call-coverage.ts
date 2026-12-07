// Logged calls vs recorded calls (Bright, 7 Dec 2026). For each rep with Call
// Recording on: the customers they logged a real conversation with that day,
// and whether a recording with that customer (same rep, same Lagos day, any of
// the customer's numbers) reached Protohub. A logged call with no recording
// means the call was made on a phone without the recorder.
import { supabase } from "./supabase.js";
import { nigerianPhoneCore } from "./ng-phone.js";
import { logger } from "./logger.js";
import { sendPushToUsers } from "./push.js";
import { alertRecipients } from "./notification-routing.js";
import { needsAlert, talkedCall, type CoverageItem, type RepDay } from "./call-coverage-model.js";

/** First day checked: the day the recorder became required for every Sales Rep. */
export const COVERAGE_FROM = "2026-12-08";

const CALLER_ROLES = ["Sales Rep", "Recovery Rep", "Sales Closer"];

function core(raw: string | null | undefined): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const ng = nigerianPhoneCore(String(raw ?? ""));
  if (/^[789]\d{9}$/.test(ng)) return ng;
  return digits.length >= 9 ? digits.slice(-9) : "";
}

const dayStart = (day: string) => new Date(`${day}T00:00:00+01:00`).toISOString();
const dayEnd = (day: string) => new Date(Date.parse(`${day}T00:00:00+01:00`) + 86_400_000).toISOString();

async function inChunks<T>(ids: string[], load: (part: string[]) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await load(ids.slice(i, i + 200));
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

/** Reps whose calls must be recorded (Call Recording on, active, not paused). */
export async function recordingReps(orgId: string) {
  const [users, pauses] = await Promise.all([
    supabase.from("users").select("id, name, role, is_demo").eq("org_id", orgId).eq("active", true).in("role", CALLER_ROLES).contains("extra_pages", ["Call Recording"]),
    supabase.from("call_recording_pauses").select("user_id").eq("org_id", orgId).eq("paused", true)
  ]);
  if (users.error) throw users.error;
  if (pauses.error) throw pauses.error;
  const paused = new Set((pauses.data ?? []).map((p: any) => p.user_id));
  return (users.data ?? []).filter((u: any) => !u.is_demo && !paused.has(u.id)) as Array<{ id: string; name: string; role: string }>;
}

export async function coverageForDay(orgId: string, day: string): Promise<Array<RepDay & { repName: string; customers: Record<string, string> }>> {
  const reps = await recordingReps(orgId);
  if (!reps.length) return [];
  const repIds = reps.map((r) => r.id);
  const [carts, orders, recs] = await Promise.all([
    supabase.from("cart_contact_attempts").select("rep_id, cart_id, attempted_at, channel, customer_reached, outcome_code, custom_outcome")
      .eq("org_id", orgId).in("rep_id", repIds).gte("attempted_at", dayStart(day)).lt("attempted_at", dayEnd(day)).limit(5000),
    supabase.from("order_contact_attempts").select("rep_id, order_id, attempted_at, channel, channels, customer_reached, outcome_code")
      .eq("org_id", orgId).in("rep_id", repIds).gte("attempted_at", dayStart(day)).lt("attempted_at", dayEnd(day)).limit(5000),
    supabase.from("call_recordings").select("rep_id, phone, order_id, cart_id")
      .eq("org_id", orgId).in("rep_id", repIds).gte("started_at", dayStart(day)).lt("started_at", dayEnd(day)).limit(5000)
  ]);
  for (const r of [carts, orders, recs]) if (r.error) throw r.error;

  // One line per rep per customer (order or cart) per day: the first talked call.
  const talked = new Map<string, { repId: string; kind: "order" | "cart"; id: string; at: string; outcome: string }>();
  for (const c of carts.data ?? []) {
    if (!c.cart_id || !talkedCall({ channel: c.channel, reached: c.customer_reached, outcome: c.custom_outcome || c.outcome_code })) continue;
    const key = `${c.rep_id}|cart|${c.cart_id}`;
    if (!talked.has(key)) talked.set(key, { repId: c.rep_id, kind: "cart", id: String(c.cart_id), at: c.attempted_at, outcome: c.custom_outcome || c.outcome_code || "" });
  }
  for (const o of orders.data ?? []) {
    if (!o.order_id || !talkedCall({ channel: o.channel, channels: o.channels, reached: o.customer_reached, outcome: o.outcome_code })) continue;
    const key = `${o.rep_id}|order|${o.order_id}`;
    if (!talked.has(key)) talked.set(key, { repId: o.rep_id, kind: "order", id: String(o.order_id), at: o.attempted_at, outcome: o.outcome_code || "" });
  }
  const orderIds = [...new Set([...talked.values()].filter((t) => t.kind === "order").map((t) => t.id))];
  const cartIds = [...new Set([...talked.values()].filter((t) => t.kind === "cart").map((t) => t.id))];
  const [orderRows, cartRows, extra] = await Promise.all([
    inChunks<any>(orderIds, (ids) => supabase.from("orders").select("id, customer, phone, whatsapp").eq("org_id", orgId).in("id", ids)),
    inChunks<any>(cartIds, (ids) => supabase.from("abandoned_carts").select("id, customer, phone, whatsapp").eq("org_id", orgId).in("id", ids)),
    supabase.from("call_extra_numbers").select("phone_core, order_id, cart_id").eq("org_id", orgId).limit(5000)
  ]);
  if (extra.error) throw extra.error;
  const info = new Map<string, { name: string; cores: Set<string> }>();
  for (const [kind, rows] of [["order", orderRows], ["cart", cartRows]] as const) {
    for (const r of rows) info.set(`${kind}|${r.id}`, { name: r.customer ?? "", cores: new Set([core(r.phone), core(r.whatsapp)].filter(Boolean)) });
  }
  for (const x of extra.data ?? []) {
    const k = x.order_id ? `order|${x.order_id}` : `cart|${x.cart_id}`;
    info.get(k)?.cores.add(x.phone_core);
  }
  // What each rep's phone recorded that day: numbers and the orders/carts they went to.
  const recorded = new Map<string, { cores: Set<string>; ids: Set<string> }>();
  for (const r of recs.data ?? []) {
    const m = recorded.get(r.rep_id) ?? { cores: new Set<string>(), ids: new Set<string>() };
    const c = core(r.phone);
    if (c) m.cores.add(c);
    if (r.order_id) m.ids.add(`order|${r.order_id}`);
    if (r.cart_id) m.ids.add(`cart|${r.cart_id}`);
    recorded.set(r.rep_id, m);
  }

  return reps.map((rep) => {
    const items: CoverageItem[] = [];
    const customers: Record<string, string> = {};
    const mine = recorded.get(rep.id);
    for (const t of talked.values()) {
      if (t.repId !== rep.id) continue;
      const k = `${t.kind}|${t.id}`;
      const who = info.get(k);
      customers[k] = who?.name ?? "";
      const ok = !!mine && (mine.ids.has(k) || [...(who?.cores ?? [])].some((c) => mine.cores.has(c)));
      items.push({ kind: t.kind, id: t.id, at: t.at, outcome: t.outcome, recorded: ok });
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    return { repId: rep.id, repName: rep.name, day, logged: items.length, recorded: items.filter((i) => i.recorded).length, missing: items.filter((i) => !i.recorded), customers };
  });
}

const LEADER_LINK = "/dashboard/admin/call-listening";

/**
 * Daily at noon (Lagos), for the last work day: a rep with 3+ logged
 * conversations and no recording (a third or more of their calls) alerts the
 * people picked for "Call recorder off" (and the rep). Once per rep per day.
 * Noon leaves the morning for phones to send yesterday's late recordings.
 */
export async function runCoverageAlerts(now = Date.now()): Promise<number> {
  const lagos = new Date(now + 60 * 60_000);
  if (lagos.getUTCDay() === 0) return 0; // Sunday: nothing to judge
  const back = lagos.getUTCDay() === 1 ? 2 : 1; // Monday judges Saturday
  const day = new Date(now + 60 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);
  if (day < COVERAGE_FROM) return 0;
  const { data: orgRows, error } = await supabase.from("users").select("org_id").eq("active", true).contains("extra_pages", ["Call Recording"]);
  if (error) throw error;
  let sent = 0;
  for (const orgId of [...new Set((orgRows ?? []).map((r: any) => r.org_id))]) {
    const rows = await coverageForDay(orgId, day);
    for (const r of rows) {
      if (!needsAlert(r)) continue;
      const claim = await supabase.from("call_recorder_alerts").upsert({ org_id: orgId, user_id: r.repId, day, kind: "unrecorded" }, { onConflict: "org_id,user_id,day,kind", ignoreDuplicates: true }).select("user_id");
      if (claim.error || !claim.data?.length) continue;
      const missing = r.logged - r.recorded;
      const dayText = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
      const title = `${r.repName}: ${missing} logged call${missing === 1 ? "" : "s"} not recorded`;
      const message = `${dayText}: ${r.repName} logged ${r.logged} conversation${r.logged === 1 ? "" : "s"} with customers, but only ${r.recorded} recording${r.recorded === 1 ? "" : "s"} reached Protohub. The other calls were likely made on a phone without the recorder.`;
      try {
        const { recipients, push } = await alertRecipients(orgId, "call_recorder_off", r.repId);
        const { data: heads } = await supabase.from("users").select("id").eq("org_id", orgId).eq("active", true).eq("is_head_of_sales_rep", true);
        for (const h of heads ?? []) if (h.id !== r.repId) recipients.set(h.id, "Sales Rep");
        const ids = [...recipients.keys()];
        if (!ids.length) continue;
        const rowsOut = ids.map((id) => id === r.repId
          ? { org_id: orgId, recipient_id: id, type: "needs_attention", read: false, title: `${missing} of your logged calls were not recorded`, message: `${dayText}: you logged ${r.logged} conversations but only ${r.recorded} recordings reached Protohub. Make every customer call on the phone with the Protohub recorder.`, link: "/dashboard/admin/call-recording" }
          : { org_id: orgId, recipient_id: id, type: "needs_attention", read: false, title, message, link: LEADER_LINK });
        const ins = await supabase.from("system_notifications").insert(rowsOut);
        if (ins.error) logger.warn("call coverage alert: bell failed", { error: ins.error.message });
        if (push) await sendPushToUsers(orgId, ids, { title, body: message, url: LEADER_LINK, kind: "call_recorder_off", tag: `cov-${r.repId}-${day}` });
        sent += 1;
      } catch (err) {
        logger.warn("call coverage alert failed", { repId: r.repId, error: (err as Error).message });
      }
    }
  }
  return sent;
}
