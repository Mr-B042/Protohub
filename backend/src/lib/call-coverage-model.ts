// Logged calls vs recorded calls (Bright, 7 Dec 2026): a rep could make customer
// calls from a second phone that has no recorder. Every call a rep logs as a
// real conversation should have a recording with that customer's number on the
// same day. Pure rules, unit-tested; no database here.

/** Outcomes that mean nobody talked (no answer, unreachable, busy, …). */
const NOT_TALKED = /not\s*(answer|respond|pick|reach)|no\s*answer|unreachable|unresponsive|switched\s*off|busy|busying|wrong\s*number|^not\s*available$|not\s*going\s*through/i;

/**
 * Was this logged call a real conversation? Carts say so (customer_reached);
 * most order logs leave it empty, so their outcome words decide.
 */
export function talkedCall(log: { channel?: string | null; channels?: string[] | null; reached: boolean | null; outcome?: string | null }): boolean {
  const channels = [log.channel ?? "", ...(log.channels ?? [])].join(" ").toLowerCase();
  if (channels.trim() && !/call|phone/.test(channels)) return false; // WhatsApp message, SMS, …
  if (log.reached === false) return false;
  if (log.reached === true) return true;
  const outcome = String(log.outcome ?? "").trim();
  return outcome !== "" && !NOT_TALKED.test(outcome);
}

export type CoverageItem = { kind: "order" | "cart"; id: string; at: string; outcome: string; recorded: boolean };
export type RepDay = { repId: string; day: string; logged: number; recorded: number; missing: CoverageItem[] };

/** A day worth alerting about: at least 3 talked calls with no recording, and a third or more of them. */
export function needsAlert(d: { logged: number; recorded: number }): boolean {
  const missing = d.logged - d.recorded;
  return missing >= 3 && missing / Math.max(1, d.logged) >= 1 / 3;
}
