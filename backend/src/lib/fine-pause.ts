// Fine switches (Bright, 25 Dec 2026, after the festive pause of PR #1219):
// "add a button for all these so I can decide to on/off it, just put them off".
//
// Every fine asks here before it is written. Each kind has its own Owner
// switch (table fine_pauses, migration 399): OFF opens a paused stretch from
// that day, ON closes it the day before. A slip is judged by the day it
// HAPPENED, not when the job ran, so a job catching up later still skips the
// paused days.
//
// If the table is missing (migration not applied yet) the festive pause below
// is used, so fines stay off rather than coming back by surprise.

import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import { FALLBACK, FINE_KINDS, pauseIn, pausedBetween, setLatestPauses, type FineKind, type FinePause } from "./fine-pause-rules.js";

export { FINE_KINDS, isFineKind, pauseIn, pausedBetween, pausedNow, type FineKind, type FinePause } from "./fine-pause-rules.js";
import { isFineKind } from "./fine-pause-rules.js";

// ── Loading (cached 30 s per org) ────────────────────────────────────────────

const tableMissing = (error: any) => error?.code === "42P01" || error?.code === "PGRST205" || /fine_pauses/.test(String(error?.message ?? ""));
const cache = new Map<string, { at: number; pauses: FinePause[] }>();

export async function finePauses(orgId: string, fresh = false): Promise<FinePause[]> {
  const hit = cache.get(orgId);
  if (!fresh && hit && Date.now() - hit.at < 30_000) { setLatestPauses(hit.pauses); return hit.pauses; }
  const { data, error } = await supabase.from("fine_pauses").select("kind, from_day, to_day, why").eq("org_id", orgId).limit(2000);
  let pauses: FinePause[];
  if (error) {
    if (!tableMissing(error)) logger.warn("fine pauses: load failed, keeping fines paused", { orgId, error: error.message });
    pauses = hit?.pauses ?? FALLBACK;
  } else {
    pauses = (data ?? []).filter((row: any) => isFineKind(row.kind)).map((row: any) => ({
      kind: row.kind, from: String(row.from_day), to: row.to_day ? String(row.to_day) : null, why: String(row.why ?? "")
    }));
  }
  cache.set(orgId, { at: Date.now(), pauses });
  setLatestPauses(pauses);
  return pauses;
}

export async function finePauseOn(orgId: string, kind: FineKind, dateKey: string) {
  return pauseIn(await finePauses(orgId), kind, dateKey);
}
export async function finesPausedOn(orgId: string, kind: FineKind, dateKey: string) {
  return (await finePauseOn(orgId, kind, dateKey)) !== null;
}
export async function finesPausedBetween(orgId: string, kind: FineKind, from: string, to: string) {
  return pausedBetween(await finePauses(orgId), kind, from, to);
}

/** Today in Lagos (fines are judged by Lagos days). */
export function lagosToday(nowMs = Date.now()): string {
  return new Date(nowMs + 60 * 60 * 1000).toISOString().slice(0, 10);
}
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Plain words for a refused manual fine. */
export function finePauseMessage(pause: FinePause): string {
  const label = FINE_KINDS.find((row) => row.kind === pause.kind)?.label ?? "This fine";
  return `${label} is switched off${pause.why ? ` (${pause.why})` : ""} from ${pause.from}. Nothing can be charged for that day. The Owner can switch it back on in Staff Bonuses › Fine switches.`;
}

// ── The Owner's switches ─────────────────────────────────────────────────────

export type FineSwitch = { kind: FineKind; label: string; detail: string; who: string; on: boolean; offSince: string | null; why: string | null };

export async function fineSwitches(orgId: string, today = lagosToday()): Promise<{ ready: boolean; switches: FineSwitch[] }> {
  const { error } = await supabase.from("fine_pauses").select("id").eq("org_id", orgId).limit(1);
  const ready = !error;
  const pauses = await finePauses(orgId, true);
  return {
    ready,
    switches: FINE_KINDS.map((row) => {
      const pause = pauses.find((p) => p.kind === row.kind && p.to == null) ?? pauseIn(pauses, row.kind, today);
      return { ...row, on: !pause, offSince: pause?.from ?? null, why: pause?.why || null };
    })
  };
}

export async function setFineSwitch(orgId: string, kind: FineKind, on: boolean, byName: string, why: string, today = lagosToday()) {
  if (on) {
    // Today counts again: the stretch ends yesterday (a stretch started today is simply removed).
    const { error } = await supabase.from("fine_pauses").update({ to_day: addDay(today, -1), ended_by_name: byName, ended_at: new Date().toISOString() })
      .eq("org_id", orgId).eq("kind", kind).is("to_day", null).lt("from_day", today);
    if (error) throw error;
    const { error: dropError } = await supabase.from("fine_pauses").delete().eq("org_id", orgId).eq("kind", kind).is("to_day", null).gte("from_day", today);
    if (dropError) throw dropError;
  } else {
    const { error } = await supabase.from("fine_pauses").insert({ org_id: orgId, kind, from_day: today, why: why.trim().slice(0, 200) || null, started_by_name: byName });
    // Already off (one open stretch per kind): nothing to do.
    if (error && error.code !== "23505") throw error;
  }
  cache.delete(orgId);
  return fineSwitches(orgId, today);
}
