import { useEffect, useState } from "react";
import { ordersApi } from "./api";

/** When an order's delivery fee was last set, and by whom (database clock). */
export type FeeStamp = { at: string; by: string | null };

/**
 * Loads "fee added" times for the orders on a remittance table (Bright, 17 Dec
 * 2026). Returns a map by order id, plus an error message if the load failed,
 * so the table can say so instead of quietly showing nothing.
 */
export function useFeeStamps(orderIds: string[]) {
  const key = [...new Set(orderIds)].sort().join(",");
  const [stamps, setStamps] = useState<Record<string, FeeStamp>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!key) { setStamps({}); setError(null); return; }
    let live = true;
    ordersApi.feeStamps(key.split(","))
      .then((rows) => {
        if (!live) return;
        const next: Record<string, FeeStamp> = {};
        for (const r of rows ?? []) next[String(r.orderId)] = { at: r.at, by: r.by };
        setStamps(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setError(err instanceof Error ? err.message : "Could not load when delivery fees were added.");
      });
    return () => { live = false; };
  }, [key]);
  return { stamps, error };
}
