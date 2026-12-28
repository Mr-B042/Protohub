import { CURRENCIES } from "../lib/currencies.js";
import { liteOrder, slimOrder } from "../lib/lite-lists.js";
import { encodeCompactRows } from "../lib/compact-rows.js";
import { featureSwitchOn, listFormat } from "../lib/feature-switches.js";
import { fetchPagesTogether } from "../lib/paged-fetch.js";
import { leadConverted } from "../lib/social-leads.js";
import { Router } from "express";
import { humanFieldErrors } from "../lib/validation-message.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildAgentAssignmentSnapshot } from "../lib/agent-coverage.js";
import { buildAgentLocationSnapshot, resolveAgentLocationForOrder } from "../lib/agent-locations.js";
import { appendCartJourneyEvent } from "../lib/cart-journey.js";
import { cancelActiveFollowUpTasksForOrder, recordContactAttemptAndNextAction, refreshOrderFollowUpSummary, syncOrderFollowUpTask, taskStatusFor } from "../lib/follow-up-workflow.js";
import { classifyFollowUpOutcome, FOLLOW_UP_RECOVERY_BUCKETS } from "../lib/follow-up-outcomes.js";
import { buildPackageComponentSnapshot, normalizeSnapshotLines, orderInventoryLinesFromRow, primaryInventoryProductId, scalePackageComponentLines, type OrderInventoryLine } from "../lib/order-inventory.js";
import { describeOrderItemChanges } from "../lib/order-item-audit.js";
import { REPORT_ROW_CEILING } from "../lib/query-limits.js";
import { formatOrderForWhatsAppDispatch, type WhatsAppDispatchOrderRow } from "../lib/order-whatsapp-dispatch.js";
import { isPerUserWhatsAppDispatch } from "../lib/whatsapp-dispatch-mode.js";
import { logger } from "../lib/logger.js";
import { syncOrderDeliveryExpense } from "../lib/order-delivery-expense.js";
import { supabase } from "../lib/supabase.js";
import { applyBranchScope, requireAuth, requireRole, scopeOf } from "../middleware/auth.js";
import { winBackProblem } from "../lib/win-back.js";
import { isFrontlineRepRole } from "../lib/roles.js";
import {
  sendOrderStatusEmail, sendNewOrderEmail,
  sendInternalNewOrderEmail, sendOrderAssignedEmail,
  sendInternalDeliveredEmail
} from "../lib/mailer.js";
import { notifyOrderEvent } from "../lib/order-notifications.js";
import { orderStatusLabel, scheduledLabel } from "../lib/order-status-label.js";
import { hideSilentOrders, productLaunch } from "../lib/product-launch.js";
import { sendNewOrderSms, sendOrderStatusSms } from "../lib/sms.js";
import {
  sendOrderNewCustomerWhatsApp,
  sendOrderNewRepWhatsApp,
  sendOrderScheduledCustomerWhatsApp,
  sendOrderFailedCustomerWhatsApp,
  sendOrderDeliveredCustomerWhatsApp
} from "../lib/whatsapp.js";
import { applyOrderMarketingScope } from "../lib/marketing-attribution.js";
import { generateOrderReceiptPdf, fetchReceiptBranding } from "../lib/order-receipt-pdf.js";
import { sendConnectedUserWhatsAppToJid } from "../lib/whatsapp-runtime.js";
import { confirmationNeedsSalesExpansionLog } from "../lib/sales-expansion.js";
import { inventoryOperationsOrder } from "../lib/inventory-operations-access.js";
import { applyInventoryMovements, classifyDatabaseError } from "../lib/inventory-movements.js";
import { availableAfterDeliveredReservations, deliveredStockShortfallMessage } from "../lib/delivered-stock-reservations.js";

import {
  checkAgentStock, normalizeAdditionalLines, orderMoneyBreakdown, stockShortfallMessage
} from "../lib/order-additional-lines.js";
import { refreshPendingDeliveredLines } from "../lib/delivered-stock-refresh.js";
import { silentFilterFor } from "../lib/product-launch.js";
import { tidyOrderState } from "../lib/order-state.js";

const router = Router();
router.use(requireAuth);

const TimelineNoteSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().min(1),
  by: z.string().min(1).max(120),
  date: z.string().min(1).max(80),
  followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  followUpAt: z.string().min(1).max(80).optional()
});
const parsePlannedOrderMetadata = (value: unknown) => {
  if (!value) {
    return {} as { scheduledAt?: string; timelineNotes?: unknown[]; legacyText?: string };
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    return {
      scheduledAt: typeof record.scheduledAt === "string" ? record.scheduledAt : undefined,
      timelineNotes: Array.isArray(record.timelineNotes) ? record.timelineNotes : undefined,
      legacyText: typeof record.legacyText === "string" ? record.legacyText : undefined
    };
  }
  if (typeof value !== "string" || !value.trim()) {
    return {} as { scheduledAt?: string; timelineNotes?: unknown[]; legacyText?: string };
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { legacyText: value } as { scheduledAt?: string; timelineNotes?: unknown[]; legacyText?: string };
    }
    const record = parsed as Record<string, unknown>;
    return {
      scheduledAt: typeof record.scheduledAt === "string" ? record.scheduledAt : undefined,
      timelineNotes: Array.isArray(record.timelineNotes) ? record.timelineNotes : undefined,
      legacyText: typeof record.legacyText === "string" ? record.legacyText : undefined
    };
  } catch {
    return { legacyText: value } as { scheduledAt?: string; timelineNotes?: unknown[]; legacyText?: string };
  }
};

const queueCartJourneyEvent = (args: Parameters<typeof appendCartJourneyEvent>[0]) =>
  appendCartJourneyEvent(args).catch(() => undefined);
const serializePlannedOrderMetadata = (
  currentNotes: unknown,
  next: { scheduledAt?: string | null; timelineNotes?: unknown[] | null }
) => {
  const existing = parsePlannedOrderMetadata(currentNotes);
  const payload: Record<string, unknown> = {};
  const scheduledAt = next.scheduledAt !== undefined ? next.scheduledAt ?? undefined : existing.scheduledAt;
  const timelineNotes = next.timelineNotes !== undefined ? next.timelineNotes ?? [] : existing.timelineNotes;
  if (scheduledAt) payload.scheduledAt = scheduledAt;
  if (Array.isArray(timelineNotes) && timelineNotes.length > 0) payload.timelineNotes = timelineNotes;
  if (existing.legacyText) payload.legacyText = existing.legacyText;
  return Object.keys(payload).length > 0 ? JSON.stringify(payload) : null;
};
const isMissingPlannedColumnsError = (error: { code?: string; message?: string } | null | undefined) =>
  error?.code === "42703" || /scheduled_at|timeline_notes|confirmation_checked|preferred_delivery/i.test(error?.message ?? "");
const isMissingDateAuditColumnsError = (error: { code?: string; message?: string } | null | undefined) =>
  error?.code === "42703" || /original_created_at|created_at_corrected_at|created_at_corrected_by|created_at_correction_reason|original_delivered_date|delivered_date_corrected_at|delivered_date_corrected_by|delivered_date_correction_reason/i.test(error?.message ?? "");
const isMissingRemittanceSnapshotColumnsError = (error: { code?: string; message?: string } | null | undefined) =>
  error?.code === "42703" || /order_created_at_snapshot|order_delivered_date_snapshot|product_id_snapshot|product_name_snapshot|package_name_snapshot|customer_snapshot|assigned_rep_id_snapshot|agent_id_snapshot|order_amount_snapshot|logistics_cost_snapshot|expected_remittance_snapshot/i.test(error?.message ?? "");

const numericAmount = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};
const roundMoney = (value: number) => Math.round(value * 100) / 100;
const directWhatsAppPerMinuteLimit = Math.max(1, Number(process.env.WHATSAPP_USER_DIRECT_RATE_LIMIT_PER_MINUTE ?? 3) || 3);
const directWhatsAppDailyLimit = Math.max(1, Number(process.env.WHATSAPP_USER_DIRECT_RATE_LIMIT_PER_DAY ?? 80) || 80);
const hasOwn = (record: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key);

const remittanceReceivedAtToIso = (value: unknown) => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return null;
  }
  const iso = new Date(`${value.trim()}T12:00:00+01:00`).toISOString();
  return Number.isNaN(new Date(iso).getTime()) ? null : iso;
};

const normalizeEditableCreatedAt = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  const inferredDateKey = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)
    ? trimmed.slice(0, 10)
    : parsed.toISOString().slice(0, 10);
  return {
    iso: parsed.toISOString(),
    dateKey: inferredDateKey
  };
};

const WhatsAppDispatchSchema = z.object({
  sendMode: z.enum(["assisted", "direct"]),
  destinationId: z.string().uuid().optional(),
  destinationLabel: z.string().trim().max(120).optional(),
  destinationType: z.enum(["group", "phone", "manual_group"]).optional(),
  force: z.boolean().optional()
});

type WhatsAppDestinationRow = {
  id: string;
  org_id: string;
  user_id: string;
  label: string;
  destination_type: "group" | "phone" | "manual_group";
  group_jid?: string | null;
  phone?: string | null;
  active?: boolean | null;
  is_default?: boolean | null;
};

const WHATSAPP_DISPATCH_ORDER_SELECT = [
  "id",
  "org_id",
  "customer",
  "phone",
  "whatsapp",
  "address",
  "city",
  "state",
  "product_name",
  "package_name",
  "quantity",
  "amount",
  "currency",
  "assigned_rep_id",
  "cross_sell_lines",
  "additional_lines",
  "free_gift_lines",
  "package_components_snapshot"
].join(", ");

const normalizePhoneDigits = (value: string | null | undefined) => String(value ?? "").replace(/\D/g, "");
const normalizeCustomerWhatsAppPhone = (value: string | null | undefined) => {
  const digits = normalizePhoneDigits(value);
  if (!digits) return "";
  if (digits.startsWith("234") && digits.length >= 13 && digits.length <= 15) return digits;
  if (digits.startsWith("0") && digits.length === 11) return `234${digits.slice(1)}`;
  if (!digits.startsWith("0") && digits.length === 10) return `234${digits}`;
  if (!digits.startsWith("0") && digits.length >= 11 && digits.length <= 15) return digits;
  return digits;
};
const orderWhatsAppTarget = (order: { phone?: string | null; whatsapp?: string | null }) =>
  order.whatsapp?.trim() || order.phone?.trim() || "";

async function loadWhatsAppDispatchOrder(orgId: string, orderId: string, scopeRole?: string) {
  const { data, error } = await supabase
    .from("orders")
    .select(WHATSAPP_DISPATCH_ORDER_SELECT).neq("launch_stage", silentFilterFor(scopeRole))
    .eq("org_id", orgId)
    .eq("id", orderId)
    .single();

  if (error) throw error;
  return data as unknown as (WhatsAppDispatchOrderRow & { assigned_rep_id?: string | null });
}

function canDispatchWhatsAppOrder(role: string, userId: string, order: { assigned_rep_id?: string | null }) {
  if (["Owner", "Admin", "Manager"].includes(role)) return true;
  return order.assigned_rep_id === userId;
}

/**
 * First time an order went to the WhatsApp group (Bright, 6 Nov 2026: extra
 * information beside the confirmed time; migration 324). Only the first time,
 * and only while the order is open: updated_at is read as a closure time in
 * places, and this update moves it.
 */
async function markGroupSent(orgId: string, orderId: string): Promise<string | null> {
  const { data, error } = await supabase.from("orders").update({ group_sent_at: new Date().toISOString() })
    .eq("org_id", orgId).eq("id", orderId).is("group_sent_at", null)
    .not("status", "in", "(Delivered,Cancelled,Failed)")
    .select("group_sent_at");
  if (error) throw error;
  if (data?.length) return String((data[0] as any).group_sent_at);
  // launch-safe: callers loaded this order through loadWhatsAppDispatchOrder (Silent Test hidden); only its group time is read.
  const { data: row } = await supabase.from("orders").select("group_sent_at").eq("org_id", orgId).eq("id", orderId).maybeSingle();
  return (row as any)?.group_sent_at ? String((row as any).group_sent_at) : null;
}

async function loadUserWhatsAppAccount(orgId: string, userId: string) {
  const { data, error } = await supabase
    .from("whatsapp_user_accounts")
    .select("*")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

// Shared dispatch: every rep's direct send routes through the ONE connected account in
// the org (the admin/owner who scanned the QR and is in the groups), so reps don't each
// need to connect their own WhatsApp. Falls back to the actor if none is connected.
async function resolveOrgDispatchAccountUserId(orgId: string, fallbackUserId: string, perUser = false): Promise<string> {
  if (perUser) return fallbackUserId;  // per-user mode: dispatch from the actor's OWN account
  const { data } = await supabase
    .from("whatsapp_user_accounts")
    .select("user_id")
    .eq("org_id", orgId)
    .eq("connection_status", "connected")
    .order("last_connected_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  return data?.user_id ?? fallbackUserId;
}

// Destinations are an ORG-SHARED setup now (admin/owner create, everyone dispatches
// with them), so these loaders are scoped to the org, not the requesting user.
async function loadDefaultWhatsAppDestination(orgId: string, userId: string, perUser = false) {
  let query = supabase
    .from("whatsapp_user_destinations")
    .select("*")
    .eq("org_id", orgId)
    .eq("active", true);
  if (perUser) query = query.eq("user_id", userId);  // per-user mode: each member's own setup
  const { data, error } = await query
    .order("is_default", { ascending: false })
    .order("last_used_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as WhatsAppDestinationRow | null;
}

async function loadOwnedWhatsAppDestination(orgId: string, userId: string, destinationId: string, perUser = false) {
  let query = supabase
    .from("whatsapp_user_destinations")
    .select("*")
    .eq("id", destinationId)
    .eq("org_id", orgId)
    .eq("active", true);
  if (perUser) query = query.eq("user_id", userId);
  const { data, error } = await query.single();
  if (error) throw error;
  return data as WhatsAppDestinationRow;
}

function resolveDispatchDestination(payload: z.infer<typeof WhatsAppDispatchSchema>, saved: WhatsAppDestinationRow | null): WhatsAppDestinationRow {
  if (saved) return saved;
  return {
    id: "",
    org_id: "",
    user_id: "",
    label: payload.destinationLabel?.trim() || "Manual WhatsApp group",
    destination_type: payload.destinationType ?? "manual_group",
    group_jid: null,
    phone: null,
    active: true,
    is_default: false
  };
}

function destinationRecipient(destination: WhatsAppDestinationRow) {
  if (destination.destination_type === "group") {
    const jid = destination.group_jid?.trim() || "";
    return { recipientJid: jid, recipientPhone: null, directTarget: jid };
  }
  if (destination.destination_type === "phone") {
    const phone = normalizePhoneDigits(destination.phone);
    return { recipientJid: phone ? `${phone}@s.whatsapp.net` : "", recipientPhone: phone || null, directTarget: phone };
  }
  return { recipientJid: "", recipientPhone: null, directTarget: "" };
}

async function insertWhatsAppDispatchLog(payload: Record<string, unknown>) {
  const { data, error } = await supabase
    .from("whatsapp_order_dispatches")
    .insert(payload)
    .select()
    .single();
  if (error) throw error;
  return data as Record<string, unknown>;
}

async function updateWhatsAppDispatchLog(id: string, payload: Record<string, unknown>) {
  const { data, error } = await supabase
    .from("whatsapp_order_dispatches")
    .update(payload)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as Record<string, unknown>;
}

async function checkDirectWhatsAppRateLimit(orgId: string, userId: string) {
  const now = Date.now();
  const minuteIso = new Date(now - 60_000).toISOString();
  const dayIso = new Date(now - 24 * 60 * 60_000).toISOString();
  const [minuteResult, dayResult] = await Promise.all([
    supabase
      .from("whatsapp_order_dispatches")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("sender_user_id", userId)
      .eq("send_mode", "direct")
      .in("status", ["queued", "sent"])
      .gte("created_at", minuteIso),
    supabase
      .from("whatsapp_order_dispatches")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("sender_user_id", userId)
      .eq("send_mode", "direct")
      .in("status", ["queued", "sent"])
      .gte("created_at", dayIso)
  ]);
  if (minuteResult.error) throw minuteResult.error;
  if (dayResult.error) throw dayResult.error;
  if ((minuteResult.count ?? 0) >= directWhatsAppPerMinuteLimit) {
    return `Direct WhatsApp limit hit: ${directWhatsAppPerMinuteLimit} sends per minute.`;
  }
  if ((dayResult.count ?? 0) >= directWhatsAppDailyLimit) {
    return `Direct WhatsApp daily limit hit: ${directWhatsAppDailyLimit} sends per day.`;
  }
  return null;
}

async function findRecentDuplicateDispatch(orgId: string, userId: string, orderId: string, destinationId: string) {
  if (!destinationId) return null;
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data, error } = await supabase
    .from("whatsapp_order_dispatches")
    .select("id, created_at")
    .eq("org_id", orgId)
    .eq("sender_user_id", userId)
    .eq("order_id", orderId)
    .eq("destination_id", destinationId)
    .eq("send_mode", "direct")
    .in("status", ["queued", "sent"])
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

const DATE_AUDIT_UPDATE_KEYS = [
  "original_created_at",
  "created_at_corrected_at",
  "created_at_corrected_by",
  "created_at_correction_reason",
  "original_delivered_date",
  "delivered_date_corrected_at",
  "delivered_date_corrected_by",
  "delivered_date_correction_reason"
] as const;

const stripUpdateKeys = <T extends Record<string, unknown>>(source: T, keys: readonly string[]) => {
  const clone = { ...source };
  for (const key of keys) delete clone[key];
  return clone;
};

const buildCreatedAtCorrectionAuditUpdates = (
  current: Record<string, any> | null | undefined,
  nextCreatedAtIso: string,
  reason: string,
  userId: string
) => {
  const updates: Record<string, unknown> = {
    created_at_corrected_at: new Date().toISOString(),
    created_at_corrected_by: userId,
    created_at_correction_reason: reason
  };
  const currentCreatedAt = typeof current?.created_at === "string" ? current.created_at : null;
  const originalCreatedAt = typeof current?.original_created_at === "string" ? current.original_created_at : null;
  if (!originalCreatedAt && currentCreatedAt && currentCreatedAt !== nextCreatedAtIso) {
    updates.original_created_at = currentCreatedAt;
  }
  return updates;
};

const buildDeliveredDateCorrectionAuditUpdates = (
  current: Record<string, any> | null | undefined,
  nextDeliveredDate: string,
  reason: string | undefined,
  userId: string
) => {
  const updates: Record<string, unknown> = {
    delivered_date_corrected_at: new Date().toISOString(),
    delivered_date_corrected_by: userId,
    delivered_date_correction_reason: (reason ?? "Delivered date corrected").trim().slice(0, 500)
  };
  const currentDeliveredDate = typeof current?.delivered_date === "string" ? current.delivered_date : null;
  const originalDeliveredDate = typeof current?.original_delivered_date === "string" ? current.original_delivered_date : null;
  if (!originalDeliveredDate && currentDeliveredDate && currentDeliveredDate !== nextDeliveredDate) {
    updates.original_delivered_date = currentDeliveredDate;
  }
  return updates;
};

const logRemittanceDelta = async (args: {
  orgId: string;
  orderId: string;
  previousAmountRemitted: unknown;
  nextAmountRemitted: unknown;
  userId?: string | null;
  userName?: string | null;
  reason: string;
  receivedAt?: string;
  snapshot?: {
    orderCreatedAt?: unknown;
    orderDeliveredDate?: unknown;
    productId?: unknown;
    productName?: unknown;
    packageName?: unknown;
    customer?: unknown;
    assignedRepId?: unknown;
    agentId?: unknown;
    orderAmount?: unknown;
    logisticsCost?: unknown;
  };
}) => {
  const previous = numericAmount(args.previousAmountRemitted);
  const next = numericAmount(args.nextAmountRemitted);
  const delta = Math.round((next - previous) * 100) / 100;
  if (delta === 0) return;

  const payload: Record<string, unknown> = {
    org_id: args.orgId,
    order_id: args.orderId,
    delta_amount: delta,
    previous_amount_remitted: previous,
    running_amount_remitted: next,
    logged_by_user_id: args.userId ?? null,
    logged_by_name: args.userName ?? null,
    reason: args.reason
  };
  if (args.receivedAt) {
    payload.received_at = args.receivedAt;
  }
  if (args.snapshot) {
    const orderAmount = numericAmount(args.snapshot.orderAmount);
    const logisticsCost = numericAmount(args.snapshot.logisticsCost);
    payload.order_created_at_snapshot = typeof args.snapshot.orderCreatedAt === "string" ? args.snapshot.orderCreatedAt : null;
    payload.order_delivered_date_snapshot = typeof args.snapshot.orderDeliveredDate === "string" ? args.snapshot.orderDeliveredDate : null;
    payload.product_id_snapshot = args.snapshot.productId ?? null;
    payload.product_name_snapshot = typeof args.snapshot.productName === "string" ? args.snapshot.productName : null;
    payload.package_name_snapshot = typeof args.snapshot.packageName === "string" ? args.snapshot.packageName : null;
    payload.customer_snapshot = typeof args.snapshot.customer === "string" ? args.snapshot.customer : null;
    payload.assigned_rep_id_snapshot = args.snapshot.assignedRepId ?? null;
    payload.agent_id_snapshot = args.snapshot.agentId ?? null;
    payload.order_amount_snapshot = orderAmount;
    payload.logistics_cost_snapshot = logisticsCost;
    payload.expected_remittance_snapshot = Math.max(0, Math.round((orderAmount - logisticsCost) * 100) / 100);
  }

  let { error } = await supabase.from("remittance_transactions").insert(payload);
  if (error && isMissingRemittanceSnapshotColumnsError(error)) {
    ({ error } = await supabase
      .from("remittance_transactions")
      .insert(stripUpdateKeys(payload, [
        "order_created_at_snapshot",
        "order_delivered_date_snapshot",
        "product_id_snapshot",
        "product_name_snapshot",
        "package_name_snapshot",
        "customer_snapshot",
        "assigned_rep_id_snapshot",
        "agent_id_snapshot",
        "order_amount_snapshot",
        "logistics_cost_snapshot",
        "expected_remittance_snapshot"
      ])));
  }

  if (error) {
    logger.error("remittance: failed to log remittance transaction", {
      orderId: args.orderId,
      orgId: args.orgId,
      delta,
      error: error.message
    });
  }
};

const inventoryAvailabilityMap = async (
  orgId: string,
  agentId: string,
  locationId: string | null | undefined,
  productIds: string[]
) => {
  if (productIds.length === 0) return new Map<string, number>();
  const query = locationId
    ? supabase
        .from("agent_location_stock")
        .select("product_id, quantity")
        .eq("agent_location_id", locationId)
        .in("product_id", productIds)
    : supabase
        .from("agent_stock")
        .select("product_id, quantity")
        .eq("agent_id", agentId)
        .in("product_id", productIds);
  const { data } = await query;
  let pending: any[] = [];
  // Delivered orders awaiting an Inventory Officer are still physically in
  // the balance, but they are already committed. Reserve them here so a delay
  // in human reconciliation cannot promise the same units to another order.
  if (locationId) {
    const { data: pendingRows } = await supabase
      .from("delivered_stock_reconciliation_lines")
      .select("product_id, quantity")
      .eq("org_id", orgId)
      .eq("agent_location_id", locationId)
      .in("status", ["pending", "exception"])
      .in("product_id", productIds);
    pending = pendingRows ?? [];
  }
  return availableAfterDeliveredReservations(data ?? [], pending);
};

// Facts behind a delivery stock refusal: what is physically on the shelf and
// which undelivered-to-the-officer orders already hold those units.
const deliveredStockShortfallError = async (args: {
  orgId: string;
  agentId: string;
  locationId: string | null | undefined;
  productId: string;
  productName: string;
  needed: number;
}) => {
  const [{ data: agentRow }, shelf, hub, pending] = await Promise.all([
    supabase.from("agents").select("name").eq("id", args.agentId).maybeSingle(),
    args.locationId
      ? supabase.from("agent_location_stock").select("quantity")
          .eq("agent_location_id", args.locationId).eq("product_id", args.productId).maybeSingle()
      : supabase.from("agent_stock").select("quantity")
          .eq("agent_id", args.agentId).eq("product_id", args.productId).maybeSingle(),
    args.locationId
      ? supabase.from("agent_locations").select("name").eq("id", args.locationId).maybeSingle()
      : Promise.resolve({ data: null }),
    args.locationId
      ? supabase.from("delivered_stock_reconciliation_lines").select("order_id, quantity")
          .eq("org_id", args.orgId).eq("agent_location_id", args.locationId)
          .eq("product_id", args.productId).in("status", ["pending", "exception"])
      : Promise.resolve({ data: [] as any[] })
  ]);
  const byOrder = new Map<string, number>();
  for (const row of (pending.data ?? []) as any[]) {
    const orderId = String(row.order_id ?? "");
    if (!orderId) continue;
    byOrder.set(orderId, (byOrder.get(orderId) ?? 0) + Math.max(0, Number(row.quantity ?? 0)));
  }
  return deliveredStockShortfallMessage({
    agentName: agentRow?.name ?? args.agentId,
    hubName: (hub.data as any)?.name ?? null,
    productName: args.productName,
    needed: args.needed,
    onShelf: Math.max(0, Number((shelf.data as any)?.quantity ?? 0)),
    reservations: [...byOrder].map(([orderId, quantity]) => ({ orderId, quantity }))
  });
};

type DeliveryStockMovementRow = {
  product_id: string | null;
  type: string | null;
  created_at: string;
  note?: string | null;
};

const DELIVERY_STOCK_MOVEMENT_TYPES = new Set(["Order Fulfilled", "Status Reversal", "Delete Reversal"]);
const REVERSAL_STOCK_MOVEMENT_TYPES = new Set(["Status Reversal", "Delete Reversal"]);

const isReversalMovementFallback = (row: DeliveryStockMovementRow) =>
  row.type === "Correction" && /^(Status Reversal|Delete Reversal):/.test(String(row.note ?? ""));

const deliveryStockHistoryForOrder = async (orgId: string, orderId: string) => {
  const { data, error } = await supabase
    .from("stock_movements")
    .select("product_id, type, created_at, note")
    .eq("org_id", orgId)
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });

  if (error) throw error;

  const latestByProduct = new Map<string, DeliveryStockMovementRow>();
  for (const row of (data ?? []) as DeliveryStockMovementRow[]) {
    if (!row.product_id) continue;
    if (!DELIVERY_STOCK_MOVEMENT_TYPES.has(String(row.type)) && !isReversalMovementFallback(row)) continue;
    latestByProduct.set(row.product_id, row);
  }

  const active = new Set<string>();
  const fulfillmentCount = new Map<string, number>();
  const reversalCount = new Map<string, number>();
  for (const row of (data ?? []) as DeliveryStockMovementRow[]) {
    if (!row.product_id) continue;
    if (row.type === "Order Fulfilled") {
      fulfillmentCount.set(row.product_id, (fulfillmentCount.get(row.product_id) ?? 0) + 1);
    } else if (REVERSAL_STOCK_MOVEMENT_TYPES.has(String(row.type)) || isReversalMovementFallback(row)) {
      reversalCount.set(row.product_id, (reversalCount.get(row.product_id) ?? 0) + 1);
    }
  }
  for (const [productId, row] of latestByProduct) {
    if (row.type === "Order Fulfilled") active.add(productId);
  }
  return { active, fulfillmentCount, reversalCount };
};

// ── GET /api/orders ───────────────────────────────────────
// Supports: ?status=Delivered&source=TikTok&search=Kemi&page=1&limit=25
router.get("/", async (req, res) => {
  const { status, source, search, page = "1", limit = "25", repId, since, updatedSince, dateFrom, dateTo, id, lite } = req.query;
  const pageNum  = Math.max(1, parseInt(page as string, 10));
  // Allow large bulk loads (the UI fetches all orders for client-side filtering).
  // Raised from 2000 so growing orgs don't silently lose their oldest orders.
  const pageSize = Math.min(50000, Math.max(1, parseInt(limit as string, 10)));
  const windowFrom = (pageNum - 1) * pageSize;

  // updatedSince polling needs the result sorted by updated_at so the client
  // can read result.data[0].updated_at as the next high-water mark. Default
  // listing keeps newest-by-created_at order for the UI table.
  const sortColumn = updatedSince ? "updated_at" : "created_at";
  const isIncrementalPoll = Boolean(updatedSince || since);
  const selectOptions = isIncrementalPoll ? undefined : { count: "exact" as const };

  // Use effectiveUserId/Role in spy mode so the Owner sees the spied user's orders.
  const scopeRole = req.user!.effectiveUserRole ?? req.user!.role;
  const scopeId   = req.user!.effectiveUserId   ?? req.user!.id;

  // A personal delivery agent is an outside individual, not staff. This route
  // has no role gate and the backend runs as the service role, so RLS does not
  // cover it - without this branch a Delivery Agent calling /api/orders
  // directly would receive EVERY order in the org, since they are not a
  // frontline rep and fall through to the unscoped path. Their portal reads
  // my-orders instead, which is scoped to their own assignments, so returning
  // nothing here costs them nothing.
  // An Accountant works on expenses only and needs no orders (16 Nov 2026).
  if (scopeRole === "Delivery Agent" || scopeRole === "Accountant") {
    res.json({ rows: [], total: 0, page: 1, pageSize: 0 });
    return;
  }

  // Fresh filtered query per sub-batch (Supabase caps one response at 1000 rows,
  // so a large pageSize must be fetched in 1000-row chunks or the oldest drop).
  const buildQuery = (rFrom: number, rTo: number, withCount = true) => {
    // Silent Test orders (Product Launch) are the Owner's alone.
    let query = hideSilentOrders(applyBranchScope(supabase
      .from("orders")
      .select("*", withCount ? selectOptions : undefined)
      .eq("org_id", req.user!.orgId)
      .order(sortColumn, { ascending: false })
      .range(rFrom, rTo), req), scopeRole);
    if (scopeRole === "Marketer") {
      query = applyOrderMarketingScope(query, req.user!.marketingAttributionTags, scopeId);
    } else if (isFrontlineRepRole(scopeRole)) {
      query = query.eq("assigned_rep_id", scopeId);
    } else if (repId) {
      query = query.eq("assigned_rep_id", repId as string);
    }
    if (status && status !== "All Orders") query = query.eq("status", status);
    if (source && source !== "All Sources") query = query.eq("source", source);
    // One order, exactly (the detail window's full record).
    if (id) query = query.eq("id", String(id));
    if (search) {
      const safe = (search as string).replace(/[.,()"\\%_]/g, (ch) => `\\${ch}`);
      query = query.or(`customer.ilike.%${safe}%,phone.ilike.%${safe}%,id.ilike.%${safe}%`);
    }
    if (since) query = query.gt("created_at", since as string);
    if (updatedSince) query = query.gt("updated_at", updatedSince as string);
    if (dateFrom) query = query.gte("created_at", `${dateFrom}T00:00:00.000Z`);
    if (dateTo)   query = query.lte("created_at", `${dateTo}T23:59:59.999Z`);
    return query;
  };

  // Pages are read together, not one after another (lib/paged-fetch.ts).
  const { rows, total: counted, error } = await fetchPagesTogether(
    (rFrom, rTo, withCount) => buildQuery(rFrom, rTo, withCount),
    { start: windowFrom, limit: pageSize }
  );
  if (error) { res.status(500).json({ error: error.message }); return; }
  const total = counted ?? 0;
  // ?lite=1: lists leave out the form details shown only in the detail window (lib/lite-lists.ts).
  // Phase 3A: a browser that asks (slim=1) gets the slim fields and compact rows,
  // but only while the Owner's "lists.slim" switch is on. Off = exactly as before.
  const slimAsked = lite === "1" && !id && req.query.slim === "1";
  const slim = listFormat({ lite: lite === "1", byId: Boolean(id), slimAsked, switchOn: slimAsked && await featureSwitchOn(req.user!.orgId, "lists.slim") }) === "slim";
  const listRows = slim ? rows.map(slimOrder) : lite === "1" ? rows.map(liteOrder) : rows;
  const shaped = scopeRole === "Inventory Manager & Logistics Operations"
    ? listRows.map(inventoryOperationsOrder)
    : listRows;
  res.json({
    data: slim ? encodeCompactRows(shaped) : shaped,
    total,
    page: pageNum,
    pageSize
  });
});

// ── POST /api/orders ──────────────────────────────────────
const OrderSchema = z.object({
  id:             z.string().min(1).max(50).regex(/^[A-Za-z0-9\-_]+$/, "Order ID must be alphanumeric (hyphens and underscores allowed)").optional(),
  customer:       z.string().min(1),
  phone:          z.string().min(1),
  whatsapp:       z.string().optional(),
  email:          z.string().email().optional().or(z.literal("")),
  address:        z.string().optional(),
  city:           z.string().optional(),
  state:          z.string().optional().transform(tidyOrderState),
  productId:      z.string().uuid().optional(),
  packageId:      z.string().uuid().optional(),
  productName:    z.string().min(1),
  packageName:    z.string().optional(),
  quantity:       z.number().int().min(1).default(1),
  amount:         z.number().min(0),
  currency:       z.enum(CURRENCIES).default("NGN"),
  // Matches the frontend's full OrderSource union (orderSources, App.tsx) -
  // the manual Create Order form already offers Instagram/Messenger/Audience
  // Network/Threads, so validation must accept them too rather than 400
  // on a source picked from that same dropdown.
  source:         z.enum(["TikTok", "Facebook", "Instagram", "Messenger", "Audience Network", "Threads", "WhatsApp", "Website", "Direct"]).optional(),
  sourceCartId:   z.string().min(1).max(80).regex(/^[A-Za-z0-9\-_]+$/, "Cart ID must be alphanumeric (hyphens and underscores allowed)").optional(),
  // Social Leads Inbox (12 Nov 2026): the lead this order was made from.
  sourceSocialLeadId: z.string().uuid().optional(),
  location:       z.string().optional(),
  assignedRepId:  z.string().uuid().optional(),
  agentId:        z.string().uuid().optional().nullable(),
  agentLocationId:z.string().uuid().optional().nullable(),
  utmSource:      z.string().optional(),
  utmCampaign:    z.string().optional(),
  utmMedium:      z.string().optional(),
  utmContent:     z.string().optional(),
  utmTerm:        z.string().optional(),
  referrer:       z.string().optional(),
  confirmationChecked: z.boolean().optional(),
  preferredDelivery:   z.string().optional(),
  scheduledDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  scheduledAt:    z.string().min(1).max(80).optional(),
  date:           z.string().optional(),
  response:       z.string().optional(),
  notes:          z.array(TimelineNoteSchema).max(200).optional(),
  timelineNotes:  z.array(TimelineNoteSchema).max(200).optional(),
  // Permanent attribution for a Sales Closer's Convert to Order - unlike
  // assigned_rep_id (which gets reassigned for delivery handoffs), this
  // never changes after creation. See migration 220.
  closedByCloserId:   z.string().uuid().optional(),
  closedByCloserName: z.string().max(160).optional()
});

router.post("/", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep", "Sales Closer"), async (req, res) => {
  const parsed = OrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }
  const d = parsed.data;

  // ⚠️ ONE LIVE ORDER PER CART. Converting a cart takes a few seconds, and on
  // 29 Sept a rep tapped "Convert" again six seconds later: Onoh Amaka's cart
  // became #4661 AND #4662. So a second request for a cart that already has a
  // live order gets that order back instead of a new one - a double tap, a
  // retry on a weak connection, from any screen. A cancelled or failed order
  // does not count, so a customer who comes back can still be converted again.
  if (d.sourceCartId) {
    const { data: existingForCart } = await supabase
      .from("orders")
      .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("org_id", req.user!.orgId)
      .eq("source_cart_id", d.sourceCartId)
      .not("status", "in", "(Cancelled,Failed)")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (existingForCart) {
      res.status(200).json({ ...existingForCart, already_existed: true });
      return;
    }
  }

  // One live order per social lead too (same double-tap guard as carts).
  if (d.sourceSocialLeadId) {
    const { data: existingForLead } = await supabase
      .from("orders")
      .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("org_id", req.user!.orgId)
      .eq("source_social_lead_id", d.sourceSocialLeadId)
      .not("status", "in", "(Cancelled,Failed)")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (existingForLead) {
      res.status(200).json({ ...existingForLead, already_existed: true });
      return;
    }
  }

  let packageComponentsSource: unknown = [];
  let packageQuantity = 1;

  // Validate productId belongs to this org
  if (d.productId) {
    const { data: productCheck } = await supabase
      .from("products").select("id").eq("id", d.productId).eq("org_id", req.user!.orgId).single();
    if (!productCheck) {
      res.status(400).json({ error: "Product not found in your organization." });
      return;
    }
  }

  // Validate packageId belongs to this org (via its parent product)
  if (d.packageId) {
    const { data: pkgCheck } = await supabase
      .from("product_packages")
      .select("id, product_id, quantity, package_components, attribution_product_id")
      .eq("id", d.packageId)
      .single();
    if (!pkgCheck) {
      res.status(400).json({ error: "Package not found." });
      return;
    }
    // Verify the package's product belongs to this org
    const { data: pkgProductCheck } = await supabase
      .from("products").select("id").eq("id", pkgCheck.product_id).eq("org_id", req.user!.orgId).single();
    if (!pkgProductCheck) {
      res.status(400).json({ error: "Package does not belong to your organization." });
      return;
    }
    packageComponentsSource = pkgCheck.package_components ?? [];
    packageQuantity = Number(pkgCheck.quantity ?? 1);

    // Attribution override: if the package points at a different product for
    // attribution (combo bundle sitting under a single-tool parent), stamp the
    // order with the attribution product instead so analytics/inventory/SMS
    // roll up correctly. Migration 088.
    const attributionId = (pkgCheck as { attribution_product_id?: string | null }).attribution_product_id ?? null;
    if (attributionId && attributionId !== d.productId) {
      const { data: attribProduct } = await supabase
        .from("products")
        .select("id, name")
        .eq("id", attributionId)
        .eq("org_id", req.user!.orgId)
        .single();
      if (attribProduct) {
        d.productId = attribProduct.id;
        d.productName = attribProduct.name;
      }
    }
  }

  // Validate assignedRepId belongs to this org
  if (d.assignedRepId) {
    const { data: repCheck } = await supabase
      .from("users").select("id").eq("id", d.assignedRepId).eq("org_id", req.user!.orgId).single();
    if (!repCheck) {
      res.status(400).json({ error: "Assigned rep not found in your organization." });
      return;
    }
  }

  if (d.agentId) {
    const { data: agentCheck } = await supabase
      .from("agents").select("id").eq("id", d.agentId).eq("org_id", req.user!.orgId).single();
    if (!agentCheck) {
      res.status(400).json({ error: "Agent not found in your organization." });
      return;
    }
  }

  if (d.agentLocationId) {
    if (!d.agentId) {
      res.status(400).json({ error: "Choose an agent before assigning a stock location." });
      return;
    }
    const { data: locationCheck } = await supabase
      .from("agent_locations")
      .select("id")
      .eq("id", d.agentLocationId)
      .eq("agent_id", d.agentId)
      .eq("org_id", req.user!.orgId)
      .single();
    if (!locationCheck) {
      res.status(400).json({ error: "Agent location not found in your organization." });
      return;
    }
  }

  const agentSnapshot = d.agentId
    ? await buildAgentAssignmentSnapshot(req.user!.orgId, d.agentId, { state: d.state, city: d.city })
    : {
        agent_name_snapshot: null,
        agent_phone_snapshot: null,
        agent_base_state_snapshot: null,
        agent_coverage_state_snapshot: null,
        agent_coverage_city_snapshot: null
      };
  const agentLocationSnapshot = d.agentId
    ? await buildAgentLocationSnapshot(req.user!.orgId, d.agentId, {
        desiredState: d.state,
        desiredCity: d.city,
        productId: d.productId,
        requiredLines: d.productId ? [{ productId: String(d.productId), quantity: Number(d.quantity) || 1 }] : undefined,
        explicitLocationId: d.agentLocationId ?? null
      })
    : {
        agent_location_id: null,
        agent_location_name_snapshot: null,
        agent_location_state_snapshot: null,
        agent_location_city_snapshot: null
      };
  const packageComponentsSnapshot = scalePackageComponentLines(
    await buildPackageComponentSnapshot(req.user!.orgId, packageComponentsSource),
    packageQuantity,
    d.quantity
  );

  const timelineNotes = d.timelineNotes ?? d.notes ?? [];
  const legacyNotes = serializePlannedOrderMetadata(null, {
    scheduledAt: d.scheduledAt ?? null,
    timelineNotes
  });
  const baseInsert = {
    ...(d.id ? { id: d.id } : {}),
    org_id:          req.user!.orgId,
    customer:        d.customer,
    phone:           d.phone,
    whatsapp:        d.whatsapp,
    email:           d.email || null,
    address:         d.address,
    city:            d.city,
    state:           d.state,
    product_id:      d.productId,
    package_id:      d.packageId,
    product_name:    d.productName,
    package_name:    d.packageName,
    quantity:          d.quantity,
    original_quantity: d.quantity,
    amount:          d.amount,
    original_amount: d.amount,
    currency:        d.currency,
    package_components_snapshot: packageComponentsSnapshot,
    source:          d.source,
    source_cart_id:  d.sourceCartId ?? null,
    ...(d.sourceSocialLeadId ? { source_social_lead_id: d.sourceSocialLeadId } : {}),
    location:        d.location,
    assigned_rep_id: d.assignedRepId ?? req.user!.id,
    assigned_by_user_id: req.user!.id,
    assigned_by_name_snapshot: req.user!.name,
    agent_id:        d.agentId ?? null,
    ...agentSnapshot,
    ...agentLocationSnapshot,
    utm_source:      d.utmSource,
    utm_campaign:    d.utmCampaign,
    utm_medium:      d.utmMedium,
    utm_content:     d.utmContent,
    utm_term:        d.utmTerm,
    referrer:        d.referrer,
    confirmation_checked: d.confirmationChecked ?? null,
    preferred_delivery:   d.preferredDelivery ?? null,
    scheduled_date:  d.scheduledDate ?? null,
    notes:           legacyNotes,
    date:            d.date,
    response:        d.response,
    status:          "New",
    closed_by_closer_id:   d.closedByCloserId ?? null,
    closed_by_closer_name: d.closedByCloserName ?? null
  };
  const legacyInsert = {
    ...baseInsert
  } as Record<string, unknown>;
  delete legacyInsert.assigned_by_user_id;
  delete legacyInsert.assigned_by_name_snapshot;
  delete legacyInsert.confirmation_checked;
  delete legacyInsert.preferred_delivery;

  // Product Launch (1 Nov 2026): an order a staff member types in for a Silent
  // Test product would vanish from the person who entered it, so it comes in
  // as Soft Launch (seen by all, still left out of the rate). Only the Owner's
  // own entries stay silent.
  const productLaunchNow = d.productId ? await productLaunch(d.productId) : null;
  const staffEnteredSilent = productLaunchNow?.stage === "silent" && req.user!.role !== "Owner";
  let { data, error } = await supabase
    .from("orders")
    .insert({
      ...baseInsert,
      ...(staffEnteredSilent ? { launch_stage: "soft" } : {}),
      scheduled_at:   d.scheduledAt ?? null,
      timeline_notes: timelineNotes
    })
    .select()
    .single();

  if (error && isMissingPlannedColumnsError(error)) {
    ({ data, error } = await supabase
      .from("orders")
      .insert(legacyInsert)
      .select()
      .single());
  }

  if (error) {
    if (error.code === "23505") {
      res.status(409).json({ error: d.id ? `Order ID "${d.id}" already exists.` : "Order ID already exists." });
    } else {
      res.status(500).json({ error: error.message });
    }
    return;
  }

  // Audit: creation event
  await supabase.from("order_audit").insert({
    order_id:    data.id,
    org_id:      req.user!.orgId,
    changed_by:  req.user!.id,
    from_status: null,
    to_status:   "New",
    note:        "Order created"
  });

  // In-app notifications
  await notifyOrderEvent(req.user!.orgId, {
    id: data.id, customer: data.customer, phone: data.phone, amount: data.amount, currency: data.currency,
    productName: data.product_name, packageName: data.package_name,
    assignedRepId: data.assigned_rep_id
  }, "New");

  // Fire-and-forget emails
  // A Silent Test order (only the Owner's own entries) sends no rep or staff
  // message, and the customer hears nothing unless the product's settings say so.
  const silentTest = (data as any).launch_stage === "silent";
  const quietCustomer = silentTest && !productLaunchNow?.settings.silentCustomerMessages;
  // Customer confirmation (only if email in order form)
  if (!quietCustomer) sendNewOrderEmail(req.user!.orgId, {
    id: data.id, customer: data.customer, email: data.email,
    phone: data.phone, product_name: data.product_name, package_name: data.package_name,
    amount: data.amount, currency: data.currency, source: data.source,
    cross_sell_lines: Array.isArray(data.cross_sell_lines) ? data.cross_sell_lines : null,
    additional_lines: Array.isArray(data.additional_lines) ? data.additional_lines : null
  });
  if (!quietCustomer) sendNewOrderSms(req.user!.orgId, {
    id: data.id,
    customer: data.customer,
    phone: data.phone,
    assignedRepId: data.assigned_rep_id,
    product_name: data.product_name,
    package_name: data.package_name,
    package_id: data.package_id,
    amount: data.amount,
    currency: data.currency,
    quantity: data.quantity,
    cross_sell_lines: data.cross_sell_lines
  });

  // WhatsApp automation: new order confirmation to customer + rep
  const waNewOrderPayload = {
    id: data.id,
    productId: (data as any).product_id ?? null,
    customer: data.customer,
    phone: data.phone,
    whatsapp: data.whatsapp ?? null,
    productName: data.product_name,
    packageName: data.package_name,
    amount: typeof data.amount === "number" ? data.amount : Number(data.amount ?? 0),
    currency: data.currency ?? "NGN",
    source: data.source ?? null,
    city: (data as any).city ?? null,
    state: (data as any).state ?? null,
    crossSellLines: Array.isArray(data.cross_sell_lines) ? data.cross_sell_lines : null,
    additionalLines: Array.isArray(data.additional_lines) ? data.additional_lines : null,
    packageComponentsSnapshot: Array.isArray((data as any).package_components_snapshot) ? (data as any).package_components_snapshot : null,
    productImageUrl: null as string | null,
    productVideoUrl: null as string | null
  };
  // Look up package image/video async so it doesn't block the response
  const orgIdSnap = req.user!.orgId;
  const orderIdSnap = data.id;
  ;(async () => {
    try {
      if (data.package_id) {
        const { data: pkgRow } = await supabase
          .from("product_packages")
          .select("image_url, image_urls, video_url")
          .eq("id", data.package_id)
          .maybeSingle();
        const imageUrl = (pkgRow as any)?.image_url as string | null | undefined
          ?? ((pkgRow as any)?.image_urls as string[] | null | undefined)?.[0]
          ?? null;
        const videoUrl = (pkgRow as any)?.video_url as string | null | undefined ?? null;
        if (imageUrl) waNewOrderPayload.productImageUrl = imageUrl;
        if (videoUrl) waNewOrderPayload.productVideoUrl = videoUrl;
      }
      if (!quietCustomer) await sendOrderNewCustomerWhatsApp(orgIdSnap, waNewOrderPayload);
    } catch (err) {
      logger.warn("wa order_new customer failed", { orderId: orderIdSnap, error: (err as Error).message });
    }
  })();
  if (data.assigned_rep_id && data.assigned_rep_id !== req.user!.id && !silentTest) {
    // Alert the assigned rep via WhatsApp — look up their phone first
    const repId = data.assigned_rep_id;
    const ordId = data.id;
    const orgId = req.user!.orgId;
    ;(async () => {
      try {
        const { data: repRow } = await supabase.from("users").select("name, phone").eq("id", repId).single();
        const repPhone = (repRow as any)?.phone as string | null | undefined;
        const repName  = (repRow as any)?.name  as string | null | undefined;
        if (repPhone) {
          await sendOrderNewRepWhatsApp(orgId, waNewOrderPayload, { name: repName ?? "Rep", phone: repPhone });
        }
      } catch (err) {
        logger.warn("wa order_new rep failed", { orderId: ordId, error: (err as Error).message });
      }
    })();
  }

  // Internal: notify owner + admins
  if (!silentTest) sendInternalNewOrderEmail(req.user!.orgId, {
    id: data.id, customer: data.customer, phone: data.phone,
    product_name: data.product_name, package_name: data.package_name, amount: data.amount,
    currency: data.currency, source: data.source, rep_name: req.user!.name,
    cross_sell_lines: Array.isArray(data.cross_sell_lines) ? data.cross_sell_lines : null,
    additional_lines: Array.isArray(data.additional_lines) ? data.additional_lines : null
  });

  // Internal: notify assigned rep (only if someone else assigned the order)
  if (data.assigned_rep_id && data.assigned_rep_id !== req.user!.id && !silentTest) {
    sendOrderAssignedEmail(req.user!.orgId, data.assigned_rep_id, {
      id: data.id, customer: data.customer, phone: data.phone,
      product_name: data.product_name, package_name: data.package_name, amount: data.amount,
      currency: data.currency, source: data.source
    });
  }

  await syncOrderFollowUpTask({
    orgId: req.user!.orgId,
    orderId: data.id,
    assignedRepId: data.assigned_rep_id ?? null,
    status: data.status ?? null,
    scheduledDate: d.scheduledDate ?? data.scheduled_date ?? null,
    scheduledAt: d.scheduledAt ?? data.scheduled_at ?? null,
    timelineNotes: Array.isArray(timelineNotes) && timelineNotes.length > 0 ? timelineNotes : data.timeline_notes
  }).catch(() => undefined);

  if (data.source_cart_id && data.assigned_rep_id) {
    const { data: assignedRep } = await supabase
      .from("users")
      .select("id, name")
      .eq("id", data.assigned_rep_id)
      .eq("org_id", req.user!.orgId)
      .maybeSingle();
    void queueCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: data.source_cart_id,
      productId: data.product_id ?? null,
      packageId: data.package_id ?? null,
      state: data.state ?? null,
      eventType: "order_assigned",
      metadata: {
        orderId: data.id,
        repId: data.assigned_rep_id,
        repName: assignedRep?.name ?? null,
        actorName: req.user!.name,
        customerName: data.customer,
        productName: data.product_name,
        packageName: data.package_name ?? null
      }
    });
  }
  if (data.source_cart_id && data.agent_id) {
    void queueCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: data.source_cart_id,
      productId: data.product_id ?? null,
      packageId: data.package_id ?? null,
      state: data.state ?? null,
      eventType: "delivery_agent_assigned",
      metadata: {
        orderId: data.id,
        agentId: data.agent_id,
        agentName: data.agent_name_snapshot ?? null,
        actorName: req.user!.name,
        customerName: data.customer,
        productName: data.product_name,
        packageName: data.package_name ?? null
      }
    });
  }
  if (d.sourceSocialLeadId) {
    await leadConverted(req.user!.orgId, d.sourceSocialLeadId, String(data.id), req.user!.name).catch(() => undefined);
  }

  res.status(201).json(data);
});

router.get("/:id/whatsapp-dispatch/preview", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  try {
    const order = await loadWhatsAppDispatchOrder(req.user!.orgId, String(req.params.id), scopeOf(req).role);
    if (!canDispatchWhatsAppOrder(req.user!.role, req.user!.id, order)) {
      res.status(403).json({ error: "You can only dispatch orders assigned to you." });
      return;
    }

    // Shared mode: Direct send routes through the org's ONE connected account (admin/owner)
    // so reps see Direct enabled without connecting their own. Per-user mode: it routes
    // through the actor's OWN account + their own destinations.
    const perUser = await isPerUserWhatsAppDispatch(req.user!.orgId);
    const dispatchUserId = await resolveOrgDispatchAccountUserId(req.user!.orgId, req.user!.id, perUser);
    const [account, defaultDestination] = await Promise.all([
      loadUserWhatsAppAccount(req.user!.orgId, dispatchUserId),
      loadDefaultWhatsAppDestination(req.user!.orgId, req.user!.id, perUser)
    ]);
    const recipient = defaultDestination ? destinationRecipient(defaultDestination) : { recipientJid: "", recipientPhone: null, directTarget: "" };
    const canDirect = !!(
      account?.connection_status === "connected" &&
      account?.risk_acknowledged_at &&
      defaultDestination &&
      defaultDestination.destination_type !== "manual_group" &&
      recipient.directTarget
    );
    const directBlockedReason = canDirect
      ? null
      : account?.connection_status !== "connected"
        ? "No connected WhatsApp account yet — ask the admin/owner to connect one in WhatsApp settings."
        : !account?.risk_acknowledged_at
          ? "The admin/owner must acknowledge the WhatsApp direct-send risk first."
          : !defaultDestination
            ? "Save a destination first, or use assisted send."
            : defaultDestination.destination_type === "manual_group"
              ? "Manual group destinations work with assisted send only. Import a group for direct send."
              : !recipient.directTarget
                ? "This destination is missing a group JID or phone."
                : null;

    res.json({
      orderId: order.id,
      body: formatOrderForWhatsAppDispatch(order),
      defaultDestination,
      account: account ?? null,
      canDirect,
      directBlockedReason,
      limits: {
        directPerMinute: directWhatsAppPerMinuteLimit,
        directPerDay: directWhatsAppDailyLimit
      }
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not preview WhatsApp dispatch." });
  }
});

router.post("/:id/whatsapp-dispatch", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const parsed = WhatsAppDispatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }

  try {
    const order = await loadWhatsAppDispatchOrder(req.user!.orgId, String(req.params.id), scopeOf(req).role);
    if (!canDispatchWhatsAppOrder(req.user!.role, req.user!.id, order)) {
      res.status(403).json({ error: "You can only dispatch orders assigned to you." });
      return;
    }

    const perUser = await isPerUserWhatsAppDispatch(req.user!.orgId);
    const savedDestination = parsed.data.destinationId
      ? await loadOwnedWhatsAppDestination(req.user!.orgId, req.user!.id, parsed.data.destinationId, perUser)
      : null;
    const destination = resolveDispatchDestination(parsed.data, savedDestination);
    const recipient = destinationRecipient(destination);
    const body = formatOrderForWhatsAppDispatch(order);
    const baseLog = {
      org_id: req.user!.orgId,
      order_id: order.id,
      sender_user_id: req.user!.id,
      destination_id: savedDestination?.id ?? null,
      send_mode: parsed.data.sendMode,
      destination_type: destination.destination_type,
      destination_label: destination.label,
      recipient_jid: recipient.recipientJid || null,
      recipient_phone: recipient.recipientPhone,
      body,
      provider: "baileys",
      metadata: {
        actorRole: req.user!.role,
        actorName: req.user!.name,
        assistedFallback: parsed.data.sendMode === "assisted"
      }
    };

    if (parsed.data.sendMode === "assisted") {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "opened"
      });
      if (savedDestination?.id) {
        await supabase
          .from("whatsapp_user_destinations")
          .update({ last_used_at: new Date().toISOString() })
          .eq("id", savedDestination.id)
          .eq("org_id", req.user!.orgId);
      }
      res.json({ dispatch, body, assisted: true });
      return;
    }

    if (!savedDestination?.id) {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "blocked",
        error_message: "Direct send requires one of your saved destinations."
      });
      res.status(400).json({ error: "Direct send requires one of your saved destinations.", dispatch });
      return;
    }

    if (!recipient.directTarget || destination.destination_type === "manual_group") {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "blocked",
        error_message: "Direct send needs an imported group JID or phone destination."
      });
      res.status(400).json({ error: "Direct send needs an imported group JID or phone destination.", dispatch });
      return;
    }

    // Shared mode → org's connected account; per-user mode → the actor's own.
    const dispatchUserId = await resolveOrgDispatchAccountUserId(req.user!.orgId, req.user!.id, perUser);
    const account = await loadUserWhatsAppAccount(req.user!.orgId, dispatchUserId);
    if (account?.connection_status !== "connected") {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "blocked",
        error_message: "No connected WhatsApp account for the org."
      });
      res.status(400).json({ error: "No connected WhatsApp account yet — ask the admin/owner to connect one in WhatsApp settings.", dispatch });
      return;
    }
    if (!account?.risk_acknowledged_at) {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "blocked",
        error_message: "Risk acknowledgement is required before direct sending."
      });
      res.status(400).json({ error: "Acknowledge the WhatsApp direct-send risk before direct sending.", dispatch });
      return;
    }

    // Rate-limit the shared SENDING number (not the actor) so the org's one account
    // is protected from bulk-send bans.
    const rateLimitReason = await checkDirectWhatsAppRateLimit(req.user!.orgId, dispatchUserId);
    if (rateLimitReason) {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "rate_limited",
        error_message: rateLimitReason
      });
      res.status(429).json({ error: rateLimitReason, dispatch });
      return;
    }

    const duplicate = parsed.data.force
      ? null
      : await findRecentDuplicateDispatch(req.user!.orgId, req.user!.id, order.id, savedDestination.id);
    if (duplicate) {
      const dispatch = await insertWhatsAppDispatchLog({
        ...baseLog,
        status: "blocked",
        error_message: "This order was already sent to that destination recently."
      });
      res.status(409).json({ error: "This order was already sent to that destination recently.", dispatch });
      return;
    }

    const dispatch = await insertWhatsAppDispatchLog({
      ...baseLog,
      status: "queued"
    });

    try {
      const result = await sendConnectedUserWhatsAppToJid(req.user!.orgId, dispatchUserId, recipient.directTarget, body);
      const updated = await updateWhatsAppDispatchLog(String(dispatch.id), {
        status: "sent",
        provider_message_id: result.providerMessageId ?? null,
        provider_status: result.providerStatus,
        sent_at: new Date().toISOString()
      });
      await markGroupSent(req.user!.orgId, String(order.id)).catch(() => null);
      await supabase
        .from("whatsapp_user_destinations")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", savedDestination.id)
        .eq("org_id", req.user!.orgId);
      res.json({ dispatch: updated, body, assisted: false });
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : "Direct WhatsApp send failed.";
      const updated = await updateWhatsAppDispatchLog(String(dispatch.id), {
        status: "failed",
        error_message: message
      });
      res.status(400).json({ error: message, dispatch: updated });
    }
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not dispatch order to WhatsApp." });
  }
});

// ── POST /api/orders/:id/group-copied ─────────────────────
// "Copy to WhatsApp group" only copies text on the rep's device; this notes
// when it was first done.
router.post("/:id/group-copied", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  try {
    const order = await loadWhatsAppDispatchOrder(req.user!.orgId, String(req.params.id), scopeOf(req).role);
    if (!canDispatchWhatsAppOrder(req.user!.role, req.user!.id, order)) {
      res.status(403).json({ error: "You can only send orders assigned to you." });
      return;
    }
    res.json({ groupSentAt: await markGroupSent(req.user!.orgId, String(order.id)) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not note the WhatsApp group send." });
  }
});

// ── PATCH /api/orders/:id/status ──────────────────────────
const StatusSchema = z.object({
  status:      z.enum(["New","Confirmed","In Process","Dispatched","Delivered","Cancelled","Postponed","Failed"]),
  // 1000, was 120: reps could not explain a failed delivery (Bright, 23 Oct 2026).
  callOutcome: z.string().trim().min(1).max(1000, "Keep the outcome note under 1000 characters.").nullable().optional(),
  response:    z.string().optional(),
  deliveredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  scheduledAt: z.string().min(1).max(80).nullable().optional(),
  timelineNotes: z.array(TimelineNoteSchema).max(200).optional(),
  agentId:     z.string().uuid().optional().nullable(),
  agentLocationId: z.string().uuid().optional().nullable()
});
const DELIVERED_LOCK_ALLOWED_STATUSES = new Set(["Delivered", "Cancelled", "Failed"]);
const FOLLOW_UP_DETAIL_LOG_STATUSES = new Set(["New", "Confirmed", "Postponed"]);

async function recordOrderDetailCallOutcomeLog(input: {
  orgId: string;
  orderId: string;
  actorId: string;
  actorName: string;
  orderBefore: { call_outcome?: string | null };
  orderAfter: { status?: string | null; assigned_rep_id?: string | null };
  callOutcome: string | null | undefined;
}) {
  const text = String(input.callOutcome ?? "").trim();
  if (!text) return;
  if (!FOLLOW_UP_DETAIL_LOG_STATUSES.has(String(input.orderAfter.status ?? ""))) return;
  if (String(input.orderBefore.call_outcome ?? "").trim() === text) return;

  const outcome = classifyFollowUpOutcome({ outcomeCode: text });
  const customerReached =
    outcome.outcomeGroup === "unreachable" ? false
      : outcome.outcomeGroup === "other" ? null
        : true;
  const attemptedAt = new Date().toISOString();

  const { error } = await supabase
    .from("order_contact_attempts")
    .insert({
      org_id: input.orgId,
      order_id: input.orderId,
      rep_id: input.orderAfter.assigned_rep_id ?? input.actorId,
      attempted_at: attemptedAt,
      channel: "call",
      channels: ["call"],
      attempt_type: "fresh_follow_up",
      outcome_code: outcome.outcomeCode,
      outcome_group: outcome.outcomeGroup,
      recovery_bucket: outcome.recoveryBucket,
      outcome_note: `Logged from Order Details by ${input.actorName}`,
      customer_reached: customerReached
    });

  if (error) throw new Error(error.message);
  await refreshOrderFollowUpSummary(input.orgId, input.orderId);
}

router.patch("/:id/status", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const parsed = StatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }
  const { status, callOutcome, response, deliveredDate, scheduledDate, scheduledAt, timelineNotes, agentId, agentLocationId } = parsed.data;

  // Fetch current order for audit trail + delivery logic
  const { data: existing } = await supabase
    .from("orders")
    .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .single();

  if (!existing) { res.status(404).json({ error: "Order not found." }); return; }

  // Sales Reps can only change status on their own orders (spy mode: use effective role/id)
  const patchScopeRole = req.user!.effectiveUserRole ?? req.user!.role;
  const patchScopeId   = req.user!.effectiveUserId   ?? req.user!.id;
  if (isFrontlineRepRole(patchScopeRole) && existing.assigned_rep_id !== patchScopeId) {
    res.status(403).json({ error: "You can only update orders assigned to you." });
    return;
  }
  if (existing.status === "Delivered" && !DELIVERED_LOCK_ALLOWED_STATUSES.has(status)) {
    res.status(409).json({
      error: "Delivered orders are locked and cannot be moved back to Ready/Pending. Adjust the delivery date, or mark it Cancelled/Failed if it was truly wrong.",
      code: "DELIVERED_STATUS_LOCKED"
    });
    return;
  }

  try {
    if (await confirmationNeedsSalesExpansionLog(req.user!.orgId, existing, callOutcome)) {
      res.status(409).json({
        error: `Complete the Upsell & Cross-sell Log before marking this order ${callOutcome}.`,
        code: "SALES_EXPANSION_LOG_REQUIRED",
        orderId: existing.id,
        callOutcome
      });
      return;
    }
  } catch (error: any) {
    logger.error("sales expansion status gate failed", { orderId: existing.id, status, callOutcome, error: error?.message });
    res.status(500).json({ error: "Could not verify the sales expansion log. Please retry." });
    return;
  }

  // Stock is now closed by the Inventory Officer. Re-saving an already
  // delivered order can only correct its date/details; it must never bypass
  // that queue and deduct stock itself.
  const isDeliveredDateCorrection = existing.status === "Delivered" && status === "Delivered";
  const inventoryLines = orderInventoryLinesFromRow(existing);
  const inventoryProductId = primaryInventoryProductId(inventoryLines, existing.product_id);

  // Validate agentId belongs to this org
  if (agentId) {
    const { data: agentCheck } = await supabase
      .from("agents").select("id").eq("id", agentId).eq("org_id", req.user!.orgId).single();
    if (!agentCheck) {
      res.status(400).json({ error: "Agent not found in your organization." });
      return;
    }
  }
  if (agentLocationId) {
    const owningAgentId = agentId ?? existing?.agent_id;
    if (!owningAgentId) {
      res.status(400).json({ error: "Choose an agent before assigning a stock location." });
      return;
    }
    const { data: locationCheck } = await supabase
      .from("agent_locations").select("id")
      .eq("id", agentLocationId)
      .eq("agent_id", owningAgentId)
      .eq("org_id", req.user!.orgId)
      .single();
    if (!locationCheck) {
      res.status(400).json({ error: "Agent location not found in your organization." });
      return;
    }
  }

  // Resolve the effective agent (request may override)
  const effectiveAgentId = agentId !== undefined ? agentId : existing?.agent_id;
  const effectiveAgentLocationId = agentLocationId !== undefined ? agentLocationId : existing?.agent_location_id;
  const orderQty = existing?.quantity ?? 1;

  // STRICT: an order can never be marked Delivered without an agent assigned.
  // The stock-deduction check right below this only ever RAN when
  // effectiveAgentId was truthy - with no agent, that whole block was
  // silently skipped, letting a delivery through with no hub/stock trail at
  // all. Only blocks a genuine New->Delivered transition, not a same-day
  // date correction on an order that's already (validly) Delivered.
  if (!isDeliveredDateCorrection && status === "Delivered" && !effectiveAgentId) {
    res.status(400).json({
      error: "This order has no agent assigned. Assign an agent before marking it Delivered.",
      code: "DELIVERED_REQUIRES_AGENT"
    });
    return;
  }

  // Pre-check: if marking Delivered and an agent is assigned, verify stock
  if (!isDeliveredDateCorrection && status === "Delivered" && effectiveAgentId && inventoryLines.length > 0) {
    const resolvedLocation = effectiveAgentLocationId
      ? { id: effectiveAgentLocationId }
      : await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId,
          requiredLines: inventoryLines.map((line) => ({ productId: line.productId, quantity: line.quantity }))
        });
    const availability = await inventoryAvailabilityMap(
      req.user!.orgId, effectiveAgentId,
      resolvedLocation?.id,
      inventoryLines.map((line) => line.productId)
    );
    const shortfall = inventoryLines.find((line) => (availability.get(line.productId) ?? 0) < line.quantity);
    if (shortfall) {
      res.status(400).json({
        error: await deliveredStockShortfallError({
          orgId: req.user!.orgId,
          agentId: effectiveAgentId,
          locationId: resolvedLocation?.id,
          productId: shortfall.productId,
          productName: shortfall.productName,
          needed: shortfall.quantity
        }),
        code: "INSUFFICIENT_STOCK"
      });
      return;
    }
  }

  const updates: Record<string, unknown> = { status };
  if (callOutcome !== undefined)  updates.call_outcome    = callOutcome || null;
  if (response)     updates.response        = response;
  if (scheduledDate !== undefined) updates.scheduled_date = scheduledDate;
  if (scheduledAt !== undefined) updates.scheduled_at = scheduledAt;
  if (timelineNotes !== undefined) {
    updates.timeline_notes = timelineNotes;
    updates.notes = serializePlannedOrderMetadata(existing?.notes, {
      scheduledAt: updates.scheduled_at as string | null | undefined,
      timelineNotes
    });
  } else if (scheduledAt !== undefined) {
    updates.notes = serializePlannedOrderMetadata(existing?.notes, {
      scheduledAt: scheduledAt,
      timelineNotes: undefined
    });
  }
  if (agentId !== undefined) updates.agent_id = agentId;
  if (agentLocationId !== undefined) updates.agent_location_id = agentLocationId;
  if (effectiveAgentId) {
    Object.assign(
      updates,
      await buildAgentAssignmentSnapshot(req.user!.orgId, effectiveAgentId, {
        state: existing.state,
        city: existing.city
      })
    );
    Object.assign(
      updates,
      await buildAgentLocationSnapshot(req.user!.orgId, effectiveAgentId, {
        desiredState: existing.state,
        desiredCity: existing.city,
        productId: existing.product_id,
        requiredLines: inventoryLines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
        explicitLocationId: effectiveAgentLocationId
      })
    );
  } else if (agentId !== undefined) {
    updates.agent_name_snapshot = null;
    updates.agent_phone_snapshot = null;
    updates.agent_base_state_snapshot = null;
    updates.agent_coverage_state_snapshot = null;
    updates.agent_coverage_city_snapshot = null;
    updates.agent_location_id = null;
    updates.agent_location_name_snapshot = null;
    updates.agent_location_state_snapshot = null;
    updates.agent_location_city_snapshot = null;
  }

  const watDate = new Date(Date.now() + 60 * 60 * 1000).toISOString().split("T")[0];
  const shouldCreateDeliveredStockPending =
    existing.status !== "Delivered" && status === "Delivered" && Boolean(effectiveAgentId) && inventoryLines.length > 0;

  if (status === "Delivered") {
    updates.call_outcome = null;
    if (deliveredDate) {
      updates.delivered_date = deliveredDate;
    } else if (isDeliveredDateCorrection) {
      updates.delivered_date = existing.delivered_date ?? new Date(Date.now() + 60 * 60 * 1000).toISOString().split("T")[0];
    } else {
      // Use WAT (UTC+1) so the date is correct for Nigeria even near midnight UTC
      const watDate = new Date(Date.now() + 60 * 60 * 1000);
      updates.delivered_date = watDate.toISOString().split("T")[0];
    }
    if (!isDeliveredDateCorrection) {
      updates.stock_deducted = false;
      updates.stock_reconciliation_status = "pending";
      updates.stock_reconciliation_lines_snapshot = inventoryLines.map((line) => ({
        productId: line.productId,
        productName: line.productName,
        quantity: line.quantity
      }));
      // ⚠️ Freeze what this order cost us at the SAME moment its stock comes
      // off the shelf. Without this a newly delivered order floats on live
      // pricing until some later cost change happens to catch it - and if the
      // Owner ever unticked "freeze first", it would be restated instead.
      // Snapshotting here makes the cost a fact of the delivery, not something
      // that depends on remembering a checkbox weeks later.
      try {
        const costs = await loadDeliveryCostMap();
        const cogs = orderInventoryLinesFromRow({ ...existing, ...updates })
          .reduce((sum, line) => sum + line.quantity * deliveryUnitCost(costs, line.productId, existing?.currency), 0);
        updates.cogs_snapshot = cogs;
        updates.cogs_snapshot_at = new Date().toISOString();
        updates.cogs_snapshot_source = "delivery";
      } catch (costError: any) {
        // A pricing hiccup must never block a delivery. The order simply stays
        // unfrozen and the next cost change picks it up, exactly as before.
        logger.warn?.("cogs snapshot on delivery failed", { orderId: existing?.id, error: costError?.message });
      }
    }
    if (isDeliveredDateCorrection && typeof updates.delivered_date === "string") {
      Object.assign(
        updates,
        buildDeliveredDateCorrectionAuditUpdates(
          existing,
          updates.delivered_date,
          typeof req.body.reason === "string" ? req.body.reason : undefined,
          req.user!.id
        )
      );
    }
  } else if (existing?.status === "Delivered") {
    updates.delivered_date    = null;
    updates.stock_deducted    = false;
    // Clear remittance so a un-delivered order is not flagged as overdue by
    // the remittance cron or shown as outstanding in the finance dashboard.
    updates.amount_remitted   = 0;
    // A delivered order marked Failed/Cancelled KEEPS its fee: the trip was
    // paid for, and that fee is the failed-delivery cost. Wiping it left the
    // order showing no fee while the cost sat in Expenses (orders 4610, 3458).
    if (status !== "Failed" && status !== "Cancelled") updates.logistics_cost = 0;
    updates.remittance_status = "Pending";
    // The cash is gone, so any prior variance-approval state is stale — clear it
    // (don't leave a 'pending' lingering in the Owner's queue for cash that's zeroed).
    updates.remittance_variance_status      = null;
    updates.remittance_variance_reviewed_by = null;
    updates.remittance_variance_reviewed_at = null;
    updates.remittance_variance_review_note = null;
    updates.remittance_variance_reason      = null;
  }

  // ── Pre-flight: a delivery must be able to deduct stock CLEANLY before we commit
  // the status. Never mark an order Delivered and then silently fail or only
  // partially deduct — validate the hub + stock up front and REFUSE with a clear,
  // actionable error so the gap (no hub set up, or short stock) is fixed first. Only
  // gates the forward transition into Delivered; re-saves are handled downstream. ──
  if (!isDeliveredDateCorrection && status === "Delivered" && existing?.status !== "Delivered"
      && effectiveAgentId && inventoryLines.length > 0) {
    const preflightLines = inventoryLines.map((line) => ({ productId: line.productId, quantity: line.quantity }));
    // Mirror the deduction block's resolution exactly (strict in-state first, then
    // the agent's stock-holding hub) so we only refuse when the deduction itself
    // could not place the order anywhere — never a delivery it would have completed.
    let preflightLocation = effectiveAgentLocationId
      ? await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
          desiredState: existing.state, desiredCity: existing.city,
          productId: inventoryProductId, requiredLines: preflightLines, explicitLocationId: effectiveAgentLocationId
        })
      : await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
          desiredState: existing.state, desiredCity: existing.city,
          productId: inventoryProductId, requiredLines: preflightLines
        });
    if (!preflightLocation) {
      preflightLocation = await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
        desiredCity: existing.city, productId: inventoryProductId, requiredLines: preflightLines
      });
    }

    if (!preflightLocation) {
      res.status(400).json({
        error: `Can't mark this order Delivered yet — no stock hub is set up for ${existing.agent_name_snapshot ?? "this agent"} in ${existing.state ?? "the customer's state"}. Set up the agent's hub (or correct the order's state) first, then mark it Delivered.`,
        code: "NO_STOCK_LOCATION"
      });
      return;
    }

    const linesNeedingStock = inventoryLines;

    if (linesNeedingStock.length > 0) {
      const availability = await inventoryAvailabilityMap(
        req.user!.orgId, effectiveAgentId, preflightLocation.id, linesNeedingStock.map((line) => line.productId));
      const shortfall = linesNeedingStock.find((line) => (availability.get(line.productId) ?? 0) < line.quantity);
      if (shortfall) {
        res.status(400).json({
          error: await deliveredStockShortfallError({
            orgId: req.user!.orgId,
            agentId: effectiveAgentId,
            locationId: preflightLocation.id,
            productId: shortfall.productId,
            productName: shortfall.productName,
            needed: shortfall.quantity
          }),
          code: "INSUFFICIENT_STOCK"
        });
        return;
      }
    }
  }

  const guardedOrderUpdate = (payload: Record<string, unknown>) => {
    let query = supabase
      .from("orders")
      .update(payload)
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId);
    // Only the request that claims stock_deducted=false may run delivery stock
    // side-effects. This closes the double-click / concurrent-save window where
    // two requests can both mark Delivered and both deduct the same order lines.
    if (shouldCreateDeliveredStockPending) {
      query = query.eq("stock_deducted", false);
    }
    return query;
  };

  let { data, error } = await guardedOrderUpdate(updates)
    .select()
    .single();

  if (error && (isMissingPlannedColumnsError(error) || isMissingDateAuditColumnsError(error))) {
    const legacyUpdates = stripUpdateKeys(updates, [
      "scheduled_at",
      "timeline_notes",
      ...DATE_AUDIT_UPDATE_KEYS
    ]);
    ({ data, error } = await guardedOrderUpdate(legacyUpdates)
      .select()
      .single());
  }

  if (error && shouldCreateDeliveredStockPending && (error as any).code === "PGRST116") {
    const { data: latest } = await supabase
      .from("orders")
      .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .single();
    if (latest?.status === "Delivered" && ["pending", "partial", "exception", "reconciled"].includes(String(latest?.stock_reconciliation_status))) {
      res.json(latest);
      return;
    }
    res.status(409).json({
      error: "This order was changed by another request. Refresh the order and try again.",
      code: "ORDER_DELIVERY_CONFLICT"
    });
    return;
  }

  if (error && /INSUFFICIENT_STOCK\|/.test(error.message ?? "")) {
    res.status(409).json({
      error: String(error.message).split("|").slice(1).join("|") || "Pending deliveries have already committed this stock.",
      code: "INSUFFICIENT_STOCK"
    });
    return;
  }
  if (error && /DELIVERED_STOCK_PENDING\|/.test(error.message ?? "")) {
    res.status(400).json({
      error: String(error.message).split("|").slice(1).join("|"),
      code: "DELIVERED_STOCK_PENDING"
    });
    return;
  }

  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!data)  { res.status(404).json({ error: "Order not found." }); return; }

  if (callOutcome !== undefined) {
    await recordOrderDetailCallOutcomeLog({
      orgId: req.user!.orgId,
      orderId: String(req.params.id),
      actorId: req.user!.id,
      actorName: req.user!.name,
      orderBefore: existing,
      orderAfter: data as { status?: string | null; assigned_rep_id?: string | null },
      callOutcome
    }).catch((err) => logger.warn("order detail call outcome log failed", {
      orderId: req.params.id,
      error: (err as Error).message
    }));
  }

  await logRemittanceDelta({
    orgId: req.user!.orgId,
    orderId: String(req.params.id),
    previousAmountRemitted: existing.amount_remitted,
    nextAmountRemitted: (data as any).amount_remitted,
    userId: req.user!.id,
    userName: req.user!.name,
    reason: status === "Delivered"
      ? "Status update while delivered"
      : existing?.status === "Delivered"
        ? `Status changed from Delivered to ${status}`
        : `Status updated to ${status}`,
    snapshot: {
      orderCreatedAt: (data as any).created_at,
      orderDeliveredDate: (data as any).delivered_date,
      productId: (data as any).product_id,
      productName: (data as any).product_name,
      packageName: (data as any).package_name,
      customer: (data as any).customer,
      assignedRepId: (data as any).assigned_rep_id,
      agentId: (data as any).agent_id,
      orderAmount: (data as any).amount,
      logisticsCost: (data as any).logistics_cost
    }
  });

  if (["Delivered", "Cancelled", "Failed"].includes(status)) {
    await cancelActiveFollowUpTasksForOrder(req.user!.orgId, String(req.params.id), `Order moved to ${status}.`).catch(() => undefined);
  } else {
    await syncOrderFollowUpTask({
      orgId: req.user!.orgId,
      orderId: String(req.params.id),
      assignedRepId: data.assigned_rep_id ?? null,
      status: data.status ?? status,
      scheduledDate: scheduledDate !== undefined ? scheduledDate : data.scheduled_date ?? null,
      scheduledAt: scheduledAt !== undefined ? scheduledAt : data.scheduled_at ?? null,
      timelineNotes: timelineNotes !== undefined ? timelineNotes : data.timeline_notes
    }).catch(() => undefined);
  }

  if (!isDeliveredDateCorrection && existing?.source_cart_id && existing.status !== status) {
    void queueCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: existing.source_cart_id,
      productId: existing.product_id ?? null,
      packageId: existing.package_id ?? null,
      state: existing.state ?? null,
      eventType: "order_status_changed",
      metadata: {
        orderId: req.params.id,
        customerName: existing.customer ?? null,
        productName: existing.product_name ?? null,
        packageName: existing.package_name ?? null,
        fromStatus: existing.status ?? null,
        toStatus: status,
        actorName: req.user!.name
      }
    });
  }

  // ── Delivery side-effect: create the customer waybill. The order update's
  // database trigger already captured its immutable pending stock lines in the
  // same transaction. Only the Inventory Officer reconciliation may deduct. ──
  if (shouldCreateDeliveredStockPending) {
   try {
    const today = new Date().toISOString().split("T")[0];
    const deductionLines = inventoryLines.map((line) => ({ productId: line.productId, quantity: line.quantity }));
    let resolvedLocation = effectiveAgentLocationId
      ? await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId,
          requiredLines: deductionLines,
          explicitLocationId: effectiveAgentLocationId
        })
      : await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId,
          requiredLines: deductionLines
        });

    // An order being marked Delivered was ALREADY physically fulfilled by this
    // agent. Strict in-state routing (correct for NEW assignment) can return null
    // on a state-LABEL mismatch — e.g. order "Rivers" vs hub "Rivers State", or
    // "Cross River" vs its capital "Calabar" — which previously left the order
    // Delivered + stock_deducted=true with NO deduction and NO ledger row (phantom
    // stock). Fall back to the agent's stock-holding hub regardless of state label
    // so an already-delivered order always deducts from where the stock actually is.
    if (!resolvedLocation) {
      resolvedLocation = await resolveAgentLocationForOrder(req.user!.orgId, effectiveAgentId, {
        desiredCity: existing.city,
        productId: inventoryProductId,
        requiredLines: deductionLines
      });
    }

    if (!resolvedLocation) {
      // Genuinely no hub for this agent at all. Keep the flag HONEST (don't leave
      // it claiming the stock was deducted) so the gap is detectable, then surface it.
      await supabase.from("orders").update({ stock_deducted: false })
        .eq("id", req.params.id).eq("org_id", req.user!.orgId);
      res.status(400).json({ error: "No stock location is configured for this agent yet." });
      return;
    }

    const agentName = data.agent_name_snapshot ?? existing.agent_name_snapshot ?? "Agent";
    const agentBaseState = data.agent_base_state_snapshot ?? existing.agent_base_state_snapshot ?? "";
    const agentCoverageState = data.agent_coverage_state_snapshot ?? existing.agent_coverage_state_snapshot ?? "";
    const agentLocationName = data.agent_location_name_snapshot ?? existing.agent_location_name_snapshot ?? resolvedLocation.name ?? "";
    const originState = agentBaseState || agentCoverageState;
    const serviceStateNote = agentCoverageState && agentCoverageState !== agentBaseState
      ? ` · serving ${agentCoverageState}`
      : "";

    // 2. Create waybill record (agent → customer)
    const waybillId = `WB-${Date.now()}`;
    const customerLocation = [existing.city, existing.state].filter(Boolean).join(", ") || "Customer";
    await supabase.from("waybill_records").insert({
      id:              waybillId,
      org_id:          req.user!.orgId,
      product_id:      existing.product_id,
      product_name:    existing.product_name,
      quantity:        orderQty,
      waybill_fee:     0,
      from_location:   agentLocationName || originState,
      to_location:     `Customer:${req.params.id}`,
      agent_id:        effectiveAgentId,
      from_agent_id:   effectiveAgentId,
      from_agent_location_id: resolvedLocation.id,
      status:          "Received",
      dispatched_date: today,
      received_date:   today,
      notes:           `Auto-created on order delivery (${existing.customer})`
    });

   } catch (deductionError: any) {
    logger.error("delivered order waybill creation failed", { orderId: req.params.id, error: deductionError?.message });
    res.status(500).json({ error: "Order is pending stock reconciliation, but its delivery waybill could not be created. Please review the order.", code: "WAYBILL_CREATE_FAILED" });
    return;
   }
  }

  // ── Un-delivery side-effects: restore agent stock, delete waybill, log reversal ──
  if (existing?.status === "Delivered" && status !== "Delivered" && existing?.stock_deducted && existing?.agent_id && inventoryLines.length > 0) {
    const reversalLocation = existing.agent_location_id
      ? await resolveAgentLocationForOrder(req.user!.orgId, existing.agent_id, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId,
          explicitLocationId: existing.agent_location_id
        })
      : await resolveAgentLocationForOrder(req.user!.orgId, existing.agent_id, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId
        });

    if (reversalLocation) {
      const { data: agentInfo } = await supabase
        .from("agents").select("name").eq("id", existing.agent_id).single();
      const history = await deliveryStockHistoryForOrder(req.user!.orgId, String(req.params.id));
      await applyInventoryMovements({
        orgId: req.user!.orgId,
        actorUserId: req.user!.id,
        actorName: req.user!.name,
        lines: inventoryLines.map((line) => ({
          productId: line.productId,
          productName: line.productName,
          type: "Status Reversal",
          quantity: line.quantity,
          destinationScope: "agent_location",
          destinationAgentLocationId: reversalLocation.id,
          agentId: existing.agent_id,
          orderId: String(req.params.id),
          toLocation: reversalLocation.name,
          note: `Delivery reversed — ${line.productName}${line.isFreeGift ? " (gift)" : ""} restored for order ${req.params.id} (agent ${agentInfo?.name ?? existing.agent_id})`,
          idempotencyKey: `order:${req.params.id}:status-reversal:${line.productId}:${(history.reversalCount.get(line.productId) ?? 0) + 1}`
        }))
      });
    }

    await supabase.from("waybill_records")
      .delete()
      .eq("org_id", req.user!.orgId)
      .eq("to_location", `Customer:${req.params.id}`);
  }

  // Audit log — awaited so failures are visible
  const { error: auditErr } = await supabase.from("order_audit").insert({
    order_id:    req.params.id,
    org_id:      req.user!.orgId,
    changed_by:  req.user!.id,
    from_status: existing?.status ?? null,
    to_status:   status,
    note:        isDeliveredDateCorrection
      ? (req.body.reason ?? `Delivered date corrected to ${updates.delivered_date}`)
      : (req.body.reason ?? null)
  });
  if (auditErr) console.error("Audit insert failed:", auditErr.message);

  // The fee's cost row follows the order: category and date change with the
  // status, and it goes when the fee does. After the history row above, which
  // is where a failed order's cost gets its date.
  await syncOrderDeliveryExpense(req.user!.orgId, data as any);

  if (isDeliveredDateCorrection) {
    res.json(data);
    return;
  }

  // In-app notifications, by the exact status the app shows (Ready, Scheduled,
  // Rescheduled...), not the stored one. A save that changes nothing a person
  // would see (same status, same label, same day) sends nothing: one order sent
  // "Order Confirmed" three times in four minutes (12 Dec 2026).
  const labelBefore = existing ? orderStatusLabel(existing) : null;
  const labelAfter = orderStatusLabel(data);
  const dayBefore = existing ? scheduledLabel(existing) : null;
  const dayAfter = scheduledLabel(data);
  const nothingNew = existing?.status === status && labelBefore === labelAfter && dayBefore === dayAfter;
  if (!nothingNew) await notifyOrderEvent(req.user!.orgId, {
    id: data.id, customer: data.customer, phone: data.phone, amount: data.amount, currency: data.currency,
    productName: data.product_name, packageName: data.package_name,
    assignedRepId: data.assigned_rep_id
  }, status, { label: labelAfter, day: dayAfter });

  // Customer: status change email
  sendOrderStatusEmail(req.user!.orgId, {
    id: data.id, customer: data.customer, email: data.email,
    product_name: data.product_name, package_name: data.package_name, amount: data.amount, currency: data.currency
  }, existing?.status ?? null, status, { before: existing?.scheduled_date ?? null, after: data.scheduled_date ?? null });
  sendOrderStatusSms(req.user!.orgId, {
    id: data.id,
    customer: data.customer,
    phone: data.phone,
    assignedRepId: data.assigned_rep_id,
    product_name: data.product_name,
    package_name: data.package_name,
    amount: data.amount,
    currency: data.currency,
    scheduled_date: data.scheduled_date,
    call_outcome: data.call_outcome,
    response: data.response
  }, existing?.status ?? null, status, { before: existing?.scheduled_date ?? null, after: data.scheduled_date ?? null });

  // WhatsApp automation: status-driven customer notifications
  {
    const waStatusPayload = {
      id: data.id,
      customer: data.customer,
      phone: data.phone,
      whatsapp: data.whatsapp ?? null,
      productName: data.product_name,
      packageName: data.package_name,
      amount: typeof data.amount === "number" ? data.amount : Number(data.amount ?? 0),
      currency: data.currency ?? "NGN",
      source: (data as any).source ?? null,
      city: (data as any).city ?? null,
      state: (data as any).state ?? null,
      scheduledDate: data.scheduled_date ?? undefined,
      crossSellLines: Array.isArray(data.cross_sell_lines) ? data.cross_sell_lines : null,
    additionalLines: Array.isArray(data.additional_lines) ? data.additional_lines : null,
      packageComponentsSnapshot: Array.isArray((data as any).package_components_snapshot) ? (data as any).package_components_snapshot : null,
      productImageUrl: null as string | null,
      productVideoUrl: null as string | null
    };
    // Attach package image/video if available
    if (data.package_id) {
      supabase.from("product_packages").select("image_url, image_urls, video_url")
        .eq("id", data.package_id).maybeSingle()
        .then(({ data: pkgRow }) => {
          const img = (pkgRow as any)?.image_url ?? (pkgRow as any)?.image_urls?.[0] ?? null;
          const vid = (pkgRow as any)?.video_url ?? null;
          if (img) waStatusPayload.productImageUrl = img;
          if (vid) waStatusPayload.productVideoUrl = vid;
        }).then(() => undefined, () => undefined);
    }
    if (status === "Confirmed" && data.scheduled_date) {
      sendOrderScheduledCustomerWhatsApp(req.user!.orgId, waStatusPayload).catch((err) =>
        logger.warn("wa order_scheduled customer failed", { orderId: data.id, error: (err as Error).message })
      );
    } else if (status === "Failed") {
      sendOrderFailedCustomerWhatsApp(req.user!.orgId, waStatusPayload).catch((err) =>
        logger.warn("wa order_failed customer failed", { orderId: data.id, error: (err as Error).message })
      );
    } else if (status === "Delivered") {
      sendOrderDeliveredCustomerWhatsApp(req.user!.orgId, waStatusPayload).catch((err) =>
        logger.warn("wa order_delivered customer failed", { orderId: data.id, error: (err as Error).message })
      );
    }
  }

  // Internal: notify owner + admins when delivered
  if (status === "Delivered") {
    sendInternalDeliveredEmail(req.user!.orgId, {
      id: data.id, customer: data.customer,
      product_name: data.product_name, package_name: data.package_name, amount: data.amount, currency: data.currency
    }, req.user!.name);
  }

  res.json(data);
});

// ── GET /api/orders/closure-dates ─────────────────────────
// When each dead order actually died, for "most recently closed first".
//
// orders.updated_at is NOT this date - any later edit (a note, a correction)
// bumps it. Measured on production: it differed from the true closure by more
// than a day on 491 of 564 dead orders, so sorting by it produced a "recently
// closed" list that was nothing of the sort. order_audit records the real
// status transition, so the date is derived from there instead of stored and
// kept in sync - one source of truth, nothing to drift.
router.get("/closure-dates", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data, error } = await supabase
    .from("order_audit")
    .select("order_id, created_at")
    .eq("org_id", req.user!.orgId)
    .in("to_status", ["Failed", "Cancelled"])
    .order("created_at", { ascending: false })
    .limit(5000);
  if (error) { res.status(500).json({ error: error.message }); return; }
  // Rows arrive newest-first, so the first sighting of an order is its most
  // recent closure - a reopened-then-reclosed order dates from the last one.
  const closedAt: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{ order_id: string; created_at: string }>) {
    if (!closedAt[row.order_id]) closedAt[row.order_id] = row.created_at;
  }
  res.json({ closedAt });
});

// ── GET /api/orders/:id/audit ─────────────────────────────
router.get("/:id/audit", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data, error } = await supabase
    .from("order_audit")
    .select("id, from_status, to_status, note, created_at, changed_by")
    .eq("order_id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .order("created_at", { ascending: false });

  if (error) { res.status(500).json({ error: error.message }); return; }
  type OrderAuditRow = {
    id: string;
    from_status: string | null;
    to_status: string | null;
    note: string | null;
    created_at: string;
    changed_by: string | null;
  };
  type AuditActorRow = { id: string; name: string | null; role: string | null };
  const rows = (data ?? []) as OrderAuditRow[];
  const actorIds = Array.from(new Set(rows.map((row) => row.changed_by).filter((id): id is string => Boolean(id))));
  const actorById = new Map<string, AuditActorRow>();

  if (actorIds.length > 0) {
    const { data: actors, error: actorsError } = await supabase
      .from("users")
      .select("id, name, role")
      .eq("org_id", req.user!.orgId)
      .in("id", actorIds);
    if (!actorsError) {
      for (const actor of (actors ?? []) as AuditActorRow[]) {
        actorById.set(actor.id, actor);
      }
    }
  }

  res.json(rows.map((row) => {
    const actor = row.changed_by ? actorById.get(row.changed_by) : undefined;
    return {
      ...row,
      changed_by_name: actor?.name ?? null,
      changed_by_role: actor?.role ?? null
    };
  }));
});

// ── POST /api/orders/fee-stamps ───────────────────────────
// When each order's delivery fee was last set, and by whom (Bright, 17 Dec
// 2026: show "Fee added" next to "Delivered Added?" on the remittance
// tables). Times are the database clock, never the user's device.
router.post("/fee-stamps", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set((req.body.ids as unknown[]).map((v) => String(v ?? "").trim()).filter(Boolean))].slice(0, 2000)
    : [];
  if (ids.length === 0) { res.json([]); return; }
  type Row = { order_id: string; to_value: unknown; changed_by_name: string | null; created_at: string };
  const latest = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const { data, error } = await supabase
      .from("order_field_edits")
      .select("order_id, to_value, changed_by_name, created_at")
      .eq("org_id", req.user!.orgId)
      .eq("field_name", "logistics_cost")
      .in("order_id", part)
      .order("created_at", { ascending: false })
      .limit(5000);
    if (error) { res.status(500).json({ error: `Could not load when delivery fees were added: ${error.message}` }); return; }
    for (const row of (data ?? []) as Row[]) {
      const key = String(row.order_id);
      if (Number(row.to_value) > 0 && !latest.has(key)) latest.set(key, row);
    }
  }
  res.json([...latest.values()].map((row) => ({ orderId: String(row.order_id), at: row.created_at, by: row.changed_by_name ?? null })));
});

// ── GET /api/orders/:id/field-edits ───────────────────────
// Per-field audit trail (companion to /audit which is status-only).
// Surfaces who manually edited what on an order — product/package/
// customer/amount/etc. — so changes like the unrecorded #379 + #387
// rewrites are traceable going forward.
router.get("/:id/field-edits", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data, error } = await supabase
    .from("order_field_edits")
    .select("id, field_name, from_value, to_value, changed_by, changed_by_name, created_at")
    .eq("order_id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) { res.status(500).json({ error: error.message }); return; }

  type FieldEditRow = {
    id: string;
    field_name: string;
    from_value: unknown;
    to_value: unknown;
    changed_by: string | null;
    changed_by_name: string | null;
    created_at: string;
  };
  type ActorRow = { id: string; name: string | null; role: string | null };
  const rows = (data ?? []) as FieldEditRow[];
  const actorIds = Array.from(new Set(rows.map((row) => row.changed_by).filter((id): id is string => Boolean(id))));
  const actorById = new Map<string, ActorRow>();
  if (actorIds.length > 0) {
    const { data: actors } = await supabase
      .from("users")
      .select("id, name, role")
      .eq("org_id", req.user!.orgId)
      .in("id", actorIds);
    for (const actor of (actors ?? []) as ActorRow[]) actorById.set(actor.id, actor);
  }

  res.json(rows.map((row) => {
    const actor = row.changed_by ? actorById.get(row.changed_by) : undefined;
    return {
      ...row,
      // Prefer the live user row's name; fall back to the snapshot stored
      // at edit time so the trail survives user deletion.
      changed_by_name: actor?.name ?? row.changed_by_name ?? null,
      changed_by_role: actor?.role ?? null
    };
  }));
});

// ── PATCH /api/orders/:id ─────────────────────────────────
// Fields that may be written even after an order is Delivered/Cancelled.
// Everything else is locked on terminal orders.
/**
 * Has a field actually changed?
 *
 * ⚠️ Type-tolerant on purpose. Order updates pass through the field map
 * untouched, so a form sends quantity as "2" while the row holds 2, and an
 * empty input arrives as "" against a null column. A strict comparison would
 * report both as changes.
 */
function sameFieldValue(next: unknown, before: unknown): boolean {
  const blank = (value: unknown) => value === null || value === undefined || value === "";
  if (blank(next) && blank(before)) return true;
  if (blank(next) !== blank(before)) return false;
  if (typeof next === "object" || typeof before === "object") {
    return JSON.stringify(next) === JSON.stringify(before);
  }
  const asNumber = Number(next);
  const beforeNumber = Number(before);
  if (Number.isFinite(asNumber) && Number.isFinite(beforeNumber)) return asNumber === beforeNumber;
  return String(next) === String(before);
}

/** Unit costs for freezing a delivery. Same precedence as every other reader. */
type DeliveryCostMap = Map<string, { byCurrency: Map<string, number>; primary: number; hasPrimary: boolean }>;
async function loadDeliveryCostMap(): Promise<DeliveryCostMap> {
  const map: DeliveryCostMap = new Map();
  const { data } = await supabase.from("product_pricings")
    .select("product_id, currency, unit_cost, is_primary").limit(REPORT_ROW_CEILING);
  for (const row of (data ?? []) as any[]) {
    let entry = map.get(row.product_id);
    if (!entry) { entry = { byCurrency: new Map(), primary: 0, hasPrimary: false }; map.set(row.product_id, entry); }
    const cost = Number(row.unit_cost ?? 0) || 0;
    if (row.currency) entry.byCurrency.set(row.currency, cost);
    if (row.is_primary) { entry.primary = cost; entry.hasPrimary = true; }
  }
  return map;
}
const deliveryUnitCost = (map: DeliveryCostMap, productId?: string | null, currency?: string | null) => {
  if (!productId) return 0;
  const entry = map.get(productId);
  if (!entry) return 0;
  if (currency && entry.byCurrency.has(currency)) return entry.byCurrency.get(currency) ?? 0;
  if (entry.hasPrimary) return entry.primary;
  const first = entry.byCurrency.values().next();
  return first.done ? 0 : first.value;
};

const POST_TERMINAL_FIELDS = new Set([
  "response",
  "logistics_cost", "logisticsCost",
  "amount_remitted", "amountRemitted",
  "remittance_status", "remittanceStatus",
  "remittance_received_at", "remittanceReceivedAt",
  "remittance_reason", "remittanceReason",
  // Variance-approval state is set server-side during a remittance on a (delivered)
  // order, so it must be allowed past the terminal-order guard too.
  "remittance_variance_status",
  "remittance_variance_reviewed_by",
  "remittance_variance_reviewed_at",
  "remittance_variance_review_note",
  "remittance_variance_reason",
  "remittance_edit_open",
  "remittance_edit_opened_by",
  "remittance_edit_opened_at",
  "bonus_paid", "bonusPaid",
  "manual_bonus_override", "manualBonusOverride",
  "manual_bonus_components", "manualBonusComponents",
  "manual_bonus_reason", "manualBonusReason",
  "bonus_manually_adjusted", "bonusManuallyAdjusted",
  "full_upfront_paid", "fullUpfrontPaid",
  "full_upfront_paid_at", "fullUpfrontPaidAt",
  "full_upfront_marked_by", "fullUpfrontMarkedBy",
  "call_outcome", "callOutcome",
  "delivered_date", "deliveredDate",
  "notes",
  "timeline_notes", "timelineNotes",
]);

const MANUAL_BONUS_FIELDS = new Set([
  "manual_bonus_override", "manualBonusOverride",
  "manual_bonus_components", "manualBonusComponents",
  "manual_bonus_reason", "manualBonusReason",
  "bonus_manually_adjusted", "bonusManuallyAdjusted",
]);

const REVIEW_HOLD_FIELDS = new Set([
  "review_hold", "reviewHold",
  "review_reason", "reviewReason",
]);

const OrderDatePatchSchema = z.object({
  createdAt: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(3).max(500)
}).strict();

router.patch("/:id/date", requireRole("Owner", "Admin"), async (req, res) => {
  const parsed = OrderDatePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }

  const normalizedCreatedAt = normalizeEditableCreatedAt(parsed.data.createdAt);
  if (!normalizedCreatedAt) {
    res.status(400).json({ error: "Choose a valid order date and time." });
    return;
  }

  const { data: current, error: currentError } = await supabase
    .from("orders")
    .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();

  if (currentError) {
    res.status(500).json({ error: currentError.message });
    return;
  }
  if (!current) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  if (!current.source_cart_id) {
    res.status(400).json({ error: "Only orders converted from abandoned carts can have their order date adjusted here." });
    return;
  }

  const dateCorrectionUpdates = buildCreatedAtCorrectionAuditUpdates(
    current,
    normalizedCreatedAt.iso,
    parsed.data.reason,
    req.user!.id
  );

  let { data, error } = await supabase
    .from("orders")
    .update({
      created_at: normalizedCreatedAt.iso,
      date: normalizedCreatedAt.dateKey,
      ...dateCorrectionUpdates
    })
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .select()
    .single();

  if (error && isMissingDateAuditColumnsError(error)) {
    ({ data, error } = await supabase
      .from("orders")
      .update({
        created_at: normalizedCreatedAt.iso,
        date: normalizedCreatedAt.dateKey
      })
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single());
  }

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  if (!data) {
    res.status(404).json({ error: "Order not found." });
    return;
  }

  await supabase.from("order_audit").insert({
    order_id: req.params.id,
    org_id: req.user!.orgId,
    changed_by: req.user!.id,
    from_status: current.status,
    to_status: current.status,
    note: `Order date changed from ${current.created_at ?? current.date ?? "unknown"} to ${normalizedCreatedAt.iso}. Reason: ${parsed.data.reason}`
  });

  await appendCartJourneyEvent({
    orgId: req.user!.orgId,
    cartId: current.source_cart_id,
    productId: current.product_id ?? null,
    packageId: current.package_id ?? null,
    state: current.state ?? null,
    eventType: "order_date_changed",
    metadata: {
      orderId: String(req.params.id),
      customerName: current.customer ?? null,
      productName: current.product_name ?? null,
      packageName: current.package_name ?? null,
      actorName: req.user!.name,
      fromDate: current.created_at ?? current.date ?? null,
      toDate: normalizedCreatedAt.iso,
      reason: parsed.data.reason
    }
  }).catch(() => undefined);

  res.json(data);
});

// Owner approves or rejects a pending remittance variance (the cash is already
// recorded — this is the after-the-fact sign-off). Owner-only.
// Win back or not (Bright, 15 Dec 2026): sort a failed or cancelled order into
// "can win back" or "can't", with a listed reason. A rep may sort only their own.
router.post("/:id/win-back", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep", "Head of Sales"), async (req, res) => {
  const decision = req.body?.decision ?? null;
  const reason = req.body?.reason ?? null;
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : null;
  const { data: order, error: loadError } = await supabase
    .from("orders").select("id, status, assigned_rep_id")
    .eq("id", req.params.id).eq("org_id", req.user!.orgId).maybeSingle();
  if (loadError) { res.status(500).json({ error: loadError.message }); return; }
  if (!order) { res.status(404).json({ error: "Order not found. Refresh the page and try again." }); return; }
  const scopeRole = req.user!.effectiveUserRole ?? req.user!.role;
  const scopeId = req.user!.effectiveUserId ?? req.user!.id;
  if (isFrontlineRepRole(scopeRole) && order.assigned_rep_id !== scopeId) {
    res.status(403).json({ error: "You can only sort orders assigned to you. Ask a manager to sort this one." });
    return;
  }
  const problem = winBackProblem({ decision, reason, note, status: String(order.status ?? "") });
  if (problem) { res.status(400).json({ error: problem }); return; }
  const now = new Date().toISOString();
  const patch = decision === null
    ? { win_back: null, win_back_reason: null, win_back_note: null, win_back_by: null, win_back_by_name: null, win_back_at: null }
    : { win_back: decision, win_back_reason: reason, win_back_note: note || null, win_back_by: req.user!.id, win_back_by_name: req.user!.name ?? null, win_back_at: now };
  const { data, error } = await supabase.from("orders").update({ ...patch, updated_at: now })
    .eq("id", req.params.id).eq("org_id", req.user!.orgId).select().single();
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json(data);
});

router.patch("/:id/remittance-variance", requireRole("Owner"), async (req, res) => {
  const action = req.body?.action;
  if (action !== "approve" && action !== "reject") {
    res.status(400).json({ error: "action must be 'approve' or 'reject'." });
    return;
  }
  const note = typeof req.body?.note === "string" ? req.body.note.slice(0, 500) : null;
  const { data, error } = await supabase
    .from("orders")
    .update({
      remittance_variance_status: action === "approve" ? "approved" : "rejected",
      remittance_variance_reviewed_by: req.user!.id,
      remittance_variance_reviewed_at: new Date().toISOString(),
      remittance_variance_review_note: note,
      updated_at: new Date().toISOString()
    })
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .eq("remittance_variance_status", "pending") // only pending ones can be reviewed (idempotent)
    .select()
    .single();
  if (error) {
    const notFound = (error as any).code === "PGRST116";
    res.status(notFound ? 404 : 500).json({ error: notFound ? "No pending remittance variance to review on this order." : error.message });
    return;
  }
  res.json(data);
});

// Owner opens a settled remittance for correction — a single order, or a whole
// logistics-partner batch (pass all the partner's order ids). Owner-only, org-scoped.
// The lock re-engages automatically once an Admin saves the correction.
router.post("/open-remittance", requireRole("Owner"), async (req, res) => {
  const ids = Array.isArray(req.body?.orderIds) ? req.body.orderIds.filter((x: unknown) => typeof x === "string") : [];
  if (ids.length === 0) { res.status(400).json({ error: "Provide orderIds to open for correction." }); return; }
  const { data, error } = await supabase
    .from("orders")
    .update({
      remittance_edit_open: true,
      remittance_edit_opened_by: req.user!.id,
      remittance_edit_opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq("org_id", req.user!.orgId)
    .in("id", ids)
    .select("id");
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json({ opened: (data ?? []).length });
});

// Sales Closer is here so she can add the cross-sell/upsell and discount her
// own converted orders - the buttons already rendered on her Orders Created
// page but every save 403'd, while one of her six bonus components is scored
// on exactly that cross-sell revenue. Scoped to her own orders inside.
router.patch("/:id", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep", "Sales Closer"), async (req, res) => {
  const remittanceReceivedAt = remittanceReceivedAtToIso(
    req.body.remittance_received_at ?? req.body.remittanceReceivedAt
  );
  let remittanceReason = typeof (req.body.remittance_reason ?? req.body.remittanceReason) === "string"
    ? String(req.body.remittance_reason ?? req.body.remittanceReason).trim().slice(0, 500)
    : "";
  if (remittanceReceivedAt === null) {
    res.status(400).json({ error: "Remittance received date must be in YYYY-MM-DD format." });
    return;
  }

  const { data: current } = await supabase
    .from("orders")
    .select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .single();
  if (!current) { res.status(404).json({ error: "Order not found." }); return; }

  // A Sales Closer may only edit orders she closed herself - that is the whole
  // basis on which the role was added to this route, so it is enforced here
  // rather than assumed.
  //
  // Deliberately scoped to this one role instead of every frontline rep: this
  // handler has never carried a general per-order ownership gate, so widening
  // the check to Sales Rep / Recovery Rep would quietly revoke access those
  // roles have been relying on. That is a separate decision, not a side effect
  // of enabling closers.
  //
  // Keyed on closed_by_closer_id, not assigned_rep_id, because assignment moves
  // to whoever handles delivery or follow-up while the closer's credit (and her
  // Upsell & Cross-sell bonus) stays with the order permanently.
  //
  // Real role, not the spied one: an Owner viewing as a closer is still an
  // Owner and must not be blocked from her own order.
  if (req.user!.role === "Sales Closer" && current.closed_by_closer_id !== req.user!.id) {
    res.status(403).json({ error: "You can only edit orders you closed." });
    return;
  }

  const isTerminal = current.status === "Delivered";
  const requestedKeys = Object.keys(req.body);
  const touchesManualBonus = requestedKeys.some((k) => MANUAL_BONUS_FIELDS.has(k));

  if (isFrontlineRepRole(req.user!.role) && touchesManualBonus) {
    res.status(403).json({ error: "Reps cannot manually adjust bonuses." });
    return;
  }

  // Releasing / changing a manual-review hold is an Owner/Admin decision.
  const touchesReviewHold = requestedKeys.some((k) => REVIEW_HOLD_FIELDS.has(k));
  if (isFrontlineRepRole(req.user!.role) && touchesReviewHold) {
    res.status(403).json({ error: "Only an Owner or Admin can release a held order." });
    return;
  }

  if (req.body.delivered_date !== undefined || req.body.deliveredDate !== undefined) {
    const requestedDeliveredDate = req.body.delivered_date ?? req.body.deliveredDate;
    if (isFrontlineRepRole(req.user!.role)) {
      res.status(403).json({ error: "Reps cannot directly edit delivered dates." });
      return;
    }
    if (current.status !== "Delivered") {
      res.status(400).json({ error: "Delivered date can only be edited after the order is marked Delivered." });
      return;
    }
    if (typeof requestedDeliveredDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(requestedDeliveredDate)) {
      res.status(400).json({ error: "Delivered date must be in YYYY-MM-DD format." });
      return;
    }
  }

  // DB column → list of accepted input keys (snake + common camel aliases).
  // The frontend's snake_case-only call sites still work; new camelCase
  // payloads (which are natural after the snake→camel normalize boundary in
  // api.ts) no longer silently no-op.
  const allowed: Record<string, string[]> = {
    customer:                  ["customer"],
    phone:                     ["phone"],
    whatsapp:                  ["whatsapp"],
    email:                     ["email"],
    address:                   ["address"],
    city:                      ["city"],
    state:                     ["state"],
    response:                  ["response"],
    notes:                     ["notes"],
    assigned_rep_id:           ["assigned_rep_id", "assignedRepId"],
    agent_id:                  ["agent_id", "agentId"],
    agent_location_id:         ["agent_location_id", "agentLocationId"],
    call_outcome:              ["call_outcome", "callOutcome"],
    delivered_date:            ["delivered_date", "deliveredDate"],
    scheduled_date:            ["scheduled_date", "scheduledDate"],
    scheduled_at:              ["scheduled_at", "scheduledAt"],
    amount:                    ["amount"],
    quantity:                  ["quantity"],
    product_id:                ["product_id", "productId"],
    package_id:                ["package_id", "packageId"],
    product_name:              ["product_name", "productName"],
    package_name:              ["package_name", "packageName"],
    source:                    ["source"],
    location:                  ["location"],
    currency:                  ["currency"],
    logistics_cost:            ["logistics_cost", "logisticsCost"],
    amount_remitted:           ["amount_remitted", "amountRemitted"],
    remittance_status:         ["remittance_status", "remittanceStatus"],
    upsell_from_qty:           ["upsell_from_qty", "upsellFromQty"],
    upsell_to_qty:             ["upsell_to_qty", "upsellToQty"],
    upsell_note:               ["upsell_note", "upsellNote"],
    manual_bonus_override:     ["manual_bonus_override", "manualBonusOverride"],
    manual_bonus_components:   ["manual_bonus_components", "manualBonusComponents"],
    manual_bonus_reason:       ["manual_bonus_reason", "manualBonusReason"],
    bonus_manually_adjusted:   ["bonus_manually_adjusted", "bonusManuallyAdjusted"],
    bonus_paid:                ["bonus_paid", "bonusPaid"],
    full_upfront_paid:         ["full_upfront_paid", "fullUpfrontPaid"],
    full_upfront_paid_at:      ["full_upfront_paid_at", "fullUpfrontPaidAt"],
    full_upfront_marked_by:    ["full_upfront_marked_by", "fullUpfrontMarkedBy"],
    timeline_notes:            ["timeline_notes", "timelineNotes"],
    cross_sell_lines:          ["cross_sell_lines", "crossSellLines"],
    additional_lines:          ["additional_lines", "additionalLines"],
    free_gift_lines:           ["free_gift_lines", "freeGiftLines"],
    review_hold:               ["review_hold", "reviewHold"],
    review_reason:             ["review_reason", "reviewReason"]
  };
  const updates: Record<string, unknown> = {};
  for (const [dbKey, inputKeys] of Object.entries(allowed)) {
    for (const inKey of inputKeys) {
      if (req.body[inKey] !== undefined) { updates[dbKey] = dbKey === "state" ? tidyOrderState(req.body[inKey]) : req.body[inKey]; break; }
    }
  }
  const touchesFullUpfront = hasOwn(updates, "full_upfront_paid")
    || hasOwn(updates, "full_upfront_paid_at")
    || hasOwn(updates, "full_upfront_marked_by");
  if (touchesFullUpfront) {
    if (req.user!.role !== "Owner" && req.user!.role !== "Admin") {
      res.status(403).json({ error: "Only an Owner or Admin can mark full upfront payment for commission." });
      return;
    }
    const nextPaid = updates.full_upfront_paid === true;
    if (hasOwn(updates, "full_upfront_paid")) {
      updates.full_upfront_paid_at = nextPaid
        ? (typeof updates.full_upfront_paid_at === "string" && updates.full_upfront_paid_at ? updates.full_upfront_paid_at : new Date().toISOString())
        : null;
      updates.full_upfront_marked_by = nextPaid ? req.user!.id : null;
    }
  }
  // Settled-remittance correction lock. Editing a 'Paid' remittance's money-affecting
  // fields (amount remitted, logistics, status) is blocked for EVERYONE but the Owner
  // unless the Owner has opened it for correction. Pending/Partial stay freely editable
  // (normal work). The lock is keyed on all three fields (not just amount_remitted) so a
  // logistics- or status-only edit can't slip past it. It re-locks once ANY save touches
  // it while open (so an Owner edit doesn't leave a lingering Admin window).
  const touchesSettledRemittance = hasOwn(updates, "amount_remitted") || hasOwn(updates, "logistics_cost") || hasOwn(updates, "remittance_status");
  if (touchesSettledRemittance) {
    if (req.user!.role !== "Owner" && current.remittance_status === "Paid" && !current.remittance_edit_open) {
      res.status(403).json({ error: "This remittance is settled and locked. Ask the Owner to open it for correction." });
      return;
    }
    if (current.remittance_edit_open) {
      updates.remittance_edit_open = false;
      updates.remittance_edit_opened_by = null;
      updates.remittance_edit_opened_at = null;
    }
  }
  const touchesRemittanceMoney = hasOwn(updates, "amount_remitted");
  if (touchesRemittanceMoney) {
    const nextOrderAmount = numericAmount(hasOwn(updates, "amount") ? updates.amount : current.amount);
    const nextLogisticsCost = numericAmount(hasOwn(updates, "logistics_cost") ? updates.logistics_cost : current.logistics_cost);
    const nextAmountRemitted = numericAmount(hasOwn(updates, "amount_remitted") ? updates.amount_remitted : current.amount_remitted);
    const nextStatus = typeof updates.status === "string" ? updates.status : current.status;
    // Failed / Cancelled orders: delivery never happened so no cash was collected
    // — expected remittance is ₦0. Without this guard, recording any logistics cost
    // on a Failed order created a phantom "short cash" variance equal to the full
    // order amount, blocking Sales Reps and requiring Owner/Admin justification.
    const isFailedOrCancelled = nextStatus === "Failed" || nextStatus === "Cancelled";
    const expectedRemittance = isFailedOrCancelled ? 0 : Math.max(0, roundMoney(nextOrderAmount - nextLogisticsCost));
    const remittanceVariance = roundMoney(nextAmountRemitted - expectedRemittance);
    const role = req.user!.role;
    if (remittanceVariance !== 0) {
      // Reps/Agents stay blocked. Admins may LOG a variance — the cash records now,
      // but it's marked pending for the Owner to approve/reject later. Owners log it
      // approved at source.
      if (role !== "Owner" && role !== "Admin") {
        res.status(403).json({ error: "Only an Admin or the Owner can record short or excess remittance cash." });
        return;
      }
      if (!remittanceReason) {
        res.status(400).json({ error: "A remittance variance reason is required for short or excess cash." });
        return;
      }
      // Persist the (required) reason so the Owner's approval review can show it.
      // Strip the verbose "· Expected … · received … · Logged by …" tail the frontend
      // builds — the modal already renders that math/state, so the stored reason stays
      // the clean human category + note. Falls back to the full string if the delimiter
      // is ever absent.
      updates.remittance_variance_reason = remittanceReason.split(" · Expected")[0].trim().slice(0, 500);
      if (role === "Owner") {
        updates.remittance_variance_status = "approved";
        updates.remittance_variance_reviewed_by = req.user!.id;
        updates.remittance_variance_reviewed_at = new Date().toISOString();
        updates.remittance_variance_review_note = null;
        if (!/owner approved/i.test(remittanceReason)) {
          remittanceReason = `${remittanceReason} · Owner approved by ${req.user!.name}`.slice(0, 500);
        }
      } else {
        // Admin → pending Owner approval (the cash itself still records immediately).
        updates.remittance_variance_status = "pending";
        updates.remittance_variance_reviewed_by = null;
        updates.remittance_variance_reviewed_at = null;
        updates.remittance_variance_review_note = null;
      }
    } else if ((role === "Owner" || role === "Admin")
               && current.remittance_variance_status != null
               && current.remittance_variance_status !== "rejected") {
      // Balanced now → only an Owner/Admin may clear a prior 'pending'/'approved'
      // variance state. Reps can't wipe it, and an Owner's 'rejected' decision is
      // preserved so a later balancing edit can't erase the audit trail.
      updates.remittance_variance_status = null;
      updates.remittance_variance_reviewed_by = null;
      updates.remittance_variance_reviewed_at = null;
      updates.remittance_variance_review_note = null;
      updates.remittance_variance_reason = null;
    }
  }
  const requestedTerminalSafeKeys = new Set(Object.keys(updates));
  if (req.body.remittance_reason !== undefined || req.body.remittanceReason !== undefined) {
    requestedTerminalSafeKeys.add("remittance_reason");
  }
  const hasNonTerminalField = Array.from(requestedTerminalSafeKeys).some((key) => !POST_TERMINAL_FIELDS.has(key));
  // ⚠️ Owner / Admin / Manager may correct a DELIVERED order in place. Reps
  // still cannot. Before this, fixing a typo on a delivered order meant
  // marking it Failed and back again, which reversed the stock deduction, tore
  // down the waybill and left a false Failed in the audit trail - real damage
  // to avoid a spelling mistake.
  const canEditDelivered = ["Owner", "Admin", "Manager"].includes(req.user!.role ?? "");
  if (isTerminal && hasNonTerminalField && !canEditDelivered) {
    res.status(403).json({
      error: "This order is in a terminal state and cannot be edited. Ask an Admin, Manager or the Owner to correct it."
    });
    return;
  }

  // ⚠️ Stock has ALREADY been taken off the agent for a delivered order, so a
  // change to what shipped leaves the deduction and the order disagreeing.
  // Rather than let that drift in silently - the failure mode that has bitten
  // this project repeatedly - the stock-moving fields are refused on a
  // delivered order and the correct route is named in the error.
  const STOCK_MOVING_FIELDS = new Set([
    "product_id", "productId", "quantity",
    "agent_id", "agentId", "agent_location_id", "agentLocationId",
    "package_components_snapshot", "packageComponentsSnapshot",
    // Cross-sell and free-gift items ship from the agent's stock too
    // (orderInventoryLinesFromRow counts them). Changed on a delivered order
    // by a plain update, the record moved and the stock did not (Bright,
    // 15 Oct 2026); they go through the same correction now.
    "cross_sell_lines", "crossSellLines", "free_gift_lines", "freeGiftLines"
  ]);
  // ⚠️ CORRECTED IN PLACE, NOT REFUSED (Bright, 12 Oct 2026). These fields
  // used to be refused once stock was closed, and the only way round was
  // Delivered -> Failed -> Delivered: a false Failed in the order's history,
  // its waybill record deleted, and stock that was never put back. They now
  // go through correct_delivered_order (migration 301), which moves the stock
  // lines and the order row in one transaction. A reason is required.
  //
  // It applies to EVERY delivered order with stock lines, closed or still
  // pending: changing the agent of a pending order by a plain update left its
  // pending line on the old agent's hub.
  let deliveredCorrectionReason: string | null = null;
  const stockTracked = ["pending", "partial", "exception", "reconciled"].includes(String(current.stock_reconciliation_status ?? ""));
  if (isTerminal && canEditDelivered && (current.stock_deducted === true || stockTracked)) {
    const stockMoving = Array.from(requestedTerminalSafeKeys).filter((key) => {
      if (!STOCK_MOVING_FIELDS.has(key)) return false;
      // Only an actual CHANGE counts. The edit form posts every field back, so
      // treating an unchanged product as a stock move would block every edit.
      //
      // ⚠️ Compared type-tolerantly. The field map passes req.body through
      // untouched, so quantity arrives as the string "2" while the row holds
      // the number 2 - a strict compare would call that a change and 409 every
      // delivered edit, making the whole feature look broken.
      const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      const next = (updates as Record<string, unknown>)[snake];
      if (next === undefined) return false;
      const before = (current as Record<string, unknown>)[snake];
      return !sameFieldValue(next, before);
    });
    if (stockMoving.length > 0) {
      const reason = String(req.body.correction_reason ?? req.body.correctionReason ?? "").trim().slice(0, 500);
      if (reason.length < 5) {
        res.status(400).json({
          error: "This order is already delivered. Say why its agent, product, quantity or add-on items are being corrected.",
          code: "CORRECTION_REASON_REQUIRED"
        });
        return;
      }
      deliveredCorrectionReason = reason;
    }
  }
  if (updates.scheduled_at !== undefined || updates.timeline_notes !== undefined) {
    updates.notes = serializePlannedOrderMetadata(current.notes, {
      scheduledAt: updates.scheduled_at as string | null | undefined,
      timelineNotes: updates.timeline_notes as unknown[] | null | undefined
    });
  }
  if (typeof updates.delivered_date === "string") {
    Object.assign(
      updates,
      buildDeliveredDateCorrectionAuditUpdates(
        current,
        updates.delivered_date,
        typeof req.body.reason === "string" ? req.body.reason : undefined,
        req.user!.id
      )
    );
  }
  // A real (re)assignment to a rep OTHER than the person doing it should ping that
  // rep. Captured here; the notification fires after the update commits (below).
  let newlyAssignedRepId: string | null = null;
  if (Object.prototype.hasOwnProperty.call(updates, "assigned_rep_id")) {
    const nextAssignedRepId = updates.assigned_rep_id ? String(updates.assigned_rep_id) : null;
    const currentAssignedRepId = current.assigned_rep_id ? String(current.assigned_rep_id) : null;
    if (nextAssignedRepId !== currentAssignedRepId) {
      if (nextAssignedRepId) {
        updates.assigned_by_user_id = req.user!.id;
        updates.assigned_by_name_snapshot = req.user!.name;
        // WHEN it was picked (migration 186). Stamped only on a real change of
        // rep, so an unrelated edit to a claimed order never re-dates the pick.
        updates.assigned_at = new Date().toISOString();
        if (nextAssignedRepId !== req.user!.id) newlyAssignedRepId = nextAssignedRepId;
      } else {
        updates.assigned_by_user_id = null;
        updates.assigned_by_name_snapshot = null;
        updates.assigned_at = null;
      }
    }
  }

  // Validate cross-org references
  if (updates.agent_id) {
    const { data: agentCheck } = await supabase.from("agents").select("id").eq("id", updates.agent_id).eq("org_id", req.user!.orgId).single();
    if (!agentCheck) { res.status(400).json({ error: "Agent not found in your organization." }); return; }
  }
  if (updates.agent_location_id) {
    const owningAgentId = updates.agent_id === undefined ? current.agent_id : updates.agent_id;
    if (!owningAgentId) {
      res.status(400).json({ error: "Choose an agent before assigning a stock location." });
      return;
    }
    const { data: locationCheck } = await supabase
      .from("agent_locations").select("id")
      .eq("id", updates.agent_location_id)
      .eq("agent_id", owningAgentId)
      .eq("org_id", req.user!.orgId)
      .single();
    if (!locationCheck) { res.status(400).json({ error: "Agent location not found in your organization." }); return; }
  }
  if (updates.assigned_rep_id) {
    const { data: repCheck } = await supabase.from("users").select("id").eq("id", updates.assigned_rep_id).eq("org_id", req.user!.orgId).single();
    if (!repCheck) { res.status(400).json({ error: "Rep not found in your organization." }); return; }
  }
  if (updates.product_id) {
    const { data: productCheck } = await supabase.from("products").select("id").eq("id", updates.product_id).eq("org_id", req.user!.orgId).single();
    if (!productCheck) { res.status(400).json({ error: "Product not found in your organization." }); return; }
  }
  if (hasOwn(updates, "package_id") && !updates.package_id) {
    // Switching an order back to a manual product/quantity must not leave the
    // old package components attached to it.
    updates.package_components_snapshot = [];
  } else if (updates.package_id) {
    const { data: packageCheck } = await supabase
      .from("product_packages")
      .select("id, product_id, quantity, package_components")
      .eq("id", updates.package_id)
      .single();
    if (!packageCheck) { res.status(400).json({ error: "Package not found." }); return; }
    const { data: pkgProductCheck } = await supabase
      .from("products")
      .select("id")
      .eq("id", packageCheck.product_id)
      .eq("org_id", req.user!.orgId)
      .single();
    if (!pkgProductCheck) { res.status(400).json({ error: "Package does not belong to your organization." }); return; }
    const orderedQuantity = hasOwn(updates, "quantity") ? updates.quantity : current.quantity;
    updates.package_components_snapshot = scalePackageComponentLines(
      await buildPackageComponentSnapshot(req.user!.orgId, packageCheck.package_components ?? []),
      packageCheck.quantity,
      orderedQuantity
    );
    if (updates.product_id === undefined) updates.product_id = packageCheck.product_id;
  } else if (hasOwn(updates, "quantity") && current.package_components_snapshot) {
    // Rep/customer edits often update quantity without posting package_id. Keep
    // the already-snapshotted component recipe in step with the new order size.
    updates.package_components_snapshot = scalePackageComponentLines(
      normalizeSnapshotLines(current.package_components_snapshot),
      current.quantity,
      updates.quantity
    );
  }
  if (updates.agent_id !== undefined || updates.agent_location_id !== undefined || updates.city !== undefined || updates.state !== undefined || updates.product_id !== undefined) {
    const effectiveAgentId = updates.agent_id === undefined
      ? current.agent_id
      : (updates.agent_id ? String(updates.agent_id) : null);
    if (effectiveAgentId) {
      Object.assign(
        updates,
        await buildAgentAssignmentSnapshot(req.user!.orgId, effectiveAgentId, {
          state: (updates.state as string | undefined) ?? current.state ?? undefined,
          city: (updates.city as string | undefined) ?? current.city ?? undefined
        })
      );
      Object.assign(
        updates,
        await buildAgentLocationSnapshot(req.user!.orgId, effectiveAgentId, {
          desiredState: (updates.state as string | undefined) ?? current.state ?? undefined,
          desiredCity: (updates.city as string | undefined) ?? current.city ?? undefined,
          productId: (updates.product_id as string | undefined) ?? current.product_id ?? undefined,
          requiredLines: orderInventoryLinesFromRow({ ...current, ...updates }).map((line) => ({ productId: line.productId, quantity: line.quantity })),
          explicitLocationId: (updates.agent_location_id as string | null | undefined) ?? current.agent_location_id ?? undefined
        })
      );
    } else {
      updates.agent_name_snapshot = null;
      updates.agent_phone_snapshot = null;
      updates.agent_base_state_snapshot = null;
      updates.agent_coverage_state_snapshot = null;
      updates.agent_coverage_city_snapshot = null;
      updates.agent_location_id = null;
      updates.agent_location_name_snapshot = null;
      updates.agent_location_state_snapshot = null;
      updates.agent_location_city_snapshot = null;
    }
  }

  let data: any = null;
  let error: { message: string } | null = null;
  let deliveredCorrection: { agentChanged: boolean; unitsPutBack: number; linesToVerify: number; linesRemoved: number } | null = null;

  if (deliveredCorrectionReason) {
    // The order row and its stock lines change together, or not at all.
    const merged = { ...current, ...updates } as Record<string, unknown>;
    if (!merged.agent_id) {
      res.status(400).json({ error: "A delivered order needs a delivery agent. Choose the agent who delivered it." });
      return;
    }
    if (!merged.agent_location_id) {
      res.status(409).json({
        error: `${merged.agent_name_snapshot ?? "That agent"} has no stock hub in ${merged.state ?? "the customer's state"}, so the order cannot be moved to them. Set up a hub for that state, or choose another agent.`
      });
      return;
    }
    const correctedLines = orderInventoryLinesFromRow(merged as any)
      .map((line) => ({ productId: line.productId, productName: line.productName, quantity: line.quantity }));
    if (correctedLines.length === 0) {
      res.status(400).json({ error: "A delivered order needs at least one product with a quantity." });
      return;
    }
    // What was shipped changed, so what it cost changed too. The order's cost
    // is frozen at delivery (see the delivery path); a correction to its
    // contents re-freezes it for the corrected contents. An agent-only
    // correction leaves the cost alone.
    const shape = (lines: Array<{ productId: string; quantity: number }>) =>
      lines.map((line) => `${line.productId}:${line.quantity}`).sort().join("|");
    if (shape(orderInventoryLinesFromRow(current as any)) !== shape(correctedLines)) {
      try {
        const costs = await loadDeliveryCostMap();
        updates.cogs_snapshot = correctedLines.reduce((sum, line) => sum + line.quantity * deliveryUnitCost(costs, line.productId, String(merged.currency ?? current.currency ?? "")), 0);
        updates.cogs_snapshot_at = new Date().toISOString();
        updates.cogs_snapshot_source = "delivered_correction";
      } catch (costError: any) {
        logger.warn("cogs snapshot on delivered correction failed", { orderId: req.params.id, error: costError?.message });
      }
    }
    const { data: corrected, error: correctionError } = await supabase.rpc("correct_delivered_order", {
      p_org_id: req.user!.orgId,
      p_order_id: String(req.params.id),
      p_order_patch: updates,
      p_lines: correctedLines,
      p_actor_user_id: req.user!.id,
      p_actor_name: req.user!.name ?? null,
      p_reason: deliveredCorrectionReason
    });
    if (correctionError) {
      const classified = classifyDatabaseError(correctionError.message);
      logger.warn("delivered order correction refused", { orderId: req.params.id, code: classified.code, message: classified.message });
      res.status(classified.status ?? 409).json({ error: classified.message, code: classified.code });
      return;
    }
    data = (corrected as any)?.order ?? null;
    deliveredCorrection = {
      agentChanged: (corrected as any)?.agentChanged === true,
      unitsPutBack: Number((corrected as any)?.unitsPutBack ?? 0),
      linesToVerify: Number((corrected as any)?.linesToVerify ?? 0),
      linesRemoved: Number((corrected as any)?.linesRemoved ?? 0)
    };
  } else {
    ({ data, error } = await supabase
      .from("orders")
      .update(updates)
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single());

    if (error && (isMissingPlannedColumnsError(error) || isMissingDateAuditColumnsError(error))) {
      const legacyUpdates = stripUpdateKeys(updates, [
        "scheduled_at",
        "timeline_notes",
        ...DATE_AUDIT_UPDATE_KEYS
      ]);
      ({ data, error } = await supabase
        .from("orders")
        .update(legacyUpdates)
        .eq("id", req.params.id)
        .eq("org_id", req.user!.orgId)
        .select()
        .single());
    }
  }

  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!data)  { res.status(404).json({ error: "Order not found." }); return; }

  // Whoever typed the fee, the server books its cost (lib/order-delivery-expense.ts).
  if (hasOwn(updates, "logistics_cost") || deliveredCorrection) {
    await syncOrderDeliveryExpense(req.user!.orgId, data as any);
  }

  if (deliveredCorrection && deliveredCorrectionReason) {
    // The order's own history: who corrected it, what moved, and why. Status
    // stays Delivered on both sides, which is how every other "edited after
    // delivery" check already reads it.
    const changes: string[] = [];
    if (deliveredCorrection.agentChanged) changes.push(`agent ${current.agent_name_snapshot ?? "none"} → ${data.agent_name_snapshot ?? "none"}`);
    if (String(current.product_id ?? "") !== String(data.product_id ?? "")) changes.push(`product ${current.product_name ?? "?"} → ${data.product_name ?? "?"}`);
    if (Number(current.quantity ?? 0) !== Number(data.quantity ?? 0)) changes.push(`quantity ${current.quantity ?? 0} → ${data.quantity ?? 0}`);
    if (changes.length === 0) changes.push("items changed");
    const stockNote = [
      deliveredCorrection.unitsPutBack > 0 ? `${deliveredCorrection.unitsPutBack} unit${deliveredCorrection.unitsPutBack === 1 ? "" : "s"} put back` : null,
      deliveredCorrection.linesToVerify > 0 ? `${deliveredCorrection.linesToVerify} stock line${deliveredCorrection.linesToVerify === 1 ? "" : "s"} sent to the inventory officer to verify` : null
    ].filter(Boolean).join("; ");
    const { error: correctionAuditError } = await supabase.from("order_audit").insert({
      order_id: req.params.id,
      org_id: req.user!.orgId,
      changed_by: req.user!.id,
      from_status: "Delivered",
      to_status: "Delivered",
      note: `Delivered order corrected by ${req.user!.name ?? "a manager"}: ${changes.join(", ")}.${stockNote ? ` ${stockNote}.` : ""} Reason: ${deliveredCorrectionReason}`.slice(0, 1000)
    });
    if (correctionAuditError) logger.error("delivered order correction: history row failed", { orderId: req.params.id, error: correctionAuditError.message });

    // The delivery's waybill record names the agent and what was sent. Keep it true.
    const { error: waybillError } = await supabase.from("waybill_records").update({
      agent_id: data.agent_id,
      from_agent_id: data.agent_id,
      from_agent_location_id: data.agent_location_id,
      from_location: data.agent_location_name_snapshot ?? data.agent_name_snapshot ?? null,
      product_id: data.product_id,
      product_name: data.product_name,
      quantity: Number(data.quantity) || 1
    }).eq("org_id", req.user!.orgId).eq("to_location", `Customer:${req.params.id}`);
    if (waybillError) logger.warn("delivered order correction: waybill record not updated", { orderId: req.params.id, error: waybillError.message });
  }

  if (typeof updates.call_outcome === "string") {
    await recordOrderDetailCallOutcomeLog({
      orgId: req.user!.orgId,
      orderId: String(req.params.id),
      actorId: req.user!.id,
      actorName: req.user!.name,
      orderBefore: current,
      orderAfter: data as { status?: string | null; assigned_rep_id?: string | null },
      callOutcome: updates.call_outcome
    }).catch((err) => logger.warn("order detail patch call outcome log failed", {
      orderId: req.params.id,
      error: (err as Error).message
    }));
  }

  // Ping a newly-assigned rep with an in-app + push "Order Assigned" notification.
  // The "Assigned" config targets ONLY the assigned rep (no Owner/Admin), mirroring
  // the order_new alert reps get when an order is created already on them — this
  // closes the gap where a later (re)assignment fired no notification at all.
  if (newlyAssignedRepId) {
    await notifyOrderEvent(req.user!.orgId, {
      id: data.id, customer: data.customer, phone: data.phone, amount: data.amount, currency: data.currency,
      productName: data.product_name, packageName: data.package_name,
      assignedRepId: newlyAssignedRepId
    }, "Assigned");
  }

  // Items added after delivery still have to come off the shelf. Every path
  // that changes what an order contains calls this - see the helper for why.
  const INVENTORY_SHAPING_FIELDS = [
    "cross_sell_lines", "free_gift_lines", "additional_lines",
    "quantity", "product_id", "package_components_snapshot"
  ] as const;
  const inventoryShapeChanged = INVENTORY_SHAPING_FIELDS.some((field) =>
    hasOwn(updates, field)
    && JSON.stringify((current as Record<string, unknown>)[field] ?? null)
       !== JSON.stringify((data as Record<string, unknown>)[field] ?? null));
  if (inventoryShapeChanged) {
    await refreshPendingDeliveredLines(req.user!.orgId, String(req.params.id));
  }

  // Keep a human-readable item audit alongside the raw per-field history.
  // This makes add-on removals visible as an explicit action instead of only
  // leaving an unexplained order-total change.
  try {
    const itemAuditNotes = [
      ...(hasOwn(updates, "cross_sell_lines")
        ? describeOrderItemChanges({
            beforeLines: current.cross_sell_lines,
            afterLines: (data as Record<string, unknown>).cross_sell_lines,
            beforeAmount: current.amount,
            afterAmount: (data as Record<string, unknown>).amount,
            currency: (data as Record<string, unknown>).currency ?? current.currency,
            kind: "add-on"
          })
        : []),
      ...(hasOwn(updates, "free_gift_lines")
        ? describeOrderItemChanges({
            beforeLines: current.free_gift_lines,
            afterLines: (data as Record<string, unknown>).free_gift_lines,
            currency: (data as Record<string, unknown>).currency ?? current.currency,
            kind: "free gift"
          })
        : [])
    ];
    if (itemAuditNotes.length > 0) {
      const { error: itemAuditError } = await supabase.from("order_audit").insert(
        itemAuditNotes.map((note) => ({
          order_id: req.params.id,
          org_id: req.user!.orgId,
          changed_by: req.user!.id,
          from_status: current.status ?? null,
          to_status: (data as Record<string, unknown>).status ?? current.status ?? null,
          note
        }))
      );
      if (itemAuditError) {
        logger.warn("order item audit insert failed", {
          orderId: req.params.id,
          noteCount: itemAuditNotes.length,
          error: itemAuditError.message
        });
      }
    }
  } catch (itemAuditError) {
    logger.warn("order item audit crashed", {
      orderId: req.params.id,
      error: (itemAuditError as Error).message
    });
  }

  // ── Per-field audit trail ────────────────────────────────
  // order_audit only tracks status changes. This catches everything else
  // (product/package/quantity/amount/customer/etc.) so manual edits like
  // the one that rewrote orders #379 and #387 leave a traceable record.
  // Fire-and-forget — audit failures must never block the actual update.
  try {
    const TRACKED_AUDIT_FIELDS = [
      "customer", "phone", "whatsapp", "email",
      "address", "city", "state",
      "product_id", "product_name", "package_id", "package_name",
      "quantity", "amount", "currency",
      "logistics_cost", "amount_remitted", "remittance_status",
      "assigned_rep_id", "agent_id", "agent_location_id",
      // ⚠️ "date" IS THE ORDER DATE AND IT WAS NOT AUDITED. It is editable
      // through this very route, so an order that arrived on the 3rd could be
      // shifted to the 5th and NOTHING recorded that it happened - not
      // order_audit (status only), not here. Campaign counts then move with no
      // trace of why. delivered_date and scheduled_date were both already
      // tracked; this one was simply missed.
      "date", "delivered_date", "scheduled_date", "scheduled_at",
      "cross_sell_lines", "additional_lines", "free_gift_lines",
      "upsell_from_qty", "upsell_to_qty", "upsell_note"
    ] as const;
    const normalize = (value: unknown) =>
      value === undefined || value === "" ? null : (value as any);
    const auditRows = TRACKED_AUDIT_FIELDS
      .filter((field) => Object.prototype.hasOwnProperty.call(updates, field))
      .map((field) => ({
        field,
        before: normalize((current as Record<string, unknown>)[field]),
        after: normalize((data as Record<string, unknown>)[field])
      }))
      .filter(({ before, after }) => JSON.stringify(before) !== JSON.stringify(after))
      .map(({ field, before, after }) => ({
        order_id:        req.params.id,
        org_id:          req.user!.orgId,
        changed_by:      req.user!.id,
        changed_by_name: req.user!.name,
        field_name:      field,
        from_value:      before,
        to_value:        after
      }));
    if (auditRows.length > 0) {
      const { error: auditError } = await supabase
        .from("order_field_edits")
        .insert(auditRows);
      if (auditError) {
        logger.warn("order_field_edits insert failed", {
          orderId: req.params.id,
          fieldCount: auditRows.length,
          error: auditError.message
        });
      }
    }
  } catch (auditErr) {
    logger.warn("order_field_edits trail crashed", {
      orderId: req.params.id,
      error: (auditErr as Error).message
    });
  }

  await logRemittanceDelta({
    orgId: req.user!.orgId,
    orderId: String(req.params.id),
    previousAmountRemitted: current.amount_remitted,
    nextAmountRemitted: (data as any).amount_remitted,
    userId: req.user!.id,
    userName: req.user!.name,
    reason: remittanceReason || "Manual remittance update",
    receivedAt: remittanceReceivedAt,
    snapshot: {
      orderCreatedAt: (data as any).created_at,
      orderDeliveredDate: (data as any).delivered_date,
      productId: (data as any).product_id,
      productName: (data as any).product_name,
      packageName: (data as any).package_name,
      customer: (data as any).customer,
      assignedRepId: (data as any).assigned_rep_id,
      agentId: (data as any).agent_id,
      orderAmount: (data as any).amount,
      logisticsCost: (data as any).logistics_cost
    }
  });
  await syncOrderFollowUpTask({
    orgId: req.user!.orgId,
    orderId: String(req.params.id),
    assignedRepId: data.assigned_rep_id ?? null,
    status: data.status ?? null,
    scheduledDate: updates.scheduled_date !== undefined ? updates.scheduled_date as string | null : data.scheduled_date ?? null,
    scheduledAt: updates.scheduled_at !== undefined ? updates.scheduled_at as string | null : data.scheduled_at ?? null,
    timelineNotes: updates.timeline_notes !== undefined ? updates.timeline_notes : data.timeline_notes
  }).catch(() => undefined);
  if (updates.delivered_date !== undefined) {
    await supabase.from("order_audit").insert({
      order_id:    req.params.id,
      org_id:      req.user!.orgId,
      changed_by:  req.user!.id,
      from_status: current.status,
      to_status:   current.status,
      note:        `Delivered date corrected to ${updates.delivered_date}`
    });
  }

  if (current.source_cart_id && updates.assigned_rep_id !== undefined && current.assigned_rep_id !== data.assigned_rep_id) {
    const { data: assignedRep } = data.assigned_rep_id
      ? await supabase
          .from("users")
          .select("id, name")
          .eq("id", data.assigned_rep_id)
          .eq("org_id", req.user!.orgId)
          .maybeSingle()
      : { data: null };
    void queueCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: current.source_cart_id,
      productId: current.product_id ?? null,
      packageId: current.package_id ?? null,
      state: (data.state ?? current.state) ?? null,
      eventType: current.assigned_rep_id ? "order_reassigned" : "order_assigned",
      metadata: {
        orderId: req.params.id,
        customerName: data.customer ?? current.customer ?? null,
        productName: data.product_name ?? current.product_name ?? null,
        packageName: data.package_name ?? current.package_name ?? null,
        fromRepId: current.assigned_rep_id ?? null,
        toRepId: data.assigned_rep_id ?? null,
        repName: assignedRep?.name ?? null,
        actorName: req.user!.name
      }
    });
  }

  if (current.source_cart_id && updates.agent_id !== undefined && current.agent_id !== data.agent_id) {
    void queueCartJourneyEvent({
      orgId: req.user!.orgId,
      cartId: current.source_cart_id,
      productId: current.product_id ?? null,
      packageId: current.package_id ?? null,
      state: (data.state ?? current.state) ?? null,
      eventType: current.agent_id ? "delivery_agent_reassigned" : "delivery_agent_assigned",
      metadata: {
        orderId: req.params.id,
        customerName: data.customer ?? current.customer ?? null,
        productName: data.product_name ?? current.product_name ?? null,
        packageName: data.package_name ?? current.package_name ?? null,
        fromAgentId: current.agent_id ?? null,
        toAgentId: data.agent_id ?? null,
        agentName: data.agent_name_snapshot ?? null,
        actorName: req.user!.name
      }
    });
  }
  res.json(data);
});

router.get("/:id/follow-up-tasks", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, assigned_rep_id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();

  if (orderError) { res.status(500).json({ error: orderError.message }); return; }
  if (!order) { res.status(404).json({ error: "Order not found." }); return; }
  if (isFrontlineRepRole(req.user!.role) && order.assigned_rep_id !== req.user!.id) {
    res.status(403).json({ error: "You can only view follow-up work on your own orders." });
    return;
  }

  const { data, error } = await supabase
    .from("follow_up_tasks")
    .select("*")
    .eq("org_id", req.user!.orgId)
    .eq("order_id", req.params.id)
    .order("due_at", { ascending: false });

  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json((data ?? []).map((task) => ({
    ...task,
    effective_status: taskStatusFor(task)
  })));
});

router.get("/:id/contact-attempts", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, assigned_rep_id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();

  if (orderError) { res.status(500).json({ error: orderError.message }); return; }
  if (!order) { res.status(404).json({ error: "Order not found." }); return; }
  if (isFrontlineRepRole(req.user!.role) && order.assigned_rep_id !== req.user!.id) {
    res.status(403).json({ error: "You can only view follow-up attempts on your own orders." });
    return;
  }

  const { data, error } = await supabase
    .from("order_contact_attempts")
    .select("*")
    .eq("org_id", req.user!.orgId)
    .eq("order_id", req.params.id)
    .order("attempted_at", { ascending: false });

  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json(data ?? []);
});

const ContactAttemptSchema = z.object({
  taskId: z.string().uuid().optional().nullable(),
  channel: z.enum(["call", "whatsapp", "sms", "manual"]).default("call"),
  // Multi-channel ticks the rep actually tried this attempt (Call / SMS / WhatsApp
  // text / WhatsApp Beep). The single `channel` above stays as the primary.
  channels: z.array(z.enum(["call", "sms", "whatsapp_text", "whatsapp_beep"])).max(4).optional(),
  attemptType: z.enum(["scheduled_callback", "fresh_follow_up", "delivery_confirmation", "payment_follow_up", "waybill_follow_up"]).default("scheduled_callback"),
  outcomeCode: z.string().trim().min(1).max(120),
  recoveryBucket: z.enum(FOLLOW_UP_RECOVERY_BUCKETS).optional().nullable(),
  outcomeNote: z.string().trim().max(1000).optional().nullable(),
  nextActionType: z.enum(["callback", "payment_check", "delivery_confirmation", "waybill_follow_up"]).optional().nullable(),
  nextActionAt: z.string().min(1).max(80).optional().nullable(),
  nextActionNote: z.string().trim().max(1000).optional().nullable(),
  // Migration 184. attemptedAt lets a rep log a call they made earlier today
  // rather than forcing "now"; it is clamped server-side so the log cannot be
  // back-dated into a previous period or post-dated into the future.
  attemptedAt: z.string().min(1).max(80).optional().nullable(),
  contactPerson: z.string().trim().max(120).optional().nullable(),
  reminderSet: z.boolean().optional(),
  taggedForOffer: z.boolean().optional()
});

router.post("/:id/contact-attempts", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const parsed = ContactAttemptSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: humanFieldErrors(parsed.error) });
    return;
  }

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, source_cart_id, assigned_rep_id, product_id, package_id, state, product_name, package_name, customer").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .maybeSingle();

  if (orderError) { res.status(500).json({ error: orderError.message }); return; }
  if (!order) { res.status(404).json({ error: "Order not found." }); return; }
  if (isFrontlineRepRole(req.user!.role) && order.assigned_rep_id !== req.user!.id) {
    res.status(403).json({ error: "You can only log follow-ups on your own orders." });
    return;
  }

  try {
    const attempt = await recordContactAttemptAndNextAction({
      orgId: req.user!.orgId,
      orderId: String(req.params.id),
      repId: isFrontlineRepRole(req.user!.role) ? req.user!.id : (order.assigned_rep_id ?? req.user!.id),
      actorName: req.user!.name,
      channel: parsed.data.channel,
      channels: parsed.data.channels ?? [],
      attemptType: parsed.data.attemptType,
      outcomeCode: parsed.data.outcomeCode,
      recoveryBucket: parsed.data.recoveryBucket ?? null,
      outcomeNote: parsed.data.outcomeNote ?? null,
      taskId: parsed.data.taskId ?? null,
      nextActionType: parsed.data.nextActionType ?? null,
      nextActionAt: parsed.data.nextActionAt ?? null,
      nextActionNote: parsed.data.nextActionNote ?? null,
      attemptedAt: parsed.data.attemptedAt ?? null,
      contactPerson: parsed.data.contactPerson ?? null,
      reminderSet: parsed.data.reminderSet ?? false,
      taggedForOffer: parsed.data.taggedForOffer ?? false
    });
    if (order.source_cart_id) {
      void queueCartJourneyEvent({
        orgId: req.user!.orgId,
        cartId: order.source_cart_id,
        productId: order.product_id ?? null,
        packageId: order.package_id ?? null,
        state: order.state ?? null,
        eventType: "contact_attempt_logged",
        metadata: {
          orderId: req.params.id,
          customerName: order.customer ?? null,
          productName: order.product_name ?? null,
          packageName: order.package_name ?? null,
          actorName: req.user!.name,
          channel: parsed.data.channel,
          outcomeCode: parsed.data.outcomeCode,
          nextActionType: parsed.data.nextActionType ?? null
        }
      });
    }
    res.status(201).json(attempt);
  } catch (error: any) {
    res.status(400).json({ error: error?.message ?? "Could not log this follow-up attempt." });
  }
});

// ── DELETE /api/orders/:id ────────────────────────────────
router.delete("/:id", requireRole("Owner", "Admin"), async (req, res) => {
  // Fetch before deleting so we can log context and reverse side-effects
  const { data: existing } = await supabase
    .from("orders").select("status, customer, product_name, product_id, amount, agent_id, agent_location_id, quantity, stock_deducted, state, city, package_components_snapshot, cross_sell_lines, additional_lines, free_gift_lines").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id).eq("org_id", req.user!.orgId).single();

  if (!existing) { res.status(404).json({ error: "Order not found." }); return; }

  // Keep a permanent record first (Bright, 5 Oct 2026). The order_audit row
  // written below goes when the order goes, so on its own a delete left no
  // trace of who did it (order #4844). deleted_orders has no link to orders,
  // so this survives. No record, no delete: nothing has been changed yet.
  const { data: fullRow } = await supabase.from("orders").select("*").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id).eq("org_id", req.user!.orgId).maybeSingle();
  const kept = await supabase.from("deleted_orders").insert({
    org_id: req.user!.orgId,
    branch_id: fullRow?.branch_id ?? null,
    order_id: String(req.params.id),
    source_cart_id: fullRow?.source_cart_id ?? null,
    customer: existing.customer ?? null,
    phone: fullRow?.phone ?? null,
    product_name: existing.product_name ?? null,
    amount: existing.amount ?? null,
    status: existing.status ?? null,
    deleted_by: req.user!.id,
    deleted_by_name: req.user!.name ?? null,
    order_snapshot: fullRow ?? existing
  });
  if (kept.error) {
    res.status(500).json({ error: `Could not keep a record of this order, so it was not deleted: ${kept.error.message}` });
    return;
  }

  const inventoryLines = orderInventoryLinesFromRow(existing);
  const inventoryProductId = primaryInventoryProductId(inventoryLines, existing.product_id);

  // Reverse stock deduction if order was Delivered with an agent
  if (existing.status === "Delivered" && existing.stock_deducted && existing.agent_id && inventoryLines.length > 0) {

    const reversalLocation = existing.agent_location_id
      ? await resolveAgentLocationForOrder(req.user!.orgId, existing.agent_id, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId,
          explicitLocationId: existing.agent_location_id
        })
      : await resolveAgentLocationForOrder(req.user!.orgId, existing.agent_id, {
          desiredState: existing.state,
          desiredCity: existing.city,
          productId: inventoryProductId
        });

    if (reversalLocation) {
      const { data: agentInfo } = await supabase
        .from("agents").select("name").eq("id", existing.agent_id).single();
      await applyInventoryMovements({
        orgId: req.user!.orgId,
        actorUserId: req.user!.id,
        actorName: req.user!.name,
        lines: inventoryLines.map((line) => ({
          productId: line.productId,
          productName: line.productName,
          type: "Delete Reversal",
          quantity: line.quantity,
          destinationScope: "agent_location",
          destinationAgentLocationId: reversalLocation.id,
          agentId: existing.agent_id,
          orderId: String(req.params.id),
          toLocation: reversalLocation.name,
          note: `Stock restored — ${line.productName}${line.isFreeGift ? " (gift)" : ""} returned because order ${req.params.id} was deleted (agent ${agentInfo?.name ?? existing.agent_id})`,
          idempotencyKey: `order:${req.params.id}:delete-reversal:${line.productId}`
        }))
      });
    }

    // Remove the auto-created waybill for this order
    await supabase.from("waybill_records")
      .delete()
      .eq("org_id", req.user!.orgId)
      .eq("to_location", `Customer:${req.params.id}`);
  }

  // Audit log before delete (so FK is still valid)
  await supabase.from("order_audit").insert({
    order_id:    req.params.id,
    org_id:      req.user!.orgId,
    changed_by:  req.user!.id,
    from_status: existing.status,
    to_status:   "Deleted",
    note:        `Order deleted (was ${existing.status}). Customer: ${existing.customer}, Product: ${existing.product_name}, Amount: ${existing.amount}`
  });

  const { error } = await supabase
    .from("orders")
    .delete()
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId);
  if (error) { res.status(500).json({ error: error.message }); return; }

  res.status(204).send();
});

// ── GET /api/orders/:id/whatsapp-status ──────────────────────────────────────
// Returns the latest WhatsApp message log entries for this order's WhatsApp/phone target.
router.get("/:id/whatsapp-status", requireRole("Owner", "Admin", "Manager"), async (req, res) => {
  const { data: order } = await supabase
    .from("orders").select("phone, whatsapp").neq("launch_stage", silentFilterFor(scopeOf(req).role)).eq("id", req.params.id).eq("org_id", req.user!.orgId).single();
  const targetPhone = orderWhatsAppTarget(order ?? {});
  if (!targetPhone) { res.json({ messages: [], normalizedPhone: "" }); return; }

  const normalized = normalizeCustomerWhatsAppPhone(targetPhone);

  const { data } = await supabase
    .from("whatsapp_messages")
    .select("id, trigger, status, error_message, created_at, body")
    .eq("org_id", req.user!.orgId)
    .eq("normalized_phone", normalized)
    .order("created_at", { ascending: false })
    .limit(10);

  res.json({ messages: data ?? [], normalizedPhone: normalized });
});

// ── POST /api/orders/:id/whatsapp-resend ─────────────────────────────────────
// Owner/Admin: resend the order_new WhatsApp confirmation to the customer.
// Bypasses the 24h customer dedupe guard, but keeps previous logs intact.
router.post("/:id/whatsapp-resend", requireRole("Owner", "Admin"), async (req, res) => {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, customer, phone, whatsapp, product_name, package_name, quantity, amount, currency, source, city, state, package_id, cross_sell_lines").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .single();
  if (error || !order) { res.status(404).json({ error: "Order not found." }); return; }
  const targetPhone = orderWhatsAppTarget(order);
  if (!targetPhone) { res.status(400).json({ error: "Order has no WhatsApp or phone number." }); return; }

  const normalizedPhone = normalizeCustomerWhatsAppPhone(targetPhone);

  // Fetch package image/video — fall back to the product-level catalog image.
  let productImageUrl: string | null = null;
  let productVideoUrl: string | null = null;
  if (order.package_id) {
    const { data: pkgRow } = await supabase.from("product_packages").select("image_url, image_urls, video_url").eq("id", order.package_id).maybeSingle();
    productImageUrl = (pkgRow as any)?.image_url ?? (pkgRow as any)?.image_urls?.[0] ?? null;
    productVideoUrl = (pkgRow as any)?.video_url ?? null;
  }
  if (!productImageUrl && (order as any).product_id) {
    const { data: prodRow } = await supabase.from("products").select("image_url").eq("id", (order as any).product_id).maybeSingle();
    productImageUrl = (prodRow as any)?.image_url ?? null;
  }

  try {
    const result = await sendOrderNewCustomerWhatsApp(req.user!.orgId, {
      id: order.id,
      productId: (order as any).product_id ?? null,
      customer: order.customer,
      phone: order.phone,
      whatsapp: order.whatsapp ?? null,
      productName: order.product_name,
      packageName: order.package_name,
      quantity: typeof (order as any).quantity === "number" ? (order as any).quantity : null,
      crossSellLines: Array.isArray((order as any).cross_sell_lines) ? (order as any).cross_sell_lines : null,
      amount: typeof order.amount === "number" ? order.amount : Number(order.amount ?? 0),
      currency: order.currency ?? "NGN",
      source: order.source ?? null,
      city: (order as any).city ?? null,
      state: (order as any).state ?? null,
      productImageUrl,
      productVideoUrl
    }, { ignoreCustomerDedupe: true, throwOnFailure: true });
    if (!result) {
      res.status(409).json({
        error: "WhatsApp confirmation was not sent. Check that WhatsApp automation is connected, enabled, and the customer order_new trigger is on."
      });
      return;
    }
    const suffix = result.deferred && result.scheduledFor
      ? ` It is queued for ${new Date(result.scheduledFor).toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}.`
      : "";
    res.json({
      ok: true,
      message: `WhatsApp confirmation ${result.deferred ? "queued" : "resent"} to ${order.customer} (${normalizedPhone}).${suffix}`
    });
  } catch (err: any) {
    const msg = err?.message ?? "";
    if (msg.startsWith("NOT_ON_WHATSAPP")) {
      res.status(422).json({ error: `${order.customer}'s number (${order.phone}) is not registered on WhatsApp. The message cannot be delivered.` });
    } else {
      res.status(500).json({ error: msg || "Could not resend WhatsApp." });
    }
  }
});

// ── GET /api/orders/:id/receipt ───────────────────────────────────────────────
// Staff-facing PDF download (not a customer-facing route - customers get the
// same receipt automatically via WhatsApp on order_new). Reuses the same
// canDispatchWhatsAppOrder scoping as the WhatsApp dispatch routes: a Sales
// Rep can only download the receipt for their own assigned orders.
router.get("/:id/receipt", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Recovery Rep"), async (req, res) => {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, customer, phone, product_name, package_name, quantity, amount, currency, source, address, city, state, created_at, scheduled_date, cross_sell_lines, package_components_snapshot, assigned_rep_id").neq("launch_stage", silentFilterFor(scopeOf(req).role))
    .eq("id", req.params.id)
    .eq("org_id", req.user!.orgId)
    .single();
  if (error || !order) { res.status(404).json({ error: "Order not found." }); return; }
  if (!canDispatchWhatsAppOrder(req.user!.role, req.user!.id, order)) {
    res.status(403).json({ error: "You can only download receipts for orders assigned to you." });
    return;
  }

  try {
    const { orgName, logoBuffer } = await fetchReceiptBranding(req.user!.orgId);
    const pdf = await generateOrderReceiptPdf({
      id: order.id,
      customer: order.customer,
      phone: order.phone,
      productName: (order as any).product_name,
      packageName: (order as any).package_name,
      quantity: typeof (order as any).quantity === "number" ? (order as any).quantity : null,
      amount: typeof order.amount === "number" ? order.amount : Number(order.amount ?? 0),
      currency: order.currency ?? "NGN",
      address: (order as any).address ?? null,
      city: (order as any).city ?? null,
      state: (order as any).state ?? null,
      source: order.source ?? null,
      createdAt: order.created_at ? new Date(order.created_at).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric" }) : null,
      scheduledDate: (order as any).scheduled_date ?? null,
      crossSellLines: Array.isArray((order as any).cross_sell_lines) ? (order as any).cross_sell_lines : null,
      packageComponentsSnapshot: Array.isArray((order as any).package_components_snapshot) ? (order as any).package_components_snapshot : null
    }, orgName, logoBuffer);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Receipt-${order.id}.pdf"`);
    res.send(pdf);
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not generate receipt." });
  }
});

// ══ Extra products on an order (not cross-sell) ═══════════
//
// The only way to put a second product on an order used to be Add cross-sell,
// which pays a bonus and reports as cross-sell revenue. These lines do neither
// unless the Owner marks an individual one bonus-eligible.
//
// ⚠️ They still deduct stock and still cost COGS - the only thing that differs
// is how the money is classified.

const AdditionalLinesSchema = z.object({
  lines: z.array(z.object({
    id: z.string().max(60).optional(),
    productId: z.string().uuid(),
    quantity: z.coerce.number().int().min(1).max(10_000),
    // 0 is allowed on purpose: a giveaway still ships and still deducts.
    amount: z.coerce.number().min(0).max(1_000_000_000),
    bonusEligible: z.boolean().default(false),
    note: z.string().trim().max(200).default("")
  })).max(50),
  /** Raise the order total by the extras. Off means the price is absorbed. */
  adjustOrderAmount: z.boolean().default(true)
}).strict();

// ── PUT /api/orders/:id/additional-lines ──────────────────
router.put("/:id/additional-lines",
  requireRole("Owner", "Admin", "Manager", "Sales Rep"),
  async (req, res) => {
    try {
      const parsed = AdditionalLinesSchema.safeParse(req.body ?? {});
      if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
      const orgId = req.user!.orgId;
      const body = parsed.data;

      const { data: order } = await supabase.from("orders")
        .select("id, status, amount, agent_id, agent_location_id, additional_lines, cross_sell_lines, stock_deducted").neq("launch_stage", silentFilterFor(scopeOf(req).role))
        .eq("id", req.params.id).eq("org_id", orgId).maybeSingle();
      if (!order) { res.status(404).json({ error: "That order no longer exists." }); return; }

      // ⚠️ Refuse once stock has already been taken off the agent. Changing the
      // lines afterwards would leave the deduction and the order disagreeing
      // about what shipped, which is exactly how the delivery-deduction bugs
      // started. Reverse the delivery first if the items were wrong.
      if (order.stock_deducted === true) {
        res.status(409).json({
          error: "Stock has already been deducted for this order. Reverse the delivery before changing its items."
        });
        return;
      }

      const productIds = [...new Set(body.lines.map((line) => line.productId))];
      const { data: productRows } = productIds.length > 0
        ? await supabase.from("products").select("id, name").eq("org_id", orgId).in("id", productIds)
        : { data: [] } as any;
      const nameById = new Map(((productRows ?? []) as any[]).map((row) => [row.id, row.name]));
      const unknown = productIds.filter((id) => !nameById.has(id));
      if (unknown.length > 0) {
        res.status(400).json({ error: "One of those products is not in your catalogue." });
        return;
      }

      const shaped = body.lines.map((line) => ({
        id: line.id ?? `extra-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        productId: line.productId,
        productName: nameById.get(line.productId) ?? "Unnamed product",
        quantity: line.quantity,
        amount: line.amount,
        bonusEligible: line.bonusEligible,
        note: line.note,
        addedAt: new Date().toISOString(),
        addedById: req.user!.id,
        addedByName: "",
        addedByRole: req.user!.role ?? ""
      }));

      const { data: actor } = await supabase.from("users").select("name").eq("id", req.user!.id).maybeSingle();
      shaped.forEach((line) => { line.addedByName = String(actor?.name ?? "").trim() || "Unknown"; });

      // ⚠️ BLOCKING stock check, per Bright: an agent who has not got it cannot
      // be sent to deliver it. Requirements are summed per product first, so
      // two lines of the same item cannot each pass against one stock figure.
      if (order.agent_id && shaped.length > 0) {
        const { data: stockRows } = await supabase.from("agent_location_stock")
          .select("product_id, quantity")
          .eq("org_id", orgId).eq("agent_id", order.agent_id)
          .in("product_id", productIds);
        const held = new Map<string, number>();
        ((stockRows ?? []) as any[]).forEach((row) => {
          held.set(row.product_id, (held.get(row.product_id) ?? 0) + Number(row.quantity ?? 0));
        });
        const checks = checkAgentStock(shaped, held);
        const shortfall = stockShortfallMessage(checks);
        if (shortfall) {
          res.status(409).json({
            error: `The assigned agent cannot supply this. ${shortfall}.`,
            checks
          });
          return;
        }
      }

      // The order total moves by the CHANGE in extras, so re-saving the same
      // lines is a no-op rather than charging the customer twice.
      const previousTotal = normalizeAdditionalLines(order.additional_lines)
        .reduce((sum, line) => sum + line.amount, 0);
      const nextTotal = shaped.reduce((sum, line) => sum + line.amount, 0);
      const patch: Record<string, unknown> = {
        additional_lines: shaped.length > 0 ? shaped : null
      };
      if (body.adjustOrderAmount) {
        patch.amount = Math.max(0, Number(order.amount ?? 0) + (nextTotal - previousTotal));
      }

      const { error } = await supabase.from("orders").update(patch)
        .eq("id", req.params.id).eq("org_id", orgId);
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Extra items are a second way to change what an order contains, so they
      // need the officer's screen updated too.
      await refreshPendingDeliveredLines(orgId, String(req.params.id));

      const breakdown = orderMoneyBreakdown({
        amount: patch.amount ?? order.amount,
        cross_sell_lines: order.cross_sell_lines,
        additional_lines: shaped
      });

      res.json({ lines: shaped, amount: patch.amount ?? Number(order.amount ?? 0), breakdown });
    } catch (error: any) {
      res.status(500).json({ error: error?.message ?? "Could not save those items." });
    }
  });

export default router;
