import { CURRENCIES } from "../lib/currencies.js";
import { tidyOrderState } from "../lib/order-state.js";
import { cartFollowUpCheck, cartFoulPlaySummary } from "../lib/cart-follow-up-check.js";
import { writtenReasonProblem } from "../lib/cart-written-reason.js";
import { sendRepCallNow } from "../lib/cart-call-alerts.js";
import {
  INTERESTED_RULE_START, TAP_WINDOW_HOURS, addWorkingDays, buildIntegrity, interestedPauses, duplicateOf, laterProblem, pausedOn, pickSpotChecks, reachedProblem, repeatProblem, rescheduleDateProblem,
  type IntegrityLog, type PastLog, type RescheduleLog
} from "../lib/cart-log-integrity.js";
import { liteCart, slimCart } from "../lib/lite-lists.js";
import { encodeCompactRows } from "../lib/compact-rows.js";
import { featureSwitchOn, listFormat } from "../lib/feature-switches.js";
import { fetchPagesTogether } from "../lib/paged-fetch.js";
import { canSeeSilentOrders, silentHeldCartProductIds } from "../lib/product-launch.js";
import { readScopedCartListEnrichment, type CartListEnrichment } from "../lib/cart-list-enrichment.js";
import { Router } from "express";
import { humanFieldErrors } from "../lib/validation-message.js";
import { z } from "zod";
import { appendCartJourneyEvent, compactCartJourneyEventsForAnalytics } from "../lib/cart-journey.js";
import { notifyNewAbandonedCart } from "../lib/cart-notifications.js";
import { supabase } from "../lib/supabase.js";
import { applyBranchScope, requireAuth, requireRole, scopeOf } from "../middleware/auth.js";
import { sendCartAssignedSms } from "../lib/sms.js";
import { applyCartMarketingScope } from "../lib/marketing-attribution.js";
import { lagosDateKey, lagosStartOfDayUtc, mondayOfWeek, addDays, dowOf } from "../lib/follow-up-kpi.js";
import {
  CART_LOG_MISS_AMOUNT, CART_LOG_PENALTY_START_DATE, chargeableDaysIn, dayPenaltyAmount,
  missedCartCount, penaltyPhase,
  mondayOf, RANGE_PRESETS, repDayStatus, resolveRange, summariseRepPenalties, todayStanding,
  type RangePreset, type RepDayInput
} from "../lib/cart-log-penalty.js";
import { REPORT_ROW_CEILING, selectByIdBatches } from "../lib/query-limits.js";
import { silentFilterFor } from "../lib/product-launch.js";
import {
  CLOSING_RUSH_WAIT_MINUTES, CLOSING_RUSH_WINDOW_MINUTES,
  DEFAULT_ASSIGNMENT_RULES, assignmentRulesForBranch, cartCanBecomeOrder,
  eligibleReps, hasReachablePhone, isAssignmentWindowOpen, nextRepInLine,
  cartTakeoverForBranch, TAKEOVER_ROLES
} from "../lib/cart-assignment.js";
import { userIdsInBranch } from "../lib/branch-membership.js";
import { finePauseMessage, finePauseOn, finePauses } from "../lib/fine-pause.js";

const router = Router();
router.use(requireAuth);

// ── GET /api/carts ───────────────────────────────────────
// Returns ALL carts for the org. Supabase caps a single select at 1000 rows, so we
// page with .range() until exhausted — otherwise the oldest carts silently drop once
// the org crosses 1000, breaking link-repair and the returned-conversion badges.
// ⚠️ THE ONLY CART ENDPOINT THE INVENTORY ROLE CAN REACH, and it hands them a
// stripped row. Who Needs Stock counts a cart the rep rang and got a yes from
// as real demand for stock; without this the whole cart side of that page was
// invisible to the one role that acts on it, so the shortage read lower than it
// really is. They get the product, the place and the call result - never the
// customer, the phone or the money.
const CART_LIST_ROLES = ["Owner", "Admin", "Manager", "Sales Rep", "Marketer", "Viewer",
  "Recovery Rep", "Sales Closer", "Inventory Manager", "Inventory Manager & Logistics Operations"] as const;

router.get("/", requireRole(...CART_LIST_ROLES), async (req, res) => {
  // ?id=<cart>: just that cart, with every field (the open cart window).
  // ?lite=1: leave out the form details shown only in that window (lib/lite-lists.ts).
  const onlyId = typeof req.query.id === "string" && req.query.id ? req.query.id : null;
  const lite = req.query.lite === "1" && !onlyId;
  // Phase 3A: slim fields and compact rows, only for a browser that asks (slim=1)
  // and only while the Owner's "lists.slim" switch is on. Off = exactly as before.
  const slimAsked = lite && req.query.slim === "1";
  const slim = listFormat({ lite, byId: Boolean(onlyId), slimAsked, switchOn: slimAsked && await featureSwitchOn(req.user!.orgId, "lists.slim") }) === "slim";
  // ?dateFrom / ?dateTo (YYYY-MM-DD, by created_at, like the orders list): the
  // app loads recent carts first at sign-in and older ones after.
  const dayParam = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
  const dateFrom = dayParam(req.query.dateFrom);
  const dateTo = dayParam(req.query.dateTo);
  const SAFETY_CAP = 50_000; // hard ceiling so a runaway never loads unbounded memory
  // Product Launch: carts for a Silent Test product are kept from everyone but
  // the Owner (when the product's settings hold them back).
  const heldProductIds = canSeeSilentOrders(scopeOf(req).role) ? [] : await silentHeldCartProductIds(req.user!.orgId);
  const readPage = (from: number, to: number, withCount: boolean) => {
    let query = applyBranchScope(supabase
      .from("abandoned_carts")
      .select("*", withCount ? { count: "exact" as const } : undefined)
      .eq("org_id", req.user!.orgId)
      .is("merged_into", null)  // hide carts absorbed into another (the "Merged" state)
      .order("created_at", { ascending: false })
      .range(from, to), req);
    if (onlyId) query = query.eq("id", onlyId);
    // "not in" alone would also drop carts with no product, so keep those explicitly.
    if (heldProductIds.length > 0) query = query.or(`product_id.is.null,product_id.not.in.(${heldProductIds.join(",")})`);
    if (dateFrom) query = query.gte("created_at", `${dateFrom}T00:00:00.000Z`);
    if (dateTo) query = query.lte("created_at", `${dateTo}T23:59:59.999Z`);
    // Sales Reps see assigned carts; Marketers see only attributed cart traffic.
    if (req.user!.role === "Marketer") {
      query = applyCartMarketingScope(query, req.user!.marketingAttributionTags, req.user!.id);
    } else if (scopeOf(req).role === "Sales Rep") {
      query = query.eq("assigned_rep_id", scopeOf(req).id);
    }
    return query;
  };
  // Pages are read together, not one after another (lib/paged-fetch.ts).
  const cartsRead = fetchPagesTogether(readPage, { limit: SAFETY_CAP });

  // ⚠️ THE CART'S STATUS DOES NOT SAY WHAT THE LAST CALL FOUND. Five different
  // call results all collapse to the status "Contacted" (see
  // CART_OUTCOME_STATUS), so a cart where the customer said "yes, I want it"
  // looks identical to one where they asked to be rung back. The Who Needs
  // Stock page has to tell those apart to count real waiting demand, and until
  // now the browser had no way to.
  //
  // An exact-cart refresh reads only that cart's history. List requests keep
  // the existing parallel reads: batching metadata for thousands of recent
  // cart IDs would add many database round trips to the workspace load.
  const attempts = new Map<string, { code: string | null; at: string | null }>();
  const stripped = req.user!.role === "Inventory Manager & Logistics Operations"
    || scopeOf(req).role === "Inventory Manager & Logistics Operations";
  const enrichmentRead: Promise<CartListEnrichment> = onlyId
    ? cartsRead.then((result) => readScopedCartListEnrichment(supabase, {
        orgId: req.user!.orgId,
        cartIds: result.error ? [] : result.rows.map((row) => String(row.id)),
        includeDeleted: !stripped
      }))
    : Promise.all([
        supabase.from("cart_contact_attempts").select("cart_id, outcome_code, attempted_at")
          .eq("org_id", req.user!.orgId).order("attempted_at", { ascending: false }).limit(REPORT_ROW_CEILING),
        stripped ? null : supabase.from("deleted_orders")
          .select("order_id, source_cart_id, deleted_at, deleted_by_name, note")
          .eq("org_id", req.user!.orgId).not("source_cart_id", "is", null)
          .order("deleted_at", { ascending: false }).limit(REPORT_ROW_CEILING)
      ]).then(([attempts, deleted]) => ({ attempts, deleted }));
  const [cartsResult, { attempts: { data: attemptRows }, deleted: deletedResult }] = await Promise.all([cartsRead, enrichmentRead]);
  if (cartsResult.error) { res.status(500).json({ error: cartsResult.error.message }); return; }
  const all = cartsResult.rows;
  // Sorted newest first, so the first row seen for a cart is its latest call.
  for (const row of attemptRows ?? []) {
    if (!row.cart_id || attempts.has(row.cart_id)) continue;
    attempts.set(row.cart_id, { code: row.outcome_code ?? null, at: row.attempted_at ?? null });
  }

  // A converted cart whose order was later deleted (Bright, 5 Oct 2026): say so
  // instead of a bare "Converted" with no order behind it. Deleted orders are
  // few, so this is one small read; the newest deletion per cart wins.
  const deletedByCart = new Map<string, { order_id: string; deleted_at: string; deleted_by_name: string | null; note: string | null }>();
  if (deletedResult) {
    const { data: deletedRows, error: deletedError } = deletedResult;
    // Missing table (migration not yet applied) just means no notes.
    if (deletedError && !/deleted_orders/i.test(deletedError.message ?? "")) { res.status(500).json({ error: deletedError.message }); return; }
    for (const row of deletedRows ?? []) {
      if (row.source_cart_id && !deletedByCart.has(row.source_cart_id)) {
        deletedByCart.set(row.source_cart_id, { order_id: row.order_id, deleted_at: row.deleted_at, deleted_by_name: row.deleted_by_name ?? null, note: row.note ?? null });
      }
    }
  }

  const shaped = all.map((row) => {
    const cart = slim ? slimCart(row) : lite ? liteCart(row) : row;
    const withOutcome = {
      ...cart,
      last_outcome_code: attempts.get(cart.id)?.code ?? null,
      last_outcome_at: attempts.get(cart.id)?.at ?? null,
      ...(deletedByCart.has(cart.id) ? { deleted_order: deletedByCart.get(cart.id) } : {})
    };
    if (!stripped) return withOutcome;
    // Same allowlist idea as inventory-operations-access: name it or it does
    // not travel. Enough to count demand and place it, nothing more.
    return {
      id: withOutcome.id,
      state: withOutcome.state,
      city: withOutcome.city,
      product_id: withOutcome.product_id,
      product_name: withOutcome.product_name,
      package_id: withOutcome.package_id,
      status: withOutcome.status,
      created_at: withOutcome.created_at,
      last_activity: withOutcome.last_activity,
      last_outcome_code: withOutcome.last_outcome_code,
      last_outcome_at: withOutcome.last_outcome_at
    };
  });
  res.json(slim ? encodeCompactRows(shaped) : shaped);
});

// Every other cart route keeps the guard it always had - widening the list
// above must not widen assignment, notes or conversion.
router.use(requireRole("Owner", "Admin", "Manager", "Sales Rep", "Marketer", "Viewer", "Recovery Rep", "Sales Closer"));

// ── GET /api/carts/changes ───────────────────────────────
// Small reconciliation feed for websocket gaps. The abandoned-cart screen used
// to download every historical cart every five minutes; that was both slow and
// expensive, and still left a long period where a missed realtime event was not
// visible. This endpoint returns only rows whose activity changed after the
// caller's cursor. Rows absorbed by deduplication are intentionally included so
// the browser can remove the old card immediately.
router.get("/changes", async (req, res) => {
  const rawAfter = typeof req.query.after === "string" ? req.query.after.trim() : "";
  const afterMs = Date.parse(rawAfter);
  if (!rawAfter || !Number.isFinite(afterMs)) {
    res.status(400).json({ error: "A valid after timestamp is required." });
    return;
  }

  // Capture the cursor before querying. Any write that lands after this point
  // will have a later last_activity and is therefore guaranteed to appear in
  // the next request rather than falling into a request/response race.
  const serverTime = new Date().toISOString();
  const PAGE = 1000;
  const SAFETY_CAP = 10_000;
  const rows: any[] = [];

  for (let from = 0; from < SAFETY_CAP; from += PAGE) {
    let query = applyBranchScope(supabase
      .from("abandoned_carts")
      .select("*")
      .eq("org_id", req.user!.orgId)
      .gt("last_activity", new Date(afterMs).toISOString())
      .lte("last_activity", serverTime)
      .order("last_activity", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1), req);

    if (req.user!.role === "Marketer") {
      query = applyCartMarketingScope(query, req.user!.marketingAttributionTags, req.user!.id);
    } else if (scopeOf(req).role === "Sales Rep") {
      query = query.eq("assigned_rep_id", scopeOf(req).id);
    }

    const { data, error } = await query;
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }

  res.setHeader("Cache-Control", "private, no-store");
  res.json({ rows, serverTime, truncated: rows.length >= SAFETY_CAP });
});

// ── GET /api/carts/by-label/:label ───────────────────────
// Returns carts + linked order status for a specific embed_label.
// Powers the link detail drill-down in Links & Tracking.
router.get("/by-label/:label", async (req, res) => {
  const label = String(req.params.label ?? "").trim();
  if (!label) { res.status(400).json({ error: "Missing label." }); return; }

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const { data: carts, error } = await supabase
    .from("abandoned_carts")
    .select("id, customer, phone, address, city, state, status, amount, currency, product_name, package_name, created_at, last_activity")
    .eq("org_id", req.user!.orgId)
    .eq("embed_label", label)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) { res.status(500).json({ error: error.message }); return; }

  const cartIds = (carts ?? []).map((c: any) => c.id);
  const { data: orders } = cartIds.length
    ? await supabase.from("orders").select("id, source_cart_id, status, amount, created_at").neq("launch_stage", silentFilterFor(scopeOf(req).role)).eq("org_id", req.user!.orgId).in("source_cart_id", cartIds)
    : { data: [] };

  const orderByCart = Object.fromEntries((orders ?? []).map((o: any) => [o.source_cart_id, o]));

  res.json((carts ?? []).map((c: any) => ({
    ...c,
    order: orderByCart[c.id] ?? null
  })));
});

// ── POST /api/carts ──────────────────────────────────────
// Upsert a draft from the embed order form. Called every time the
// customer touches a field (the frontend debounces). Idempotent on `id`.
const CartUpsertSchema = z.object({
  id:           z.string().min(1),
  customer:     z.string().optional(),
  phone:        z.string().min(1),
  whatsapp:     z.string().optional(),
  email:        z.string().email().optional().or(z.literal("")),
  address:      z.string().optional(),
  city:         z.string().optional(),
  state:        z.string().optional(),
  productId:    z.string().uuid().optional(),
  packageId:    z.string().uuid().optional(),
  productName:  z.string().min(1),
  packageName:  z.string().min(1),
  amount:       z.number().min(0),
  currency:     z.enum(CURRENCIES),
  source:       z.string().optional(),
  embedLabel:   z.string().max(120).optional(),
  preferredDelivery: z.string().optional(),
  capturePayload: z.record(z.string(), z.unknown()).optional(),
  status:       z.string().optional()  // accepted iff present in cart_status enum (DB will reject otherwise)
});

const JourneyBulkSchema = z.object({
  cartIds: z.array(
    z.string().min(1).max(80).regex(/^[A-Za-z0-9\-_]+$/, "Cart ID must be alphanumeric")
  ).max(500),
  createdAfter: z.string().datetime({ offset: true }).optional(),
  snapshot: z.boolean().optional()
});

const ConvertedCartLinkRepairOneSchema = z.object({
  cartId: z.string().min(1).max(80).regex(/^[A-Za-z0-9\-_]+$/, "Cart ID must be alphanumeric"),
  orderId: z.string().min(1).max(80)
});

type ConvertedCartLinkRepairStatus =
  | "already_linked"
  | "repairable"
  | "manual_review:no_journey_order_id"
  | "manual_review:journey_order_missing"
  | "manual_review:order_linked_to_another_cart";

type ConvertedCartLinkRepairOrderPreview = {
  id: string;
  customer: string;
  phone: string;
  productName: string;
  packageName: string;
  amount: number;
  currency: string;
  status: string;
  date: string | null;
  createdAt: string | null;
  sourceCartId: string | null;
};

type ConvertedCartLinkRepairRow = {
  cartId: string;
  orderId: string | null;
  repairStatus: ConvertedCartLinkRepairStatus;
  customer: string;
  phone: string;
  productName: string;
  packageName: string;
  amount: number;
  currency: string;
  source: string;
  embedLabel: string;
  lastActivity: string | null;
  submittedAt: string | null;
  alreadyLinkedOrderId: string | null;
  journeyOrderSourceCartId: string | null;
  order: ConvertedCartLinkRepairOrderPreview | null;
  canApply: boolean;
  manualReviewMessage: string;
};

const CART_LINK_ORDER_PREVIEW_SELECT = "id, customer, phone, product_name, package_name, amount, currency, status, date, created_at, source_cart_id";

const sourceCartIdFromOrderRow = (order: any): string | null =>
  typeof order?.source_cart_id === "string" && order.source_cart_id.trim()
    ? order.source_cart_id.trim()
    : null;

const orderPreviewFromRow = (order: any): ConvertedCartLinkRepairOrderPreview | null => {
  const id = typeof order?.id === "string" ? order.id : String(order?.id ?? "");
  if (!id) return null;
  return {
    id,
    customer: typeof order.customer === "string" ? order.customer : "",
    phone: typeof order.phone === "string" ? order.phone : "",
    productName: typeof order.product_name === "string" ? order.product_name : "",
    packageName: typeof order.package_name === "string" ? order.package_name : "",
    amount: Number(order.amount ?? 0),
    currency: typeof order.currency === "string" ? order.currency : "NGN",
    status: typeof order.status === "string" ? order.status : "",
    date: typeof order.date === "string" ? order.date : null,
    createdAt: typeof order.created_at === "string" ? order.created_at : null,
    sourceCartId: sourceCartIdFromOrderRow(order)
  };
};

const convertedCartLinkRepairMessage = (
  repairStatus: ConvertedCartLinkRepairStatus,
  orderId: string | null,
  sourceCartId: string | null
) => {
  if (repairStatus === "already_linked") return "This cart is already attached to an order.";
  if (repairStatus === "repairable") return "Exact journey order found and still unlinked.";
  if (repairStatus === "manual_review:no_journey_order_id") {
    return "The cart is converted, but its journey did not save the submitted order number.";
  }
  if (repairStatus === "manual_review:journey_order_missing") {
    return orderId
      ? `The cart journey mentions order #${orderId}, but that order could not be verified in this org.`
      : "The cart journey mentions an order, but it could not be verified.";
  }
  if (repairStatus === "manual_review:order_linked_to_another_cart") {
    return sourceCartId
      ? `Order #${orderId ?? "?"} is already linked to ${sourceCartId}.`
      : `Order #${orderId ?? "?"} is already linked to another cart.`;
  }
  return "Manual review is needed before this cart can be linked.";
};

const submittedOrderIdFromMetadata = (metadata: unknown): string | null => {
  if (!metadata || typeof metadata !== "object") return null;
  const record = metadata as Record<string, unknown>;
  for (const key of ["orderId", "order_id", "linkedOrderId", "linked_order_id"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
};

const summarizeConvertedCartLinkRows = (rows: ConvertedCartLinkRepairRow[]) => {
  const summary = rows.reduce<Record<ConvertedCartLinkRepairStatus, number>>((acc, row) => {
    acc[row.repairStatus] = (acc[row.repairStatus] ?? 0) + 1;
    return acc;
  }, {
    already_linked: 0,
    repairable: 0,
    "manual_review:no_journey_order_id": 0,
    "manual_review:journey_order_missing": 0,
    "manual_review:order_linked_to_another_cart": 0
  });

  return {
    total: rows.length,
    summary,
    repairableCount: summary.repairable ?? 0,
    manualReviewCount:
      (summary["manual_review:no_journey_order_id"] ?? 0) +
      (summary["manual_review:journey_order_missing"] ?? 0) +
      (summary["manual_review:order_linked_to_another_cart"] ?? 0)
  };
};

const buildConvertedCartLinkRepairReport = async (orgId: string) => {
  const { data: carts, error: cartsError } = await supabase
    .from("abandoned_carts")
    .select("id, customer, phone, product_name, package_name, amount, currency, source, embed_label, status, last_activity")
    .eq("org_id", orgId)
    .eq("status", "Converted")
    .order("last_activity", { ascending: false })
    .limit(REPORT_ROW_CEILING);

  if (cartsError) throw cartsError;

  const cartRows = (carts ?? []).filter((cart: any) => typeof cart.id === "string" && cart.id.trim());
  if (cartRows.length === 0) {
    const rows: ConvertedCartLinkRepairRow[] = [];
    return { rows, ...summarizeConvertedCartLinkRows(rows) };
  }

  const cartIds = cartRows.map((cart: any) => cart.id as string);
  const { data: linkedOrders, error: linkedOrdersError } = await supabase
    .from("orders")
    .select(CART_LINK_ORDER_PREVIEW_SELECT).neq("launch_stage", "silent")
    .limit(REPORT_ROW_CEILING)
    .eq("org_id", orgId)
    .in("source_cart_id", cartIds);

  if (linkedOrdersError) throw linkedOrdersError;

  const linkedOrderByCartId = new Map<string, any>();
  for (const order of linkedOrders ?? []) {
    const cartId = typeof order.source_cart_id === "string" ? order.source_cart_id.trim() : "";
    if (!cartId || linkedOrderByCartId.has(cartId)) continue;
    linkedOrderByCartId.set(cartId, order);
  }

  const { data: submittedEvents, error: eventsError } = await supabase
    .from("cart_journey_events")
    .select("cart_id, metadata, created_at")
    .eq("org_id", orgId)
    .in("cart_id", cartIds)
    .eq("event_type", "order_submitted")
    .order("created_at", { ascending: false });

  if (eventsError) throw eventsError;

  const submittedOrderIdByCartId = new Map<string, string>();
  const submittedAtByCartId = new Map<string, string>();
  for (const event of submittedEvents ?? []) {
    const cartId = typeof event.cart_id === "string" ? event.cart_id.trim() : "";
    if (!cartId || submittedOrderIdByCartId.has(cartId)) continue;
    const orderId = submittedOrderIdFromMetadata(event.metadata);
    if (orderId) submittedOrderIdByCartId.set(cartId, orderId);
    if (typeof event.created_at === "string") submittedAtByCartId.set(cartId, event.created_at);
  }

  const submittedOrderIds = Array.from(new Set(Array.from(submittedOrderIdByCartId.values())));
  const submittedOrdersById = new Map<string, any>();
  if (submittedOrderIds.length > 0) {
    const { data: submittedOrders, error: submittedOrdersError } = await supabase
      .from("orders")
      .select(CART_LINK_ORDER_PREVIEW_SELECT).neq("launch_stage", "silent")
      .limit(REPORT_ROW_CEILING)
      .eq("org_id", orgId)
      .in("id", submittedOrderIds);

    if (submittedOrdersError) throw submittedOrdersError;

    for (const order of submittedOrders ?? []) {
      const id = typeof order.id === "string" ? order.id : String(order.id ?? "");
      if (!id) continue;
      submittedOrdersById.set(id, order);
    }
  }

  const rows: ConvertedCartLinkRepairRow[] = cartRows.map((cart: any) => {
    const cartId = cart.id as string;
    const alreadyLinkedOrder = linkedOrderByCartId.get(cartId);
    const orderId = submittedOrderIdByCartId.get(cartId) ?? null;
    const submittedOrder = orderId ? submittedOrdersById.get(orderId) : null;
    const submittedOrderSourceCartId = sourceCartIdFromOrderRow(submittedOrder);

    let repairStatus: ConvertedCartLinkRepairStatus = "repairable";
    if (alreadyLinkedOrder) {
      repairStatus = "already_linked";
    } else if (!orderId) {
      repairStatus = "manual_review:no_journey_order_id";
    } else if (!submittedOrder) {
      repairStatus = "manual_review:journey_order_missing";
    } else if (submittedOrderSourceCartId && submittedOrderSourceCartId !== cartId) {
      repairStatus = "manual_review:order_linked_to_another_cart";
    }

    return {
      cartId,
      orderId,
      repairStatus,
      customer: typeof cart.customer === "string" ? cart.customer : "",
      phone: typeof cart.phone === "string" ? cart.phone : "",
      productName: typeof cart.product_name === "string" ? cart.product_name : "",
      packageName: typeof cart.package_name === "string" ? cart.package_name : "",
      amount: Number(cart.amount ?? 0),
      currency: typeof cart.currency === "string" ? cart.currency : "NGN",
      source: typeof cart.source === "string" ? cart.source : "Website",
      embedLabel: typeof cart.embed_label === "string" ? cart.embed_label : "",
      lastActivity: typeof cart.last_activity === "string" ? cart.last_activity : null,
      submittedAt: submittedAtByCartId.get(cartId) ?? null,
      alreadyLinkedOrderId: alreadyLinkedOrder?.id ? String(alreadyLinkedOrder.id) : null,
      journeyOrderSourceCartId: submittedOrderSourceCartId,
      order: orderPreviewFromRow(alreadyLinkedOrder ?? submittedOrder),
      canApply: repairStatus === "repairable",
      manualReviewMessage: convertedCartLinkRepairMessage(repairStatus, orderId, submittedOrderSourceCartId)
    };
  });

  // Phone fallback: a converted cart whose journey order id can't be verified may
  // still belong to a customer who actually ordered — under a DIFFERENT cart id from
  // the same session (multi-cart re-keying). The order isn't "missing", it just isn't
  // the exact id the journey recorded. Match by normalized phone so these resolve
  // instead of sitting forever as "needs review".
  const normPhone = (p: string) => {
    const digits = (p ?? "").replace(/\D/g, "");
    return digits.length >= 10 ? digits.slice(-10) : digits;
  };
  const unresolved = rows.filter((r) =>
    r.repairStatus === "manual_review:no_journey_order_id" ||
    r.repairStatus === "manual_review:journey_order_missing"
  );
  if (unresolved.length > 0) {
    const { data: phoneOrders } = await supabase
      .from("orders")
      .select(CART_LINK_ORDER_PREVIEW_SELECT).neq("launch_stage", "silent")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      // Was 5,000: with 4,825 orders (31 Oct 2026) the oldest would soon stop
      // being matched. Same ceiling as the reports.
      .limit(REPORT_ROW_CEILING);

    const orderByPhone = new Map<string, any>();
    for (const order of phoneOrders ?? []) {
      const key = normPhone(typeof order.phone === "string" ? order.phone : "");
      if (!key || orderByPhone.has(key)) continue; // first = most recent (ordered desc)
      orderByPhone.set(key, order);
    }

    for (const row of unresolved) {
      const match = orderByPhone.get(normPhone(row.phone));
      if (!match) continue;
      const matchSourceCart = sourceCartIdFromOrderRow(match);
      row.repairStatus = "already_linked";
      row.canApply = false;
      row.order = orderPreviewFromRow(match);
      row.alreadyLinkedOrderId = String(match.id);
      row.manualReviewMessage = `Customer ordered as #${match.id}${matchSourceCart && matchSourceCart !== row.cartId ? ` (recorded under ${matchSourceCart})` : ""} — verified by phone, no action needed.`;
    }
  }

  return { rows, ...summarizeConvertedCartLinkRows(rows) };
};

const LIVE_PULSE_EVENT_TYPES = new Set([
  "form_opened",
  "first_interaction",
  "package_selected",
  "state_selected",
  "additional_item_preview_opened",
  "additional_item_added",
  "additional_item_removed",
  "submit_attempted",
  "submit_blocked_missing_name",
  "submit_blocked_missing_phone",
  "submit_blocked_invalid_phone",
  "submit_blocked_missing_whatsapp",
  "submit_blocked_invalid_whatsapp",
  "submit_blocked_missing_address",
  "submit_blocked_missing_city",
  "submit_blocked_missing_state",
  "submit_blocked_missing_delivery",
  "submit_blocked_missing_confirmation",
  "submit_blocked_missing_commitment",
  "order_submitted",
  "redirect_triggered",
  "form_exited"
]);

const PULSE_FEED_EVENT_TYPES = new Set([
  "form_opened",
  "first_interaction",
  "submit_attempted",
  "order_submitted",
  "redirect_triggered"
]);
const PULSE_METRIC_EVENT_TYPES = [
  "form_opened",
  "first_interaction",
  "submit_attempted",
  "order_submitted",
  "redirect_triggered"
] as const;
const PULSE_METRIC_EVENT_TYPE_SET = new Set<string>(PULSE_METRIC_EVENT_TYPES);
const LIVE_PULSE_EVENT_SELECT = "id, cart_id, product_id, package_id, event_type, metadata, created_at";
const LIVE_PULSE_CACHE_TTL_MS = 20_000;
const livePulseCache = new Map<string, { expiresAt: number; payload: unknown }>();
const pruneLivePulseCache = () => {
  if (livePulseCache.size < 250) return;
  const now = Date.now();
  for (const [key, value] of livePulseCache.entries()) {
    if (value.expiresAt <= now) livePulseCache.delete(key);
  }
};

const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const lagosTodayDateKey = () => new Date(Date.now() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);

const lagosDateKeyToRange = (dateKey: string) => {
  if (!DATE_KEY_RE.test(dateKey)) return null;
  const [year, month, day] = dateKey.split("-").map((value) => Number(value));
  if (!year || !month || !day) return null;
  const startUtcMs = Date.UTC(year, month - 1, day) - LAGOS_OFFSET_MS;
  return {
    startIso: new Date(startUtcMs).toISOString(),
    endExclusiveIso: new Date(startUtcMs + 24 * 60 * 60 * 1000).toISOString()
  };
};

const lagosDateRangeToBounds = (dateFrom?: string, dateTo?: string) => {
  const normalizedFrom = typeof dateFrom === "string" && DATE_KEY_RE.test(dateFrom) ? dateFrom : lagosTodayDateKey();
  const normalizedTo = typeof dateTo === "string" && DATE_KEY_RE.test(dateTo) ? dateTo : normalizedFrom;
  const dateStart = normalizedFrom <= normalizedTo ? normalizedFrom : normalizedTo;
  const dateEnd = normalizedFrom <= normalizedTo ? normalizedTo : normalizedFrom;
  const startRange = lagosDateKeyToRange(dateStart);
  const endRange = lagosDateKeyToRange(dateEnd);
  if (!startRange || !endRange) {
    const today = lagosTodayDateKey();
    const fallback = lagosDateKeyToRange(today)!;
    return { dateFrom: today, dateTo: today, startIso: fallback.startIso, endExclusiveIso: fallback.endExclusiveIso };
  }
  return {
    dateFrom: dateStart,
    dateTo: dateEnd,
    startIso: startRange.startIso,
    endExclusiveIso: endRange.endExclusiveIso
  };
};

const normalizeEditableCreatedAt = (value: string) => {
  const trimmed = value.trim();
  const parsed = new Date(trimmed);
  if (!trimmed || Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
};

const normalizePulseSource = (value: unknown) => {
  if (typeof value !== "string" || !value.trim()) return "Unknown";
  return value.trim();
};

const normalizePulseProductName = (value: unknown) => {
  if (typeof value !== "string" || !value.trim()) return "";
  return value.trim();
};

const resolvePulseEmbedLabel = (embedLabelValue: unknown, productNameValue: unknown) => {
  if (typeof embedLabelValue === "string" && embedLabelValue.trim()) {
    return embedLabelValue.trim();
  }
  const productName = normalizePulseProductName(productNameValue);
  if (productName) {
    return `Unlabelled · ${productName}`;
  }
  return "Unlabelled embed";
};

const isInteractionEvent = (eventType: string) =>
  eventType === "first_interaction"
  || eventType === "package_selected"
  || eventType === "tier_switched"
  || eventType === "state_selected"
  || eventType === "additional_item_preview_opened"
  || eventType === "additional_item_added"
  || eventType === "additional_item_removed"
  || eventType === "image_viewed"
  || eventType === "field_hesitated"
  || eventType === "submit_idle"
  || eventType === "back_button_pressed"
  || eventType === "submit_attempted"
  || eventType.startsWith("submit_blocked_");

// DB enum only allows: Open abandoned | Assigned | Contacted | Converted | Lost.
// Frontend draft states ("In progress", "Abandoned") are coerced to "Open abandoned".
router.post("/", async (req, res) => {
  const parsed = CartUpsertSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }
  const d = parsed.data;

  const row = {
    id:           d.id,
    org_id:       req.user!.orgId,
    customer:     d.customer ?? "Partial lead",
    phone:        d.phone,
    whatsapp:     d.whatsapp ?? null,
    email:        d.email?.trim() || null,
    address:      d.address?.trim() || null,
    city:         d.city ?? null,
    state:        tidyOrderState(d.state ?? null),
    product_id:   d.productId ?? null,
    package_id:   d.packageId ?? null,
    product_name: d.productName,
    package_name: d.packageName,
    amount:       d.amount,
    currency:     d.currency,
    source:       d.source ?? "Website",
    embed_label:  (d.embedLabel ?? "").trim().slice(0, 120) || null,
    preferred_delivery: d.preferredDelivery?.trim() || null,
    capture_payload:
      d.capturePayload && typeof d.capturePayload === "object" && !Array.isArray(d.capturePayload)
        ? d.capturePayload
        : {},
    last_activity: new Date().toISOString()
  };

  // Insert if new, update fields (preserve original status / created_at) if it
  // already exists for this org.
  const { data: existing } = await supabase
    .from("abandoned_carts")
    .select("id, status")
    .eq("id", d.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();

  const { data: existingOrder } = await supabase
    .from("orders")
    .select("id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("org_id", req.user!.orgId)
    .eq("source_cart_id", d.id)
    .maybeSingle();

  if (existingOrder) {
    if (existing && (existing.status !== "Converted" || row.embed_label)) {
      const convertedUpdate: Record<string, unknown> = { status: "Converted", last_activity: new Date().toISOString() };
      if (row.embed_label) convertedUpdate.embed_label = row.embed_label;
      await supabase
        .from("abandoned_carts")
        .update(convertedUpdate)
        .eq("id", d.id)
        .eq("org_id", req.user!.orgId);
    }
    res.status(200).json({ id: d.id, ignored: true, converted: true, orderId: existingOrder.id });
    return;
  }

  if (existing) {
    const { data, error } = await supabase
      .from("abandoned_carts")
      .update(row)
      .eq("id", d.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
    return;
  }

  const { data, error } = await supabase
    .from("abandoned_carts")
    .insert({ ...row, status: "Open abandoned" })
    .select()
    .single();
  if (error) { res.status(500).json({ error: error.message }); return; }
  void notifyNewAbandonedCart(req.user!.orgId, {
    id: data.id,
    customer: data.customer ?? "Partial lead",
    phone: data.phone,
    product_name: data.product_name ?? "your requested item",
    package_name: data.package_name ?? null,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? "NGN",
    source: data.source ?? "Website"
  });
  res.status(201).json(data);
});

// ── POST /api/carts/journey-bulk ───────────────────────
// Returns grouped journey timelines for multiple carts at once. Useful for
// abandoned-cart analytics and rep follow-up hints without opening each cart.
router.post("/journey-bulk", async (req, res) => {
  const parsed = JourneyBulkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }

  const requestedIds = Array.from(new Set(parsed.data.cartIds.map((id) => id.trim()).filter(Boolean)));
  if (requestedIds.length === 0) {
    res.json({});
    return;
  }

  let allowedCartQuery = supabase
    .from("abandoned_carts")
    .select("id")
    .limit(REPORT_ROW_CEILING)
    .eq("org_id", req.user!.orgId)
    .in("id", requestedIds);

  if (scopeOf(req).role === "Sales Rep") {
    allowedCartQuery = allowedCartQuery.eq("assigned_rep_id", scopeOf(req).id);
  }

  const { data: allowedCarts, error: cartError } = await allowedCartQuery;
  if (cartError) {
    res.status(500).json({ error: cartError.message });
    return;
  }

  const allowedIds = (allowedCarts ?? [])
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (allowedIds.length === 0) {
    res.json({});
    return;
  }

  const events: any[] = [];
  const EVENT_PAGE_SIZE = 1000;
  for (let from = 0; ; from += EVENT_PAGE_SIZE) {
    let eventsQuery = supabase
      .from("cart_journey_events")
      .select("id, cart_id, product_id, package_id, state, event_type, companion_product_id, companion_package_id, metadata, created_at")
      .eq("org_id", req.user!.orgId)
      .in("cart_id", allowedIds)
      .order("created_at", { ascending: true })
      .range(from, from + EVENT_PAGE_SIZE - 1);
    if (parsed.data.createdAfter) {
      // Include the boundary and deduplicate by id so same-time events are not lost.
      eventsQuery = eventsQuery.gte("created_at", parsed.data.createdAfter);
    }
    const { data: batch, error } = await eventsQuery;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    events.push(...(batch ?? []));
    if (!batch || batch.length < EVENT_PAGE_SIZE) break;
  }

  const responseEvents = parsed.data.snapshot
    ? compactCartJourneyEventsForAnalytics(events)
    : events;
  const grouped = Object.fromEntries(allowedIds.map((id) => [id, [] as any[]]));
  for (const event of responseEvents) {
    const cartId = typeof event.cart_id === "string" ? event.cart_id : "";
    if (!cartId || !grouped[cartId]) continue;
    grouped[cartId].push(event);
  }

  res.json(grouped);
});

// ── Converted cart link repair ───────────────────────────
// Owner/Admin-only safety tool: backfills source_cart_id for converted carts
// only when the cart journey recorded the exact submitted order id and that
// order is still unlinked. Ambiguous rows are reported for manual review.
router.get("/converted-link-repairs", requireRole("Owner", "Admin"), async (req, res) => {
  try {
    const report = await buildConvertedCartLinkRepairReport(req.user!.orgId);
    res.json(report);
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not scan converted cart links." });
  }
});

router.post("/converted-link-repairs/apply", requireRole("Owner", "Admin"), async (req, res) => {
  try {
    const before = await buildConvertedCartLinkRepairReport(req.user!.orgId);
    const repairableRows = before.rows.filter((row) => row.repairStatus === "repairable" && row.orderId);
    const repaired: { cartId: string; orderId: string }[] = [];

    for (const row of repairableRows) {
      const { data, error } = await supabase
        .from("orders")
        .update({ source_cart_id: row.cartId })
        .eq("org_id", req.user!.orgId)
        .eq("id", row.orderId)
        .is("source_cart_id", null)
        .select("id, source_cart_id");

      if (error) throw error;

      const updatedOrder = (data ?? [])[0];
      if (updatedOrder?.id) {
        repaired.push({ cartId: row.cartId, orderId: String(updatedOrder.id) });
      }
    }

    const report = await buildConvertedCartLinkRepairReport(req.user!.orgId);
    res.json({ repaired, repairedCount: repaired.length, report });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not repair converted cart links." });
  }
});

router.post("/converted-link-repairs/apply-one", requireRole("Owner", "Admin"), async (req, res) => {
  const parsed = ConvertedCartLinkRepairOneSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }

  const cartId = parsed.data.cartId.trim();
  const orderId = parsed.data.orderId.trim();

  try {
    const { data: cart, error: cartError } = await supabase
      .from("abandoned_carts")
      .select("id, status")
      .eq("org_id", req.user!.orgId)
      .eq("id", cartId)
      .maybeSingle();

    if (cartError) throw cartError;
    if (!cart) {
      res.status(404).json({ error: "Cart not found in this organization." });
      return;
    }
    if (cart.status !== "Converted") {
      res.status(409).json({ error: "Only converted carts can be linked to a finished order." });
      return;
    }

    const { data: alreadyLinkedOrders, error: alreadyLinkedError } = await supabase
      .from("orders")
      .select("id, source_cart_id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("org_id", req.user!.orgId)
      .eq("source_cart_id", cartId);

    if (alreadyLinkedError) throw alreadyLinkedError;
    const conflictingCartOrder = (alreadyLinkedOrders ?? []).find((order: any) => String(order.id) !== orderId);
    if (conflictingCartOrder) {
      res.status(409).json({ error: `This cart is already linked to order #${conflictingCartOrder.id}.` });
      return;
    }

    const { data: journeyRows, error: journeyError } = await supabase
      .from("cart_journey_events")
      .select("metadata")
      .eq("org_id", req.user!.orgId)
      .eq("cart_id", cartId)
      .eq("event_type", "order_submitted")
      .order("created_at", { ascending: false })
      .limit(1);

    if (journeyError) throw journeyError;
    const journeyOrderId = submittedOrderIdFromMetadata((journeyRows ?? [])[0]?.metadata);
    if (!journeyOrderId) {
      res.status(409).json({ error: "This cart did not save a submitted order number, so it needs manual order matching." });
      return;
    }
    if (String(journeyOrderId) !== String(orderId)) {
      res.status(409).json({ error: `This cart points to order #${journeyOrderId}, not #${orderId}. Refresh and review again.` });
      return;
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select(CART_LINK_ORDER_PREVIEW_SELECT).neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("org_id", req.user!.orgId)
      .eq("id", orderId)
      .maybeSingle();

    if (orderError) throw orderError;
    if (!order) {
      res.status(404).json({ error: `Order #${orderId} could not be found in this organization.` });
      return;
    }

    const existingOrderCartId = sourceCartIdFromOrderRow(order);
    if (existingOrderCartId && existingOrderCartId !== cartId) {
      res.status(409).json({ error: `Order #${orderId} is already linked to ${existingOrderCartId}.` });
      return;
    }

    const repaired: { cartId: string; orderId: string }[] = [];
    if (!existingOrderCartId) {
      const { data: updatedRows, error: updateError } = await supabase
        .from("orders")
        .update({ source_cart_id: cartId })
        .eq("org_id", req.user!.orgId)
        .eq("id", orderId)
        .is("source_cart_id", null)
        .select("id, source_cart_id");

      if (updateError) throw updateError;
      const updatedOrder = (updatedRows ?? [])[0];
      if (!updatedOrder?.id) {
        res.status(409).json({ error: "The order link changed while reviewing. Please scan again." });
        return;
      }
      repaired.push({ cartId, orderId: String(updatedOrder.id) });
    }

    const report = await buildConvertedCartLinkRepairReport(req.user!.orgId);
    res.json({ repaired, repairedCount: repaired.length, report });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not repair this converted cart link." });
  }
});

// ── GET /api/carts/live-pulse ───────────────────────────
// Live health view for customer-facing order forms. Uses cart journey events
// so owners/admins can see views, clicks, submits, redirects, and last-seen
// timestamps without refreshing the whole page.
router.get("/live-pulse", requireRole("Owner", "Admin"), async (req, res) => {
  const rawProductIds = typeof req.query.productIds === "string" ? req.query.productIds : "";
  const productIds = Array.from(
    new Set(
      rawProductIds
        .split(",")
        .map((id) => id.trim())
        .filter((id) => /^[0-9a-fA-F-]{36}$/.test(id))
    )
  ).slice(0, 50).sort();
  const rawEmbedLabels = typeof req.query.embedLabels === "string" ? req.query.embedLabels : "";
  const embedLabels = Array.from(
    new Set(
      rawEmbedLabels
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
        .map((value) => value.slice(0, 120))
    )
  ).slice(0, 50).sort();
  const activeWindowMinutes = Math.max(
    3,
    Math.min(
      30,
      Number.isFinite(Number(req.query.activeWindowMinutes))
        ? Math.round(Number(req.query.activeWindowMinutes))
        : 10
    )
  );
  const selectedRange = lagosDateRangeToBounds(
    typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined,
    typeof req.query.dateTo === "string" ? req.query.dateTo : undefined
  );
  const activeSinceIso = new Date(Date.now() - activeWindowMinutes * 60 * 1000).toISOString();
  const recentSinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const cacheKey = JSON.stringify({
    orgId: req.user!.orgId,
    activeWindowMinutes,
    dateFrom: selectedRange.dateFrom,
    dateTo: selectedRange.dateTo,
    productIds,
    embedLabels
  });
  pruneLivePulseCache();
  const cached = livePulseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader("Cache-Control", "private, max-age=20");
    res.setHeader("X-Protohub-Cache", "HIT");
    res.json(cached.payload);
    return;
  }
  livePulseCache.delete(cacheKey);

  let rangeFeedQuery = supabase
    .from("cart_journey_events")
    .select(LIVE_PULSE_EVENT_SELECT)
    .eq("org_id", req.user!.orgId)
    .gte("created_at", selectedRange.startIso)
    .lt("created_at", selectedRange.endExclusiveIso)
    .in("event_type", [...PULSE_FEED_EVENT_TYPES])
    .order("created_at", { ascending: false })
    .limit(250);
  let liveWindowQuery = supabase
    .from("cart_journey_events")
    .select(LIVE_PULSE_EVENT_SELECT)
    .eq("org_id", req.user!.orgId)
    .gte("created_at", recentSinceIso)
    .in("event_type", [...LIVE_PULSE_EVENT_TYPES])
    .order("created_at", { ascending: false })
    .limit(250);

  if (productIds.length > 0) {
    rangeFeedQuery = rangeFeedQuery.in("product_id", productIds);
    liveWindowQuery = liveWindowQuery.in("product_id", productIds);
  }

  // ⚠️ PAGED, NOT CEILINGED. cart_journey_events holds ~72,800 rows on a
  // 30-day retention and pulse events run ~1,500/day, so any multi-day
  // selection passes a single response's cap. A .limit() cannot save it:
  // PostgREST enforces its OWN max-rows and truncates with no error, which is
  // how the day view undercounted behind a .limit(10000) that only ever
  // returned 1,000 - "viewed today" short, "last seen at" stuck ~1h into the
  // day. Both range reads walk .range() windows instead.
  const loadPagedRangeEvents = async (eventTypes: Iterable<string>) => {
    const allEvents: any[] = [];
    // ⚠️ Page size stays 1,000: it is the safe floor under ANY max-rows
    // setting. A larger page returns short under a lower cap, and the
    // short-page check below would read that as "last page" and stop early -
    // reintroducing the same silent truncation this loop exists to prevent.
    const pageSize = 1000;
    // 30 days at current volume is ~46,500 pulse events. Headroom above that
    // rather than clipping the widest range the picker can select.
    const maxRows = 80000;
    for (let from = 0; from < maxRows; from += pageSize) {
      let pageQuery = supabase
        .from("cart_journey_events")
        .select(LIVE_PULSE_EVENT_SELECT)
        .eq("org_id", req.user!.orgId)
        .gte("created_at", selectedRange.startIso)
        .lt("created_at", selectedRange.endExclusiveIso)
        .in("event_type", [...eventTypes])
        .order("created_at", { ascending: true })
        // ⚠️ Tie-break. created_at alone repeats or skips rows across page
        // boundaries when events share a timestamp, which turns one silent
        // truncation into a subtler one.
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);
      if (productIds.length > 0) {
        pageQuery = pageQuery.in("product_id", productIds);
      }
      const { data, error } = await pageQuery;
      if (error) return { data: allEvents, error };
      const page = data ?? [];
      allEvents.push(...page);
      if (page.length < pageSize) return { data: allEvents, error: null };
    }
    return { data: allEvents, error: null };
  };

  const [
    { data: rangeEvents, error: rangeError },
    { data: rangeFeedEvents, error: rangeFeedError },
    { data: liveWindowEvents, error: liveWindowError },
    { data: metricEvents, error: metricError }
  ] = await Promise.all([
    loadPagedRangeEvents(LIVE_PULSE_EVENT_TYPES),
    rangeFeedQuery,
    liveWindowQuery,
    loadPagedRangeEvents(PULSE_METRIC_EVENT_TYPES)
  ]);

  if (rangeError || rangeFeedError || liveWindowError || metricError) {
    res.status(500).json({ error: rangeError?.message ?? rangeFeedError?.message ?? liveWindowError?.message ?? metricError?.message ?? "Could not load live pulse." });
    return;
  }

  const combinedCartIds = Array.from(
    new Set(
      [...(rangeEvents ?? []), ...(rangeFeedEvents ?? []), ...(liveWindowEvents ?? []), ...(metricEvents ?? [])]
        .map((event) => (typeof event.cart_id === "string" ? event.cart_id.trim() : ""))
        .filter(Boolean)
    )
  );

  let cartRows: any[] = [];
  if (combinedCartIds.length > 0) {
    const cartLookupBatchSize = 100;
    for (let index = 0; index < combinedCartIds.length; index += cartLookupBatchSize) {
      const cartIdBatch = combinedCartIds.slice(index, index + cartLookupBatchSize);
      let cartRes: any = await supabase
        .from("abandoned_carts")
        .select("id, source, product_name, package_name, last_activity, embed_label")
        .limit(REPORT_ROW_CEILING)
        .eq("org_id", req.user!.orgId)
        .in("id", cartIdBatch);
      if (cartRes.error && (cartRes.error.code === "42703" || /embed_label/i.test(cartRes.error.message ?? ""))) {
        cartRes = await supabase
          .from("abandoned_carts")
          .select("id, source, product_name, package_name, last_activity")
          .limit(REPORT_ROW_CEILING)
          .eq("org_id", req.user!.orgId)
          .in("id", cartIdBatch);
      }
      if (cartRes.error) {
        res.status(500).json({ error: cartRes.error.message });
        return;
      }
      cartRows.push(...(cartRes.data ?? []));
    }
  }

  const cartById = new Map(cartRows.map((row) => [row.id, row]));
  const eventMetadata = (event: any): Record<string, unknown> =>
    event?.metadata && typeof event.metadata === "object"
      ? event.metadata as Record<string, unknown>
      : {};
  const sourceQualityScore = (source: string) => {
    const normalized = source.trim().toLowerCase();
    if (!normalized || normalized === "unknown") return 0;
    if (normalized === "website" || normalized === "direct") return 1;
    return 2;
  };
  const sourceEventPriority = (eventType: string) => {
    if (eventType === "order_submitted") return 4;
    if (eventType === "submit_attempted") return 3;
    if (eventType === "form_opened") return 2;
    if (eventType === "first_interaction") return 1;
    return 0;
  };
  const canonicalSourceByCart = new Map<string, { source: string; score: number; createdAt: string }>();
  const considerCanonicalSource = (event: any) => {
    const cartId = typeof event?.cart_id === "string" ? event.cart_id.trim() : "";
    if (!cartId) return;
    const metadata = eventMetadata(event);
    const cartRow = cartById.get(cartId);
    const source = normalizePulseSource(metadata.source ?? cartRow?.source);
    const eventType = String(event?.event_type ?? "");
    const createdAt = typeof event?.created_at === "string" ? event.created_at : "";
    const score = sourceEventPriority(eventType) * 10 + sourceQualityScore(source);
    const current = canonicalSourceByCart.get(cartId);
    if (!current || score > current.score || (score === current.score && createdAt > current.createdAt)) {
      canonicalSourceByCart.set(cartId, { source, score, createdAt });
    }
  };
  [...(rangeEvents ?? []), ...(rangeFeedEvents ?? []), ...(liveWindowEvents ?? []), ...(metricEvents ?? [])].forEach(considerCanonicalSource);
  const pulseSourceForEvent = (event: any) => {
    const cartId = typeof event?.cart_id === "string" ? event.cart_id.trim() : "";
    if (cartId && canonicalSourceByCart.has(cartId)) {
      return canonicalSourceByCart.get(cartId)!.source;
    }
    const metadata = eventMetadata(event);
    const cartRow = cartId ? cartById.get(cartId) : undefined;
    return normalizePulseSource(metadata.source ?? cartRow?.source);
  };
  const rangeByCart = new Map<string, any[]>();
  const liveByCart = new Map<string, any[]>();

  for (const event of rangeEvents ?? []) {
    if (!LIVE_PULSE_EVENT_TYPES.has(String(event.event_type ?? ""))) continue;
    const cartId = typeof event.cart_id === "string" ? event.cart_id.trim() : "";
    if (!cartId) continue;
    const metadata = eventMetadata(event);
    const cartRow = cartById.get(cartId);
    const embedLabel = resolvePulseEmbedLabel(
      metadata.embedLabel ?? cartRow?.embed_label,
      metadata.productName ?? cartRow?.product_name
    );
    if (embedLabels.length > 0 && !embedLabels.includes(embedLabel)) continue;
    const bucket = rangeByCart.get(cartId) ?? [];
    bucket.push(event);
    rangeByCart.set(cartId, bucket);
  }

  for (const event of [...(liveWindowEvents ?? [])].reverse()) {
    if (!LIVE_PULSE_EVENT_TYPES.has(String(event.event_type ?? ""))) continue;
    const cartId = typeof event.cart_id === "string" ? event.cart_id.trim() : "";
    if (!cartId) continue;
    const metadata = eventMetadata(event);
    const cartRow = cartById.get(cartId);
    const embedLabel = resolvePulseEmbedLabel(
      metadata.embedLabel ?? cartRow?.embed_label,
      metadata.productName ?? cartRow?.product_name
    );
    if (embedLabels.length > 0 && !embedLabels.includes(embedLabel)) continue;
    const bucket = liveByCart.get(cartId) ?? [];
    bucket.push(event);
    liveByCart.set(cartId, bucket);
  }

  const sourceStats = new Map<string, { source: string; viewed: number; interacted: number; submitted: number; lastSeenAt: string | null }>();
  const embedStats = new Map<string, { embedLabel: string; viewed: number; interacted: number; submitted: number; lastSeenAt: string | null }>();
  const touchSourceAndEmbedLastSeen = (event: any) => {
    const createdAt = typeof event?.created_at === "string" ? event.created_at : null;
    if (!createdAt || createdAt < selectedRange.startIso || createdAt >= selectedRange.endExclusiveIso) return;

    const cartId = typeof event?.cart_id === "string" ? event.cart_id.trim() : "";
    const metadata = eventMetadata(event);
    const cartRow = cartId ? cartById.get(cartId) : undefined;
    const source = pulseSourceForEvent(event);
    const embedLabel = resolvePulseEmbedLabel(
      metadata.embedLabel ?? cartRow?.embed_label,
      metadata.productName ?? cartRow?.product_name
    );
    if (embedLabels.length > 0 && !embedLabels.includes(embedLabel)) return;

    const sourceBucket = sourceStats.get(source) ?? { source, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };
    if (!sourceBucket.lastSeenAt || createdAt > sourceBucket.lastSeenAt) {
      sourceBucket.lastSeenAt = createdAt;
      sourceStats.set(source, sourceBucket);
    }

    const embedBucket = embedStats.get(embedLabel) ?? { embedLabel, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };
    if (!embedBucket.lastSeenAt || createdAt > embedBucket.lastSeenAt) {
      embedBucket.lastSeenAt = createdAt;
      embedStats.set(embedLabel, embedBucket);
    }
  };
  const pulseFeed = [...(rangeFeedEvents ?? [])]
    .filter((event) => PULSE_FEED_EVENT_TYPES.has(String(event.event_type ?? "")))
    .filter((event) => {
      if (embedLabels.length === 0) return true;
      const cartId = typeof event.cart_id === "string" ? event.cart_id.trim() : "";
      const metadata = eventMetadata(event);
      const cartRow = cartById.get(cartId);
      const embedLabel = resolvePulseEmbedLabel(
        metadata.embedLabel ?? cartRow?.embed_label,
        metadata.productName ?? cartRow?.product_name
      );
      return embedLabels.includes(embedLabel);
    })
    .slice(0, 12)
    .map((event) => {
      const cartId = typeof event.cart_id === "string" ? event.cart_id.trim() : "";
      const metadata = eventMetadata(event);
      const cartRow = cartById.get(cartId);
      const source = pulseSourceForEvent(event);
      const embedLabel = resolvePulseEmbedLabel(
        metadata.embedLabel ?? cartRow?.embed_label,
        metadata.productName ?? cartRow?.product_name
      );
      return {
        cartId,
        eventType: String(event.event_type ?? ""),
        source,
        embedLabel,
        productName: typeof metadata.productName === "string" && metadata.productName.trim()
          ? metadata.productName.trim()
          : (cartRow?.product_name ?? "Order form"),
        packageName: typeof metadata.packageName === "string" && metadata.packageName.trim()
          ? metadata.packageName.trim()
          : (cartRow?.package_name ?? null),
        createdAt: event.created_at
      };
    });

  const summary = {
    activeNow: 0,
    viewedToday: 0,
    interactedToday: 0,
    submitAttemptsToday: 0,
    conversionsToday: 0,
    redirectsToday: 0,
    viewedLiveWindow: 0,
    interactedLiveWindow: 0,
    submitAttemptsLiveWindow: 0,
    conversionsLiveWindow: 0,
    redirectsLiveWindow: 0,
    interactionRate: 0,
    submitRate: 0,
    conversionRate: 0,
    lastViewedAt: null as string | null,
    lastInteractionAt: null as string | null,
    lastSubmitAttemptAt: null as string | null,
    lastConversionAt: null as string | null,
    lastRedirectAt: null as string | null
  };
  const recountPulseMetricEvents = () => {
    const countedEventIds = new Set<string>();
    const convertedOrderKeys = new Set<string>();
    const metricCartStates = new Map<string, {
      source: string;
      embedLabel: string;
      hasView: boolean;
      hasInteraction: boolean;
      hasSubmitLike: boolean;
      latestSeenAt: string | null;
    }>();
    summary.viewedToday = 0;
    summary.interactedToday = 0;
    summary.submitAttemptsToday = 0;
    summary.conversionsToday = 0;
    summary.redirectsToday = 0;
    summary.lastViewedAt = null;
    summary.lastInteractionAt = null;
    summary.lastSubmitAttemptAt = null;
    summary.lastConversionAt = null;
    summary.lastRedirectAt = null;
    sourceStats.clear();
    embedStats.clear();

    for (const event of metricEvents ?? []) {
      const eventType = String(event?.event_type ?? "");
      const createdAt = typeof event?.created_at === "string" ? event.created_at : null;
      if (!createdAt || createdAt < selectedRange.startIso || createdAt >= selectedRange.endExclusiveIso) continue;
      if (!PULSE_METRIC_EVENT_TYPE_SET.has(eventType)) continue;

      const cartId = typeof event?.cart_id === "string" ? event.cart_id.trim() : "";
      const eventId = typeof event?.id === "string" ? event.id : "";
      const dedupeKey = eventId || `${cartId}:${eventType}:${createdAt}`;
      if (countedEventIds.has(dedupeKey)) continue;
      countedEventIds.add(dedupeKey);

      const metadata = eventMetadata(event);
      const cartRow = cartId ? cartById.get(cartId) : undefined;
      const source = pulseSourceForEvent(event);
      const embedLabel = resolvePulseEmbedLabel(
        metadata.embedLabel ?? cartRow?.embed_label,
        metadata.productName ?? cartRow?.product_name
      );
      if (embedLabels.length > 0 && !embedLabels.includes(embedLabel)) continue;

      const sourceBucket = sourceStats.get(source) ?? { source, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };
      const embedBucket = embedStats.get(embedLabel) ?? { embedLabel, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };
      if (!sourceBucket.lastSeenAt || createdAt > sourceBucket.lastSeenAt) {
        sourceBucket.lastSeenAt = createdAt;
      }
      if (!embedBucket.lastSeenAt || createdAt > embedBucket.lastSeenAt) {
        embedBucket.lastSeenAt = createdAt;
      }
      if (cartId) {
        const metricCartState = metricCartStates.get(cartId) ?? {
          source,
          embedLabel,
          hasView: false,
          hasInteraction: false,
          hasSubmitLike: false,
          latestSeenAt: null as string | null
        };
        metricCartState.source = source;
        metricCartState.embedLabel = embedLabel;
        metricCartState.latestSeenAt = !metricCartState.latestSeenAt || createdAt > metricCartState.latestSeenAt ? createdAt : metricCartState.latestSeenAt;
        if (eventType === "form_opened") metricCartState.hasView = true;
        if (eventType === "first_interaction") metricCartState.hasInteraction = true;
        if (eventType === "submit_attempted" || eventType === "order_submitted") metricCartState.hasSubmitLike = true;
        metricCartStates.set(cartId, metricCartState);
      }

      if (eventType === "form_opened") {
        summary.viewedToday += 1;
        sourceBucket.viewed += 1;
        embedBucket.viewed += 1;
        summary.lastViewedAt = !summary.lastViewedAt || createdAt > summary.lastViewedAt ? createdAt : summary.lastViewedAt;
      }
      if (eventType === "first_interaction") {
        summary.interactedToday += 1;
        sourceBucket.interacted += 1;
        embedBucket.interacted += 1;
        summary.lastInteractionAt = !summary.lastInteractionAt || createdAt > summary.lastInteractionAt ? createdAt : summary.lastInteractionAt;
      }
      if (eventType === "submit_attempted") {
        summary.submitAttemptsToday += 1;
        summary.lastSubmitAttemptAt = !summary.lastSubmitAttemptAt || createdAt > summary.lastSubmitAttemptAt ? createdAt : summary.lastSubmitAttemptAt;
      }
      if (eventType === "order_submitted") {
        // Count DISTINCT orders, not raw order_submitted events. The form can log
        // order_submitted more than once for the SAME order (network retry,
        // outage re-send, upsell accept), which previously inflated "Orders"
        // above the submit-tries / redirects counts (an impossible funnel).
        // Dedupe on the order id (then cart id) so one order = one conversion.
        const orderKey = String(
          (metadata as Record<string, unknown>).orderId
            ?? (metadata as Record<string, unknown>).order_id
            ?? cartId
            ?? eventId
            ?? ""
        ).trim();
        if (orderKey && !convertedOrderKeys.has(orderKey)) {
          convertedOrderKeys.add(orderKey);
          summary.conversionsToday += 1;
          sourceBucket.submitted += 1;
          embedBucket.submitted += 1;
        }
        summary.lastConversionAt = !summary.lastConversionAt || createdAt > summary.lastConversionAt ? createdAt : summary.lastConversionAt;
      }
      if (eventType === "redirect_triggered") {
        summary.redirectsToday += 1;
        summary.lastRedirectAt = !summary.lastRedirectAt || createdAt > summary.lastRedirectAt ? createdAt : summary.lastRedirectAt;
      }

      sourceStats.set(source, sourceBucket);
      embedStats.set(embedLabel, embedBucket);
    }

    // Some embeds, ad browsers, and cached landing pages can miss the early
    // browser pulse while the backend still receives the final order. Keep the
    // funnel truthful at source level: a cart with an interaction/submit/order
    // necessarily had at least one view, and a cart with a submit/order
    // necessarily had at least one interaction.
    for (const metricCartState of metricCartStates.values()) {
      const sourceBucket = sourceStats.get(metricCartState.source) ?? {
        source: metricCartState.source,
        viewed: 0,
        interacted: 0,
        submitted: 0,
        lastSeenAt: metricCartState.latestSeenAt
      };
      const embedBucket = embedStats.get(metricCartState.embedLabel) ?? {
        embedLabel: metricCartState.embedLabel,
        viewed: 0,
        interacted: 0,
        submitted: 0,
        lastSeenAt: metricCartState.latestSeenAt
      };
      if (metricCartState.latestSeenAt && (!sourceBucket.lastSeenAt || metricCartState.latestSeenAt > sourceBucket.lastSeenAt)) {
        sourceBucket.lastSeenAt = metricCartState.latestSeenAt;
      }
      if (metricCartState.latestSeenAt && (!embedBucket.lastSeenAt || metricCartState.latestSeenAt > embedBucket.lastSeenAt)) {
        embedBucket.lastSeenAt = metricCartState.latestSeenAt;
      }
      if ((metricCartState.hasInteraction || metricCartState.hasSubmitLike) && !metricCartState.hasView) {
        summary.viewedToday += 1;
        sourceBucket.viewed += 1;
        embedBucket.viewed += 1;
        summary.lastViewedAt = metricCartState.latestSeenAt && (!summary.lastViewedAt || metricCartState.latestSeenAt > summary.lastViewedAt)
          ? metricCartState.latestSeenAt
          : summary.lastViewedAt;
      }
      if (metricCartState.hasSubmitLike && !metricCartState.hasInteraction) {
        summary.interactedToday += 1;
        sourceBucket.interacted += 1;
        embedBucket.interacted += 1;
        summary.lastInteractionAt = metricCartState.latestSeenAt && (!summary.lastInteractionAt || metricCartState.latestSeenAt > summary.lastInteractionAt)
          ? metricCartState.latestSeenAt
          : summary.lastInteractionAt;
      }
      sourceStats.set(metricCartState.source, sourceBucket);
      embedStats.set(metricCartState.embedLabel, embedBucket);
    }
  };

  for (const [cartId, events] of rangeByCart.entries()) {
    const cartRow = cartById.get(cartId);
    const latestSource = canonicalSourceByCart.get(cartId)?.source ?? normalizePulseSource(
      [...events].reverse().map((event) => eventMetadata(event).source).find((value) => typeof value === "string" && value.trim()) ?? cartRow?.source
    );
    const sourceBucket = sourceStats.get(latestSource) ?? { source: latestSource, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };
    const latestEmbedLabel = resolvePulseEmbedLabel(
      [...events].reverse().map((event) => event?.metadata?.embedLabel).find((value) => typeof value === "string" && value.trim()) ?? cartRow?.embed_label,
      [...events].reverse().map((event) => event?.metadata?.productName).find((value) => typeof value === "string" && value.trim()) ?? cartRow?.product_name
    );
    const embedBucket = embedStats.get(latestEmbedLabel) ?? { embedLabel: latestEmbedLabel, viewed: 0, interacted: 0, submitted: 0, lastSeenAt: null };

    let hasView = false;
    let hasInteraction = false;
    let hasSubmitAttempt = false;
    let hasConversion = false;
    let hasRedirect = false;

    for (const event of events) {
      const eventType = String(event.event_type ?? "");
      const createdAt = typeof event.created_at === "string" ? event.created_at : null;
      if (eventType === "form_opened") {
        hasView = true;
        summary.lastViewedAt = createdAt && (!summary.lastViewedAt || createdAt > summary.lastViewedAt) ? createdAt : summary.lastViewedAt;
      }
      if (isInteractionEvent(eventType)) {
        hasInteraction = true;
        summary.lastInteractionAt = createdAt && (!summary.lastInteractionAt || createdAt > summary.lastInteractionAt) ? createdAt : summary.lastInteractionAt;
      }
      if (eventType === "submit_attempted") {
        hasSubmitAttempt = true;
        summary.lastSubmitAttemptAt = createdAt && (!summary.lastSubmitAttemptAt || createdAt > summary.lastSubmitAttemptAt) ? createdAt : summary.lastSubmitAttemptAt;
      }
      if (eventType === "order_submitted") {
        hasConversion = true;
        summary.lastConversionAt = createdAt && (!summary.lastConversionAt || createdAt > summary.lastConversionAt) ? createdAt : summary.lastConversionAt;
      }
      if (eventType === "redirect_triggered") {
        hasRedirect = true;
        summary.lastRedirectAt = createdAt && (!summary.lastRedirectAt || createdAt > summary.lastRedirectAt) ? createdAt : summary.lastRedirectAt;
      }
      if (createdAt && (!sourceBucket.lastSeenAt || createdAt > sourceBucket.lastSeenAt)) {
        sourceBucket.lastSeenAt = createdAt;
      }
      if (createdAt && (!embedBucket.lastSeenAt || createdAt > embedBucket.lastSeenAt)) {
        embedBucket.lastSeenAt = createdAt;
      }
    }

    if (hasView) {
      summary.viewedToday += 1;
      sourceBucket.viewed += 1;
      embedBucket.viewed += 1;
    }
    if (hasInteraction) {
      summary.interactedToday += 1;
      sourceBucket.interacted += 1;
      embedBucket.interacted += 1;
    }
    if (hasSubmitAttempt) summary.submitAttemptsToday += 1;
    if (hasConversion) {
      summary.conversionsToday += 1;
      sourceBucket.submitted += 1;
      embedBucket.submitted += 1;
    }
    if (hasRedirect) summary.redirectsToday += 1;

    sourceStats.set(latestSource, sourceBucket);
    embedStats.set(latestEmbedLabel, embedBucket);
  }

  // The live pulse is a traffic meter, so visible counts must reflect actual
  // journey events. The cart-group pass above is kept for active-cart context,
  // but it undercounts repeat page opens on the same cart.
  recountPulseMetricEvents();

  for (const [, events] of liveByCart.entries()) {
    const lastEvent = events[events.length - 1];
    const latestCreatedAt = typeof lastEvent?.created_at === "string" ? lastEvent.created_at : null;
    const latestEventType = String(lastEvent?.event_type ?? "");
    const inActiveWindow = Boolean(latestCreatedAt && latestCreatedAt >= activeSinceIso);
    if (inActiveWindow && latestEventType !== "form_exited" && latestEventType !== "order_submitted" && latestEventType !== "redirect_triggered") {
      summary.activeNow += 1;
    }

    const liveEventTypes = new Set(events.filter((event) => typeof event.created_at === "string" && event.created_at >= activeSinceIso).map((event) => String(event.event_type ?? "")));
    if (liveEventTypes.has("form_opened")) summary.viewedLiveWindow += 1;
    if ([...liveEventTypes].some((eventType) => isInteractionEvent(eventType))) summary.interactedLiveWindow += 1;
    if (liveEventTypes.has("submit_attempted")) summary.submitAttemptsLiveWindow += 1;
    if (liveEventTypes.has("order_submitted")) summary.conversionsLiveWindow += 1;
    if (liveEventTypes.has("redirect_triggered")) summary.redirectsLiveWindow += 1;

    // Overlay the freshest event timestamps on summary.last*At. The earlier
    // pass over rangeByCart can miss the most recent events on busy days
    // because the range query has no .limit() and Supabase silently caps it
    // at 1000 rows ascending — meaning busy orgs only see the oldest 1000
    // events of the day and summary.lastViewedAt ends up ~1h after the
    // day started. liveByCart comes from a DESC-ordered, last-24h query
    // that always carries the truly latest events, so we use it to keep
    // "Last seen live" honest even when rangeEvents is truncated.
    // Clipped to selectedRange so a quiet "Today" doesn't inherit yesterday's
    // last activity from the broader 24h window.
    for (const event of events) {
      const eventType = String(event.event_type ?? "");
      const createdAt = typeof event.created_at === "string" ? event.created_at : null;
      if (!createdAt) continue;
      if (createdAt < selectedRange.startIso || createdAt >= selectedRange.endExclusiveIso) continue;
      touchSourceAndEmbedLastSeen(event);
      if (eventType === "form_opened" && (!summary.lastViewedAt || createdAt > summary.lastViewedAt)) {
        summary.lastViewedAt = createdAt;
      }
      if (isInteractionEvent(eventType) && (!summary.lastInteractionAt || createdAt > summary.lastInteractionAt)) {
        summary.lastInteractionAt = createdAt;
      }
      if (eventType === "submit_attempted" && (!summary.lastSubmitAttemptAt || createdAt > summary.lastSubmitAttemptAt)) {
        summary.lastSubmitAttemptAt = createdAt;
      }
      if (eventType === "order_submitted" && (!summary.lastConversionAt || createdAt > summary.lastConversionAt)) {
        summary.lastConversionAt = createdAt;
      }
      if (eventType === "redirect_triggered" && (!summary.lastRedirectAt || createdAt > summary.lastRedirectAt)) {
        summary.lastRedirectAt = createdAt;
      }
    }
  }

  summary.interactionRate = summary.viewedToday > 0 ? Math.round((summary.interactedToday / summary.viewedToday) * 100) : 0;
  summary.submitRate = summary.interactedToday > 0 ? Math.round((summary.submitAttemptsToday / summary.interactedToday) * 100) : 0;
  summary.conversionRate = summary.viewedToday > 0 ? Math.round((summary.conversionsToday / summary.viewedToday) * 100) : 0;

  const health = (() => {
    if (summary.viewedLiveWindow === 0 && summary.lastViewedAt) {
      return { status: "quiet", message: "No fresh form views in the live window. Check ad traffic or landing-page reach." };
    }
    if (summary.viewedLiveWindow > 0 && summary.interactedLiveWindow === 0) {
      return { status: "attention", message: "Views are coming in, but almost nobody is interacting yet." };
    }
    if (summary.submitAttemptsLiveWindow > 0 && summary.conversionsLiveWindow === 0) {
      return { status: "attention", message: "Customers are trying to submit, but no completed orders have landed in the live window." };
    }
    if (summary.viewedLiveWindow > 0) {
      return { status: "healthy", message: "The order form is receiving live traffic and still moving customers forward." };
    }
    return { status: "idle", message: "Waiting for fresh landing-page traffic." };
  })();

  const payload = {
    generatedAt: new Date().toISOString(),
    activeWindowMinutes,
    dateFrom: selectedRange.dateFrom,
    dateTo: selectedRange.dateTo,
    summary,
    health,
    sources: [...sourceStats.values()].sort((a, b) => b.viewed - a.viewed || b.submitted - a.submitted),
    embeds: [...embedStats.values()].sort((a, b) => b.viewed - a.viewed || b.submitted - a.submitted),
    recentEvents: pulseFeed
  };

  livePulseCache.set(cacheKey, { expiresAt: Date.now() + LIVE_PULSE_CACHE_TTL_MS, payload });
  res.setHeader("Cache-Control", "private, max-age=20");
  res.setHeader("X-Protohub-Cache", "MISS");
  res.json(payload);
});

// ── GET /api/carts/:id/journey ──────────────────────────
// Returns the public-form activity timeline for a draft/converted cart.
router.get("/:id/journey", async (req, res) => {
  let cartQuery = supabase
    .from("abandoned_carts")
    .select("id, org_id, assigned_rep_id")
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId);

  if (scopeOf(req).role === "Sales Rep") {
    cartQuery = cartQuery.eq("assigned_rep_id", scopeOf(req).id);
  }

  const { data: cart, error: cartError } = await cartQuery.maybeSingle();
  if (cartError) {
    res.status(500).json({ error: cartError.message });
    return;
  }
  if (!cart) {
    res.status(404).json({ error: "Cart not found." });
    return;
  }

  const { data, error } = await supabase
    .from("cart_journey_events")
    .select("*")
    .eq("org_id", req.user!.orgId)
    .eq("cart_id", req.params.id)
    .order("created_at", { ascending: true });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json(data ?? []);
});

// ── PATCH /api/carts/:id ─────────────────────────────────
// Update status, assigned rep, etc.
//
// Accepts both snake_case (assigned_rep_id) and camelCase (assignedRepId).
// The frontend hydrates carts as camelCase via the snake→camel normalizer,
// so callers naturally hold camelCase ids — making the schema accept both
// avoids a class of "patch silently noop'd" bugs.
const CartPatchSchema = z.object({
  status:          z.enum(["Open abandoned", "Assigned", "Contacted", "Converted", "Lost"]).optional(),
  assigned_rep_id: z.string().uuid().optional().nullable(),
  assignedRepId:   z.string().uuid().optional().nullable(),
  last_activity:   z.string().optional(),
  lastActivity:    z.string().optional()
}).strict();

const CartDatePatchSchema = z.object({
  createdAt: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(3).max(500)
}).strict();

// ── Cart follow-up log (migration 202) ────────────────────
const CART_ATTEMPTS = "cart_contact_attempts";

/** Outcomes that end the chase, so the cart's status can follow the last call. */
const CART_OUTCOME_STATUS: Record<string, string> = {
  "Not interested": "Not interested",
  "Wrong number": "No response",
  "Unresponsive": "No response",
  "Number not reachable": "No response",
  "Interested": "Contacted",
  "Wants to order now": "Contacted",
  "Asked to call back": "Contacted",
  "Price concern": "Contacted",
  "Rescheduled": "Contacted"
};

/**
 * The statuses that mean the cart is finished. Stamping closed_at on these is
 * what makes the quick-close and bulk-close audit flags possible at all.
 *
 * ⚠️ Re-opening CLEARS the stamp. A cart moved back to "Contacted" is not
 * closed, and leaving a stale closed_at behind would let one genuine close
 * plus a later reopen read as a suspiciously fast one.
 */
const CART_TERMINAL_STATUSES = new Set(["Not interested", "No response", "Converted"]);

/**
 * ⚠️ "Not interested" MUST name one of these reasons (Bright, 23 Oct 2026).
 * Checked HERE, not only on the screen. "Other" was removed: in 30 days it
 * was the reason on 152 of 373 closes, mostly "switched off", "unresponsive"
 * or "wrong number" - customers nobody reached, closed as "not interested"
 * to skip the 3-attempt rule on Unresponsive. Keep in step with
 * CART_NOT_INTERESTED_REASONS in src/App.tsx.
 */
export const CART_NOT_INTERESTED_REASONS = [
  "Price", "Not ready yet / no money now", "Was only checking / ordered by mistake",
  "Does not remember ordering", "No longer needs it", "Already bought elsewhere",
  "Not available in their area", "Delivery concern", "Product concern", "Hung up / refused to talk"
] as const;

const AttemptSchema = z.object({
  channel: z.enum(["Call", "WhatsApp", "SMS", "Email", "Other"]).default("Call"),
  outcomeCode: z.enum([
    "Interested", "Not interested", "Unresponsive", "Number not reachable",
    "Asked to call back", "Wants to order now", "Price concern", "Rescheduled", "Wrong number", "Other"
  ]),
  customOutcome: z.string().trim().max(160).optional(),
  outcomeNote: z.string().trim().max(1000).optional(),
  // ⚠️ Required, and it must agree with the outcome (cart-log-integrity.ts).
  // It used to default to "not reached" while the outcome defaulted to
  // "Interested", so an untouched save read as a call that never happened.
  customerReached: z.boolean({ required_error: "Say whether you spoke to the customer.", invalid_type_error: "Say whether you spoke to the customer." }),
  nextActionAt: z.string().trim().max(40).optional()
}).superRefine((value, ctx) => {
  const reached = reachedProblem(value.outcomeCode, value.customerReached);
  if (reached) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["customerReached"], message: reached });
  // Bright, 24 Nov 2026: "another day" is a Rescheduled with the exact date, never Other text.
  const later = laterProblem(value.outcomeCode, value.customOutcome, value.outcomeNote);
  if (later) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["outcomeCode"], message: later });
  const dateProblem = rescheduleDateProblem(value.outcomeCode, value.nextActionAt, lagosDateKey(new Date()));
  if (dateProblem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nextActionAt"], message: dateProblem });
  // "Other" with no words is unreportable - it tells the next person nothing.
  if (value.outcomeCode === "Other" && !value.customOutcome?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["customOutcome"], message: "Describe the outcome." });
  }
  if (value.outcomeCode === "Not interested"
      && !(CART_NOT_INTERESTED_REASONS as readonly string[]).includes(value.customOutcome?.trim() ?? "")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["customOutcome"], message: "Pick why the customer said no. If the app shows \"Other\", refresh the page." });
  }
  // Bright, 13 Nov 2026: a picked reason is not enough; write what the customer said.
  if (value.outcomeCode === "Not interested") {
    const problem = writtenReasonProblem(value.outcomeNote, value.customOutcome);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["outcomeNote"], message: problem });
  }
});

router.get("/:id/contact-attempts",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    const { data, error } = await supabase.from(CART_ATTEMPTS)
      .select("*").eq("org_id", req.user!.orgId).eq("cart_id", req.params.id)
      .order("attempted_at", { ascending: false });
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ rows: data ?? [] });
  }
);

router.post("/:id/contact-attempts",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    const parsed = AttemptSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
    try {
      const orgId = req.user!.orgId;
      const { data: cart } = await supabase.from("abandoned_carts")
        .select("id, status, assigned_rep_id, closed_at").eq("org_id", orgId).eq("id", req.params.id).maybeSingle();
      if (!cart) { res.status(404).json({ error: "Cart not found." }); return; }

      // A rep may only log against their own cart. Otherwise one rep's work
      // could land on another's record and their follow-up numbers would be
      // someone else's.
      const { role: scopeRole, id: scopeId } = scopeOf(req);
      if (scopeRole === "Sales Rep" && cart.assigned_rep_id !== scopeId) {
        res.status(403).json({ error: "That cart is not assigned to you." });
        return;
      }

      // ── Integrity (Bright, 24 Nov 2026 follow-up audit) ──
      const repIdForRow = cart.assigned_rep_id ?? scopeId;
      const nowIso = new Date().toISOString();
      const { data: historyRows, error: historyError } = await supabase.from(CART_ATTEMPTS)
        .select("*").eq("org_id", orgId).eq("cart_id", req.params.id)
        .order("created_at", { ascending: false }).limit(100);
      if (historyError) { res.status(500).json({ error: historyError.message }); return; }
      const history: PastLog[] = (historyRows ?? []).map((h: any) => ({
        id: String(h.id), repId: h.rep_id ? String(h.rep_id) : null, outcome: String(h.outcome_code ?? ""),
        custom: h.custom_outcome ?? null, note: h.outcome_note ?? null, savedAt: String(h.created_at)
      }));
      // A double click or a slow network sends the same save twice: answer with
      // the first one instead of writing a second row.
      const dup = duplicateOf(history, repIdForRow, parsed.data.outcomeCode, parsed.data.customOutcome, parsed.data.outcomeNote, nowIso);
      if (dup) {
        res.status(200).json({ row: (historyRows ?? []).find((h: any) => String(h.id) === dup.id), statusMovedTo: null, duplicate: true });
        return;
      }
      const repeated = repeatProblem(history, parsed.data.outcomeCode, parsed.data.customOutcome, parsed.data.outcomeNote, nowIso);
      if (repeated) { res.status(400).json({ error: repeated }); return; }
      // A log needs a Call / WhatsApp / SMS tap on this cart, by this person,
      // within the last few hours. Email has no button, so it is not asked.
      let tap: { tapped_at: string; channel: string } | null = null;
      if (parsed.data.channel !== "Email") {
        const since = new Date(Date.now() - TAP_WINDOW_HOURS * 3_600_000).toISOString();
        const { data: taps, error: tapError } = await supabase.from("cart_contact_taps")
          .select("tapped_at, channel").eq("org_id", orgId).eq("cart_id", req.params.id).eq("rep_id", req.user!.id)
          .gte("tapped_at", since).order("tapped_at", { ascending: false }).limit(1);
        if (tapError) { res.status(500).json({ error: tapError.message }); return; }
        tap = (taps ?? [])[0] ?? null;
        if (!tap && scopeRole === "Sales Rep") {
          res.status(400).json({ error: "Tap Call or WhatsApp on this cart first, then log what happened. If you do not see those buttons, refresh the page." });
          return;
        }
      }

      const { data, error } = await supabase.from(CART_ATTEMPTS).insert({
        org_id: orgId,
        cart_id: req.params.id,
        rep_id: cart.assigned_rep_id ?? scopeId,
        rep_name: req.user!.name,
        channel: parsed.data.channel,
        outcome_code: parsed.data.outcomeCode,
        custom_outcome: parsed.data.customOutcome ?? null,
        outcome_note: parsed.data.outcomeNote ?? null,
        customer_reached: parsed.data.customerReached,
        next_action_at: parsed.data.nextActionAt || null,
        tapped_at: tap?.tapped_at ?? null,
        tap_channel: tap?.channel ?? null
      }).select("*").single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Move the cart's status to match the latest outcome, but never overwrite
      // Converted - a sale already made is not undone by a later phone call.
      const nextStatus = CART_OUTCOME_STATUS[parsed.data.outcomeCode];
      if (nextStatus && cart.status !== "Converted") {
        const nowIso = new Date().toISOString();
        const closing = CART_TERMINAL_STATUSES.has(nextStatus);
        await supabase.from("abandoned_carts")
          .update({
            status: nextStatus,
            last_activity: nowIso,
            // Stamp on the way in, clear on the way out. Only set it the FIRST
            // time a cart closes: re-logging the same outcome must not keep
            // pushing the timestamp forward, or a cart closed on Monday and
            // touched again on Friday would look closed on Friday.
            ...(closing
              ? (cart.closed_at ? {} : { closed_at: nowIso })
              : { closed_at: null })
          })
          .eq("org_id", orgId).eq("id", req.params.id);
      } else {
        await supabase.from("abandoned_carts")
          .update({ last_activity: new Date().toISOString() })
          .eq("org_id", orgId).eq("id", req.params.id);
      }

      res.status(201).json({ row: data, statusMovedTo: cart.status === "Converted" ? null : nextStatus ?? null });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not log that follow-up." });
    }
  }
);

// ── POST /api/carts/:id/contact-taps ──────────────────────
// Recorded when a rep taps Call / WhatsApp / SMS for a cart inside Protohub.
// A follow-up log needs one (cart-log-integrity.ts), and keeps its time.
router.post("/:id/contact-taps",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    const parsed = z.object({ channel: z.enum(["call", "whatsapp", "sms"]) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
    const orgId = req.user!.orgId;
    const { data: cart } = await supabase.from("abandoned_carts")
      .select("id, assigned_rep_id, branch_id").eq("org_id", orgId).eq("id", req.params.id).maybeSingle();
    if (!cart) { res.status(404).json({ error: "Cart not found." }); return; }
    const { role, id } = scopeOf(req);
    if (role === "Sales Rep" && cart.assigned_rep_id !== id) { res.status(403).json({ error: "That cart is not assigned to you." }); return; }
    const { data, error } = await supabase.from("cart_contact_taps").insert({
      org_id: orgId, branch_id: cart.branch_id ?? req.user!.branchId ?? null, cart_id: req.params.id, rep_id: req.user!.id, channel: parsed.data.channel
    }).select("tapped_at").single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.status(201).json({ tappedAt: data.tapped_at });
  }
);

// ── GET /api/carts/follow-up-integrity?from&to ────────────
// The Owner's "Check this" panel: each rep's logging patterns over a period
// (rushed sittings, untouched saves, repeated words, no tap, late logging,
// "Interested" carts that became orders, spot-check answers), worst first.
const INTEGRITY_VIEWERS = ["Owner", "Admin", "Manager"] as const;
const dayKeyOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const toIntegrityLog = (r: any): IntegrityLog => ({
  id: String(r.id), cartId: String(r.cart_id), repId: String(r.rep_id ?? ""), repName: String(r.rep_name ?? ""),
  outcome: String(r.outcome_code ?? ""), custom: r.custom_outcome ?? null, note: r.outcome_note ?? null,
  reached: Boolean(r.customer_reached), nextActionAt: r.next_action_at ?? null, savedAt: String(r.created_at), tappedAt: r.tapped_at ?? null
});
const ATTEMPT_FIELDS = "id, cart_id, rep_id, rep_name, outcome_code, custom_outcome, outcome_note, customer_reached, next_action_at, created_at, tapped_at";

async function loadAttemptsBetween(orgId: string, fromKey: string, toKey: string) {
  const rows: any[] = [];
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await supabase.from(CART_ATTEMPTS).select(ATTEMPT_FIELDS).eq("org_id", orgId)
      .gte("created_at", lagosStartOfDayUtc(fromKey)).lt("created_at", lagosStartOfDayUtc(addDays(toKey, 1)))
      .order("created_at", { ascending: true }).order("id", { ascending: true }).range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return rows;
}

router.get("/follow-up-integrity", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const today = lagosDateKey(new Date());
    let from = dayKeyOk(req.query.from) ? String(req.query.from) : addDays(today, -6);
    let to = dayKeyOk(req.query.to) ? String(req.query.to) : today;
    if (to < from) [from, to] = [to, from];
    if (addDays(from, 92) < to) from = addDays(to, -92);
    const rows = await loadAttemptsBetween(orgId, from, to);
    const logs = rows.map(toIntegrityLog).filter((l) => l.repId);
    const cartIds = [...new Set(logs.map((l) => l.cartId))];
    const before = cartIds.length === 0 ? [] : await selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
      .select(ATTEMPT_FIELDS).eq("org_id", orgId).in("cart_id", batch).lt("created_at", lagosStartOfDayUtc(from)).limit(REPORT_ROW_CEILING));
    const interested = [...new Set(logs.filter((l) => l.outcome === "Interested").map((l) => l.cartId))];
    const orders = interested.length === 0 ? [] : await selectByIdBatches<any>(interested, (batch) => supabase.from("orders")
      .select("source_cart_id").eq("org_id", orgId).in("source_cart_id", batch).limit(REPORT_ROW_CEILING));
    const { data: firstTap } = await supabase.from("cart_contact_taps").select("tapped_at").eq("org_id", orgId)
      .order("tapped_at", { ascending: true }).limit(1);
    const { data: spot, error: spotError } = await supabase.from("cart_spot_checks").select("rep_id, status")
      .eq("org_id", orgId).gte("week_start", addDays(from, -6)).lte("week_start", to);
    if (spotError) throw new Error(spotError.message);
    const repIds = [...new Set(logs.map((l) => l.repId))];
    const { data: users } = repIds.length ? await supabase.from("users").select("id, name").in("id", repIds) : { data: [] as any[] };
    const result = buildIntegrity({
      logs, historyBefore: before.map(toIntegrityLog),
      repNames: new Map((users ?? []).map((u: any) => [String(u.id), String(u.name ?? "Sales rep")])),
      convertedCarts: new Set(orders.map((o: any) => String(o.source_cart_id))),
      tapsSince: (firstTap ?? [])[0]?.tapped_at ?? null,
      spot: (spot ?? []).map((s: any) => ({ repId: String(s.rep_id), status: String(s.status) }))
    });
    res.json({ from, to, ...result, flagged: result.flagged.slice(0, 300) });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not check the follow-up logs." });
  }
});

// ── Cart follow-up check + foul-play summary (Bright, 15 Dec 2026) ────────
// The order follow-up check, for carts: one cart's logs by its rep with the
// timings and anything that looks like a log without real work, and every
// rep's foul play in a period. Leaders only. Rules: cart-follow-up-check-model.ts.
router.get("/follow-up-check/:cartId", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  try {
    const repId = typeof req.query.repId === "string" && req.query.repId ? req.query.repId : null;
    res.json(await cartFollowUpCheck(req.user!.orgId, String(req.params.cartId), repId));
  } catch (error: any) {
    res.status(error?.status ?? 500).json({ error: error?.message ?? "Could not check this cart's follow-up." });
  }
});

router.get("/follow-up-foul-play", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  try {
    const from = String(req.query.from ?? ""), to = String(req.query.to ?? "");
    if (!dayKeyOk(from) || !dayKeyOk(to)) return res.status(400).json({ error: "Pick a start and end day (YYYY-MM-DD)." });
    if (from > to) return res.status(400).json({ error: "The start day must be on or before the end day." });
    res.json(await cartFoulPlaySummary(req.user!.orgId, from, to));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the cart foul-play summary." });
  }
});

// ── GET /api/carts/interested-not-ordered?days=60 ─────────
// Carts a rep logged "Interested" that never became an order (by link or by
// the customer's phone), still open. Bright, 24 Nov 2026: 136 such carts since
// 29 Sep, ₦5.5M, most never touched again. Newest first, for calling back.
router.get("/interested-not-ordered", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const days = Math.min(120, Math.max(1, Number(req.query.days) || 60));
    const from = addDays(lagosDateKey(new Date()), -(days - 1));
    const logs = await loadAttemptsBetween(orgId, from, lagosDateKey(new Date()));
    const first = new Map<string, any>();
    for (const r of logs) if (r.outcome_code === "Interested" && !first.has(String(r.cart_id))) first.set(String(r.cart_id), r);
    const ids = [...first.keys()];
    if (ids.length === 0) { res.json({ days, rows: [] }); return; }
    const [carts, linked, allLogs] = await Promise.all([
      selectByIdBatches<any>(ids, (batch) => supabase.from("abandoned_carts")
        .select("id, customer, phone, product_name, package_name, amount, currency, assigned_rep_id, assigned_at, created_at, status").eq("org_id", orgId).in("id", batch)),
      selectByIdBatches<any>(ids, (batch) => supabase.from("orders").select("source_cart_id").eq("org_id", orgId).in("source_cart_id", batch)),
      selectByIdBatches<any>(ids, (batch) => supabase.from(CART_ATTEMPTS).select("cart_id, created_at, outcome_code, custom_outcome").eq("org_id", orgId).in("cart_id", batch))
    ]);
    const { data: phoneOrders, error: phoneError } = await supabase.from("orders").select("phone").eq("org_id", orgId)
      .gte("created_at", lagosStartOfDayUtc(addDays(from, -1))).limit(REPORT_ROW_CEILING);
    if (phoneError) throw new Error(phoneError.message);
    const last10 = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-10);
    const orderedPhones = new Set((phoneOrders ?? []).map((o: any) => last10(o.phone)).filter((p) => p.length === 10));
    const ordered = new Set(linked.map((o: any) => String(o.source_cart_id)));
    const repIds = [...new Set(carts.map((c: any) => c.assigned_rep_id).filter(Boolean))];
    const { data: users } = repIds.length ? await supabase.from("users").select("id, name").in("id", repIds) : { data: [] as any[] };
    const repName = new Map((users ?? []).map((u: any) => [String(u.id), String(u.name ?? "Sales rep")]));
    const rows = carts
      .filter((c: any) => !ordered.has(String(c.id)) && !orderedPhones.has(last10(c.phone))
        && !["Converted", "Not interested", "No response"].includes(String(c.status)))
      .map((c: any) => {
        const f = first.get(String(c.id));
        const mine = allLogs.filter((l: any) => String(l.cart_id) === String(c.id)).sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
        const after = mine.filter((l: any) => Date.parse(l.created_at) > Date.parse(f.created_at) + 10 * 60_000);
        return {
          cartId: String(c.id), customer: c.customer ?? null, phone: c.phone ?? null, product: c.product_name || c.package_name || null,
          amount: Number(c.amount ?? 0), currency: c.currency ?? "NGN", repId: c.assigned_rep_id ?? null, repName: repName.get(String(c.assigned_rep_id)) ?? "Not assigned", assignedAt: c.assigned_at ?? null,
          interestedAt: String(f.created_at), interestedNote: f.outcome_note ?? null, interestedBy: f.rep_name ?? null,
          lastLogAt: mine[0] ? String(mine[0].created_at) : null, lastOutcome: mine[0]?.outcome_code ?? null, logsAfter: after.length
        };
      })
      .sort((a: any, b: any) => b.interestedAt.localeCompare(a.interestedAt));
    res.json({ days, rows });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the interested carts." });
  }
});

// ── GET /api/carts/my-interested ──────────────────────────
// Each rep's Interested customers being followed up like orders, with the
// time the ₦50-a-day charge starts (Bright, 24 Nov 2026). Two kinds:
//   past  - on the fixed list from migration 367, grace to end of Sat 28 Nov
//   new   - Interested logged from 24 Nov, paused for its day + next working day
// A rep sees their own; supervisors see everyone, plus the past ones CLOSED
// since, flagged when several were closed in one go ("watch out for spread
// quick close").
const CLOSED_CART = new Set(["Converted", "Not interested", "No response"]);
router.get("/my-interested", requireRole("Owner", "Admin", "Manager", "Sales Rep"), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const { role, id: scopeId } = scopeOf(req);
    const isRep = role === "Sales Rep";
    const today = lagosDateKey(new Date());
    const [{ data: past, error: pastError }, { data: fresh, error: freshError }] = await Promise.all([
      supabase.from("cart_interested_followups").select("cart_id, rep_id, first_interested_at, grace_until, created_at").eq("org_id", orgId).limit(5000),
      supabase.from(CART_ATTEMPTS).select("cart_id, created_at").eq("org_id", orgId).eq("outcome_code", "Interested")
        .gte("created_at", lagosStartOfDayUtc(INTERESTED_RULE_START)).order("created_at", { ascending: true }).limit(5000)
    ]);
    if (pastError) throw new Error(pastError.message);
    if (freshError) throw new Error(freshError.message);
    const pastMap = new Map((past ?? []).map((r: any) => [String(r.cart_id), r]));
    const newFirst = new Map<string, string>();
    for (const r of fresh ?? []) if (!newFirst.has(String(r.cart_id))) newFirst.set(String(r.cart_id), String(r.created_at));
    const ids = [...new Set([...pastMap.keys(), ...newFirst.keys()])];
    if (ids.length === 0) { res.json({ today, rows: [], closed: [] }); return; }
    const [carts, linked, attempts] = await Promise.all([
      selectByIdBatches<any>(ids, (batch) => supabase.from("abandoned_carts")
        .select("id, customer, phone, whatsapp, product_name, package_name, amount, currency, status, assigned_rep_id").eq("org_id", orgId).in("id", batch)),
      selectByIdBatches<any>(ids, (batch) => supabase.from("orders").select("source_cart_id").eq("org_id", orgId).in("source_cart_id", batch)),
      selectByIdBatches<any>(ids, (batch) => supabase.from(CART_ATTEMPTS)
        .select("cart_id, rep_id, rep_name, created_at, outcome_code, custom_outcome, outcome_note, next_action_at, tapped_at").eq("org_id", orgId).in("cart_id", batch))
    ]);
    const ordered = new Set(linked.map((o: any) => String(o.source_cart_id)));
    const logsOf = new Map<string, any[]>();
    for (const a of attempts) logsOf.set(String(a.cart_id), [...(logsOf.get(String(a.cart_id)) ?? []), a]);
    for (const list of logsOf.values()) list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const mine = carts.filter((c: any) => c.assigned_rep_id && (!isRep || String(c.assigned_rep_id) === String(scopeId)));
    const repIds = [...new Set(mine.map((c: any) => String(c.assigned_rep_id)))];
    const { data: users } = repIds.length ? await supabase.from("users").select("id, name").in("id", repIds) : { data: [] as any[] };
    const repName = new Map((users ?? []).map((u: any) => [String(u.id), String(u.name ?? "Sales rep")]));

    const rows: any[] = [];
    const closed: any[] = [];
    for (const c of mine) {
      const id = String(c.id);
      const p = pastMap.get(id);
      const firstAt = p ? String(p.first_interested_at) : newFirst.get(id);
      if (!firstAt) continue;
      const fineFrom = p ? addDays(lagosDateKey(p.grace_until), 1) : addWorkingDays(lagosDateKey(firstAt), 2);
      const logs = logsOf.get(id) ?? [];
      const last = logs[0] ?? null;
      const repId = String(c.assigned_rep_id);
      const loggedToday = logs.some((l) => String(l.rep_id) === repId && lagosDateKey(l.created_at) === today);
      const base = {
        cartId: id, kind: p ? "past" : "new", customer: c.customer ?? null, phone: c.phone ?? null, whatsapp: c.whatsapp ?? null,
        product: c.product_name || c.package_name || null, amount: Number(c.amount ?? 0), currency: c.currency ?? "NGN",
        repId, repName: repName.get(repId) ?? "Sales rep", firstInterestedAt: firstAt, fineFrom, fineStartsAt: `${fineFrom}T00:00:00+01:00`,
        lastOutcome: last?.outcome_code ?? null, lastNote: last ? (last.outcome_note || last.custom_outcome || null) : null, lastLogAt: last?.created_at ?? null, loggedToday
      };
      const closing = logs.find((l) => ["Not interested", "Wrong number"].includes(String(l.outcome_code)) && Date.parse(l.created_at) > Date.parse(firstAt));
      const isClosed = CLOSED_CART.has(String(c.status)) || ordered.has(id) || Boolean(closing);
      if (isClosed) {
        if (p && !isRep && closing && Date.parse(closing.created_at) >= Date.parse(p.created_at)) {
          closed.push({ ...base, closedAt: closing.created_at, closedOutcome: closing.outcome_code, closedReason: closing.custom_outcome ?? null,
            closedNote: closing.outcome_note ?? null, closedWithoutTap: !closing.tapped_at });
        }
        continue;
      }
      const resched = logs.find((l) => l.outcome_code === "Rescheduled" && l.next_action_at && Date.parse(l.created_at) > Date.parse(firstAt));
      const callbackDay = resched ? String(resched.next_action_at).slice(0, 10) : null;
      const state = callbackDay && callbackDay > today ? "rescheduled" : today < fineFrom ? "grace" : "charging";
      rows.push({ ...base, state, callbackDay });
    }
    // Several past-Interested carts closed by one rep within 30 minutes = a batch.
    const byRep = new Map<string, any[]>();
    for (const c of closed) byRep.set(c.repId, [...(byRep.get(c.repId) ?? []), c]);
    for (const list of byRep.values()) {
      list.sort((a, b) => String(a.closedAt).localeCompare(String(b.closedAt)));
      for (const c of list) {
        const t = Date.parse(c.closedAt);
        c.batch = list.filter((o) => Math.abs(Date.parse(o.closedAt) - t) <= 30 * 60_000).length;
      }
    }
    const order = { charging: 0, grace: 1, rescheduled: 2 } as Record<string, number>;
    rows.sort((a, b) => Number(a.loggedToday) - Number(b.loggedToday) || order[a.state] - order[b.state] || String(b.firstInterestedAt).localeCompare(String(a.firstInterestedAt)));
    closed.sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));
    res.json({ today, rows, closed });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the Interested customers." });
  }
});

// ── Weekly spot-checks ────────────────────────────────────
// GET  /api/carts/spot-checks?weekStart=YYYY-MM-DD (a Sunday; default this week)
//      Picks up to 3 logged carts per rep the first time the week is opened,
//      then always shows the same picks. Never shown to reps.
// PUT  /api/carts/spot-checks/:id  { status, note }  the manager's answer.
const sundayOf = (key: string) => addDays(key, -new Date(`${key}T12:00:00Z`).getUTCDay());

router.get("/spot-checks", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const today = lagosDateKey(new Date());
    const weekStart = sundayOf(dayKeyOk(req.query.weekStart) ? String(req.query.weekStart) : today);
    const read = () => supabase.from("cart_spot_checks").select("*").eq("org_id", orgId).eq("week_start", weekStart).order("rep_name").order("attempted_at");
    let { data: existing, error } = await read();
    if (error) throw new Error(error.message);
    if ((existing ?? []).length === 0 && weekStart <= today) {
      const weekEnd = addDays(weekStart, 6) < today ? addDays(weekStart, 6) : today;
      const logs = (await loadAttemptsBetween(orgId, weekStart, weekEnd)).map(toIntegrityLog).filter((l) => l.repId);
      const { data: pastRows } = await supabase.from("cart_interested_followups").select("cart_id").eq("org_id", orgId).limit(5000);
      const picks = pickSpotChecks(logs, weekStart, undefined, new Set((pastRows ?? []).map((r: any) => String(r.cart_id))));
      if (picks.length > 0) {
        const carts = await selectByIdBatches<any>(picks.map((p) => p.cartId), (batch) => supabase.from("abandoned_carts")
          .select("id, customer, phone, branch_id").eq("org_id", orgId).in("id", batch));
        const cartOf = new Map(carts.map((c: any) => [String(c.id), c]));
        const { error: insertError } = await supabase.from("cart_spot_checks").upsert(picks.map((p) => ({
          org_id: orgId, branch_id: cartOf.get(p.cartId)?.branch_id ?? req.user!.branchId ?? null, week_start: weekStart,
          rep_id: p.repId, rep_name: p.repName, cart_id: p.cartId, attempt_id: p.id, attempt_outcome: p.outcome,
          attempt_note: [p.outcome === "Not interested" || p.outcome === "Other" ? p.custom : null, p.note].filter(Boolean).join(" · ") || null,
          attempted_at: p.savedAt, customer: cartOf.get(p.cartId)?.customer ?? null, phone: cartOf.get(p.cartId)?.phone ?? null
        })), { onConflict: "org_id,week_start,attempt_id", ignoreDuplicates: true });
        if (insertError) throw new Error(insertError.message);
        ({ data: existing, error } = await read());
        if (error) throw new Error(error.message);
      }
    }
    res.json({ weekStart, rows: existing ?? [] });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the spot checks." });
  }
});

router.put("/spot-checks/:id", requireRole(...INTEGRITY_VIEWERS), async (req, res) => {
  const parsed = z.object({
    status: z.enum(["pending", "confirmed", "denied", "unreachable"]),
    note: z.string().trim().max(500).optional()
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const done = parsed.data.status !== "pending";
  const { data, error } = await supabase.from("cart_spot_checks").update({
    status: parsed.data.status, result_note: parsed.data.note || null,
    checked_by: done ? req.user!.id : null, checked_by_name: done ? req.user!.name : null, checked_at: done ? new Date().toISOString() : null
  }).eq("org_id", req.user!.orgId).eq("id", req.params.id).select("*").maybeSingle();
  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!data) { res.status(404).json({ error: "Spot check not found." }); return; }
  res.json({ row: data });
});

// ── GET /api/carts/follow-up-grid ─────────────────────────
// Assigned carts as rows, the week's working days as columns - the same
// day-by-day shape as the order follow-up grid, so a rep reads one layout.
//
// Deliberately WITHOUT the miss/penalty machinery. The N50-a-day KPI is defined
// for orders; carts have no such rule, and inventing one here would charge reps
// against a target nobody set.
const CART_WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type RecoveryFact = {
  repId: string; assignedKey: string; attempts: number; reached: boolean;
  converted: boolean; delivered: boolean; revenue: number; outcome: string;
  closedAt: number | null; quickClose: boolean; hoursToFirst: number | null;
  loggedToday: boolean; open: boolean;
};

const addDaysKey = (key: string, days: number) => {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const emptyRecoveryTotals = () => ({
  assigned: 0, worked: 0, reached: 0, converted: 0, delivered: 0, revenue: 0,
  counts: { converted: 0, not_interested: 0, unresponsive: 0, wrong_number: 0, pending: 0 },
  medianFirstContactHours: null as number | null, unloggedToday: 0, deepAttempts: 0, unconverted: 0
});

const emptyRecoveryFlags = () => ({
  quickClose: 0, bulkClose: 0, weakFollowUp: 0, closedUnworked: 0, closesWithTimestamp: 0
});

/** ⚠️ CART_UNRESPONSIVE_MIN_ATTEMPTS lives on the client too; both mean "three
 *  logged attempts before a customer may be called unresponsive". */
const RECOVERY_MIN_ATTEMPTS = 3;

const summariseRecovery = (facts: RecoveryFact[]) => {
  const counts = { converted: 0, not_interested: 0, unresponsive: 0, wrong_number: 0, pending: 0 };
  facts.forEach((fact) => { counts[fact.outcome as keyof typeof counts] += 1; });
  const speeds = facts.map((fact) => fact.hoursToFirst)
    .filter((hours): hours is number => hours !== null).sort((a, b) => a - b);
  const unconverted = facts.filter((fact) => !fact.converted);
  return {
    assigned: facts.length,
    // Worked = a logged attempt. NOT a closed cart: a cart closed with no
    // attempt was never worked, and that difference is the whole point.
    worked: facts.filter((fact) => fact.attempts > 0).length,
    reached: facts.filter((fact) => fact.reached).length,
    converted: facts.filter((fact) => fact.converted).length,
    delivered: facts.filter((fact) => fact.delivered).length,
    revenue: facts.reduce((sum, fact) => sum + fact.revenue, 0),
    counts,
    medianFirstContactHours: speeds.length > 0
      ? Math.round(speeds[Math.floor(speeds.length / 2)] * 10) / 10 : null,
    unloggedToday: facts.filter((fact) => fact.open && !fact.loggedToday).length,
    deepAttempts: unconverted.filter((fact) => fact.attempts >= RECOVERY_MIN_ATTEMPTS).length,
    unconverted: unconverted.length
  };
};

const recoveryFlags = (facts: RecoveryFact[]) => {
  // Three or more closes by one rep inside three minutes - clearing a queue
  // rather than working it. Counts the CARTS in each offending window.
  const byRep = new Map<string, number[]>();
  facts.forEach((fact) => {
    if (fact.closedAt === null) return;
    byRep.set(fact.repId, [...(byRep.get(fact.repId) ?? []), fact.closedAt]);
  });
  let bulkClose = 0;
  byRep.forEach((times) => {
    const sorted = [...times].sort((a, b) => a - b);
    const flagged = new Set<number>();
    for (let i = 0; i + 2 < sorted.length; i += 1) {
      if (sorted[i + 2] - sorted[i] <= 3 * 60_000) {
        for (let j = i; j <= i + 2; j += 1) flagged.add(sorted[j]);
      }
    }
    bulkClose += flagged.size;
  });
  return {
    quickClose: facts.filter((fact) => fact.quickClose).length,
    bulkClose,
    weakFollowUp: facts.filter((fact) => fact.outcome === "unresponsive" && fact.attempts < RECOVERY_MIN_ATTEMPTS).length,
    closedUnworked: facts.filter((fact) => !fact.open && fact.attempts === 0).length,
    // Stated so the timing flags can say what they could actually see, rather
    // than a zero that reads as "nothing suspicious".
    closesWithTimestamp: facts.filter((fact) => fact.closedAt !== null).length
  };
};

router.get("/follow-up-grid",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    try {
      const orgId = req.user!.orgId;
      const scopeRepId = scopeOf(req).role === "Sales Rep" ? scopeOf(req).id : null;
      const requestedRep = typeof req.query.repId === "string" && req.query.repId ? req.query.repId : null;
      const repFilter = scopeRepId ?? requestedRep;

      const todayKey = lagosDateKey(new Date());
      const weekStart = typeof req.query.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.weekStart)
        ? req.query.weekStart
        : mondayOfWeek(todayKey);
      // Mon-Sat, matching the order grid. Sundays are off.
      const days = Array.from({ length: 6 }, (_, i) => {
        const key = addDays(weekStart, i);
        return { key, label: `${CART_WEEKDAY_SHORT[dowOf(key)]} ${Number(key.slice(8, 10))}`, isToday: key === todayKey };
      });

      let cartQuery = supabase.from("abandoned_carts")
        .select("id, customer, phone, whatsapp, status, amount, currency, product_name, package_name, source, city, state, assigned_rep_id, assigned_at, closed_at, created_at, last_activity, left_at, quantity:capture_payload->>packageQuantity")
        .eq("org_id", orgId)
        .not("assigned_rep_id", "is", null);
      if (repFilter) cartQuery = cartQuery.eq("assigned_rep_id", repFilter);
      const { data: carts } = await cartQuery.order("created_at", { ascending: false }).limit(500);
      const rows = carts ?? [];
      const cartIds = rows.map((row: any) => row.id);

      if (cartIds.length === 0) {
        res.json({ weekStart, isCurrentWeek: weekStart === mondayOfWeek(todayKey), todayKey, days, rows: [] });
        return;
      }

      // Up to 500 carts: their ids go in batches (one 500-id list is refused, see selectByIdBatches).
      const attempts = await selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
        .select("cart_id, channel, outcome_code, custom_outcome, outcome_note, customer_reached, attempted_at, rep_name")
        .eq("org_id", orgId).in("cart_id", batch)
        .gte("attempted_at", lagosStartOfDayUtc(weekStart))
        .lt("attempted_at", lagosStartOfDayUtc(addDays(weekStart, 6)))
        .order("attempted_at", { ascending: true }));

      // One bucket per cart+day. Ascending order means the last write wins, so a
      // cell shows the day's FINAL outcome rather than its first.
      const byCartDay = new Map<string, any>();
      for (const a of (attempts ?? []) as any[]) {
        const key = `${a.cart_id}|${lagosDateKey(a.attempted_at)}`;
        const cell = byCartDay.get(key) ?? { attempts: 0, channels: [] as string[], reached: false, outcome: null, entries: [] as any[] };
        cell.attempts++;
        if (a.channel && !cell.channels.includes(a.channel)) cell.channels.push(a.channel);
        if (a.customer_reached) cell.reached = true;
        const label = a.outcome_code === "Other" ? (a.custom_outcome || "Other") : a.outcome_code;
        cell.outcome = label;
        cell.entries.push({
          attemptedAt: a.attempted_at, outcome: label, channel: a.channel,
          reached: Boolean(a.customer_reached), note: a.outcome_note ?? null, repName: a.rep_name ?? null
        });
        byCartDay.set(key, cell);
      }

      const { data: users } = await supabase.from("users").select("id, name").eq("org_id", orgId);
      const nameById = new Map((users ?? []).map((u: any) => [u.id, u.name]));

      const linkedOrders = await selectByIdBatches<any>(cartIds, (batch) => supabase.from("orders")
        .select("id, source_cart_id, status").neq("launch_stage", silentFilterFor(scopeOf(req).role)).eq("org_id", orgId).in("source_cart_id", batch));
      const orderByCart = new Map((linkedOrders ?? []).map((o: any) => [o.source_cart_id, o]));

      // The grid's own attempts query is scoped to the displayed week, which is
      // right for drawing the cells and wrong for deciding whether a cart is
      // finished. A customer who said "not interested" last month is still not
      // interested this week. So the closed/stale signals need the latest
      // attempt whenever it happened, not just one week of them.
      const latestAttempts = await selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
        .select("cart_id, outcome_code, custom_outcome, outcome_note, attempted_at, next_action_at, rep_name")
        .eq("org_id", orgId).in("cart_id", batch)
        .order("attempted_at", { ascending: false }));
      const latestEverByCart = new Map<string, any>();
      // Every attempt ever, not just this week's - a cart carried in from an
      // earlier week would otherwise read as untouched on the row, and a rep
      // would call someone who already told them the price was too high.
      const attemptsEverByCart = new Map<string, number>();
      for (const attempt of (latestAttempts ?? []) as any[]) {
        if (!latestEverByCart.has(attempt.cart_id)) latestEverByCart.set(attempt.cart_id, attempt);
        attemptsEverByCart.set(attempt.cart_id, (attemptsEverByCart.get(attempt.cart_id) ?? 0) + 1);
      }

      res.json({
        weekStart,
        isCurrentWeek: weekStart === mondayOfWeek(todayKey),
        todayKey,
        days,
        rows: rows.map((row: any) => {
          const cells: Record<string, any> = {};
          for (const day of days) {
            const cell = byCartDay.get(`${row.id}|${day.key}`);
            if (cell) cells[day.key] = cell;
          }
          const order = orderByCart.get(row.id) ?? null;
          // Same rule as the overview endpoint: a cart stops asking for logs
          // once the order landed, the customer said no, the customer showed
          // interest, or the number was never theirs. Rescheduled is also
          // treated as closed for legacy rows so it cannot keep prompting.
          const latestEver = latestEverByCart.get(row.id) ?? null;
          const lastOutcomeCode = latestEver?.outcome_code ?? null;
          const closedReason = order?.status === "Delivered" ? "Delivered"
            : lastOutcomeCode === "Interested" ? "Interested"
            : lastOutcomeCode === "Rescheduled" ? "Rescheduled"
            : (lastOutcomeCode === "Not interested" || row.status === "Not interested") ? "Not interested"
            : lastOutcomeCode === "Wrong number" ? "Wrong number"
            : null;
          const lastTouch = latestEver?.attempted_at ?? row.assigned_at ?? row.created_at ?? null;
          const staleDays = closedReason || !lastTouch
            ? 0
            : Math.max(0, Math.floor((Date.now() - new Date(lastTouch).getTime()) / 86400000));

          // A promised callback is a different kind of debt from a cart nobody
          // has got to yet. The customer was TOLD someone would ring on a day,
          // so missing it costs more than a generically stale row - it is
          // ranked accordingly rather than lumped in with "needs a log".
          const nextActionAt = latestEver?.next_action_at ?? null;
          const nextActionKey = nextActionAt ? lagosDateKey(nextActionAt) : null;
          const urgency = closedReason ? null
            : nextActionKey && nextActionKey < todayKey ? "promise-overdue"
            : nextActionKey && nextActionKey === todayKey ? "promise-today"
            : !latestEver ? "never-contacted"
            : staleDays >= 2 ? "stale"
            : null;
          return {
            id: row.id,
            customer: row.customer,
            phone: row.phone,
            whatsapp: row.whatsapp ?? null,
            productName: row.product_name ?? null,
            packageName: row.package_name ?? null,
            amount: Number(row.amount ?? 0),
            currency: row.currency ?? "NGN",
            city: row.city ?? null,
            state: row.state ?? null,
            source: row.source ?? null,
            status: row.status,
            repId: row.assigned_rep_id,
            repName: nameById.get(row.assigned_rep_id) ?? "Unknown rep",
            assignedAt: row.assigned_at ?? null,
            createdAt: row.created_at,
            // How many pieces they were trying to buy. Comes from the form
            // capture, so it is what the customer actually chose - a 6-piece
            // cart is worth a different call to a 1-piece one.
            quantity: row.quantity ? Number(row.quantity) : null,
            // The cart's own arrival day, so a cell before it can be shown as
            // "not yet a cart" rather than a day the rep failed to call.
            createdKey: lagosDateKey(row.left_at || row.created_at),
            convertedOrderId: order?.id ?? null,
            convertedOrderStatus: order?.status ?? null,
            closed: Boolean(closedReason),
            closedReason,
            closedAt: row.closed_at ?? null,
            neverContacted: !latestEver && !closedReason,
            staleDays,
            nextActionAt,
            urgency,
            // What was already said, carried onto the row so the history is
            // readable without opening every cart. The modal still holds the
            // full trail.
            attempts: attemptsEverByCart.get(row.id) ?? 0,
            lastOutcome: latestEver?.custom_outcome || latestEver?.outcome_code || null,
            lastOutcomeNote: latestEver?.outcome_note ?? null,
            lastAttemptAt: latestEver?.attempted_at ?? null,
            lastAttemptBy: latestEver?.rep_name ?? null,
            // A promised callback that is due or missed needs working even if
            // the cart was touched yesterday, so it counts as needing a log.
            needsLog: Boolean(urgency),
            cells
          };
        })
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not load the cart follow-up grid." });
    }
  }
);

// ── GET /api/carts/follow-up-overview ─────────────────────
// Two audiences, one shape. A supervisor sees every assigned cart, so "is this
// rep updating their own carts" is answerable without opening them one by one.
// A Sales Rep sees only their own - this is their work list.
router.get("/follow-up-overview",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    try {
      const orgId = req.user!.orgId;
      // Scoped HERE, not in the browser. A rep's own carts are decided by the
      // server so no client can ask for somebody else's follow-up record.
      const scopeRepId = scopeOf(req).role === "Sales Rep" ? scopeOf(req).id : null;

      // The whole cart, not a summary. A rep about to call needs the contact
      // details and what was in the cart in front of them; a supervisor
      // deciding whether the follow-up was any good needs the same context.
      let cartQuery = supabase.from("abandoned_carts")
        .select("id, customer, phone, whatsapp, email, city, state, address, preferred_delivery, status, amount, currency, product_id, product_name, package_name, source, embed_label, assigned_rep_id, assigned_at, closed_at, created_at, last_activity, left_at, recovery_sent_at, quantity:capture_payload->>packageQuantity")
        .eq("org_id", orgId)
        .not("assigned_rep_id", "is", null);
      if (scopeRepId) cartQuery = cartQuery.eq("assigned_rep_id", scopeRepId);
      const { data: carts } = await cartQuery
        .order("last_activity", { ascending: false })
        .limit(500);
      const rows = carts ?? [];
      const cartIds = rows.map((row: any) => row.id);

      const attempts = await selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
        .select("cart_id, outcome_code, custom_outcome, outcome_note, attempted_at, rep_name, customer_reached, next_action_at")
        .eq("org_id", orgId).in("cart_id", batch)
        .order("attempted_at", { ascending: false }));

      const latestByCart = new Map<string, any>();
      const countByCart = new Map<string, number>();
      for (const attempt of (attempts ?? []) as any[]) {
        countByCart.set(attempt.cart_id, (countByCart.get(attempt.cart_id) ?? 0) + 1);
        if (!latestByCart.has(attempt.cart_id)) latestByCart.set(attempt.cart_id, attempt);
      }

      const { data: users } = await supabase.from("users").select("id, name").eq("org_id", orgId);
      const nameById = new Map((users ?? []).map((u: any) => [u.id, u.name]));

      const linkedOrders = await selectByIdBatches<any>(cartIds, (batch) => supabase.from("orders")
        .select("id, source_cart_id, status, amount, currency, created_at").neq("launch_stage", silentFilterFor(scopeOf(req).role))
        .limit(REPORT_ROW_CEILING)
        .eq("org_id", orgId).in("source_cart_id", batch));
      const orderByCart = new Map((linkedOrders ?? []).map((o: any) => [o.source_cart_id, o]));

      res.json({
        rows: rows.map((row: any) => {
          const latest = latestByCart.get(row.id) ?? null;
          const order = orderByCart.get(row.id) ?? null;

          // A cart stops asking for follow-up logs once it has actually
          // finished: the order landed, the customer said no, showed interest,
          // was rescheduled, or the number was never theirs. Everything else -
          // price concern, call back, silence -
          // is still workable and keeps asking, because those are the ones a
          // rep is supposed to come back to.
          //
          // Deliberately NOT a lock. The flag only changes what the row shows;
          // logging stays available, because a "not interested" who rings back
          // next month must be recordable without an admin unpicking anything.
          const lastOutcomeCode = latest?.outcome_code ?? null;
          const closedReason = order?.status === "Delivered" ? "Delivered"
            : lastOutcomeCode === "Interested" ? "Interested"
            : lastOutcomeCode === "Rescheduled" ? "Rescheduled"
            : (lastOutcomeCode === "Not interested" || row.status === "Not interested") ? "Not interested"
            : lastOutcomeCode === "Wrong number" ? "Wrong number"
            : null;

          // How long this cart has gone untouched. Drives the nudge in the UI -
          // the whole problem being that fresh carts get worked and older ones
          // quietly rot.
          const lastTouch = latest?.attempted_at ?? row.assigned_at ?? row.created_at ?? null;
          const staleDays = closedReason || !lastTouch
            ? 0
            : Math.max(0, Math.floor((Date.now() - new Date(lastTouch).getTime()) / 86400000));

          return {
            id: row.id,
            customer: row.customer,
            phone: row.phone,
            whatsapp: row.whatsapp ?? null,
            email: row.email ?? null,
            city: row.city ?? null,
            state: row.state ?? null,
            address: row.address ?? null,
            preferredDelivery: row.preferred_delivery ?? null,
            productId: row.product_id ?? null,
            productName: row.package_name || row.product_name,
            baseProductName: row.product_name ?? null,
            packageName: row.package_name ?? null,
            amount: Number(row.amount ?? 0),
            currency: row.currency ?? "NGN",
            quantity: row.quantity ? Number(row.quantity) : null,
            source: row.source ?? null,
            embedLabel: row.embed_label ?? null,
            leftAt: row.left_at ?? null,
            recoverySentAt: row.recovery_sent_at ?? null,
            status: row.status,
            repId: row.assigned_rep_id,
            repName: nameById.get(row.assigned_rep_id) ?? "Unknown rep",
            assignedAt: row.assigned_at ?? null,
            createdAt: row.created_at,
            lastActivity: row.last_activity,
            attempts: countByCart.get(row.id) ?? 0,
            lastOutcome: latest
              ? (latest.outcome_code === "Other" ? latest.custom_outcome : latest.outcome_code)
              : null,
            lastOutcomeNote: latest?.outcome_note ?? null,
            lastAttemptAt: latest?.attempted_at ?? null,
            lastAttemptBy: latest?.rep_name ?? null,
            nextActionAt: latest?.next_action_at ?? null,
            closed: Boolean(closedReason),
            closedReason,
            closedAt: row.closed_at ?? null,
            neverContacted: !latest && !closedReason,
            staleDays,
            // Nothing logged yet, or nothing for two days.
            needsLog: !closedReason && (!latest || staleDays >= 2),
            convertedOrderId: order?.id ?? null,
            convertedOrderStatus: order?.status ?? null,
            convertedOrderAmount: order ? Number(order.amount ?? 0) : null,
            convertedOrderCurrency: order?.currency ?? null,
            convertedOrderAt: order?.created_at ?? null
          };
        })
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not load cart follow-ups." });
    }
  }
);

router.patch("/:id",
  requireRole("Owner", "Admin", "Sales Rep"),
  async (req, res) => {
    const parsed = CartPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const updates: Record<string, unknown> = {};
    const { data: existing, error: existingError } = await supabase
      .from("abandoned_carts")
      .select("id, customer, phone, product_name, package_name, amount, currency, assigned_rep_id, status")
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .single();
    if (existingError || !existing) {
      res.status(404).json({ error: "Cart not found." });
      return;
    }
    if (parsed.data.status !== undefined) updates.status = parsed.data.status;
    const repId = parsed.data.assigned_rep_id ?? parsed.data.assignedRepId;
    if (repId !== undefined) {
      // Validate assigned rep belongs to this org
      if (repId) {
        const { data: repCheck } = await supabase
          .from("users").select("id").eq("id", repId).eq("org_id", req.user!.orgId).single();
        if (!repCheck) {
          res.status(400).json({ error: "Rep not found in your organization." });
          return;
        }
      }
      updates.assigned_rep_id = repId;
      // Stamp WHEN, not only who. Only set on a genuine change of hands, so
      // re-saving a cart does not reset the clock a supervisor is reading; and
      // cleared on unassign, since a cart back in the pool has no owner to
      // have been holding it.
      if (repId && repId !== existing.assigned_rep_id) {
        updates.assigned_at = new Date().toISOString();
      } else if (!repId) {
        updates.assigned_at = null;
      }
    }

    // Keep status and assignee honest about each other. A cart reading
    // "Assigned" with nobody assigned is worse than an unassigned one: it looks
    // handled, so nobody picks it up. Production had exactly one of these.
    const resultingRepId = repId !== undefined ? repId : existing.assigned_rep_id;
    const resultingStatus = (updates.status as string | undefined) ?? existing.status;
    if (repId && ["Open abandoned", "In progress"].includes(resultingStatus)) {
      updates.status = "Assigned";
    }
    if (resultingStatus === "Assigned" && !resultingRepId) {
      if (repId !== undefined && !repId) {
        // Unassigning: send it back to the pool rather than refusing.
        updates.status = "Open abandoned";
      } else {
        res.status(400).json({ error: "Choose a sales rep before marking a cart assigned." });
        return;
      }
    }

    updates.last_activity = new Date().toISOString();

    const { data, error } = await supabase
      .from("abandoned_carts")
      .update(updates)
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data) { res.status(404).json({ error: "Cart not found." }); return; }

    const repChanged = repId !== undefined && repId && repId !== existing.assigned_rep_id;
    const newlyAssigned = data.status === "Assigned" || updates.status === "Assigned";
    // A cart handed over by hand gets the same loud "Call now" as the rotation.
    if (repChanged && data.assigned_rep_id) {
      void sendRepCallNow(req.user!.orgId, String(data.assigned_rep_id), data).catch(() => undefined);
    }
    if (repChanged && newlyAssigned && data.phone?.trim()) {
      void sendCartAssignedSms(req.user!.orgId, {
        id: data.id,
        customer: data.customer ?? "Customer",
        phone: data.phone,
        product_name: data.product_name ?? "your requested item",
        package_name: data.package_name ?? null,
        amount: Number(data.amount ?? 0),
        currency: data.currency ?? "NGN",
        assignedRepId: data.assigned_rep_id ?? null
      });
    }

    res.json(data);
  }
);

router.patch("/:id/date",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const parsed = CartDatePatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }

    const createdAtIso = normalizeEditableCreatedAt(parsed.data.createdAt);
    if (!createdAtIso) {
      res.status(400).json({ error: "Choose a valid cart date and time." });
      return;
    }

    const { data: existing, error: existingError } = await supabase
      .from("abandoned_carts")
      .select("id, created_at, customer, product_id, package_id, product_name, package_name, state")
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .single();
    if (existingError || !existing) {
      res.status(404).json({ error: "Cart not found." });
      return;
    }

    const { data, error } = await supabase
      .from("abandoned_carts")
      .update({ created_at: createdAtIso })
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single();
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    if (!data) {
      res.status(404).json({ error: "Cart not found." });
      return;
    }

    await appendCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: existing.id,
      productId: existing.product_id ?? null,
      packageId: existing.package_id ?? null,
      state: existing.state ?? null,
      eventType: "cart_date_changed",
      metadata: {
        customerName: existing.customer ?? null,
        productName: existing.product_name ?? null,
        packageName: existing.package_name ?? null,
        actorName: req.user!.name,
        fromDate: existing.created_at ?? null,
        toDate: createdAtIso,
        reason: parsed.data.reason
      }
    }).catch(() => undefined);

    res.json(data);
  }
);

// ── DELETE /api/carts/:id ────────────────────────────────
// Permanent cleanup for abandoned carts. Owner/Admin only so reps cannot
// erase lead history from the pipeline.
router.delete("/:id",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const { error } = await supabase
      .from("abandoned_carts")
      .delete()
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.status(204).send();
  }
);

// ── GET /api/carts/:id/live ─── Admin polls live_status of a specific cart ──
router.get("/:id/live", async (req, res) => {
  const cartId = String(req.params.id).trim();
  const { data, error } = await supabase
    .from("abandoned_carts")
    .select("id, live_status, last_activity")
    .eq("org_id", req.user!.orgId)
    .eq("id", cartId)
    .maybeSingle();
  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!data) { res.status(404).json({ error: "Cart not found." }); return; }
  res.json({ id: data.id, liveStatus: data.live_status, lastActivity: data.last_activity });
});

// ══ Cart daily-log penalties ══════════════════════════════
//
// ₦500 a day for a rep who logs nothing on their assigned carts.
//
// ⚠️ Per REP per DAY, not per cart - a rep with 61 carts and one with 6 have
// committed the same offence by not logging. Deliberately different from the
// order follow-up KPI's ₦50 per order per day.
//
// ⚠️ Misses are DERIVED live from the attempts, never written by a job. The
// cart_log_misses table stores only the Owner's decision, so a pending miss
// cannot drift out of step with the board and nothing is ever auto-deducted.

// The cart-log board: which carts each rep owed a log on, day by day, and the
// misses with the Owner's decisions. Lifted out of GET /log-penalties unchanged
// so the Weekly Report reads EXACTLY the same misses (Bright, 1 Oct 2026) -
// a second copy of these rules would drift, as the 3-place fix in PR #521 showed.
export async function computeCartLogBoard(orgId: string, repFilter: string | null, from: string, to: string) {
    await finePauses(orgId); // the cart-log switch, read by dayPenaltyAmount
    const days = to >= from ? chargeableDaysIn(from, to) : [];
    let cartQuery = supabase.from("abandoned_carts")
      // customer / phone / product: the charged-cart list names each cart (it
      // printed "Unknown customer" for every one before 8 Oct 2026).
      .select("id, status, assigned_rep_id, assigned_at, created_at, customer, phone, product_name, package_name")
      .eq("org_id", orgId).not("assigned_rep_id", "is", null);
    if (repFilter) cartQuery = cartQuery.eq("assigned_rep_id", repFilter);
    const { data: cartRows, error: cartError } = await cartQuery.limit(REPORT_ROW_CEILING);
    // ⚠️ A failed read must stop the charge, never become one (see selectByIdBatches).
    if (cartError) throw new Error(`Couldn't read the carts, so no charges are shown: ${cartError.message}`);
    const carts = (cartRows ?? []) as any[];
    const cartIds = carts.map((row) => row.id);

    const [{ data: repRows, error: repError }, { data: attemptRows, error: attemptError }, { data: orderRows, error: orderError }, { data: decisionRows, error: decisionError }] =
      await Promise.all([
        supabase.from("users").select("id, name").eq("org_id", orgId).limit(REPORT_ROW_CEILING),
        days.length > 0
          ? supabase.from(CART_ATTEMPTS)
            .select("cart_id, attempted_at, rep_id")
            .eq("org_id", orgId)
            .gte("attempted_at", lagosStartOfDayUtc(from))
            .lt("attempted_at", lagosStartOfDayUtc(addDays(to, 1)))
            .limit(REPORT_ROW_CEILING)
          : Promise.resolve({ data: [] } as any),
        supabase.from("orders").select("source_cart_id, status").neq("launch_stage", "silent")
          .eq("org_id", orgId).not("source_cart_id", "is", null).limit(REPORT_ROW_CEILING),
        supabase.from("cart_log_misses")
          .select("*").eq("org_id", orgId)
          .gte("miss_date", from).lte("miss_date", to).limit(REPORT_ROW_CEILING)
      ]);

    // Terminal outcomes are valid completed follow-ups, not untouched carts.
    // Keep this lookup outside the selected date range: once a cart is
    // delivered, converted, interested, rescheduled, declined or invalid,
    // it must never create a cart-log charge merely because the source-order
    // link was written late or is missing on an older conversion.
    for (const [what, error] of [["reps", repError], ["follow-up logs", attemptError], ["orders", orderError], ["decisions", decisionError]] as const) {
      if (error) throw new Error(`Couldn't read the ${what}, so no charges are shown: ${error.message}`);
    }
    const allOutcomeRows = await selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
      .select("cart_id, outcome_code, next_action_at, attempted_at")
      .eq("org_id", orgId).in("cart_id", batch)
      .in("outcome_code", ["Interested", "Rescheduled", "Not interested", "Wrong number"]))
      .catch((error: any) => { throw new Error(`Couldn't check which carts are finished, so no charges are shown: ${error.message}`); });
    // ⚠️ A Rescheduled WITH a date (required from 24 Nov 2026) does not finish
    // the cart: it is paused until the callback day, then due again. Old
    // Rescheduled logs without a date still finish it, so nothing already
    // decided starts charging after the fact.
    // ⚠️ Likewise an Interested logged from INTERESTED_RULE_START (24 Nov 2026)
    // no longer finishes the cart: it is paused for its day and the next
    // working day, then due again until it is turned into an order (a
    // converted cart leaves the board by its status). Older Interested logs
    // still finish it - those 136 carts are on the "Interested, never
    // ordered" list instead of suddenly costing ₦500 a day.
    const newInterested = (row: any) => row.outcome_code === "Interested" && lagosDateKey(row.attempted_at) >= INTERESTED_RULE_START;
    // Past Interested customers put back on the list (migration 367, Bright
    // 24 Nov 2026): paused until their grace ends, then ₦50 a day like new ones.
    const backfillRows = await selectByIdBatches<any>(cartIds, (batch) => supabase.from("cart_interested_followups")
      .select("cart_id, first_interested_at, grace_until").eq("org_id", orgId).in("cart_id", batch))
      .catch((error: any) => { throw new Error(`Couldn't read the past Interested list, so no charges are shown: ${error.message}`); });
    const backfill = new Map(backfillRows.map((row: any) => [String(row.cart_id).trim(), row]));
    const backfilledInterested = (row: any) => row.outcome_code === "Interested" && backfill.has(String(row.cart_id).trim());
    const finishing = (row: any) => !(row.outcome_code === "Rescheduled" && row.next_action_at) && !newInterested(row) && !backfilledInterested(row);
    const terminalOutcomeCartIds = new Set((allOutcomeRows ?? []).filter(finishing).map((row: any) => String(row.cart_id).trim()));
    const reschedules: RescheduleLog[] = [
      ...(allOutcomeRows ?? []).filter((row: any) => row.outcome_code === "Rescheduled" && row.next_action_at).map((row: any) => ({
        cartId: String(row.cart_id).trim(), savedDay: lagosDateKey(row.attempted_at), outcome: "Rescheduled",
        callbackDay: String(row.next_action_at).slice(0, 10)
      })),
      ...interestedPauses((allOutcomeRows ?? []).filter(newInterested).map((row: any) => ({
        cartId: String(row.cart_id).trim(), savedAt: String(row.attempted_at), outcome: "Interested"
      }))),
      ...[...backfill.values()].map((row: any) => ({
        cartId: String(row.cart_id).trim(), savedDay: lagosDateKey(row.first_interested_at), outcome: "Interested",
        // Due from the day after the grace ends.
        callbackDay: addDays(lagosDateKey(row.grace_until), 1)
      }))
    ];

    const repName = new Map(((repRows ?? []) as any[]).map((row) => [row.id, row.name]));
    const deliveredCart = new Set(((orderRows ?? []) as any[])
      .filter((row) => row.status === "Delivered")
      .map((row) => String(row.source_cart_id ?? "").trim())
      .filter(Boolean));
    const terminalCartStatuses = new Set(["delivered", "converted", "closed", "not interested", "wrong number", "cancelled", "canceled"]);

    // ⚠️ A cart currently closed is exempt from EVERY day in the range, not
    // just the days after it closed. There is no reliable timestamp for when
    // a cart went closed, so this errs toward the rep rather than inventing
    // one - a penalty built on a guessed date would not survive a dispute.
    const openCarts = carts.filter((row) =>
      !deliveredCart.has(String(row.id).trim())
      && !terminalOutcomeCartIds.has(String(row.id).trim())
      && !terminalCartStatuses.has(String(row.status ?? "").trim().toLowerCase()));

    // Logs per rep per day, counted BOTH ways. The charge is per cart, so it
    // needs distinct carts touched - five attempts on one cart clears one
    // cart, not five - while the raw attempt count still drives the
    // activity figures shown alongside it.
    const logged = new Map<string, number>();
    const loggedCarts = new Map<string, Set<string>>();
    ((attemptRows ?? []) as any[]).forEach((row) => {
      if (!row.rep_id) return;
      const key = `${row.rep_id}|${lagosDateKey(row.attempted_at)}`;
      logged.set(key, (logged.get(key) ?? 0) + 1);
      if (!row.cart_id) return;
      const seen = loggedCarts.get(key);
      if (seen) seen.add(row.cart_id);
      else loggedCarts.set(key, new Set([row.cart_id]));
    });

    const repIds = [...new Set(openCarts.map((row) => row.assigned_rep_id).filter(Boolean))] as string[];
    const inputs: RepDayInput[] = [];
    // ⚠️ cartsLogged MUST be the intersection with the due set, not a raw
    // count of everything the rep touched. The two are different populations:
    // a rep logs carts that later convert or close, and those drop out of
    // "due" while remaining in the attempts table. Chelsea logged 37 distinct
    // carts on 24 Aug 2026 against 11 due, of which only 8 were actually
    // hers-and-due - a raw count cleared all 11 and hid a real ₦1,500 debt on
    // the 3 she never touched.
    const dueCartIdsFor = (theirCarts: any[], dateKey: string) => new Set(
      theirCarts
        .filter((row) => lagosDateKey(row.assigned_at ?? row.created_at) <= dateKey)
        // Paused by a dated reschedule: not due until the callback day.
        .filter((row) => !pausedOn(reschedules, String(row.id).trim(), dateKey))
        .map((row) => row.id as string)
    );
    // Interested follow-ups (new Interested, not yet an order) are charged ₦50, not ₦500.
    const interestedFollow = new Set(reschedules.filter((r) => r.outcome === "Interested").map((r) => r.cartId));
    const lowRateMissedFor = (repId: string, dateKey: string, dueIds: Set<string>, touched?: Set<string>) => {
      const done = touched ?? loggedCarts.get(`${repId}|${dateKey}`);
      let count = 0;
      dueIds.forEach((cartId) => { if (interestedFollow.has(String(cartId).trim()) && !done?.has(cartId)) count += 1; });
      return count;
    };
    const loggedDueCount = (repId: string, dateKey: string, dueIds: Set<string>) => {
      const touched = loggedCarts.get(`${repId}|${dateKey}`);
      if (!touched) return 0;
      let count = 0;
      touched.forEach((cartId) => { if (dueIds.has(cartId)) count += 1; });
      return count;
    };
    // Every log ever made on the open carts (Bright, 8 Oct 2026: each charge
    // must be traceable). Gives each charged cart its last contact before
    // the day, and who - if anyone else - logged it on the day.
    const history = new Map<string, Array<{ at: string; ms: number; repId: string | null; outcome: string | null }>>();
    const openIds = openCarts.map((row) => String(row.id));
    if (days.length > 0) {
      const rows = await selectByIdBatches<any>(openIds, (batch) => supabase.from(CART_ATTEMPTS).select("cart_id, attempted_at, rep_id, outcome_code")
        .eq("org_id", orgId).in("cart_id", batch)
        .lt("attempted_at", new Date(Date.parse(lagosStartOfDayUtc(addDays(to, 1))) + 3 * 3_600_000).toISOString()).order("attempted_at", { ascending: true }).limit(REPORT_ROW_CEILING));
      for (const row of rows) {
        const list = history.get(String(row.cart_id)) ?? [];
        list.push({ at: row.attempted_at, ms: Date.parse(row.attempted_at), repId: row.rep_id ?? null, outcome: row.outcome_code ?? null });
        history.set(String(row.cart_id), list);
      }
    }
    // Any cart (open or not) by id, and the same customer's carts by phone,
    // for "what the rep did log" and the duplicate-cart check.
    const cartById = new Map(carts.map((row) => [String(row.id), row]));
    const phoneKey = (phone: unknown) => String(phone ?? "").replace(/\D+/g, "").slice(-10);
    // What the rep DID log that day: each cart once, with the first time.
    const loggedThatDayFor = (repId: string, dateKey: string) => {
      const first = new Map<string, string>();
      for (const row of (attemptRows ?? []) as any[]) {
        if (row.rep_id !== repId || !row.cart_id || lagosDateKey(row.attempted_at) !== dateKey) continue;
        const id = String(row.cart_id);
        if (!first.has(id) || Date.parse(row.attempted_at) < Date.parse(first.get(id)!)) first.set(id, row.attempted_at);
      }
      return Array.from(first.entries()).sort((x, y) => Date.parse(x[1]) - Date.parse(y[1])).map(([id, at]) => {
        const cart: any = cartById.get(id);
        return { cartId: id, customer: String(cart?.customer ?? "Customer"), productName: String(cart?.product_name ?? cart?.package_name ?? "Cart"), at };
      });
    };
    const affectedCartsFor = (repId: string, dateKey: string, dueIds: Set<string>) => {
      const touched = loggedCarts.get(`${repId}|${dateKey}`) ?? new Set<string>();
      // Phones of the carts this rep logged that day: a log on a DUPLICATE cart of the same customer.
      const loggedPhones = new Map<string, string>();
      touched.forEach((id) => { const key = phoneKey((cartById.get(String(id)) as any)?.phone); if (key.length >= 7) loggedPhones.set(key, String(id)); });
      const dayStart = Date.parse(lagosStartOfDayUtc(dateKey));
      const dayEnd = Date.parse(lagosStartOfDayUtc(addDays(dateKey, 1)));
      return openCarts.filter((cart) => cart.assigned_rep_id === repId && dueIds.has(cart.id) && !touched.has(cart.id)).map((cart) => {
        const logs = history.get(String(cart.id)) ?? [];
        const before = logs.filter((log) => log.ms < dayStart).pop() ?? null;
        const others = Array.from(new Set(logs.filter((log) => log.ms >= dayStart && log.ms < dayEnd && log.repId && log.repId !== repId).map((log) => repName.get(log.repId!) ?? "Another rep")));
        // The three innocent explanations, checked for every charged cart.
        const duplicateId = loggedPhones.get(phoneKey(cart.phone));
        const duplicateCartLogged = duplicateId && duplicateId !== String(cart.id) ? { cartId: duplicateId, customer: String((cartById.get(duplicateId) as any)?.customer ?? "Customer") } : null;
        const lateLog = logs.find((log) => log.repId === repId && log.ms >= dayEnd && log.ms < dayEnd + 3 * 3_600_000) ?? null;
        return {
          id: String(cart.id), customer: String(cart.customer ?? "Unknown customer"), phone: String(cart.phone ?? ""),
          productName: String(cart.product_name ?? cart.package_name ?? "Cart"), assignedAt: cart.assigned_at ?? cart.created_at ?? null,
          lastContactAt: before?.at ?? null, lastContactBy: before?.repId ? repName.get(before.repId) ?? "Another rep" : null, lastOutcome: before?.outcome ?? null,
          loggedThatDayBy: others, duplicateCartLogged, loggedJustAfterMidnightAt: lateLog?.at ?? null,
          reason: others.length ? `Nothing logged by ${repName.get(repId) ?? "the assigned rep"}; logged by ${others.join(", ")}` : `Nothing logged by ${repName.get(repId) ?? "the assigned rep"} that day`
        };
      });
    };
    repIds.forEach((repId) => {
      const theirCarts = openCarts.filter((row) => row.assigned_rep_id === repId);
      days.forEach((dateKey) => {
        // Only carts they already had that day count against them.
        const dueIds = dueCartIdsFor(theirCarts, dateKey);
        inputs.push({
          repId,
          repName: repName.get(repId) ?? "Unknown",
          dateKey,
          cartsDue: dueIds.size,
          logsMade: logged.get(`${repId}|${dateKey}`) ?? 0,
          cartsLogged: loggedDueCount(repId, dateKey, dueIds),
          lowRateMissed: lowRateMissedFor(repId, dateKey, dueIds)
        });
      });
    });

    const decisions = new Map(((decisionRows ?? []) as any[])
      .map((row) => [`${row.rep_id}|${row.miss_date}`, row]));

    const misses = inputs
      .filter((input) => repDayStatus(input) === "missed")
      .map((input) => {
        const decision = decisions.get(`${input.repId}|${input.dateKey}`);
        return {
          id: decision?.id ?? null,
          repId: input.repId,
          repName: input.repName,
          missDate: input.dateKey,
          cartsDue: input.cartsDue,
          cartsLogged: input.cartsLogged ?? 0,
          cartsMissed: missedCartCount(input),
          // A saved decision keeps the amount it was reviewed at. The Owner
          // approved a specific figure; recomputing it here would silently
          // change what was already agreed if the board or the rate moved.
          // Recalculate against the now-exempt due set. This waives the
          // Interested cart's share without erasing a same-day charge for
          // other carts still assigned to the rep.
          amount: decision ? Math.min(Number(decision.amount ?? 0), dayPenaltyAmount(input)) : dayPenaltyAmount(input),
          status: decision && dayPenaltyAmount(input) === 0 ? "waived" : (decision?.status ?? "pending") as "pending" | "approved" | "waived",
          reviewedByName: decision?.reviewed_by_name ?? "",
          reviewedAt: decision?.reviewed_at ?? null,
          reviewNote: decision?.review_note ?? ""
          ,affectedCarts: affectedCartsFor(input.repId, input.dateKey, new Set(openCarts.filter((row) => row.assigned_rep_id === input.repId && lagosDateKey(row.assigned_at ?? row.created_at) <= input.dateKey).map((row) => row.id)))
          ,loggedThatDay: loggedThatDayFor(input.repId, input.dateKey)
        };
      })
      .sort((left, right) => right.missDate.localeCompare(left.missDate));

    return { days, openCarts, repIds, repName, decisions, dueCartIdsFor, affectedCartsFor, loggedThatDayFor, logged, loggedDueCount, lowRateMissedFor, misses, inputs };
}

// ── GET /api/carts/log-penalties?range= ───────────────────

// ── GET /api/carts/recovery-summary?from=&to=&productId= ──
//
// Did the rep RECOVER the cart, or only clear it? The follow-up grid answers
// one week at a time because it draws a week of columns; this answers any
// range, which is the only way "this month" or "all time" can be asked at all.
//
// ⚠️ COMPUTED SERVER-SIDE ON PURPOSE. The client used to derive this from the
// loaded week's rows, so every period longer than that week was silently
// answered with one week of data. Shipping every cart to the browser to fix
// that would be tens of thousands of rows for six numbers.
router.get("/recovery-summary",
  requireRole("Owner", "Admin", "Manager"),
  async (req, res) => {
    try {
      const orgId = req.user!.orgId;
      const from = typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
      const to = typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : null;
      const productId = typeof req.query.productId === "string" && req.query.productId ? req.query.productId : null;
      const todayKey = lagosDateKey(new Date());

      // The cohort is carts ASSIGNED in the window. A cart handed out on Monday
      // that converts on Thursday belongs to Monday, or no period ever shows
      // what its own carts came to.
      let cartQuery = supabase.from("abandoned_carts")
        .select("id, status, amount, currency, product_id, assigned_rep_id, assigned_at, created_at, closed_at")
        .eq("org_id", orgId)
        .not("assigned_rep_id", "is", null)
        .order("assigned_at", { ascending: true })
        .limit(REPORT_ROW_CEILING);
      if (from) cartQuery = cartQuery.gte("assigned_at", `${from}T00:00:00`);
      if (to) cartQuery = cartQuery.lt("assigned_at", `${addDaysKey(to, 1)}T00:00:00`);
      if (productId) cartQuery = cartQuery.eq("product_id", productId);

      const { data: carts, error: cartsError } = await cartQuery;
      if (cartsError) { res.status(500).json({ error: cartsError.message }); return; }
      const cartRows = carts ?? [];
      const cartIds = cartRows.map((row: any) => row.id);

      if (cartIds.length === 0) {
        res.json({ from, to, totals: emptyRecoveryTotals(), reps: [], flags: emptyRecoveryFlags(), days: [] });
        return;
      }

      const [attempts, orders, { data: people }] = await Promise.all([
        selectByIdBatches<any>(cartIds, (batch) => supabase.from(CART_ATTEMPTS)
          .select("cart_id, rep_id, attempted_at, customer_reached, outcome_code")
          .eq("org_id", orgId).in("cart_id", batch)
          .order("attempted_at", { ascending: true }).limit(REPORT_ROW_CEILING)),
        selectByIdBatches<any>(cartIds, (batch) => supabase.from("orders").select("source_cart_id, status, amount").neq("launch_stage", silentFilterFor(scopeOf(req).role))
          .eq("org_id", orgId).in("source_cart_id", batch).limit(REPORT_ROW_CEILING)),
        supabase.from("users").select("id, name").eq("org_id", orgId).limit(REPORT_ROW_CEILING)
      ]);

      const nameById = new Map((people ?? []).map((row: any) => [row.id, row.name as string]));
      const orderByCart = new Map<string, any>();
      (orders ?? []).forEach((order: any) => {
        // Keep the best outcome per cart: a delivered order outranks any other.
        const current = orderByCart.get(order.source_cart_id);
        if (!current || (order.status === "Delivered" && current.status !== "Delivered")) {
          orderByCart.set(order.source_cart_id, order);
        }
      });
      const attemptsByCart = new Map<string, any[]>();
      (attempts ?? []).forEach((attempt: any) => {
        attemptsByCart.set(attempt.cart_id, [...(attemptsByCart.get(attempt.cart_id) ?? []), attempt]);
      });

      const dayKeyOf = (iso: string | null) => (iso ? lagosDateKey(new Date(iso)) : "");
      const facts = cartRows.map((cart: any) => {
        const own = attemptsByCart.get(cart.id) ?? [];
        const order = orderByCart.get(cart.id) ?? null;
        const firstAt = own.length > 0 ? new Date(own[0].attempted_at).getTime() : null;
        const closedAt = cart.closed_at ? new Date(cart.closed_at).getTime() : null;
        const lastOutcome = own.length > 0 ? String(own[own.length - 1].outcome_code ?? "") : "";
        const label = `${lastOutcome} ${cart.status ?? ""}`.toLowerCase();
        const outcome = order ? "converted"
          : (label.includes("wrong number") || label.includes("not reachable")) ? "wrong_number"
          : label.includes("not interested") ? "not_interested"
          : (label.includes("unresponsive") || label.includes("no response")) ? "unresponsive"
          : "pending";
        const assignedTime = new Date(cart.assigned_at ?? cart.created_at).getTime();
        return {
          repId: cart.assigned_rep_id as string,
          assignedKey: dayKeyOf(cart.assigned_at ?? cart.created_at),
          attempts: own.length,
          reached: own.some((attempt: any) => attempt.customer_reached === true),
          converted: Boolean(order),
          delivered: order?.status === "Delivered",
          revenue: order?.status === "Delivered" ? Number(order.amount ?? cart.amount ?? 0) : 0,
          outcome,
          closedAt,
          // Only carts closed since migration 239 carry a stamp; the rest are
          // skipped by the timing flags rather than guessed at.
          quickClose: closedAt !== null && firstAt !== null && (closedAt - firstAt) >= 0 && (closedAt - firstAt) < 2 * 60_000,
          hoursToFirst: firstAt !== null && Number.isFinite(assignedTime)
            ? Math.max(0, (firstAt - assignedTime) / 3_600_000) : null,
          loggedToday: own.some((attempt: any) => dayKeyOf(attempt.attempted_at) === todayKey),
          open: !["Not interested", "No response", "Converted"].includes(cart.status)
        };
      });

      res.json({
        from, to, todayKey,
        totals: summariseRecovery(facts),
        // ⚠️ Flags PER REP, not just a team total. "6 weak follow-ups" with no
        // name attached is a number nobody can act on - the first question is
        // always whose, and answering it should not need a database.
        reps: [...new Set(facts.map((fact) => fact.repId))].map((repId) => {
          const own = facts.filter((fact) => fact.repId === repId);
          return {
            repId, repName: nameById.get(repId) ?? "Unassigned",
            ...summariseRecovery(own),
            flags: recoveryFlags(own)
          };
        }).sort((a, b) => b.assigned - a.assigned),
        flags: recoveryFlags(facts),
        days: [...new Set(facts.map((fact) => fact.assignedKey))].filter(Boolean).sort()
          .map((key) => ({ key, ...summariseRecovery(facts.filter((fact) => fact.assignedKey === key)) }))
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not build the recovery summary." });
    }
  });

router.get("/log-penalties",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    try {
      const orgId = req.user!.orgId;
      await finePauses(orgId); // the cart-log switch, read by dayPenaltyAmount
      const scope = scopeOf(req);
      const scopeRepId = scope.role === "Sales Rep" ? scope.id : null;
      const requestedRep = typeof req.query.repId === "string" && req.query.repId ? req.query.repId : null;
      const repFilter = scopeRepId ?? requestedRep;

      const todayKey = lagosDateKey(new Date());
      const preset = (RANGE_PRESETS as string[]).includes(String(req.query.range))
        ? (String(req.query.range) as RangePreset)
        : "this_week";
      const range = resolveRange(preset, todayKey);
      // Nothing before go-live is chargeable, so the window never starts earlier.
      const from = range.from && range.from > CART_LOG_PENALTY_START_DATE
        ? range.from
        : CART_LOG_PENALTY_START_DATE;
      const to = range.to;
      const days = to >= from ? chargeableDaysIn(from, to) : [];

      const { days: _boardDays, openCarts, repIds, repName, decisions, dueCartIdsFor, affectedCartsFor, loggedThatDayFor, logged, loggedDueCount, lowRateMissedFor, misses, inputs } =
        await computeCartLogBoard(orgId, repFilter, from, to);

      // ⚠️ Closed days in the CURRENT week, computed OUTSIDE the range filter -
      // the same reason `today` is. A rep who switches the filter to "Today"
      // must not have Monday's debt disappear off their screen; that is exactly
      // the figure Bright wants them unable to miss. Costs one extra attempts
      // query over at most six days.
      const weekStart = mondayOf(todayKey);
      const owedDayKeys = chargeableDaysIn(weekStart, addDays(todayKey, -1))
        .filter((key) => key >= CART_LOG_PENALTY_START_DATE);
      let owedThisWeek: typeof misses = [];
      if (owedDayKeys.length > 0) {
        const { data: weekAttempts } = await supabase.from(CART_ATTEMPTS)
          .select("cart_id, attempted_at, rep_id")
          .eq("org_id", orgId)
          .gte("attempted_at", lagosStartOfDayUtc(owedDayKeys[0]))
          .lt("attempted_at", lagosStartOfDayUtc(todayKey))
          .limit(REPORT_ROW_CEILING);
        const weekLogged = new Map<string, Set<string>>();
        ((weekAttempts ?? []) as any[]).forEach((row) => {
          if (!row.rep_id || !row.cart_id) return;
          const key = `${row.rep_id}|${lagosDateKey(row.attempted_at)}`;
          const seen = weekLogged.get(key);
          if (seen) seen.add(row.cart_id);
          else weekLogged.set(key, new Set([row.cart_id]));
        });
        const weekInputs: RepDayInput[] = [];
        repIds.forEach((repId) => {
          const theirCarts = openCarts.filter((row) => row.assigned_rep_id === repId);
          owedDayKeys.forEach((dateKey) => {
            const dueIds = dueCartIdsFor(theirCarts, dateKey);
            const touched = weekLogged.get(`${repId}|${dateKey}`);
            let loggedDue = 0;
            touched?.forEach((cartId) => { if (dueIds.has(cartId)) loggedDue += 1; });
            weekInputs.push({
              repId,
              repName: repName.get(repId) ?? "Unknown",
              dateKey,
              cartsDue: dueIds.size,
              logsMade: touched?.size ?? 0,
              cartsLogged: loggedDue,
              lowRateMissed: lowRateMissedFor(repId, dateKey, dueIds, touched ?? new Set())
            });
          });
        });
        owedThisWeek = weekInputs
          .filter((input) => repDayStatus(input) === "missed")
          .map((input) => {
            const decision = decisions.get(`${input.repId}|${input.dateKey}`);
            return {
              id: decision?.id ?? null,
              repId: input.repId,
              repName: input.repName,
              missDate: input.dateKey,
              cartsDue: input.cartsDue,
              cartsLogged: input.cartsLogged ?? 0,
              cartsMissed: missedCartCount(input),
              amount: decision ? Math.min(Number(decision.amount ?? 0), dayPenaltyAmount(input)) : dayPenaltyAmount(input),
              status: decision && dayPenaltyAmount(input) === 0 ? "waived" : (decision?.status ?? "pending") as "pending" | "approved" | "waived",
              reviewedByName: decision?.reviewed_by_name ?? "",
              reviewedAt: decision?.reviewed_at ?? null,
              reviewNote: decision?.review_note ?? ""
              ,affectedCarts: affectedCartsFor(input.repId, input.dateKey, new Set(openCarts.filter((row) => row.assigned_rep_id === input.repId && lagosDateKey(row.assigned_at ?? row.created_at) <= input.dateKey).map((row) => row.id)))
          ,loggedThatDay: loggedThatDayFor(input.repId, input.dateKey)
            };
          })
          .sort((left, right) => right.missDate.localeCompare(left.missDate));
      }

      const approved = misses.filter((row) => row.status === "approved");
      const pending = misses.filter((row) => row.status === "pending");

      // ⚠️ Today is computed OUTSIDE the selected range. A rep looking at last
      // month still needs to know they have not logged today - the one thing
      // they can still act on - and hiding it behind a date filter would make
      // the warning disappear exactly when someone is browsing history.
      const myRepId = scopeRepId ?? requestedRep;
      // Same due rule as the history (paused reschedules / Interested left out).
      const dueToday = dueCartIdsFor(openCarts.filter((row) => !myRepId || row.assigned_rep_id === myRepId), todayKey);
      const todaysCarts = openCarts.filter((row) =>
        (!myRepId || row.assigned_rep_id === myRepId) && dueToday.has(row.id as string));
      let todayAttempts = 0;
      if (myRepId) {
        todayAttempts = logged.get(`${myRepId}|${todayKey}`) ?? 0;
      }
      const standing = myRepId
        ? todayStanding({
          repId: myRepId, repName: repName.get(myRepId) ?? "You",
          dateKey: todayKey, cartsDue: todaysCarts.length, logsMade: todayAttempts,
          // Intersected with the board, same as the historical rows above.
          cartsLogged: loggedDueCount(myRepId, todayKey, new Set(todaysCarts.map((row) => row.id as string))),
          lowRateMissed: lowRateMissedFor(myRepId, todayKey, new Set(todaysCarts.map((row) => row.id as string)))
        })
        : null;

      // For a supervisor: how many reps have logged nothing yet today.
      // ⚠️ Now catches a PARTIALLY worked board, not just an untouched one. Under
      // the per-cart rate a rep who logged 5 of 40 is still exposed to ₦17,500,
      // and the old "logsMade === 0" filter would have shown them as fine.
      const repsAtRiskToday = myRepId ? [] : [...new Set(todaysCarts.map((row) => row.assigned_rep_id))]
        .filter((repId): repId is string => Boolean(repId))
        .map((repId) => {
          const theirDueIds = new Set(todaysCarts
            .filter((row) => row.assigned_rep_id === repId)
            .map((row) => row.id as string));
          const input: RepDayInput = {
            repId,
            repName: repName.get(repId) ?? "Unknown",
            dateKey: todayKey,
            cartsDue: theirDueIds.size,
            logsMade: logged.get(`${repId}|${todayKey}`) ?? 0,
            cartsLogged: loggedDueCount(repId, todayKey, theirDueIds),
            lowRateMissed: lowRateMissedFor(repId, todayKey, theirDueIds)
          };
          const cartsRemaining = missedCartCount(input);
          return { ...input, cartsRemaining, atRisk: dayPenaltyAmount(input) };
        })
        .filter((row) => row.cartsRemaining > 0)
        .sort((left, right) => right.atRisk - left.atRisk);

      res.json({
        range: preset,
        from, to, todayKey,
        phase: penaltyPhase(todayKey),
        missAmount: CART_LOG_MISS_AMOUNT,
        chargeableDays: days.length,
        misses,
        owedThisWeek,
        byRep: summariseRepPenalties(inputs),
        /** Present tense, for the person reading. Null for a supervisor. */
        today: standing,
        /** Supervisor view: who has logged nothing yet today. */
        repsAtRiskToday,
        totals: {
          pendingCount: pending.length,
          pendingAmount: pending.reduce((sum, row) => sum + row.amount, 0),
          approvedCount: approved.length,
          approvedAmount: approved.reduce((sum, row) => sum + row.amount, 0),
          waivedCount: misses.filter((row) => row.status === "waived").length
        }
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not load log penalties." });
    }
  });

const ReviewSchema = z.object({
  repId: z.string().uuid(),
  missDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["approved", "waived"]),
  note: z.string().trim().max(250).default("")
}).strict();

// ── POST /api/carts/log-penalties/review ──────────────────
router.post("/log-penalties/review", requireRole("Owner"), async (req, res) => {
  try {
    const parsed = ReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
    const orgId = req.user!.orgId;
    const body = parsed.data;

    // ⚠️ Owner only, and only ever on a day at or after go-live. A charge for a
    // day the reps were never warned about must not be creatable even by hand.
    if (body.missDate < CART_LOG_PENALTY_START_DATE) {
      res.status(400).json({ error: `Penalties only apply from ${CART_LOG_PENALTY_START_DATE}.` });
      return;
    }
    const pause = body.status === "approved" ? await finePauseOn(orgId, "cart_log", body.missDate) : null;
    if (pause) { res.status(400).json({ error: finePauseMessage(pause) }); return; }

    const [{ data: actor }, { data: rep }] = await Promise.all([
      supabase.from("users").select("name").eq("id", req.user!.id).maybeSingle(),
      supabase.from("users").select("name").eq("id", body.repId).eq("org_id", orgId).maybeSingle()
    ]);
    if (!rep) { res.status(400).json({ error: "That rep is not in this organisation." }); return; }

    const { error } = await supabase.from("cart_log_misses").upsert({
      org_id: orgId,
      rep_id: body.repId,
      rep_name: String(rep.name ?? "").trim(),
      miss_date: body.missDate,
      amount: CART_LOG_MISS_AMOUNT,
      status: body.status,
      reviewed_by: req.user!.id,
      reviewed_by_name: String(actor?.name ?? "").trim() || "Unknown",
      reviewed_at: new Date().toISOString(),
      review_note: body.note
    }, { onConflict: "org_id,rep_id,miss_date" });
    if (error) { res.status(500).json({ error: error.message }); return; }

    res.json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not save that decision." });
  }
});

// ── The automatic assignment panel ──────────────────────────────────────────
// Everything the Abandoned Carts sidebar shows: whether the rotation is
// running, who is next, what each rep is carrying, and what was handed out
// recently.
//
// ⚠️ ONLINE STATUS IS OWNER-ONLY. Bright was explicit: only the Owner sees who
// is online. Everybody else gets the workload numbers without the presence
// dots, so a rep cannot use this screen to watch their colleagues.
/**
 * The branch's hand-out rules, for EVERY role. The rep's countdown on each cart
 * has to use the same wait, hours and closing-hour fast lane as the job, or it
 * promises a rep who is not coming - it used a fixed 10 minutes and 17:30
 * while Nigeria waited 15. Rules only: who is online and the queue stay on the
 * managers' panel below.
 */
router.get("/assignment-rules", async (req, res) => {
  try {
    const branchId = req.user!.branchId ?? null;
    const rules = branchId ? await assignmentRulesForBranch(branchId) : DEFAULT_ASSIGNMENT_RULES;
    res.json({
      ...rules,
      closingRushWindowMinutes: CLOSING_RUSH_WINDOW_MINUTES,
      closingRushWaitMinutes: CLOSING_RUSH_WAIT_MINUTES
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not read the hand-out rules." });
  }
});

router.get("/assignment-panel", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const branchId = req.user!.branchId ?? null;
    const isOwner = req.user!.role === "Owner";

    const rules = branchId ? await assignmentRulesForBranch(branchId) : DEFAULT_ASSIGNMENT_RULES;
    const reps = await eligibleReps(orgId, branchId);
    const takeover = await cartTakeoverForBranch(orgId, branchId);
    const next = nextRepInLine(reps);
    // Who may take every cart: active Admins and Managers in this branch.
    const { data: staff } = await supabase.from("users").select("id, name, role")
      .eq("org_id", orgId).eq("active", true).eq("is_demo", false).in("role", [...TAKEOVER_ROLES]).order("name");
    const branchMembers = branchId ? await userIdsInBranch(branchId) : null;
    const takeoverCandidates = ((staff ?? []) as any[]).filter((u) => !branchMembers || branchMembers.has(u.id))
      .map((u) => ({ id: u.id as string, name: (u.name ?? "") as string, role: u.role as string }));
    const { count: totalReps, error: totalRepsError } = await supabase
      .from("users")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("role", "Sales Rep")
      .eq("active", true)
      .eq("is_demo", false);
    if (totalRepsError) throw new Error(totalRepsError.message);

    // Unassigned carts that this rotation would pick up - the half-finished
    // ones with a phone. A complete cart is the converter's job, not this.
    let openQuery = supabase
      .from("abandoned_carts")
      .select("id, customer, phone, address, city, state, product_id, package_id, assigned_rep_id, last_activity, assigned_at")
      .in("status", ["Open abandoned", "In progress"])
      .is("merged_into", null)
      .gte("last_activity", new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString())
      .limit(500);
    if (branchId) openQuery = openQuery.eq("branch_id", branchId);
    const { data: openCarts } = await openQuery;

    const workable = (openCarts ?? []).filter((cart: any) =>
      hasReachablePhone(cart.phone) && !cartCanBecomeOrder(cart));
    const unassigned = workable.filter((cart: any) => !cart.assigned_rep_id).length;

    // Presence, for the Owner only.
    let onlineIds = new Set<string>();
    if (isOwner) {
      const cutoff = new Date(Date.now() - 150 * 1000).toISOString();
      const { data: presence } = await supabase
        .from("user_presence_sessions")
        .select("user_id")
        .gte("last_seen_at", cutoff);
      onlineIds = new Set((presence ?? []).map((row: any) => row.user_id));
    }

    // Recently handed out, newest first.
    let recentQuery = supabase
      .from("abandoned_carts")
      .select("id, customer, assigned_rep_id, assigned_at")
      .not("assigned_at", "is", null)
      .order("assigned_at", { ascending: false })
      .limit(8);
    if (branchId) recentQuery = recentQuery.eq("branch_id", branchId);
    const { data: recent } = await recentQuery;
    const repNames = new Map<string, string>(reps.map((rep) => [rep.id, rep.name]));
    for (const person of takeoverCandidates) if (!repNames.has(person.id)) repNames.set(person.id, person.name);

    res.json({
      active: rules.enabled,
      mode: "rotation",
      assignmentDelayMinutes: rules.assignmentDelayMinutes,
      contactSlaMinutes: rules.contactSlaMinutes,
      workStartMinute: rules.workStartMinute,
      workEndMinute: rules.workEndMinute,
      worksSunday: rules.worksSunday,
      windowOpenNow: isAssignmentWindowOpen(rules),
      canEditRules: ["Owner", "Admin"].includes(req.user!.role),
      eligibleReps: reps.length,
      totalReps: totalReps ?? reps.length,
      // "All carts to one person" switch (Bright, 24 Dec 2026).
      takeover: {
        enabled: takeover.enabled,
        userId: takeover.userId,
        userName: takeover.user?.name ?? takeoverCandidates.find((p) => p.id === takeover.userId)?.name ?? null,
        // On, but the person cannot take carts any more: the rotation is used.
        working: takeover.enabled && takeover.user !== null
      },
      takeoverCandidates,
      unassignedCarts: unassigned,
      showsPresence: isOwner,
      // ⚠️ LISTED IN TURN ORDER, THE SAME ORDER THEY WILL BE PICKED IN.
      // Sorting this list any other way would put a "Next" badge somewhere down
      // the list and make the panel look broken.
      reps: [...reps]
        .sort((a, b) => {
          if (a.lastAssignedAt === null && b.lastAssignedAt !== null) return -1;
          if (b.lastAssignedAt === null && a.lastAssignedAt !== null) return 1;
          if (a.lastAssignedAt && b.lastAssignedAt && a.lastAssignedAt !== b.lastAssignedAt) {
            return a.lastAssignedAt < b.lastAssignedAt ? -1 : 1;
          }
          return a.roundRobinPosition - b.roundRobinPosition || a.name.localeCompare(b.name);
        })
        .map((rep) => ({
          id: rep.id,
          name: rep.name,
          openCarts: rep.openCarts,
          isNext: rep.id === next?.id,
          online: isOwner ? onlineIds.has(rep.id) : null
        })),
      recentAssignments: (recent ?? []).map((row: any) => ({
        cartId: row.id,
        customer: row.customer ?? "",
        repName: repNames.get(row.assigned_rep_id) ?? "",
        assignedAt: row.assigned_at
      }))
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the assignment panel." });
  }
});

/**
 * Change how carts are handed out.
 *
 * ⚠️ OWNER AND ADMIN ONLY. A Manager watches the board and chases; letting them
 * widen the call deadline would let the person being measured move the line.
 *
 * The bounds are checked here AND by the table's own constraints. Two guards on
 * purpose: these numbers drive a job that rings real customers, and a one-minute
 * wait would hand over a cart while the customer is still typing.
 */
router.put("/assignment-rules", requireRole("Owner", "Admin"), async (req, res) => {
  const parsed = z.object({
    enabled: z.boolean(),
    assignmentDelayMinutes: z.number().int().min(1).max(240),
    contactSlaMinutes: z.number().int().min(1).max(240),
    workStartMinute: z.number().int().min(0).max(1439),
    workEndMinute: z.number().int().min(1).max(1440),
    worksSunday: z.boolean()
  }).strict().safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  if (parsed.data.workEndMinute <= parsed.data.workStartMinute) {
    res.status(400).json({ error: "The day has to end after it starts." });
    return;
  }

  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch before changing its rules." }); return; }

  const { error } = await supabase
    .from("cart_assignment_settings")
    .update({
      enabled: parsed.data.enabled,
      assignment_delay_minutes: parsed.data.assignmentDelayMinutes,
      contact_sla_minutes: parsed.data.contactSlaMinutes,
      work_start_minute: parsed.data.workStartMinute,
      work_end_minute: parsed.data.workEndMinute,
      works_sunday: parsed.data.worksSunday,
      updated_at: new Date().toISOString(),
      updated_by: req.user!.id
    })
    .eq("branch_id", branchId)
    .eq("org_id", req.user!.orgId);
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json({ saved: true });
});

/**
 * "All carts to one person" (Bright, 24 Dec 2026): on, every cart in the branch
 * goes to the chosen Admin or Manager instead of the rotation; off, back to the
 * rotation. Carts already handed out stay where they are.
 * Owner and Admin, like the other hand-out rules.
 */
router.put("/assignment-takeover", requireRole("Owner", "Admin"), async (req, res) => {
  const parsed = z.object({ enabled: z.boolean(), userId: z.string().uuid().nullable() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const branchId = req.user!.branchId;
  if (!branchId) { res.status(400).json({ error: "Open a branch before changing its rules." }); return; }
  const orgId = req.user!.orgId;
  const { enabled, userId } = parsed.data;
  if (enabled && !userId) { res.status(400).json({ error: "Pick who should get the carts before turning this on." }); return; }
  if (userId) {
    const { data: person } = await supabase.from("users").select("id, role, active, is_demo").eq("org_id", orgId).eq("id", userId).maybeSingle();
    const members = await userIdsInBranch(branchId);
    if (!person || (person as any).active === false || (person as any).is_demo === true
      || !(TAKEOVER_ROLES as readonly string[]).includes(String((person as any).role)) || (members && !members.has(userId))) {
      res.status(400).json({ error: "That person can't take carts. Pick an active Admin or Manager in this branch." });
      return;
    }
  }
  const { error } = await supabase.from("cart_assignment_settings")
    .update({ takeover_enabled: enabled, takeover_user_id: userId, updated_at: new Date().toISOString(), updated_by: req.user!.id })
    .eq("branch_id", branchId).eq("org_id", orgId);
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json({ saved: true });
});

export default router;
