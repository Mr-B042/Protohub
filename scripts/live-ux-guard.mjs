#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const appPath = path.join(root, "src", "App.tsx");
const publicFormPath = path.join(root, "src", "pages", "PublicOrderFormPage.tsx");
const publicOrdersRoutePath = path.join(root, "backend", "src", "routes", "public-orders.ts");

if (!existsSync(appPath)) {
  console.error("[live-ux-guard] Missing src/App.tsx. Run this from the project root.");
  process.exit(1);
}

const app = readFileSync(appPath, "utf8");
const publicForm = existsSync(publicFormPath) ? readFileSync(publicFormPath, "utf8") : "";
const publicOrdersRoute = existsSync(publicOrdersRoutePath) ? readFileSync(publicOrdersRoutePath, "utf8") : "";

const checks = [
  {
    name: "Global WhatsApp app picker",
    why: "Every WhatsApp action must keep the Normal WhatsApp / WhatsApp Business choice modal.",
    required: [
      "const [whatsAppPicker, setWhatsAppPicker]",
      "setWhatsAppPicker({ customerName: name, normalUrl, businessUrl });",
      "Normal WhatsApp",
      "WhatsApp Business"
    ]
  },
  {
    name: "Assigned-rep WhatsApp greeting",
    why: "Order WhatsApp messages must use the assigned non-owner user, and owner/unassigned orders should use brand-only copy.",
    required: [
      "assignedUser && assignedUser.role !== \"Owner\"",
      "${brandName} here."
    ]
  },
  {
    name: "Orders financial KPI split",
    why: "Sales reps see Bonus est.; owner/admin dashboards see Revenue in the same KPI slot.",
    required: [
      "const orderWorkspaceFinancialMetric = onDemand(() => canViewOrderBonusEstimate",
      "label: \"Bonus est.\"",
      "label: \"Revenue\"",
      "orderWorkspaceFinancialMetric(),"
    ]
  },
  {
    name: "Orders workspace pages",
    why: "Orders, Follow-up Queue, and Closed Orders must stay as first-class restored workspace pages.",
    required: [
      "type OrderWorkspacePage = \"Orders\" | \"Follow-up Queue\" | \"Closed Orders\";",
      "Queue Total",
      "Closed Total",
      "orderWorkspacePage === \"Follow-up Queue\"",
      "orderWorkspacePage === \"Closed Orders\""
    ]
  },
  {
    name: "Orders purchase summary",
    why: "Every order row and mobile card must show the main package, combo contents, add-ons, gifts, and total without opening the order.",
    required: [
      "renderOrderPurchaseSummary",
      "What Customer Ordered",
      "crossSellLineDisplayDetail(line)",
      "renderOrderPurchaseSummary(order, \"mobile\")",
      "renderOrderPurchaseSummary(order, \"table\")",
      "w-full table-fixed text-sm",
      "sm:hidden dark:bg-[#07111a]",
      "hidden w-full overflow-hidden sm:block",
      "Status / Response",
      "Location / Date"
    ]
  },
  {
    name: "Cart details customer journey",
    why: "Cart Details must keep the restored Customer Journey analytics and timeline UX.",
    required: [
      "selectedCartJourneyEvents",
      "Customer Journey",
      "Journey events",
      "cartJourneyTitle(event)",
      "cartJourneyDetail(event)"
    ]
  },
  {
    name: "Ad Tracking tracked orders layout",
    why: "Tracked Orders in Ad Tracking must keep the restored attributed Orders section, mobile cards, and pagination.",
    required: [
      "const CAMP_PAGE = 25;",
      "const pagedTrackedOrders =",
      "All orders placed via tracked links.",
      "pagedTrackedOrders.map((order) =>",
      "campTotalPages > 1"
    ]
  },
  {
    name: "Global mobile topbar and content offset",
    why: "Admin pages need the restored fixed topbar, desktop sidebar-aware topbar offset, and matching content offset from Dashboard through Settings.",
    required: [
      "app-topbar fixed inset-x-0 top-0 z-30",
      "lg:left-[72px]",
      "lg:left-[280px]",
      "lg:pt-[5.5rem]",
      "overflow-y-auto px-4 pt-16 pb-2"
    ]
  },
  {
    name: "Mobile-safe date range calendar",
    why: "The shared date range picker must stay viewport-sized and scrollable on mobile.",
    required: [
      "w-[min(640px,calc(100vw-1rem))]",
      "max-w-[calc(100vw-1rem)]",
      "max-h-[min(80vh,42rem)]",
      "overflow-y-auto"
    ]
  },
  {
    name: "Complete retention outcome workflow",
    why: "Log Outcome must open on the reached-customer satisfaction flow while preserving explicit no-answer, unavailable-number, wrong-number, and retry outcomes.",
    required: [
      "setRetentionOutcomeReachStatus(\"reached\")",
      "Spoke with customer",
      "No answer",
      "Number unavailable",
      "2. How was the customer?",
      "Schedule a retry",
      "Contact attempt logged and retry scheduled."
    ]
  },
  {
    name: "Sales rep motivator bonus coach",
    why: "The first Sales Rep Motivator Bonus UX must stay as the simple four-card coach; owner/admin bonus challenge settings belong in the original Payroll controls.",
    required: [
      "repBonusOpportunityByOrderId",
      "Bonus Coach",
      "Manage bonus settings",
      "Monthly Top Performer Bonus",
      "Performance Bonus",
      "Bonus earned",
      "Open pipeline",
      "Delivery rate",
      "Next unlock",
      "Open best order",
      "Named opportunity",
      "No specific bonus push is blocking you right now. Keep converting and delivering assigned orders."
    ],
    forbidden: [
      "const repBonusZeroState",
      "const repBonusEarnedProgressPercent",
      "const repBonusPipelineProgressPercent",
      "Tier progress",
      "Delivery-rate gate",
      "Bonus challenge",
      "Weekly top-performer challenge",
      "Set an extra winner bonus outside product/order bonus rules.",
      "No live bonus opportunity is open yet.",
      "First successful delivery starts your rate progress.",
      "Start with your first confirmed-to-delivered order this week to unlock bonus progress."
    ]
  },
  {
    name: "Demand-aware stock intelligence",
    why: "Inventory must distinguish fast-moving low stock from dormant low stock for admins and reps.",
    required: [
      "Fast-moving stock risk",
      "Demand-aware state stock signals",
      "Hot stock signals",
      "Dormant low stock",
      "SMART_STOCK_LOOKBACK_DAYS",
      "smartStockDemandSignals",
      "repSmartStockSignals",
      "smartStockNotificationPayload",
      "createStockRiskAlerts",
      "salesRepRecipientIds",
      "Simple rule: the system asks",
      "Low stock + customers ordering = restock soon or confirm carefully.",
      "Low stock + no recent orders = watch it, but do not panic.",
      "Smart Stock Rules",
      "It is a rolling window, not a fixed calendar week/month.",
      "smartStockRules"
    ]
  },
  {
    name: "Clickable notification routing",
    why: "Every notification row should open the most relevant destination, including older rows that do not have a saved link.",
    required: [
      "notificationTargetLink",
      "navigateToNotificationTarget",
      "Open destination",
      "/dashboard/admin/inventory/state-stock",
      "/dashboard/admin/waybill",
      "/dashboard/admin/customers"
    ]
  },
  {
    name: "Smart payroll month picker",
    why: "Payroll month selection must stay as a real month picker with period-aware penalties and duplicate-run protection.",
    required: [
      "payrollMonthKeyFromPeriod",
      "type=\"month\"",
      "Preview ${selectedPayrollMonthLabel}",
      "period: record.period",
      "existingPayrollRunForMonth",
      "payrollPeriodPenalties"
    ]
  },
  {
    name: "Single-count bonus attribution",
    why: "Order cards must show Sales Bonus Engine earnings without folding their combined display total back into legacy bonus expense and charging the bonus twice.",
    required: [
      "engineSettlement?: SalesBonusOrderSettlement",
      "legacyTotal: number;",
      "enginePayable: number;",
      "payableTotal: number;",
      "newEngineBonusSettlementByOrderId[o.id]",
      "bonusOrderBreakdowns.reduce((s, o) => s + o.legacyTotal, 0)",
      "const bonusEstimate = legacyBonusEstimate + newEngineBonusEstimate;",
      "Sales Bonus Engine (allocated once)",
      "Order bonus payable"
    ],
    forbidden: [
      "bonusOrderBreakdowns.reduce((s, o) => s + o.payableTotal, 0)"
    ]
  },
  {
    name: "Add-on completion bridge",
    why: "Customers who add an extra item must get an obvious next step to finish the order instead of getting stranded in the add-on chooser.",
    source: "public-form",
    required: [
      "additionalItemNextStepRef",
      "Extra item added",
      "Next step: finish the order",
      "Continue to finish order",
      "If anything is missing, we will take you straight there.",
      "handleAdditionalItemFinishClick"
    ]
  },
  {
    name: "Add-on leak recovery insight",
    why: "Admin/rep journey screens must explain when a customer added an extra item but did not submit.",
    required: [
      "Add-on leak detected",
      "Smart recovery hint",
      "addedAdditionalItemWithoutSubmit",
      "Ask if they want to keep the extra item or confirm only the main order."
    ]
  },
  {
    name: "After-submit add-on confirmation UX",
    why: "The after-submit add-on must clearly say the main order is saved and must track accept/decline into Customer Journey.",
    source: "public-form",
    required: [
      "Order received · optional add-on",
      "Your main order is already saved",
      "placement: \"after_submit\"",
      "declined_after_submit",
      "No thanks, show my order confirmation"
    ]
  },
  {
    name: "After-submit add-on server sync",
    why: "Accepted after-submit add-ons must update the saved order, Customer Journey, and team notifications.",
    source: "public-orders-route",
    required: [
      "notifyAfterSubmitUpsellAccepted",
      "tokenPayload.amount",
      "event_type: \"additional_item_added\"",
      "selectionSource: \"public_upsell\"",
      "After-submit add-on accepted"
    ]
  },
  {
    name: "Cart details separate add-on cards",
    why: "Cart Details must show every picked add-on as its own card below the main selected package, even before final submit.",
    required: [
      "selectedCartAddOnLinesFromJourney",
      "capturedCartOfferLinesFor",
      "Add-on packages picked",
      "Shown separately so reps know exactly what the customer added.",
      "Estimated cart total"
    ]
  },
  {
    name: "Public form hidden context",
    source: "public-form",
    why: "Public order forms must keep safe hidden attribution/device context for debugging ad leads and form drop-offs.",
    required: [
      "PUBLIC_FORM_CONTEXT_VERSION",
      "buildPublicFormHiddenContext",
      "secondsSinceOpen",
      "fbclid",
      "gclid",
      "ttclid",
      "formContext: buildPublicFormContext(\"submit\")"
    ]
  },
  {
    name: "Public order form context storage",
    source: "public-orders-route",
    why: "Completed public orders must store hidden form context in orders.form_context.",
    required: [
      "PublicFormContextSchema",
      "formContext:  PublicFormContextSchema.optional()",
      "form_context:      d.formContext ?? {}",
      "delete legacyInsert.form_context"
    ]
  }
];

const failures = [];

for (const check of checks) {
  const source = check.source === "public-form"
    ? publicForm
    : check.source === "public-orders-route"
      ? publicOrdersRoute
      : app;
  const missing = check.required.filter((needle) => !source.includes(needle));
  const presentForbidden = (check.forbidden ?? []).filter((needle) => source.includes(needle));
  if (missing.length > 0 || presentForbidden.length > 0) {
    failures.push({ ...check, missing, presentForbidden });
  }
}

// ── Modal padding ────────────────────────────────────────
// The shared modal shell body carries NO horizontal padding; every modal's own
// content block supplies it. A block that forgets renders flush to the modal's
// edges - labels touch the border and the page behind shows through. That
// shipped on the Personal Delivery Agent application form and 14 others before
// anyone noticed, so it is checked rather than remembered.
//
// The check is "does this block pad itself at all", not "is the root padded":
// several blocks are IIFEs with local render helpers, so the first element in
// the source is not the element that gets returned.
const MODAL_PAD_MARKERS = ["modal-form", "px-6 py-5", "px-4 py-5", "px-6 py-8", "px-5 py-4", "p-6", "overflow-y-auto p-6"];
const unpaddedModals = [];
{
  const bodyStart = app.indexOf("min-h-0 flex-1 overflow-y-auto overscroll-contain");
  const body = bodyStart === -1 ? "" : app.slice(bodyStart);
  const blockRe = /\{modal === "([A-Za-z]+)"[^\n]*&&/g;
  // Collect every block start first, so each block can be measured up to the
  // NEXT one. A fixed-size window was wrong: adding a dozen lines near the top
  // of a modal pushed its padded root out of view and failed the build for a
  // modal that was correctly padded all along.
  const starts = [];
  let match;
  while ((match = blockRe.exec(body)) !== null) {
    starts.push({ name: match[1], index: match.index });
  }
  const seen = new Set();
  for (let i = 0; i < starts.length; i++) {
    const { name, index } = starts[i];
    if (seen.has(name)) continue;
    seen.add(name);
    const end = i + 1 < starts.length ? starts[i + 1].index : body.length;
    const block = body.slice(index, end);
    if (MODAL_PAD_MARKERS.some((marker) => block.includes(marker))) continue;
    unpaddedModals.push(name);
  }
}
if (unpaddedModals.length > 0) {
  console.error("\n[live-ux-guard] Modal content is flush against the modal edges.\n");
  console.error("  Why: the shared modal body has no padding, so each modal block must");
  console.error("       carry its own (px-6 py-5, or the .modal-form class).");
  for (const name of unpaddedModals) console.error(`  - ${name}`);
  console.error("");
  process.exit(1);
}

if (failures.length > 0) {
  console.error("\n[live-ux-guard] Restored live UX guard failed.\n");
  for (const failure of failures) {
    console.error(`- ${failure.name}`);
    console.error(`  Why: ${failure.why}`);
    for (const missing of failure.missing) {
      console.error(`  Missing marker: ${missing}`);
    }
    for (const forbidden of failure.presentForbidden ?? []) {
      console.error(`  Forbidden marker still present: ${forbidden}`);
    }
  }
  console.error("\nThis usually means a localhost feature branch was based on an older App.tsx and dropped restored live UX.");
  console.error("Rebase/merge latest origin/main, re-apply the feature, then run: npm run guard:live-ui\n");
  process.exit(1);
}

console.log(`[live-ux-guard] ${checks.length} restored UX checks passed.`);
