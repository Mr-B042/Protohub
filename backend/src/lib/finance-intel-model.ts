// Finance & Accounting › Daily Financial Intelligence: the stock-log maths.
//
// Network stock = warehouse + every agent hub + waybills in transit. Only four
// kinds of stock_movements change that total; the rest move pieces INSIDE it:
//   Stock Added (+)  supplier goods arriving in the warehouse
//   Order Fulfilled (−)  pieces taken off for a delivery (logged when the stock
//                    officer reconciles, which can be days after the delivery)
//   Status Reversal (+)  a delivery put back
//   Correction (±)   signed by the log itself
// Distributed to Agent and warehouse Waybill Outs are "sent to agents", a Return
// is "back to the warehouse", hub-to-hub waybills are neither: all three leave
// the network total unchanged.
//
// Proven exact from 1 Sep 2026 (6 Dec check: 8,062 recorded balances walked back
// from today's counts, 0 mismatches). Before September the log did not record
// balances and walking back that far gives negative stock, so nothing here goes
// earlier than STOCK_LOG_START.

export type MoveRow = {
  type: string;
  qty: number;
  sourceScope: string | null;
  destinationScope: string | null;
  fromAgentLocationId: string | null;
};

export type MoveEffect = { received: number; delivered: number; toAgents: number; toWarehouse: number; adjust: number };

export const emptyEffect = (): MoveEffect => ({ received: 0, delivered: 0, toAgents: 0, toWarehouse: 0, adjust: 0 });

export function moveEffect(row: MoveRow): MoveEffect {
  const out = emptyEffect();
  const q = Math.abs(Number(row.qty) || 0);
  switch (row.type) {
    case "Stock Added": out.received = q; break;
    case "Order Fulfilled": out.delivered = q; break;
    case "Status Reversal": out.adjust = q; break;
    case "Correction": out.adjust = Number(row.qty) || 0; break;
    case "Distributed to Agent": out.toAgents = q; break;
    // A waybill out of the warehouse (no hub on the sending side).
    case "Waybill Out": if (!row.fromAgentLocationId && row.sourceScope !== "agent_location") out.toAgents = q; break;
    case "Return": if (row.destinationScope === "warehouse") out.toWarehouse = q; break;
    default: break;
  }
  return out;
}

/** What the network total changed by. */
export const netChange = (e: MoveEffect) => e.received - e.delivered + e.adjust;

export function addEffect(into: MoveEffect, e: MoveEffect) {
  into.received += e.received; into.delivered += e.delivered; into.toAgents += e.toAgents;
  into.toWarehouse += e.toWarehouse; into.adjust += e.adjust;
  return into;
}

// ── Per agent hub (Agent Money & Stock) ────────────────────────────────────
// A hub-to-hub waybill (e.g. Abuja → a Northern agent) is an internal transfer:
// out of one hub when dispatched, into the other when received, in transit in
// between. It is never a sale and never moves the network total.

export type HubMoveRow = MoveRow & { toAgentLocationId: string | null };
export type HubEffect = { received: number; delivered: number; returned: number; sentOut: number; adjust: number };
export const emptyHubEffect = (): HubEffect => ({ received: 0, delivered: 0, returned: 0, sentOut: 0, adjust: 0 });

/** What one log row did to which hub(s): [hubId, effect][]. */
export function hubEffects(row: HubMoveRow): Array<[string, HubEffect]> {
  const q = Math.abs(Number(row.qty) || 0);
  const from = row.fromAgentLocationId, to = row.toAgentLocationId;
  const one = (hub: string | null, patch: Partial<HubEffect>): Array<[string, HubEffect]> => (hub ? [[hub, { ...emptyHubEffect(), ...patch }]] : []);
  switch (row.type) {
    case "Distributed to Agent": return one(to, { received: q });
    case "Waybill In": return one(to, { received: q });
    case "Waybill Out": return one(from, { sentOut: q });
    case "Order Fulfilled": return one(from, { delivered: q });
    case "Return": return one(from, { returned: q });
    case "Status Reversal": return one(to ?? from, { adjust: q });
    case "Correction": return one(to ?? from, { adjust: Number(row.qty) || 0 });
    default: return [];
  }
}
