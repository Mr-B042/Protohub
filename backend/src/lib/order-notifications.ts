import { supabase } from "./supabase.js";
import { alertRecipients, type AlertKey } from "./notification-routing.js";
import { getOrgPushBranding } from "./push-branding.js";
import { sendPushToUser } from "./push.js";
import { telegramOrderEvent } from "./telegram.js";
import { alertSeesCustomer } from "./alert-privacy.js";
import { LAUNCH_STAGE_LABEL, orderLaunchStage, ownerRecipients, type LaunchStage } from "./product-launch.js";

type OrderContext = {
  id: string;
  customer: string;
  productName: string;
  packageName?: string | null;
  phone?: string | null;
  amount?: number | null;
  currency?: string | null;
  assignedRepId?: string | null;
  /** The stage the order came in under; looked up when not given. */
  launchStage?: LaunchStage;
};

const orderDisplayName = (order: OrderContext) =>
  order.packageName?.trim()
    ? `${order.productName} — ${order.packageName}`
    : order.productName;

const formatNotificationMoney = (amount?: number | null, currency?: string | null) => {
  if (typeof amount !== "number" || Number.isNaN(amount)) return null;
  const safeCurrency = currency?.trim() || "NGN";
  try {
    return new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency: safeCurrency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(amount);
  } catch {
    return `${safeCurrency} ${Math.round(amount).toLocaleString("en-NG")}`;
  }
};

const orderLinkForRole = (role: string, orderId: string) =>
  role === "Sales Rep"
    ? `/dashboard/sales-rep/orders/${orderId}`
    : `/dashboard/admin/orders/${orderId}`;

const orderNotificationSummary = (order: OrderContext) => {
  const customer = order.phone?.trim()
    ? `${order.customer} (${order.phone.trim()})`
    : order.customer;
  return [
    customer,
    orderDisplayName(order),
    formatNotificationMoney(order.amount, order.currency)
  ].filter(Boolean).join(" · ");
};

/**
 * The same order, ordered so the important part survives a small screen.
 *
 * A notification gets roughly one line collapsed - less on a phone set to large
 * text, which is why the same message reads fine on one handset and is cut on
 * another. Nothing exposes that setting to us, so instead of guessing we put the
 * facts that decide whether to act FIRST: who, how much, then what they ordered.
 * A phone that truncates still shows the decisive part; one that does not, and
 * any phone once the notification is expanded, shows the product and package too.
 *
 * Only the phone number is dropped - it is the longest field and the least use
 * at a glance, and it is one tap away on the row this opens.
 */
const orderPushSummary = (order: OrderContext) => [
  order.customer,
  formatNotificationMoney(order.amount, order.currency),
  orderDisplayName(order)
].filter(Boolean).join(" · ");

// A role that may not see customers (inventory/logistics, marketers…) gets the
// product only: no customer, phone number or amount (Bright, 6 Nov 2026).
const summaryFor = (role: string, order: OrderContext) => alertSeesCustomer(role) ? orderNotificationSummary(order) : orderDisplayName(order);
const pushSummaryFor = (role: string, order: OrderContext) => alertSeesCustomer(role) ? orderPushSummary(order) : orderDisplayName(order);

// Type + title per status. WHO gets each alert lives in notification-routing.ts
// (defaults + the Owner's Settings → Alert routing); recipientRoles/includeRep
// below are no longer read.
const STATUS_CONFIG: Record<string, { type: string; title: string; recipientRoles: string[]; includeRep: boolean }> = {
  New:          { type: "order_new",          title: "New Order",          recipientRoles: ["Owner", "Admin"], includeRep: true },
  Confirmed:    { type: "order_confirmed",    title: "Order Confirmed",    recipientRoles: ["Owner", "Admin"], includeRep: false },
  Delivered:    { type: "order_delivered",    title: "Order Delivered",    recipientRoles: ["Owner", "Admin"], includeRep: true },
  Cancelled:    { type: "order_cancelled",    title: "Order Cancelled",    recipientRoles: ["Owner", "Admin"], includeRep: false },
  Failed:       { type: "order_failed",       title: "Order Failed",       recipientRoles: ["Owner", "Admin"], includeRep: false },
  Rescheduled:  { type: "order_rescheduled",  title: "Order Rescheduled",  recipientRoles: ["Owner", "Admin"], includeRep: true },
  Assigned:     { type: "order_assigned",     title: "Order Assigned",     recipientRoles: [],        includeRep: true },
};

/** The exact status the app shows (Pending, Ready, Scheduled, Rescheduled...) and the delivery day. */
export type OrderStatusDetail = { label: string; day?: string | null };

/**
 * Create in-app notifications + send push for an order status event.
 * Awaited by the caller but never throws — logs errors internally.
 *
 * `detail` (Bright, 12 Dec 2026): a confirmed order is announced by the exact
 * status the app shows ("Order Ready", "Order Scheduled · Mon 14 Dec"), not
 * "Order Confirmed"; a Postponed order set to Rescheduled is announced as
 * "Order Rescheduled". Other Postponed results (Call Back, Not Answering...)
 * stay silent as before.
 */
export async function notifyOrderEvent(orgId: string, order: OrderContext, toStatus: string, detail?: OrderStatusDetail) {
  const event = toStatus === "Postponed" && detail?.label === "Rescheduled" ? "Rescheduled" : toStatus;
  const config = STATUS_CONFIG[event];
  if (!config) return; // Postponed and other untracked statuses — no notification
  const exact = detail && (event === "Confirmed" || event === "Rescheduled");
  const headline = exact ? `Order ${detail!.label}` : config.title;
  const dayNote = exact && detail!.day && (detail!.label === "Scheduled" || detail!.label === "Rescheduled") ? ` · ${detail!.day}` : "";
  // Telegram has its own recipients (Telegram Automation Center), not Alert routing.
  void telegramOrderEvent(orgId, order.id, event, detail);

  try {
    // A Silent Test order (Product Launch) is the Owner's alone: no rep, Admin
    // or Manager is told, whatever Alert routing says, and the title says why.
    const launchStage = order.launchStage ?? await orderLaunchStage(orgId, order.id);
    const silent = launchStage === "silent";
    // Who gets it is the Owner's choice in Settings → Alert routing.
    const { recipients, push } = silent
      ? { recipients: await ownerRecipients(orgId), push: true }
      : await alertRecipients(orgId, config.type as AlertKey, order.assignedRepId);

    if (recipients.size === 0) return;

    // e.g. "Order Ready #7148", "Order Scheduled #7148 · Mon 14 Dec"
    const title = `${silent ? `${LAUNCH_STAGE_LABEL.silent} · ` : ""}${headline} #${order.id}${dayNote}`;
    const branding = await getOrgPushBranding(orgId);

    const rows = [...recipients.entries()].map(([recipientId, role]) => ({
      org_id:       orgId,
      recipient_id: recipientId,
      type:         config.type,
      title,
      message:      summaryFor(role, order),
      link:         orderLinkForRole(role, order.id),
      order_id:     order.id,
      read:         false,
    }));

    const { error } = await supabase.from("system_notifications").insert(rows);
    if (error) console.error(`[order-notifications] insert failed for ${order.id}:`, error.message);

    // Fire push notifications (fire-and-forget, don't block the response)
    if (push) await Promise.all(
      [...recipients.entries()].map(([recipientId, role]) =>
        sendPushToUser(orgId, recipientId, {
          title,
          body: pushSummaryFor(role, order),
          kind: config.type,
          url: orderLinkForRole(role, order.id),
          tag: `order-${order.id}-${detail?.label ?? event}`,
          brandName: branding.brandName,
          brandLogo: branding.brandLogo
        }).catch((err) => console.warn("[order-notifications] push send error:", err))
      )
    );
  } catch (err) {
    console.error("[order-notifications] unexpected error:", err);
  }
}

/**
 * Alert Owners/Admins (+ the assigned rep) that an order was RECOVERED from an
 * outage capture — it came in while the API was down and was reconciled later, so
 * there was no live confirmation at submit time. Distinct title so it stands out
 * from a normal "New Order"; uses the order_new type so the client renders it with
 * the order link. In-app notification + push. Never throws.
 */
export async function notifyOutageRecoveredOrder(orgId: string, order: OrderContext) {
  // Still a new order for its rep on Telegram (sent once per order).
  void telegramOrderEvent(orgId, order.id, "New");
  try {
    const silent = (order.launchStage ?? await orderLaunchStage(orgId, order.id)) === "silent";
    const { recipients, push } = silent
      ? { recipients: await ownerRecipients(orgId), push: true }
      : await alertRecipients(orgId, "order_recovered", order.assignedRepId);
    if (recipients.size === 0) return;

    const title = `${silent ? `${LAUNCH_STAGE_LABEL.silent} · ` : ""}⚡ Recovered Order #${order.id}`;
    const bodyFor = (role: string) => `${summaryFor(role, order)} — came in during a system outage. Please verify with the customer before dispatch.`;
    const branding = await getOrgPushBranding(orgId);

    const rows = [...recipients.entries()].map(([recipientId, role]) => ({
      org_id:       orgId,
      recipient_id: recipientId,
      type:         "order_new",
      title,
      message:      bodyFor(role),
      link:         orderLinkForRole(role, order.id),
      order_id:     order.id,
      read:         false,
    }));
    const { error } = await supabase.from("system_notifications").insert(rows);
    if (error) console.error(`[order-notifications] outage-recovered insert failed for ${order.id}:`, error.message);

    if (push) await Promise.all(
      [...recipients.entries()].map(([recipientId, role]) =>
        sendPushToUser(orgId, recipientId, {
          title,
          // Short form for the phone; the stored row above keeps the full
          // explanation for the in-app list, which has room for it.
          body: `${pushSummaryFor(role, order)} — verify before dispatch`,
          kind: "order_new",
          url: orderLinkForRole(role, order.id),
          tag: `order-${order.id}-outage-recovered`,
          brandName: branding.brandName,
          brandLogo: branding.brandLogo
        }).catch((err) => console.warn("[order-notifications] outage push error:", err))
      )
    );
  } catch (err) {
    console.error("[order-notifications] notifyOutageRecoveredOrder failed:", err);
  }
}
