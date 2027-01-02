// Speed switch rules with no database access, so they can be tested alone
// (Phase 3A, 28 Dec 2026). The database side is feature-switches.ts.

export const FEATURE_SWITCHES = [
  {
    key: "lists.slim",
    label: "Lighter order and cart lists",
    detail: "Lists download only the fields they show, in a shorter format. Off = the lists download exactly as before."
  },
  {
    key: "bonus.new_rules_staff",
    label: "New bonus rules on staff pages",
    detail: "Sales reps and the manager see what the new bonus rules would pay them, next to today's pay, on My Bonuses (weeks from 3 Jan 2027). Preview only: pay is unchanged. Off = hidden."
  },
  {
    key: "bonus.new_rules_pay",
    label: "Pay on the new bonus rules",
    detail: "Weeks from 3 Jan 2027 are paid on the new rules: the weekly report, the manager's bonus and payroll. The Head of Sales bonus stops (she is paid as a rep). Weeks before 3 Jan always stay on the old rules. Off = every week is paid on the old rules."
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
