import { WAYBILL_COSTS_FROM, costProblem, usesWaybillCosts, type CostEntry } from "../lib/waybill-cost-rules.js";
import { bookWaybillCosts, receiveCostProblem, saveWaybillCosts, WaybillCostError } from "../lib/waybill-cost-book.js";
import { Router } from "express";
import { fetchAllRowsOrThrow, REPORT_ROW_CEILING } from "../lib/query-limits.js";
import { humanFieldErrors } from "../lib/validation-message.js";
import { z } from "zod";
import { applyInventoryMovements, InventoryMovementError } from "../lib/inventory-movements.js";
import { notifyWaybillEvent } from "../lib/waybill-notifications.js";
import { supabase } from "../lib/supabase.js";
import { lagosTodayKey } from "../lib/salary-spread.js";
import { applyBranchScope, requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();
router.use(requireAuth);

// A single line item on a waybill, stored snake_case to match the DB jsonb.
type WaybillItem = { product_id: string; product_name: string; quantity: number };

// Resolve a waybill row (or insert payload) to its line items. Multi-item rows
// carry an `items` jsonb array; legacy single-item rows fall back to the
// product_id / product_name / quantity columns.
function waybillItemsOf(row: { items?: unknown; product_id?: string | null; product_name?: string | null; quantity?: number | null }): WaybillItem[] {
  if (Array.isArray(row.items) && row.items.length > 0) {
    return row.items
      .map((raw): WaybillItem => {
        const i = raw as Record<string, unknown>;
        return {
          product_id: String(i.product_id ?? i.productId ?? ""),
          product_name: String(i.product_name ?? i.productName ?? ""),
          quantity: Math.max(1, Number(i.quantity) || 1)
        };
      })
      .filter((i) => i.product_id);
  }
  if (row.product_id) {
    return [{ product_id: row.product_id, product_name: row.product_name ?? "", quantity: Math.max(1, Number(row.quantity) || 1) }];
  }
  return [];
}

const waybillItemsLabel = (items: WaybillItem[]) => items.map((i) => `${i.product_name} x${i.quantity}`).join(", ");

async function deleteLinkedWaybillExpenses(orgId: string, waybillId: string) {
  await supabase.from("expenses").delete().eq("org_id", orgId).eq("waybill_id", waybillId);
  // Legacy frontend-created waybill expenses used this deterministic id but did
  // not set waybill_id, so clean that row too.
  await supabase.from("expenses").delete().eq("org_id", orgId).eq("id", `EXP-WB-${waybillId}`);
}

/** Upsert a linked expense for a waybill's fee. Idempotent — updates if exists, inserts if not. */
async function syncWaybillExpense(
  orgId: string,
  waybill: { id: string; waybill_fee: number; itemsLabel: string; product_id?: string | null; from_location?: string | null; to_location?: string | null; dispatched_date?: string | null }
) {
  if (waybill.waybill_fee <= 0) {
    // Fee is zero — remove any linked expense, including legacy unlinked rows.
    await deleteLinkedWaybillExpenses(orgId, waybill.id);
    return;
  }
  const route = [waybill.from_location, waybill.to_location].filter(Boolean).join(" → ") || "—";
  const description = `Waybill #${waybill.id} — ${route} — ${waybill.itemsLabel}`;
  const date = waybill.dispatched_date ?? new Date().toISOString().split("T")[0];
  const legacyExpenseId = `EXP-WB-${waybill.id}`;

  // Older frontend code created EXP-WB-<waybill> without waybill_id while the
  // backend created another linked row. Keep one canonical row and delete extras.
  const { data: existingRows } = await supabase
    .from("expenses")
    .select("id, created_at, waybill_id")
    .eq("org_id", orgId)
    .or(`waybill_id.eq.${waybill.id},id.eq.${legacyExpenseId}`)
    .order("created_at", { ascending: true });
  const rows = existingRows ?? [];
  const keep = rows.find((row) => row.id === legacyExpenseId) ?? rows[0] ?? null;
  const extras = keep ? rows.filter((row) => row.id !== keep.id).map((row) => row.id) : [];
  if (extras.length > 0) {
    await supabase.from("expenses").delete().eq("org_id", orgId).in("id", extras);
  }

  if (keep) {
    await supabase.from("expenses").update({
      amount: waybill.waybill_fee,
      category: "Waybill",
      description,
      date,
      currency: "NGN",
      product_id: waybill.product_id ?? null,
      waybill_id: waybill.id
    }).eq("org_id", orgId).eq("id", keep.id);
  } else {
    await supabase.from("expenses").insert({
      id:          legacyExpenseId,
      org_id:      orgId,
      date,
      category:    "Waybill",
      description,
      amount:      waybill.waybill_fee,
      currency:    "NGN",
      product_id:  waybill.product_id ?? null,
      waybill_id:  waybill.id
    });
  }
}

async function restoreWaybillSourceStock(
  orgId: string,
  waybill: {
    from_agent_id?: string | null;
    from_agent_location_id?: string | null;
  },
  items: WaybillItem[],
  actor: { id: string; name: string },
  waybillId: string
) {
  const validItems = items.filter((item) => item.quantity > 0);
  if (validItems.length === 0) return 0;
  await applyInventoryMovements({
    orgId,
    actorUserId: actor.id,
    actorName: actor.name,
    lines: validItems.map((item) => ({
      productId: item.product_id,
      productName: item.product_name,
      type: "Waybill In",
      quantity: item.quantity,
      destinationScope: waybill.from_agent_location_id ? "agent_location" : "warehouse",
      destinationAgentLocationId: waybill.from_agent_location_id ?? null,
      agentId: waybill.from_agent_id ?? null,
      waybillId,
      toLocation: waybill.from_agent_location_id ? "Original sending hub" : "Warehouse",
      note: `Waybill ${waybillId} deleted while in transit — stock restored to its source`,
      idempotencyKey: `waybill:${waybillId}:delete-restore:${item.product_id}`
    }))
  });
  return validItems.reduce((sum, item) => sum + item.quantity, 0);
}

router.get("/", async (req, res) => {
  // ⚠️ PAGED, NOT .limit(). An explicit ceiling does NOT get past PostgREST's
  // own max-rows cap - it silently hands back the newest 1,000 and reports no
  // truncation. With 2,092 waybills that cut the list at 2026-07-16 and made
  // May and June look as though they had never happened.
  //
  // Secondary sort on id: paging a query with ties in its sort key can repeat
  // or skip rows across page boundaries.
  const buildWaybillQuery = () => supabase
    .from("waybill_records")
    .select("*")
    .eq("org_id", req.user!.orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  try {
    res.json(await fetchAllRowsOrThrow<any>(buildWaybillQuery));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Failed to load waybills." });
  }
});

const WaybillItemInput = z.object({
  productId:   z.string().uuid(),
  productName: z.string().min(1),
  quantity:    z.number().int().min(1)
});
const WaybillSchema = z.object({
  id:             z.string().min(1),
  // New multi-item waybills send `items`. Legacy single-product callers may
  // still send productId/productName/quantity (normalized into items below).
  items:          z.array(WaybillItemInput).min(1).optional(),
  productId:      z.string().uuid().optional(),
  productName:    z.string().min(1).optional(),
  quantity:       z.number().int().min(1).optional(),
  waybillFee:     z.number().min(0).default(0),
  fromLocation:   z.string().optional(),
  toLocation:     z.string().optional(),
  carrier:        z.string().optional(),
  trackingNumber: z.string().optional(),
  agentId:        z.string().uuid().optional(),
  fromAgentId:    z.string().uuid().optional(),
  toAgentId:      z.string().uuid().optional(),
  fromAgentLocationId: z.string().uuid().optional(),
  toAgentLocationId: z.string().uuid().optional(),
  notes:          z.string().optional(),
  dispatchedDate: z.string().optional(),
  // Per-waybill costs (Bright, 13 Dec 2026): delivery fee required for stock
  // waybills from WAYBILL_COSTS_FROM; storekeeper / pickup / other can follow later.
  costs:          z.object({
    delivery:     z.number().min(0).max(10_000_000),
    deliveryNote: z.string().trim().max(300).optional().nullable(),
    storekeeper:  z.number().min(0).max(10_000_000).optional().nullable(),
    pickup:       z.number().min(0).max(10_000_000).optional().nullable(),
    other:        z.number().min(0).max(10_000_000).optional().nullable(),
    otherNote:    z.string().trim().max(300).optional().nullable()
  }).optional()
});

type CostsInput = NonNullable<z.infer<typeof WaybillSchema>["costs"]>;
const costEntries = (c: CostsInput): CostEntry[] => [
  { kind: "delivery", amount: c.delivery, note: c.deliveryNote ?? null },
  ...(c.storekeeper ? [{ kind: "storekeeper" as const, amount: c.storekeeper }] : []),
  ...(c.pickup ? [{ kind: "pickup" as const, amount: c.pickup }] : []),
  ...(c.other ? [{ kind: "other" as const, amount: c.other, note: c.otherNote ?? null }] : [])
];

router.post("/",
  requireRole("Owner", "Admin", "Inventory Manager"),
  async (req, res) => {
    const parsed = WaybillSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const d = parsed.data;
    const toAgentId = d.toAgentId ?? d.agentId ?? null;
    const fromAgentId = d.fromAgentId ?? null;

    if (d.fromAgentLocationId) {
      const { data: locationCheck } = await applyBranchScope(supabase
        .from("agent_locations")
        .select("id, agent_id")
        .eq("id", d.fromAgentLocationId)
        .eq("org_id", req.user!.orgId)
        .single(), req);
      if (!locationCheck || (fromAgentId && locationCheck.agent_id !== fromAgentId)) {
        res.status(400).json({ error: "Sending agent location not found." });
        return;
      }
    }
    if (d.toAgentLocationId) {
      const { data: locationCheck } = await applyBranchScope(supabase
        .from("agent_locations")
        .select("id, agent_id")
        .eq("id", d.toAgentLocationId)
        .eq("org_id", req.user!.orgId)
        .single(), req);
      if (!locationCheck || (toAgentId && locationCheck.agent_id !== toAgentId)) {
        res.status(400).json({ error: "Receiving agent location not found." });
        return;
      }
    }
    if (d.fromAgentLocationId && d.toAgentLocationId && d.fromAgentLocationId === d.toAgentLocationId) {
      res.status(400).json({ error: "Choose a different receiving hub/state. A waybill cannot move stock to the same exact hub it was sent from." });
      return;
    }

    // Normalize to line items (multi-item waybills send `items`; legacy callers
    // send a single productId/quantity).
    const items: WaybillItem[] = (d.items && d.items.length > 0)
      ? d.items.map((i) => ({ product_id: i.productId, product_name: i.productName, quantity: i.quantity }))
      : (d.productId
          ? [{ product_id: d.productId, product_name: d.productName ?? "", quantity: d.quantity ?? 1 }]
          : []);
    if (items.length === 0) {
      res.status(400).json({ error: "Add at least one product to the waybill." });
      return;
    }
    // The same product twice would double-deduct — reject it.
    const seenProductIds = new Set<string>();
    for (const it of items) {
      if (seenProductIds.has(it.product_id)) {
        res.status(400).json({ error: `${it.product_name} is listed twice — combine it into one line.` });
        return;
      }
      seenProductIds.add(it.product_id);
    }

    // Validate ALL items have enough stock at the source BEFORE deducting any, so
    // a shortfall on one item never leaves another partially deducted.
    const sourceLabel = d.fromAgentLocationId ? "Sending hub" : "Warehouse";
    const planned: { item: WaybillItem; balanceAfter: number }[] = [];
    for (const item of items) {
      let available = 0;
      if (d.fromAgentLocationId) {
          const { data: locationStock } = await applyBranchScope(supabase
            .from("agent_location_stock")
          .select("quantity")
          .eq("agent_location_id", d.fromAgentLocationId)
          .eq("product_id", item.product_id)
          .single(), req);
        available = locationStock?.quantity ?? 0;
      } else {
        const { data: product } = await supabase
          .from("products").select("warehouse_stock").eq("id", item.product_id).single();
        available = product?.warehouse_stock ?? 0;
      }
      if (available < item.quantity) {
        res.status(400).json({ error: `${sourceLabel} only has ${available} unit${available === 1 ? "" : "s"} of ${item.product_name} (need ${item.quantity}).` });
        return;
      }
      planned.push({ item, balanceAfter: Math.max(0, available - item.quantity) });
    }

    const firstItem = items[0];
    const totalQty = items.reduce((sum, i) => sum + i.quantity, 0);
    const label = waybillItemsLabel(items);

    // From WAYBILL_COSTS_FROM every stock waybill carries its own costs.
    const newCosts = usesWaybillCosts({ dispatched_date: d.dispatchedDate ?? null, created_at: new Date().toISOString(), to_location: d.toLocation ?? null });
    // Costs may be typed now if known; they are required when the waybill is received (14 Dec 2026).
    if (newCosts && d.costs) {
      const problem = costProblem(costEntries(d.costs), { requireDelivery: true });
      if (problem) { res.status(400).json({ error: problem }); return; }
    }

    const { data, error } = await supabase
      .from("waybill_records")
      .insert({
        id: d.id, org_id: req.user!.orgId,
        // Legacy columns mirror the first item (kept for older views/queries);
        // `items` is the full source of truth.
        product_id: firstItem.product_id,
        product_name: items.length > 1 ? `${firstItem.product_name} +${items.length - 1} more` : firstItem.product_name,
        quantity: items.length > 1 ? totalQty : firstItem.quantity,
        items,
        waybill_fee: newCosts && d.costs ? 0 : d.waybillFee,
        from_location: d.fromLocation, to_location: d.toLocation, carrier: d.carrier,
        tracking_number: d.trackingNumber, agent_id: toAgentId, from_agent_id: fromAgentId,
        to_agent_id: toAgentId, from_agent_location_id: d.fromAgentLocationId ?? null,
        to_agent_location_id: d.toAgentLocationId ?? null, notes: d.notes,
        dispatched_date: d.dispatchedDate, status: "In Transit"
      })
      .select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }

    // Per-waybill costs: saved and booked as expenses shared across main products.
    let costWarning: string | null = null;
    if (newCosts && d.costs) {
      try {
        await saveWaybillCosts({
          orgId: req.user!.orgId, user: { id: req.user!.id, name: req.user!.name ?? "", role: req.user!.role }, waybillId: data.id,
          entries: costEntries(d.costs), requireDelivery: true, waybill: data
        });
      } catch (err: any) {
        costWarning = `The waybill was saved but its costs were not: ${err?.message ?? "unknown problem"}. Open the waybill and add them.`;
        console.error("[waybills create costs]", data.id, err?.message ?? err);
      }
    }

    // Auto-create linked expense for waybill fee (waybills before per-waybill costs)
    if (!newCosts && d.waybillFee > 0) {
      await syncWaybillExpense(req.user!.orgId, {
        id: d.id, waybill_fee: d.waybillFee, itemsLabel: label,
        product_id: firstItem.product_id,
        from_location: d.fromLocation, to_location: d.toLocation,
        dispatched_date: d.dispatchedDate
      });
    }

    // Deduct every line and write every Waybill Out row in one transaction.
    // If any product is short at commit time, none of the lines move.
    try {
      await applyInventoryMovements({
        orgId: req.user!.orgId,
        actorUserId: req.user!.id,
        actorName: req.user!.name,
        lines: planned.map(({ item }) => ({
          productId: item.product_id,
          productName: item.product_name,
          type: "Waybill Out",
          quantity: item.quantity,
          sourceScope: d.fromAgentLocationId ? "agent_location" : "warehouse",
          sourceAgentLocationId: d.fromAgentLocationId ?? null,
          agentId: toAgentId ?? fromAgentId ?? null,
          waybillId: d.id,
          fromLocation: d.fromLocation ?? null,
          toLocation: d.toLocation ?? null,
          note: `Waybill ${d.id} dispatched${d.carrier ? ` via ${d.carrier}` : ""}`,
          idempotencyKey: `waybill:${d.id}:dispatch:${item.product_id}`
        }))
      });
    } catch (movementError: any) {
      // The record was inserted first so the retry key is stable. Remove that
      // empty shell when the atomic stock transaction is rejected.
      await supabase.from("waybill_records").delete().eq("id", d.id).eq("org_id", req.user!.orgId);
      await deleteLinkedWaybillExpenses(req.user!.orgId, d.id);
      const known = movementError instanceof InventoryMovementError ? movementError : null;
      res.status(known?.status ?? 500).json({
        error: known?.message ?? "Waybill stock could not be dispatched.",
        code: known?.code ?? "INVENTORY_MOVEMENT_FAILED"
      });
      return;
    }

    await notifyWaybillEvent(req.user!.orgId, {
      id: data.id,
      productName: data.product_name,
      quantity: data.quantity,
      itemsLabel: label,
      fromLocation: data.from_location,
      toLocation: data.to_location,
      carrier: data.carrier
    }, "dispatched");

    res.status(201).json(costWarning ? { ...data, costWarning } : data);
  }
);

// ── PATCH /api/waybills/:id ───────────────────────────────
const WaybillPatchSchema = z.object({
  // Items can be amended while stock is still in transit.  The handler below
  // applies only the difference to the sending location and writes an audit
  // movement for each difference.
  items:           z.array(WaybillItemInput).min(1).optional(),
  waybill_fee:     z.number().min(0).optional(),
  // Reason for a ₦0 delivery fee (per-waybill costs).
  waybill_fee_note: z.string().trim().max(300).optional().nullable(),
  carrier:         z.string().max(120).optional(),
  to_location:     z.string().max(120).optional(),
  from_location:   z.string().max(120).optional(),
  agent_id:        z.string().uuid().nullable().optional(),
  from_agent_id:   z.string().uuid().nullable().optional(),
  to_agent_id:     z.string().uuid().nullable().optional(),
  from_agent_location_id: z.string().uuid().nullable().optional(),
  to_agent_location_id: z.string().uuid().nullable().optional(),
  dispatched_date: z.string().optional(),
  notes:           z.string().max(500).nullable().optional(),
  tracking_number: z.string().max(120).optional()
}).strict();

router.patch("/:id",
  requireRole("Owner", "Admin", "Inventory Manager"),
  async (req, res) => {
    const parsed = WaybillPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const updates: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(parsed.data)) {
      if (val !== undefined && key !== "waybill_fee_note") updates[key] = val;
    }
    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No fields to update." });
      return;
    }
    const { data: current, error: currentError } = await supabase
      .from("waybill_records")
      .select("*")
      .eq("id", req.params.id).eq("org_id", req.user!.orgId)
      .single();
    if (currentError || !current) { res.status(404).json({ error: "Waybill not found." }); return; }
    // Per-waybill costs: check a changed delivery fee before anything is saved.
    if (usesWaybillCosts(current) && parsed.data.waybill_fee !== undefined) {
      const problem = costProblem([{ kind: "delivery", amount: parsed.data.waybill_fee, note: parsed.data.waybill_fee_note ?? null }], { requireDelivery: true });
      if (problem) { res.status(400).json({ error: problem }); return; }
      // The waybill's fee becomes the total of all its costs once they are booked.
      delete updates.waybill_fee;
    }

    const nextItems = parsed.data.items?.map((item) => ({
      product_id: item.productId,
      product_name: item.productName,
      quantity: item.quantity
    }));
    if (nextItems) {
      if (current.status !== "In Transit") {
        res.status(409).json({ error: "Only an in-transit waybill can have its products changed. Create an inventory correction for a completed waybill so the audit trail stays accurate." });
        return;
      }
      const seenProductIds = new Set<string>();
      for (const item of nextItems) {
        if (seenProductIds.has(item.product_id)) {
          res.status(400).json({ error: `${item.product_name} is listed twice — combine it into one line.` });
          return;
        }
        seenProductIds.add(item.product_id);
      }
      const firstItem = nextItems[0];
      const totalQty = nextItems.reduce((sum, item) => sum + item.quantity, 0);
      updates.items = nextItems;
      // Keep legacy columns in sync for reports and older clients.
      updates.product_id = firstItem.product_id;
      updates.product_name = nextItems.length > 1 ? `${firstItem.product_name} +${nextItems.length - 1} more` : firstItem.product_name;
      updates.quantity = nextItems.length > 1 ? totalQty : firstItem.quantity;

      const oldByProduct = new Map(waybillItemsOf(current).map((item) => [item.product_id, item]));
      const newByProduct = new Map(nextItems.map((item) => [item.product_id, item]));
      const changedItems = Array.from(new Set([...oldByProduct.keys(), ...newByProduct.keys()]))
        .map((productId) => {
          const previous = oldByProduct.get(productId);
          const next = newByProduct.get(productId);
          const delta = (next?.quantity ?? 0) - (previous?.quantity ?? 0);
          return { productId, item: next ?? previous!, delta };
        })
        .filter((change) => change.delta !== 0);

      // Check every extra unit before changing stock. This prevents an edit to
      // one line from partially applying when another line is short.
      const sourceLabel = current.from_agent_location_id ? "Sending hub" : "Warehouse";
      const planned: { productId: string; item: WaybillItem; delta: number; balanceAfter: number }[] = [];
      for (const change of changedItems) {
        let available = 0;
        if (current.from_agent_location_id) {
          const { data: locationStock } = await applyBranchScope(supabase
            .from("agent_location_stock").select("quantity")
            .eq("agent_location_id", current.from_agent_location_id).eq("product_id", change.productId).single(), req);
          available = Number(locationStock?.quantity ?? 0);
        } else {
          const { data: product } = await supabase
            .from("products").select("warehouse_stock").eq("id", change.productId).single();
          available = Number(product?.warehouse_stock ?? 0);
        }
        if (change.delta > 0 && available < change.delta) {
          res.status(400).json({ error: `${sourceLabel} only has ${available} unit${available === 1 ? "" : "s"} of ${change.item.product_name} available to add (need ${change.delta}).` });
          return;
        }
        planned.push({ ...change, balanceAfter: available - change.delta });
      }

      // Apply all item differences atomically. The current row timestamp is the
      // edit generation, so a retry after an uncertain response cannot repeat it.
      const editGeneration = current.updated_at ?? current.created_at ?? "initial";
      try {
        // ⚠️ AN EDIT THAT MOVES NO STOCK IS STILL A VALID EDIT.
        //
        // The edit form always posts the item list back, even when the person
        // only touched the fee, the carrier, the note or the date. Every delta
        // is then zero, `planned` comes out empty, and the stock writer refuses
        // an empty batch with "At least one inventory movement is required" -
        // so the whole waybill failed to save. That is why a 2,000 fee could
        // not be corrected to 2,500 after the agent paid more at pickup.
        //
        // Nothing moved, so nothing is written to the ledger. The fee and the
        // other fields below still save.
        if (planned.length > 0) await applyInventoryMovements({
          orgId: req.user!.orgId,
          actorUserId: req.user!.id,
          actorName: req.user!.name,
          lines: planned.map((change) => ({
            productId: change.productId,
            productName: change.item.product_name,
            type: change.delta > 0 ? "Waybill Out" : "Waybill In",
            quantity: Math.abs(change.delta),
            sourceScope: change.delta > 0
              ? (current.from_agent_location_id ? "agent_location" : "warehouse")
              : null,
            sourceAgentLocationId: change.delta > 0 ? current.from_agent_location_id : null,
            destinationScope: change.delta < 0
              ? (current.from_agent_location_id ? "agent_location" : "warehouse")
              : null,
            destinationAgentLocationId: change.delta < 0 ? current.from_agent_location_id : null,
            agentId: current.to_agent_id ?? current.from_agent_id ?? current.agent_id ?? null,
            waybillId: current.id,
            fromLocation: current.from_location ?? null,
            toLocation: current.to_location ?? null,
            note: change.delta > 0
              ? `Waybill ${current.id} edited — ${change.delta} additional unit${change.delta === 1 ? "" : "s"} dispatched`
              : `Waybill ${current.id} edited — ${Math.abs(change.delta)} unit${Math.abs(change.delta) === 1 ? "" : "s"} returned to sender`,
            idempotencyKey: `waybill:${current.id}:edit:${editGeneration}:${change.productId}`
          }))
        });
      } catch (movementError: any) {
        const known = movementError instanceof InventoryMovementError ? movementError : null;
        res.status(known?.status ?? 500).json({
          error: known?.message ?? "Waybill item stock could not be updated.",
          code: known?.code ?? "INVENTORY_MOVEMENT_FAILED"
        });
        return;
      }
    }
    const nextFromLocationId = Object.prototype.hasOwnProperty.call(updates, "from_agent_location_id")
      ? updates.from_agent_location_id
      : current.from_agent_location_id;
    const nextToLocationId = Object.prototype.hasOwnProperty.call(updates, "to_agent_location_id")
      ? updates.to_agent_location_id
      : current.to_agent_location_id;
    if (nextFromLocationId && nextToLocationId && nextFromLocationId === nextToLocationId) {
      res.status(400).json({ error: "Choose a different receiving hub/state. A waybill cannot move stock to the same exact hub it was sent from." });
      return;
    }
    // Only the fee changed on a per-waybill-costs waybill: nothing to write here.
    const { data, error } = Object.keys(updates).length === 0
      ? { data: current, error: null }
      : await supabase
        .from("waybill_records")
        .update(updates)
        .eq("id", req.params.id).eq("org_id", req.user!.orgId)
        .select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data) { res.status(404).json({ error: "Waybill not found." }); return; }

    const patchLabel = waybillItemsLabel(waybillItemsOf(data));

    // Per-waybill costs: a fee typed on the edit form is the delivery fee; any
    // change to items, route or date re-books the shares.
    if (usesWaybillCosts(data)) {
      try {
        if (req.body.waybill_fee !== undefined) {
          await saveWaybillCosts({
            orgId: req.user!.orgId, user: { id: req.user!.id, name: req.user!.name ?? "", role: req.user!.role }, waybillId: data.id,
            entries: [{ kind: "delivery", amount: req.body.waybill_fee, note: req.body.waybill_fee_note ?? null }], requireDelivery: false, waybill: data
          });
        } else if (nextItems || req.body.from_location !== undefined || req.body.to_location !== undefined || req.body.dispatched_date !== undefined) {
          await bookWaybillCosts(req.user!.orgId, data.id, data);
        }
      } catch (err: any) {
        const status = err instanceof WaybillCostError ? err.status : 500;
        res.status(status).json({ error: `The waybill was updated but its costs were not: ${err?.message ?? "unknown problem"}` });
        return;
      }
    } else if (req.body.waybill_fee !== undefined || nextItems || req.body.from_location !== undefined || req.body.to_location !== undefined || req.body.dispatched_date !== undefined) {
      await syncWaybillExpense(req.user!.orgId, {
        id: data.id, waybill_fee: data.waybill_fee, itemsLabel: patchLabel,
        product_id: data.product_id ?? null,
        from_location: data.from_location, to_location: data.to_location,
        dispatched_date: data.dispatched_date
      });
    }

    await notifyWaybillEvent(req.user!.orgId, {
      id: data.id,
      productName: data.product_name,
      quantity: data.quantity,
      itemsLabel: patchLabel,
      fromLocation: data.from_location,
      toLocation: data.to_location,
      carrier: data.carrier,
      status: data.status
    }, "updated");

    res.json(data);
  }
);

const WaybillStatusSchema = z.object({
  status:       z.enum(["In Transit", "Received", "Returned", "Cancelled", "Defective", "Missing"]),
  receivedDate: z.string().optional(),
  notes:        z.string().max(500).optional()
}).strict();

const WAYBILL_TERMINAL_STATUSES = new Set(["Received", "Returned", "Cancelled", "Defective", "Missing"]);

router.patch("/:id/status",
  requireRole("Owner", "Admin", "Inventory Manager"),
  async (req, res) => {
    const parsed = WaybillStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const { status, receivedDate, notes } = parsed.data;
    const { data: current, error: currentError } = await supabase
      .from("waybill_records")
      .select("*")
      .eq("id", req.params.id).eq("org_id", req.user!.orgId)
      .single();
    if (currentError || !current) { res.status(404).json({ error: "Waybill not found." }); return; }
    if (current.status !== status && WAYBILL_TERMINAL_STATUSES.has(current.status)) {
      res.status(409).json({
        error: `Waybill is already ${current.status}. Create an inventory correction instead of changing it to ${status}, so stock is not counted twice.`,
        code: "WAYBILL_TERMINAL_STATUS_LOCKED"
      });
      return;
    }
    // Waybill costs are logged when it arrives (Bright, 14 Dec 2026): no receipt
    // until the delivery fee and who paid each cost are in.
    if (status === "Received" && current.status !== "Received") {
      const costIssue = await receiveCostProblem(req.user!.orgId, current);
      if (costIssue) { res.status(409).json({ error: `Log this waybill's costs first: ${costIssue}`, code: "WAYBILL_COSTS_REQUIRED" }); return; }
    }

    // Dispatch already removed the units from the sender. A successful receipt
    // moves them into the destination; a return/cancellation restores them to
    // the sender. Defective/missing stock stays out of available inventory, so
    // those statuses do not apply a second quantity change.
    if (["Received", "Returned", "Cancelled"].includes(status)) {
      const destinationIsReceiver = status === "Received";
      const destinationLocationId = destinationIsReceiver
        ? current.to_agent_location_id
        : current.from_agent_location_id;
      try {
        await applyInventoryMovements({
          orgId: req.user!.orgId,
          actorUserId: req.user!.id,
          actorName: req.user!.name,
          lines: waybillItemsOf(current).map((item) => ({
            productId: item.product_id,
            productName: item.product_name,
            type: "Waybill In",
            quantity: item.quantity,
            destinationScope: destinationLocationId ? "agent_location" : "warehouse",
            destinationAgentLocationId: destinationLocationId ?? null,
            agentId: destinationIsReceiver
              ? (current.to_agent_id ?? current.agent_id ?? null)
              : (current.from_agent_id ?? null),
            waybillId: current.id,
            fromLocation: current.from_location ?? null,
            toLocation: current.to_location ?? null,
            note: `Waybill ${current.id} marked ${status}${notes ? ` — ${notes}` : ""}`,
            idempotencyKey: `waybill:${current.id}:status:${status}:${item.product_id}`
          }))
        });
      } catch (movementError: any) {
        const known = movementError instanceof InventoryMovementError ? movementError : null;
        res.status(known?.status ?? 500).json({
          error: known?.message ?? "Waybill stock could not be completed.",
          code: known?.code ?? "INVENTORY_MOVEMENT_FAILED"
        });
        return;
      }
    }

    const updates: Record<string, unknown> = { status };
    // Every receipt keeps its date (Bright, 14 Nov 2026: 431 received waybills had none
    // because the screen never sent one). No date given = today in Lagos.
    if (status === "Received") updates.received_date = /^\d{4}-\d{2}-\d{2}$/.test(receivedDate ?? "") ? receivedDate : lagosTodayKey();
    if (notes !== undefined) updates.notes = notes;
    const { data, error } = await supabase
      .from("waybill_records")
      .update(updates)
      .eq("id", req.params.id).eq("org_id", req.user!.orgId)
      .select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }

    if (data && status === "Cancelled") {
      await deleteLinkedWaybillExpenses(req.user!.orgId, data.id);
    }
    // The cost now belongs to the day it was received: re-date its expenses.
    if (data && status !== "Cancelled" && usesWaybillCosts(data)) {
      try { await bookWaybillCosts(req.user!.orgId, data.id, data); }
      catch (err: any) { console.error("[waybills status] re-booking costs failed", data.id, err?.message ?? err); }
    }

    if (data) {
      await notifyWaybillEvent(req.user!.orgId, {
        id: data.id,
        productName: data.product_name,
        quantity: data.quantity,
        itemsLabel: waybillItemsLabel(waybillItemsOf(data)),
        fromLocation: data.from_location,
        toLocation: data.to_location,
        carrier: data.carrier,
        status: data.status
      }, "status_changed");
    }

    res.json(data);
  }
);

router.delete("/:id",
  requireRole("Owner", "Admin", "Inventory Manager"),
  async (req, res) => {
    const { data, error } = await supabase
      .from("waybill_records")
      .select("*")
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .single();
    if (error || !data) { res.status(404).json({ error: "Waybill not found." }); return; }
    if (!["In Transit", "Cancelled"].includes(data.status)) {
      res.status(400).json({ error: "Only in-transit or cancelled waybills can be deleted. Received/returned/defective/missing waybills are kept for stock audit." });
      return;
    }

    const items = waybillItemsOf(data);
    let restoredUnits = 0;
    if (data.status === "In Transit") {
      try {
        restoredUnits = await restoreWaybillSourceStock(
          req.user!.orgId,
          data,
          items,
          { id: req.user!.id, name: req.user!.name },
          data.id
        );
      } catch (movementError: any) {
        const known = movementError instanceof InventoryMovementError ? movementError : null;
        res.status(known?.status ?? 500).json({
          error: known?.message ?? "Waybill stock could not be restored.",
          code: known?.code ?? "INVENTORY_MOVEMENT_FAILED"
        });
        return;
      }
    }

    await deleteLinkedWaybillExpenses(req.user!.orgId, data.id);
    const { error: deleteError } = await supabase
      .from("waybill_records")
      .delete()
      .eq("id", data.id)
      .eq("org_id", req.user!.orgId);
    if (deleteError) { res.status(500).json({ error: deleteError.message }); return; }

    res.json({ deleted: true, restoredUnits });
  }
);

export default router;
