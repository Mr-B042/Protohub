// Speed switch rules with no database access, so they can be tested alone
// (Phase 3A, 28 Dec 2026). The database side is feature-switches.ts.

export const FEATURE_SWITCHES = [
  {
    key: "lists.slim",
    label: "Lighter order and cart lists",
    detail: "Lists download only the fields they show, in a shorter format. Off = the lists download exactly as before."
  }
] as const;
export type FeatureSwitchKey = typeof FEATURE_SWITCHES[number]["key"];
export const isFeatureSwitchKey = (key: unknown): key is FeatureSwitchKey =>
  FEATURE_SWITCHES.some((row) => row.key === key);

/** On only when the row exists and says on. Any read problem = off. */
export function switchStateFrom(result: { data?: { enabled?: unknown } | null; error?: unknown }): boolean {
  if (result.error) return false;
  return result.data?.enabled === true;
}

/** Which shape a list reply takes. Only "slim" uses the new format. */
export function listFormat(options: { lite: boolean; byId: boolean; slimAsked: boolean; switchOn: boolean }): "full" | "lite" | "slim" {
  if (options.byId || !options.lite) return "full";
  return options.slimAsked && options.switchOn ? "slim" : "lite";
}
