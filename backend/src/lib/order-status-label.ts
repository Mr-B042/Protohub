// The exact status an order shows in the app (Pending, Ready, Scheduled,
// Rescheduled, Call Back...), worked out on the server so alerts say the same
// thing (Bright, 12 Dec 2026: "push says Confirmed, we need Ready, Scheduled").
//
// ⚠️ Mirror of the app's display layer in src/App.tsx (orderStatusViews,
// orderStatusOutcomeAliases, orderStatusDefaultLabel, resolveOrderStatusView,
// orderStatusLabelFor). Change both together. The stored status is untouched
// and still drives every report.

const OUTCOME_LABELS = [
  "Ready", "Rescheduled", "Not Available", "Call Back", "Number Busy", "Switched Off",
  "Not Answering", "Not Ready", "Follow Up", "Product Unavailable", "Rejected"
];
const BY_OUTCOME = new Map(OUTCOME_LABELS.map((label) => [label.toLowerCase(), label]));
const ALIASES: Record<string, string> = {
  "confirmed": "Ready", "ready now": "Ready",
  "no answer": "Not Answering", "not picking": "Not Answering", "not reached": "Not Answering", "unreachable": "Not Answering",
  "will call back": "Call Back", "scheduled callback": "Call Back", "callback": "Call Back",
  "refused": "Rejected",
  "wrong number": "Failed Delivery", "no coverage": "Failed Delivery", "out of coverage": "Failed Delivery", "failed": "Failed Delivery",
  "travelled": "Not Available"
};
const DEFAULT_LABEL: Record<string, string> = {
  New: "New", Confirmed: "Pending", "In Process": "Pending", Dispatched: "Ready", Delivered: "Delivered",
  Cancelled: "Cancelled", Postponed: "Follow Up", Failed: "Failed Delivery"
};

export type StatusLabelInput = {
  status?: string | null;
  call_outcome?: string | null;
  scheduled_date?: string | null;
  scheduled_at?: string | null;
};

/** The label from status + call result, before the "Scheduled" rule. */
function viewLabel(status: string | null | undefined, outcome: string | null | undefined) {
  if (status === "Delivered" || status === "Cancelled" || status === "Failed") return DEFAULT_LABEL[status];
  const o = (outcome ?? "").trim().toLowerCase();
  if (o && BY_OUTCOME.has(o)) return BY_OUTCOME.get(o)!;
  if (o && ALIASES[o]) return ALIASES[o];
  const s = status ?? "New";
  return DEFAULT_LABEL[s] ?? s;
}

/** Exactly what the order list shows: a confirmed order with a delivery date reads "Scheduled". */
export function orderStatusLabel(order: StatusLabelInput): string {
  const label = viewLabel(order.status, order.call_outcome);
  return label === "Pending" && (order.scheduled_at || order.scheduled_date) ? "Scheduled" : label;
}

/** "Mon 14 Dec" (Lagos) for a scheduled order, or null. */
export function scheduledLabel(order: StatusLabelInput): string | null {
  const day = order.scheduled_date ? String(order.scheduled_date).slice(0, 10) : order.scheduled_at ? new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date(order.scheduled_at)) : null;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
