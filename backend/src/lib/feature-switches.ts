// Speed switches (Phase 3A, 28 Dec 2026; approved by Bright and Luna).
//
// Owner-only on/off switches for speed changes that are rolled out slowly.
// Every switch is OFF unless its row says on, and OFF again the moment the row
// says off: nothing is cached, so turning one off returns the old behaviour on
// the very next request. A missing table (migration 402 not applied) reads as
// off. The table holds no customer data.

import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import { FEATURE_SWITCHES, switchStateFrom, type FeatureSwitchKey } from "./feature-switch-rules.js";

export { FEATURE_SWITCHES, isFeatureSwitchKey, listFormat, switchStateFrom, type FeatureSwitchKey } from "./feature-switch-rules.js";

const tableMissing = (error: any) => error?.code === "42P01" || error?.code === "PGRST205" || /feature_switches/.test(String(error?.message ?? ""));
let warned = false;

/** Read on every request (no cache), so "off" takes effect on the next list download. */
export async function featureSwitchOn(orgId: string, key: FeatureSwitchKey): Promise<boolean> {
  const result = await supabase
    .from("feature_switches")
    .select("enabled")
    .eq("org_id", orgId)
    .eq("key", key)
    .maybeSingle();
  if (result.error && (!tableMissing(result.error) || !warned)) {
    logger.warn("feature switch: read failed, treating as off", { key, error: result.error.message });
    warned = true;
  }
  return switchStateFrom(result);
}

export async function featureSwitches(orgId: string) {
  const { data, error } = await supabase
    .from("feature_switches")
    .select("key, enabled, updated_by_name, updated_at")
    .eq("org_id", orgId);
  const ready = !error;
  const rows = new Map((data ?? []).map((row: any) => [row.key, row]));
  return {
    ready,
    switches: FEATURE_SWITCHES.map((row) => {
      const saved: any = rows.get(row.key);
      return { ...row, on: saved?.enabled === true, updatedBy: saved?.updated_by_name ?? null, updatedAt: saved?.updated_at ?? null };
    })
  };
}

export async function setFeatureSwitch(orgId: string, key: FeatureSwitchKey, on: boolean, byId: string, byName: string) {
  const { error } = await supabase
    .from("feature_switches")
    .upsert({ org_id: orgId, key, enabled: on, updated_by: byId, updated_by_name: byName, updated_at: new Date().toISOString() }, { onConflict: "org_id,key" });
  if (error) {
    if (tableMissing(error)) return { ready: false as const };
    throw error;
  }
  return featureSwitches(orgId);
}
