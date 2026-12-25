// Call recorder fine (Bright, 7 Dec 2026): ₦500 for a work day when a rep's
// call recorder was off for 1 hour or more, or their phone never checked in
// while they were working in Protohub. Charged by itself (rep_penalties, so it
// lands in the weekly report and can be appealed like any fine).
//
// Every 15 minutes in work hours each rep who must record gets a slot: the state
// of their phone's last check-in. After 18:00 (and for the 3 days before, in
// case the server was down) each finished day is judged once.
import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import { sendPushToUsers } from "./push.js";
import { lagosDay, type PhoneCheck } from "./call-recorder-health-model.js";
import {
  RECORDER_FINE_AMOUNT, RECORDER_FINE_FROM, RECORDER_FINE_TYPE, judgeDay, slotState, workSlot, type SlotState
} from "./call-recorder-fine-model.js";
import { finePauses, pauseIn } from "./fine-pause.js";

const CALLER_ROLES = ["Sales Rep", "Recovery Rep", "Sales Closer"];
const SYSTEM_NAME = "Automatic (Call Recording)";
const REP_LINK = "/dashboard/admin/call-recording";
const LAGOS_MS = 60 * 60_000;

const phoneCheck = (p: any): PhoneCheck => ({
  recorderOn: p.recorder_on, switchedOn: p.switched_on, micOk: p.mic_ok, phoneOk: p.phone_ok, callLogOk: p.call_log_ok,
  batteryOk: p.battery_ok, autostartDone: p.autostart_done, failed: p.failed, checkedAt: p.checked_at
});

/** Reps who must record now: callers with the Call Recording page, active, not paused. */
async function mustRecordReps() {
  const [users, pauses] = await Promise.all([
    supabase.from("users").select("id, org_id, name, role, extra_pages, is_demo").eq("active", true).in("role", CALLER_ROLES).contains("extra_pages", ["Call Recording"]),
    supabase.from("call_recording_pauses").select("org_id, user_id").eq("paused", true)
  ]);
  if (users.error) throw users.error;
  if (pauses.error) throw pauses.error;
  const paused = new Set((pauses.data ?? []).map((p: any) => `${p.org_id}|${p.user_id}`));
  return (users.data ?? []).filter((u: any) => !u.is_demo && !paused.has(`${u.org_id}|${u.id}`));
}

/** Write this 15-minute slot for every rep who must record. */
export async function recordRecorderSlot(now = Date.now()): Promise<number> {
  const slot = workSlot(now);
  if (slot === null || lagosDay(now) < RECORDER_FINE_FROM) return 0;
  const reps = await mustRecordReps();
  if (!reps.length) return 0;
  const { data: phones, error } = await supabase.from("call_recorder_phones").select("*").in("user_id", reps.map((r: any) => r.id));
  if (error) throw error;
  const byUser = new Map((phones ?? []).map((p: any) => [p.user_id, p]));
  const day = lagosDay(now);
  const rows = reps.map((r: any) => {
    const p = byUser.get(r.id);
    return { org_id: r.org_id, user_id: r.id, day, slot, state: slotState(p ? phoneCheck(p) : null, now) };
  });
  const up = await supabase.from("call_recorder_slots").upsert(rows, { onConflict: "org_id,user_id,day,slot", ignoreDuplicates: true });
  if (up.error) throw up.error;
  return rows.length;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Judge every finished work day (today after 18:00, and the 3 days before) that has slots and no verdict yet. */
export async function closeRecorderDays(now = Date.now()): Promise<number> {
  const today = lagosDay(now);
  const lagosHour = new Date(now + LAGOS_MS).getUTCHours();
  const last = lagosHour >= 18 ? today : addDays(today, -1);
  const first = [RECORDER_FINE_FROM, addDays(today, -3)].sort().pop()!;
  if (last < first) return 0;
  const { data: slots, error } = await supabase.from("call_recorder_slots").select("org_id, user_id, day, state")
    .gte("day", first).lte("day", last).limit(20000);
  if (error) throw error;
  const days = new Map<string, { org: string; user: string; day: string; states: SlotState[] }>();
  for (const s of slots ?? []) {
    const key = `${s.org_id}|${s.user_id}|${s.day}`;
    const d = days.get(key) ?? { org: String(s.org_id), user: String(s.user_id), day: String(s.day), states: [] as SlotState[] };
    d.states.push(s.state as SlotState);
    days.set(key, d);
  }
  if (!days.size) return 0;
  const userIds = [...new Set([...days.values()].map((d) => d.user))];
  const [done, users, visits, branches, earlier] = await Promise.all([
    supabase.from("call_recorder_fines").select("org_id, user_id, day").in("user_id", userIds).gte("day", first).lte("day", last),
    supabase.from("users").select("id, name").in("id", userIds),
    supabase.from("page_visit_days").select("user_id, day").in("user_id", userIds).gte("day", first).lte("day", last),
    supabase.from("branch_memberships").select("user_id, branch_id, is_default").in("user_id", userIds),
    // A rep's first day with recording on is a free day to get set up.
    supabase.from("call_recorder_slots").select("user_id, day").in("user_id", userIds).order("day", { ascending: true }).limit(20000)
  ]);
  for (const r of [done, users, visits, branches, earlier]) if (r.error) throw r.error;
  const judged = new Set((done.data ?? []).map((r: any) => `${r.org_id}|${r.user_id}|${r.day}`));
  const names = new Map((users.data ?? []).map((u: any) => [u.id, u.name ?? ""]));
  const worked = new Set((visits.data ?? []).map((v: any) => `${v.user_id}|${v.day}`));
  const firstDay = new Map<string, string>();
  for (const s of earlier.data ?? []) if (!firstDay.has(s.user_id)) firstDay.set(s.user_id, s.day);
  const branchOf = new Map<string, string>();
  for (const b of (branches.data ?? []).sort((a: any, z: any) => Number(z.is_default) - Number(a.is_default))) if (!branchOf.has(b.user_id)) branchOf.set(b.user_id, b.branch_id);

  let charged = 0;
  for (const [key, d] of days) {
    if (judged.has(key)) continue;
    const freeDay = firstDay.get(d.user) === d.day;
    const verdict = judgeDay(d.states, worked.has(`${d.user}|${d.day}`));
    const paused = pauseIn(await finePauses(d.org), "call_recorder", d.day) !== null;
    const fine = verdict.fine && !freeDay && !paused;
    // Claim the day first: a second run (or server) never charges it twice.
    const claim = await supabase.from("call_recorder_fines").upsert({
      org_id: d.org, user_id: d.user, day: d.day, off_minutes: verdict.offMinutes, no_phone: verdict.noPhone,
      amount: fine ? RECORDER_FINE_AMOUNT : 0, reason: fine ? verdict.reason : freeDay && verdict.fine ? `${verdict.reason} (first day: not charged)` : paused && verdict.fine ? `${verdict.reason} (fines paused: not charged)` : null
    }, { onConflict: "org_id,user_id,day", ignoreDuplicates: true }).select("user_id");
    if (claim.error) { logger.warn("call recorder fines: claim failed", { error: claim.error.message }); continue; }
    if (!claim.data?.length || !fine) continue;
    const name = names.get(d.user) || "Rep";
    const dayText = new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    const pen = await supabase.from("rep_penalties").insert({
      org_id: d.org, branch_id: branchOf.get(d.user) ?? null, rep_id: d.user, rep_name: name, type: RECORDER_FINE_TYPE,
      amount: RECORDER_FINE_AMOUNT, remove_all_bonuses: false, period: d.day.slice(0, 7),
      reason: `${dayText}: ${verdict.reason}`, by_name: SYSTEM_NAME
    }).select("id").single();
    if (pen.error) {
      // Undo the claim so the next run tries again rather than losing the day.
      await supabase.from("call_recorder_fines").delete().eq("org_id", d.org).eq("user_id", d.user).eq("day", d.day);
      logger.warn("call recorder fines: charge failed", { userId: d.user, day: d.day, error: pen.error.message });
      continue;
    }
    await supabase.from("call_recorder_fines").update({ penalty_id: (pen.data as any).id }).eq("org_id", d.org).eq("user_id", d.user).eq("day", d.day);
    charged += 1;
    const title = `₦${RECORDER_FINE_AMOUNT} fine: call recorder`;
    const message = `${dayText}: ${verdict.reason}. Keep every Call Recording step done so your calls are recorded. You can appeal this fine in your weekly report.`;
    try {
      await supabase.from("system_notifications").insert({ org_id: d.org, recipient_id: d.user, type: "needs_attention", title, message, link: REP_LINK, read: false });
      await sendPushToUsers(d.org, [d.user], { title, body: message, url: REP_LINK, kind: "call_recorder_fine" });
    } catch (err) {
      logger.warn("call recorder fines: tell rep failed", { userId: d.user, error: (err as Error).message });
    }
  }
  return charged;
}
