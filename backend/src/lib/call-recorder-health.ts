// Call recorder alerts (Bright, 7 Dec 2026): "know when a rep's phone stops
// recording". Every 15 minutes in working hours, each phone's last check-in is
// judged by call-recorder-health-model.ts. A recorder that is off, or a phone
// that went quiet today, alerts the people picked in Settings › Alert routing
// (default Owner + Managers + the rep), plus the Head of Sales. Once a day per
// rep per problem: claimed in call_recorder_alerts first.
import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import { sendPushToUsers } from "./push.js";
import { getOrgPushBranding } from "./push-branding.js";
import { alertRecipients } from "./notification-routing.js";
import { alertFor, lagosDay } from "./call-recorder-health-model.js";

const LEADER_LINK = "/dashboard/admin/call-listening";
const REP_LINK = "/dashboard/admin/call-recording";
const LEADER_ROLES = new Set(["Owner", "Admin", "Manager"]);

const timeText = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true });

export async function runCallRecorderAlerts(now = Date.now()): Promise<number> {
  const { data: phones, error } = await supabase.from("call_recorder_phones").select("*");
  if (error) { logger.warn("call recorder alerts: load failed", { error: error.message }); return 0; }
  if (!phones?.length) return 0;
  const userIds = [...new Set(phones.map((p: any) => p.user_id))];
  const [users, pauses] = await Promise.all([
    supabase.from("users").select("id, name, role, active, is_head_of_sales_rep").in("id", userIds),
    supabase.from("call_recording_pauses").select("org_id, user_id").eq("paused", true)
  ]);
  if (users.error || pauses.error) { logger.warn("call recorder alerts: users failed", { error: users.error?.message ?? pauses.error?.message }); return 0; }
  const userMap = new Map((users.data ?? []).map((u: any) => [u.id, u]));
  const paused = new Set((pauses.data ?? []).map((p: any) => `${p.org_id}|${p.user_id}`));
  const day = lagosDay(now);
  let sent = 0;
  for (const p of phones as any[]) {
    const user: any = userMap.get(p.user_id);
    // Leaders' own phones are not chased; only people who make customer calls.
    if (!user || user.active === false || LEADER_ROLES.has(user.role)) continue;
    const due = alertFor({
      recorderOn: p.recorder_on, switchedOn: p.switched_on, micOk: p.mic_ok, phoneOk: p.phone_ok, callLogOk: p.call_log_ok,
      batteryOk: p.battery_ok, autostartDone: p.autostart_done, failed: p.failed, checkedAt: p.checked_at
    }, paused.has(`${p.org_id}|${p.user_id}`), now);
    if (!due) continue;
    const claim = await supabase.from("call_recorder_alerts")
      .upsert({ org_id: p.org_id, user_id: p.user_id, day, kind: due.kind }, { onConflict: "org_id,user_id,day,kind", ignoreDuplicates: true })
      .select("user_id");
    if (claim.error) { logger.warn("call recorder alerts: claim failed", { error: claim.error.message }); continue; }
    if (!claim.data?.length) continue; // already sent today
    const name = user.name || p.user_name || "A rep";
    const title = due.kind === "off" ? `Call recorder is off: ${name}` : `${name}'s phone has gone quiet`;
    const message = due.kind === "off"
      ? `${name}'s calls are not being recorded. On their phone: open Protohub › Call Recording and finish the red steps.`
      : `Protohub has not been open on ${name}'s phone since ${timeText(p.checked_at)}, so their calls are not reaching Protohub. Ask them to open the app.`;
    try {
      const { recipients, push } = await alertRecipients(p.org_id, "call_recorder_off", p.user_id);
      const { data: heads } = await supabase.from("users").select("id").eq("org_id", p.org_id).eq("active", true).eq("is_head_of_sales_rep", true);
      for (const h of heads ?? []) if (h.id !== p.user_id) recipients.set(h.id, "Sales Rep");
      const ids = [...recipients.keys()];
      if (!ids.length) continue;
      const rows = ids.map((id) => {
        const isRep = id === p.user_id;
        return {
          org_id: p.org_id, recipient_id: id, type: "needs_attention", read: false,
          title: isRep ? (due.kind === "off" ? "Your call recorder is off" : "Open Protohub so your calls are sent") : title,
          message: isRep
            ? (due.kind === "off" ? "Your calls are not being recorded. Open Call Recording and finish the red steps." : "Your phone has not sent calls to Protohub for a while. Keep Protohub open in the background.")
            : message,
          link: isRep ? REP_LINK : LEADER_LINK
        };
      });
      const ins = await supabase.from("system_notifications").insert(rows);
      if (ins.error) logger.warn("call recorder alerts: bell insert failed", { error: ins.error.message });
      if (push) {
        const branding = await getOrgPushBranding(p.org_id);
        const leaders = ids.filter((id) => id !== p.user_id);
        if (leaders.length) await sendPushToUsers(p.org_id, leaders, { title, body: message, url: LEADER_LINK, kind: "call_recorder_off", tag: `rec-${p.user_id}-${due.kind}`, brandName: branding.brandName, brandLogo: branding.brandLogo });
        if (ids.includes(p.user_id)) await sendPushToUsers(p.org_id, [p.user_id], { title: rows.find((r) => r.recipient_id === p.user_id)!.title, body: rows.find((r) => r.recipient_id === p.user_id)!.message, url: REP_LINK, kind: "call_recorder_off", tag: `rec-me-${due.kind}`, brandName: branding.brandName, brandLogo: branding.brandLogo });
      }
      sent += 1;
    } catch (err) {
      logger.warn("call recorder alerts: send failed", { userId: p.user_id, error: (err as Error).message });
    }
  }
  return sent;
}
