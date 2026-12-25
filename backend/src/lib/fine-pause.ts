// Fines paused (Bright, 25 Dec 2026): "since we are in festive period lets give
// them flexible work, no fines ... pause for now, till I tell you".
//
// ONE list every automatic and manual fine checks before it is written. A day
// inside a pause is never charged: follow-up misses, cart logs, call recorder,
// waybill follow-ups and notices, stock checks, late delivery logs, waybill
// checks, the weekly inventory score, late send / no fee charges and fines
// typed in by hand. The day is judged by when the slip HAPPENED, not when the
// job ran, so a job catching up after the pause still skips these days.
//
// To end the pause, set `to` to the last paused day (e.g. "2027-01-04").
// `to: null` means it is still on.

export type FinePause = { from: string; to: string | null; why: string };

export const FINE_PAUSES: FinePause[] = [
  { from: "2026-12-24", to: null, why: "Festive break" }
];

const dayKey = (value: string) => String(value ?? "").slice(0, 10);

/** The pause covering this day (YYYY-MM-DD), if any. */
export function finePauseOn(dateKey: string, pauses: FinePause[] = FINE_PAUSES): FinePause | null {
  const day = dayKey(dateKey);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return pauses.find((pause) => day >= pause.from && (pause.to == null || day <= pause.to)) ?? null;
}

export const finesPausedOn = (dateKey: string, pauses: FinePause[] = FINE_PAUSES) => finePauseOn(dateKey, pauses) !== null;

/** True when any day from `from` to `to` (inclusive) is paused. */
export function finesPausedBetween(from: string, to: string, pauses: FinePause[] = FINE_PAUSES): boolean {
  const a = dayKey(from);
  const b = dayKey(to);
  return pauses.some((pause) => pause.from <= b && (pause.to == null || pause.to >= a));
}

/** Today in Lagos (fines are judged by Lagos days). */
export function lagosToday(nowMs = Date.now()): string {
  return new Date(nowMs + 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Plain words for a refused manual fine. */
export function finePauseMessage(pause: FinePause): string {
  const until = pause.to ? ` until ${pause.to}` : " until the Owner switches them back on";
  return `Fines are paused (${pause.why}) from ${pause.from}${until}. Nothing can be charged for that day.`;
}
