import { useSyncExternalStore } from "react";
import { fineSwitchesApi, type FineSwitch } from "./api";

/**
 * Fine switches (Bright, 25 Dec 2026), shared by the whole app. The order list
 * reads lateSendOff() to hide the "Late" countdown and the red Late time while
 * late send-out is switched off. Loaded on first use, refreshed every 5 min.
 * Until it loads, late send-out counts as OFF (the festive pause), so a slow
 * load never flashes red "Late" chips.
 */

let switches: FineSwitch[] | null = null;
let loadedAt = 0;
let loading = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function setFineSwitches(next: FineSwitch[]) {
  switches = next;
  loadedAt = Date.now();
  emit();
}

function ensureLoaded() {
  if (loading || (switches && Date.now() - loadedAt < 5 * 60_000)) return;
  loading = true;
  fineSwitchesApi.list()
    .then((result) => setFineSwitches(result.switches))
    .catch(() => { loadedAt = Date.now(); })
    .finally(() => { loading = false; });
}

export function fineSwitchOn(kind: string): boolean {
  ensureLoaded();
  const row = switches?.find((item) => item.kind === kind);
  return row ? row.on : false;
}

export const lateSendOff = () => !fineSwitchOn("late_send");

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Re-renders when the switches change. */
export function useFineSwitches(): FineSwitch[] | null {
  ensureLoaded();
  return useSyncExternalStore(subscribe, () => switches, () => switches);
}
