// Pure rules for the fine switches (no database), so tests and pure helpers
// such as cart-log amounts can use them. Loading and saving: lib/fine-pause.ts.

export const FINE_KINDS = [
  { kind: "follow_up", label: "Missed follow-ups", detail: "₦50 for each order not followed up that day", who: "Sales reps" },
  { kind: "cart_log", label: "Missed cart logs", detail: "₦500 a cart (₦50 for Interested ones)", who: "Sales reps" },
  { kind: "call_recorder", label: "Call recorder off", detail: "₦500 a day", who: "Sales reps" },
  { kind: "late_send", label: "Late send-out", detail: "The \"Late\" countdown on New orders, red Late times, the push alerts and the late send charge", who: "Sales reps" },
  { kind: "no_fee", label: "No delivery fee", detail: "Charging a rep for a delivered order with no delivery fee", who: "Sales reps" },
  { kind: "waybill_follow_up", label: "Waybill follow-ups and notices", detail: "Waybills not followed up, agent's group not told in time", who: "Logistics" },
  { kind: "stock_check", label: "Daily stock check", detail: "₦100 missed or wrong check, ₦500 copied count", who: "Logistics" },
  { kind: "late_delivery_log", label: "Late delivery logs", detail: "₦50 a piece a day", who: "Logistics" },
  { kind: "waybill_check", label: "Waybill checks", detail: "₦200 each", who: "Logistics" },
  { kind: "inventory_score", label: "Weekly inventory score", detail: "₦1,000 off for accuracy or speed under 100", who: "Logistics" },
  { kind: "manual", label: "Fines added by hand", detail: "Fines typed in on the fines page", who: "Everyone" }
] as const;

export type FineKind = (typeof FINE_KINDS)[number]["kind"];
export const isFineKind = (value: unknown): value is FineKind => FINE_KINDS.some((row) => row.kind === value);

export type FinePause = { kind: FineKind; from: string; to: string | null; why: string };

/** Used only while migration 399 is not applied: the festive pause, everything off. */
export const FALLBACK: FinePause[] = FINE_KINDS.map(({ kind }) => ({ kind, from: "2026-12-24", to: null, why: "Festive break" }));

const dayKey = (value: string) => String(value ?? "").slice(0, 10);
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** The pause covering this kind on this day (YYYY-MM-DD), if any. */
export function pauseIn(pauses: FinePause[], kind: FineKind, dateKey: string): FinePause | null {
  const day = dayKey(dateKey);
  if (!isDay(day)) return null;
  return pauses.find((p) => p.kind === kind && day >= p.from && (p.to == null || day <= p.to)) ?? null;
}

/** True when any day from `from` to `to` (inclusive) is paused for this kind. */
export function pausedBetween(pauses: FinePause[], kind: FineKind, from: string, to: string): boolean {
  const a = dayKey(from);
  const b = dayKey(to);
  return pauses.some((p) => p.kind === kind && p.from <= b && (p.to == null || p.to >= a));
}

/** Last pauses loaded for any org (set by lib/fine-pause.ts); starts as the festive pause. */
let latest: FinePause[] = FALLBACK;
export function setLatestPauses(pauses: FinePause[]) { latest = pauses; }
/** Sync, from the last load. Callers load the org's pauses first (computeCartLogBoard does). */
export function pausedNow(kind: FineKind, dateKey: string) {
  return pauseIn(latest, kind, dateKey) !== null;
}
