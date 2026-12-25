// ── Inventory Manager: waybill checks + weekly review (Bright, 11 Dec 2026) ──
// Rules: waybill-check-rules.ts. The hourly logistics bonus job calls
// runWaybillChecks; the weekly review is saved here and read by
// lib/logistics-bonus.ts, which takes both off the weekly bonus.
//
// Only what the bonus person did is flagged: the waybill's Waybill Out (who
// saved it), its "marked Received" movement (who received it) and Assign
// stock movements carry by_user_id. A waybill the Owner received is never
// her fault.

import { supabase } from "./supabase.js";
import { addDays, atHourMs, lagosDay, weekStartOf, type BonusSettings } from "./logistics-bonus-rules.js";
import { daysEnteredLate, receivedTooFast, reviewDeduction, reviewProblem, type ReviewInput } from "./waybill-check-rules.js";
import { finePauses, finesPausedBetween, pauseIn } from "./fine-pause.js";

const PAGE = 1000;

export class ReviewError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type Person = { id: string; name: string };

// ── The job ─────────────────────────────────────────────────────────────────

async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < 200; page += 1) {
    const { data, error } = await build(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

type WaybillRow = { id: string; branch_id: string | null; from_location: string | null; to_location: string | null; dispatched_date: string | null; created_at: string };
type MoveRow = { waybill_id: string | null; type: string; note: string | null; by_user_id: string | null; created_at: string };
type SendRow = { id: string; branch_id: string | null; to_agent_location_id: string | null; to_location: string | null; product_name: string | null; qty: number; by_user_id: string | null; created_at: string };

/** Write any new waybill flags (insert-only). Returns how many were written. */
export async function runWaybillChecks(orgId: string, nowMs: number, settings: BonusSettings, person: Person | null) {
  const today = lagosDay(nowMs);
  if (today < settings.waybillChecksFrom || !person) return 0;
  const fromIso = new Date(atHourMs(settings.waybillChecksFrom, 0)).toISOString();
  const base = { org_id: orgId, amount: settings.waybillCheckAmount, user_id: person.id, user_name: person.name, state: "charged" };
  const rows: Array<Record<string, unknown>> = [];

  const waybills = await pageAll<WaybillRow>((a, b) => supabase.from("waybill_records")
    .select("id, branch_id, from_location, to_location, dispatched_date, created_at")
    .eq("org_id", orgId).gte("created_at", fromIso).neq("status", "Cancelled").order("id").range(a, b));
  const moves: MoveRow[] = [];
  const ids = waybills.map((row) => row.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from("stock_movements").select("waybill_id, type, note, by_user_id, created_at")
      .eq("org_id", orgId).in("waybill_id", ids.slice(i, i + 150)).in("type", ["Waybill Out", "Waybill In"]).limit(5000);
    if (error) throw error;
    moves.push(...((data ?? []) as MoveRow[]));
  }
  const first = (list: MoveRow[]) => [...list].sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  for (const waybill of waybills) {
    if (!waybill.branch_id) continue;
    const own = moves.filter((move) => move.waybill_id === waybill.id);
    const out = first(own.filter((move) => move.type === "Waybill Out"));
    const received = first(own.filter((move) => move.type === "Waybill In" && /marked Received/i.test(move.note ?? "")));
    const savedMs = Date.parse(waybill.created_at);
    const route = `${waybill.from_location ?? "?"} → ${waybill.to_location ?? "?"}`;
    if (received && received.by_user_id === person.id) {
      const check = receivedTooFast(savedMs, Date.parse(received.created_at), waybill.from_location, waybill.to_location);
      if (check.flag) {
        const day = lagosDay(Date.parse(received.created_at));
        rows.push({ ...base, branch_id: waybill.branch_id, kind: "too_fast", ref_key: waybill.id, waybill_id: waybill.id, label: route, flag_date: day, week_start: weekStartOf(day),
          detail: { from: waybill.from_location, to: waybill.to_location, savedAt: waybill.created_at, receivedAt: received.created_at, tookMinutes: check.tookMinutes, minMinutes: check.minMinutes, km: check.km } });
      }
    }
    if (out && out.by_user_id === person.id) {
      const late = daysEnteredLate(savedMs, waybill.dispatched_date);
      if (late > 0) {
        const day = lagosDay(savedMs);
        rows.push({ ...base, branch_id: waybill.branch_id, kind: "late_entry", ref_key: waybill.id, waybill_id: waybill.id, label: route, flag_date: day, week_start: weekStartOf(day),
          detail: { sentDate: waybill.dispatched_date, savedAt: waybill.created_at, daysLate: late } });
      }
    }
  }

  // Stock sent from the warehouse to a hub with no waybill ("Assign stock"):
  // one flag per hub per finished day.
  const sends = await pageAll<SendRow>((a, b) => supabase.from("stock_movements")
    .select("id, branch_id, to_agent_location_id, to_location, product_name, qty, by_user_id, created_at")
    .eq("org_id", orgId).eq("type", "Distributed to Agent").is("waybill_id", null).eq("by_user_id", person.id).gte("created_at", fromIso).order("id").range(a, b));
  const groups = new Map<string, SendRow[]>();
  for (const send of sends) {
    const day = lagosDay(Date.parse(send.created_at));
    if (day >= today || !send.branch_id) continue;
    const key = `${send.to_agent_location_id ?? send.to_location ?? "?"}:${day}`;
    groups.set(key, [...(groups.get(key) ?? []), send]);
  }
  for (const [key, list] of groups) {
    const day = key.slice(key.lastIndexOf(":") + 1);
    const products = new Map<string, number>();
    for (const send of list) products.set(send.product_name ?? "Product", (products.get(send.product_name ?? "Product") ?? 0) + Number(send.qty ?? 0));
    rows.push({ ...base, branch_id: list[0].branch_id, kind: "no_waybill", ref_key: key, waybill_id: null, agent_location_id: list[0].to_agent_location_id, label: list[0].to_location ?? "Agent hub",
      flag_date: day, week_start: weekStartOf(day),
      detail: { lines: list.length, pieces: list.reduce((sum, send) => sum + Number(send.qty ?? 0), 0), products: [...products].slice(0, 20).map(([name, qty]) => ({ name, qty })) } });
  }

  const pauses = await finePauses(orgId);
  const due = rows.filter((row) => !pauseIn(pauses, "waybill_check", String(row.flag_date)));
  rows.length = 0;
  rows.push(...due);
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await supabase.from("waybill_check_flags").upsert(rows.slice(i, i + 500), { onConflict: "org_id,kind,ref_key", ignoreDuplicates: true }).select("id");
    if (error) throw error;
    written += (data ?? []).length;
  }
  return written;
}

// ── Loading ─────────────────────────────────────────────────────────────────

export type WaybillCheckRow = {
  id: string; kind: "too_fast" | "late_entry" | "no_waybill"; waybill_id: string | null; label: string; flag_date: string; week_start: string;
  amount: number; detail: Record<string, any>; state: string; decided_by_name: string | null; decision_note: string | null;
};

export async function waybillChecksFor(orgId: string, userId: string | null, fromWeek: string) {
  return pageAll<WaybillCheckRow>((a, b) => {
    let query = supabase.from("waybill_check_flags").select("id, kind, waybill_id, label, flag_date, week_start, amount, detail, state, decided_by_name, decision_note")
      .eq("org_id", orgId).gte("week_start", fromWeek).order("flag_date", { ascending: false }).order("id").range(a, b);
    if (userId) query = query.eq("user_id", userId);
    return query;
  });
}

export type ReviewRow = {
  id: string; week_start: string; user_id: string | null; user_name: string; accuracy_score: number; accuracy_note: string | null; speed_score: number; speed_note: string | null;
  deduction: number; status: "scored" | "locked" | "returned"; scored_by_name: string | null; scored_at: string | null; locked_by_name: string | null; locked_at: string | null;
  owner_note: string | null; history: Array<Record<string, unknown>>; updated_at: string;
};

export async function reviewsFor(orgId: string, fromWeek: string) {
  const { data, error } = await supabase.from("inventory_weekly_reviews").select("*").eq("org_id", orgId).gte("week_start", fromWeek).order("week_start").limit(1000);
  if (error) throw error;
  return new Map(((data ?? []) as ReviewRow[]).map((row) => [String(row.week_start), row]));
}

export const shapeReview = (row: ReviewRow | null | undefined) => !row ? null : ({
  weekStart: String(row.week_start), userName: row.user_name, accuracy: row.accuracy_score, accuracyNote: row.accuracy_note, speed: row.speed_score, speedNote: row.speed_note,
  deduction: Number(row.deduction), status: row.status, scoredByName: row.scored_by_name, scoredAt: row.scored_at, lockedByName: row.locked_by_name, lockedAt: row.locked_at,
  ownerNote: row.owner_note, history: Array.isArray(row.history) ? row.history : []
});

/** Stock moved back to the warehouse with no waybill in the week: shown to the manager, not fined. */
export async function noWaybillReturns(orgId: string, userId: string, weekStart: string) {
  const fromIso = new Date(atHourMs(weekStart, 0)).toISOString();
  const toIso = new Date(atHourMs(addDays(weekStart, 7), 0)).toISOString();
  const rows = await pageAll<{ from_location: string | null; qty: number }>((a, b) => supabase.from("stock_movements").select("from_location, qty")
    .eq("org_id", orgId).eq("type", "Return").eq("destination_scope", "warehouse").is("waybill_id", null).eq("by_user_id", userId)
    .gte("created_at", fromIso).lt("created_at", toIso).order("id").range(a, b));
  return { lines: rows.length, pieces: rows.reduce((sum, row) => sum + Number(row.qty ?? 0), 0), hubs: new Set(rows.map((row) => row.from_location ?? "")).size };
}

// ── Saving the review ───────────────────────────────────────────────────────

type Actor = { id: string; name: string | null; role: string };

async function reviewRow(orgId: string, weekStart: string) {
  const { data, error } = await supabase.from("inventory_weekly_reviews").select("*").eq("org_id", orgId).eq("week_start", weekStart).maybeSingle();
  if (error) throw error;
  return data as ReviewRow | null;
}

const step = (actor: Actor, action: string, extra: Record<string, unknown> = {}) => ({ at: new Date().toISOString(), by: actor.name ?? actor.role, role: actor.role, action, ...extra });

export function reviewWeekProblem(weekStart: string, settings: BonusSettings, nowMs: number) {
  if (weekStart < weekStartOf(settings.reviewFrom)) return `Weekly scores start with the week of ${weekStartOf(settings.reviewFrom)}.`;
  if (lagosDay(nowMs) <= addDays(weekStart, 6)) return "This week isn't over yet. It can be scored from Sunday.";
  return "";
}

export async function saveReview(orgId: string, settings: BonusSettings, person: Person | null, actor: Actor, weekInput: string, input: ReviewInput, nowMs = Date.now()) {
  if (!person) throw new ReviewError(400, "Nobody is on the Inventory & Logistics bonus, so there is nobody to score.");
  const weekStart = weekStartOf(weekInput);
  const weekProblem = reviewWeekProblem(weekStart, settings, nowMs);
  if (weekProblem) throw new ReviewError(400, weekProblem);
  const problem = reviewProblem(input);
  if (problem) throw new ReviewError(400, problem);
  const existing = await reviewRow(orgId, weekStart);
  if (existing?.status === "locked") throw new ReviewError(409, "The Owner has locked this week. Only the Owner can reopen it.");
  const accuracyNote = input.accuracy < 100 ? String(input.accuracyNote ?? "").trim().slice(0, 1000) : (String(input.accuracyNote ?? "").trim().slice(0, 1000) || null);
  const speedNote = input.speed < 100 ? String(input.speedNote ?? "").trim().slice(0, 1000) : (String(input.speedNote ?? "").trim().slice(0, 1000) || null);
  // A week that touches the fines pause is scored but costs nothing.
  const deduction = await finesPausedBetween(orgId, "inventory_score", weekStart, addDays(weekStart, 6)) ? 0 : reviewDeduction(input.accuracy, input.speed, settings.reviewDeduction);
  const history = [...(Array.isArray(existing?.history) ? existing!.history : []), step(actor, existing ? "changed" : "scored", { accuracy: input.accuracy, speed: input.speed, deduction })];
  const now = new Date().toISOString();
  const { data, error } = await supabase.from("inventory_weekly_reviews").upsert({
    org_id: orgId, week_start: weekStart, user_id: person.id, user_name: person.name,
    accuracy_score: input.accuracy, accuracy_note: accuracyNote, speed_score: input.speed, speed_note: speedNote, deduction,
    status: "scored", scored_by_id: actor.id, scored_by_name: actor.name ?? actor.role, scored_at: now, history, updated_at: now
  }, { onConflict: "org_id,week_start" }).select("*").single();
  if (error) throw error;
  return shapeReview(data as ReviewRow);
}

export async function decideReview(orgId: string, actor: Actor, weekInput: string, action: "lock" | "return" | "reopen", note: string) {
  const weekStart = weekStartOf(weekInput);
  const existing = await reviewRow(orgId, weekStart);
  if (!existing) throw new ReviewError(404, "This week has no scores yet. The Manager or Admin scores it first.");
  const now = new Date().toISOString();
  let patch: Record<string, unknown>;
  if (action === "lock") {
    if (existing.status === "locked") return shapeReview(existing);
    if (existing.status === "returned") throw new ReviewError(409, "You returned this week. The Manager or Admin must score it again first (or change the scores yourself).");
    patch = { status: "locked", locked_by_name: actor.name ?? "Owner", locked_at: now, owner_note: note || existing.owner_note };
  } else if (action === "return") {
    if (existing.status === "locked") throw new ReviewError(409, "Reopen the week first.");
    if (note.length < 3) throw new ReviewError(400, "Write what the Manager should look at again (at least 3 letters).");
    patch = { status: "returned", owner_note: note };
  } else {
    if (existing.status !== "locked") return shapeReview(existing);
    patch = { status: "scored", locked_by_name: null, locked_at: null };
  }
  const history = [...(Array.isArray(existing.history) ? existing.history : []), step(actor, action === "lock" ? "locked" : action === "return" ? "returned" : "reopened", note ? { note } : {})];
  const { data, error } = await supabase.from("inventory_weekly_reviews").update({ ...patch, history, updated_at: now }).eq("org_id", orgId).eq("id", existing.id).select("*").single();
  if (error) throw error;
  return shapeReview(data as ReviewRow);
}
