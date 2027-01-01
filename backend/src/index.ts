import trackingHubRoutes from "./routes/tracking-hub.js";
import publicTrackingRoutes from "./routes/public-tracking.js";
import { runMetaDeliveredEvents } from "./lib/meta-capi-delivered.js";
import { runTrackingAlerts } from "./lib/tracking-alerts.js";
import { runAdSpendAutoSync } from "./lib/ad-spend-data.js";
import { runCampaignDroughtAlerts } from "./lib/campaign-drought-alerts.js";
import { runAdFundsCheck } from "./lib/ad-funds.js";
import socialLeadRoutes from "./routes/social-leads.js";
import publicSocialLeadRoutes from "./routes/public-social-leads.js";
import publicMetaDirectRoutes from "./routes/public-meta-direct.js";
import { runSocialLeadsJob } from "./lib/social-leads.js";
import "./lib/load-env.js";
import express from "express";
import compression from "compression";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
// Every scheduled job is watched for memory jumps (lib/memory-watch.ts).
import { cron, memoryAllocator, processMemory, watchRequestMemory } from "./lib/memory-watch.js";
import { runLateSendAlerts } from "./lib/late-send.js";
import { logger } from "./lib/logger.js";
import { friendlyError } from "./lib/friendly-error.js";
import { runtimeDataProfile } from "./lib/local-safety.js";
import { syncDueOrderFollowUpNotifications } from "./lib/order-follow-up-notifications.js";
import { syncDueCartCallbacks } from "./lib/cart-follow-up-notifications.js";
import { runCartCallEscalations, runCartChase, runInterestedBackfillWatch, runInterestedChasers } from "./lib/cart-call-alerts.js";
import { runSameCustomerAlerts } from "./lib/same-customer-alerts.js";
import { runSmartStockAlerts } from "./lib/smart-stock-alerts.js";
import { runStockIntelAlerts } from "./lib/stock-intel-alerts.js";
import { runPhantomStockCheck } from "./lib/phantom-stock-check.js";
import { getOrgPushBranding } from "./lib/push-branding.js";
import { processQueuedSms, syncDueAbandonedCartSms, syncDueFollowUpSms, syncSmsDeliveryReports } from "./lib/sms.js";
import { processQueuedWhatsApp, syncDueFollowUpWhatsApp, runCartRecoveryWhatsApp } from "./lib/whatsapp.js";
import shortLinkRoutes from "./routes/short-links.js";
import { startWhatsAppRuntime } from "./lib/whatsapp-runtime.js";
import { runAsSingleton } from "./lib/runtime-lease.js";
import { runCartAutoSubmit } from "./lib/cart-auto-submit.js";
import { runCartAutoAssign } from "./lib/cart-assignment.js";
import { approvePendingLogMissesAllOrgs, runFollowUpCloseAllOrgs } from "./lib/follow-up-kpi.js";
import { syncRecoveryNextActionReminders } from "./lib/recovery-next-action-reminders.js";
import { runAgentStockDriftCheck } from "./lib/agent-stock-drift-check.js";
import { runDailyTargetSnapshots } from "./lib/target-snapshots.js";
import { logRowCapAtBoot } from "./lib/row-cap-probe.js";
import systemRoutes from "./routes/system.js";
import targetPeriodRoutes from "./routes/target-periods.js";
import { pruneOldCartJourneyEvents } from "./lib/cart-journey.js";
import { runStorageRetention } from "./lib/data-retention.js";
import { dropDueDailySalaryForAllOrgs } from "./lib/salary-spread.js";
import { supabase } from "./lib/supabase.js";
import { processQueuedEmails, sendWeeklyReport } from "./lib/mailer.js";
import { sendPushToRoles } from "./lib/push.js";
import { computeNeedsAttentionSummary } from "./lib/manager-needs-attention.js";

import { applySpyHeader } from "./middleware/auth.js";
import authRoutes     from "./routes/auth.js";
import productRoutes  from "./routes/products.js";
import productMediaRoutes from "./routes/product-media.js";
import orderRoutes    from "./routes/orders.js";
import salesExpansionOrderRoutes from "./routes/sales-expansion-orders.js";
import salesExpansionRoutes from "./routes/sales-expansion.js";
import batchRoutes    from "./routes/batches.js";
import agentRoutes    from "./routes/agents.js";
import weekendStockSummaryRoutes from "./routes/weekend-stock-summary.js";
import financeSummaryRoutes from "./routes/finance-summary.js";
import weeklyAccountingRoutes from "./routes/weekly-accounting.js";
import bonusCoachRoutes from "./routes/bonus-coach.js";
import managerBonusRoutes from "./routes/manager-bonuses.js";
import managerProductChallengeRoutes from "./routes/manager-product-challenges.js";
import productLaunchRoutes from "./routes/product-launch.js";
import teamChallengeRoutes, { runTeamChallengeWatch } from "./routes/team-challenges.js";
import deliveryGoalRoutes from "./routes/delivery-goals.js";
import cashFlowRoutes from "./routes/cash-flow.js";
import headOfSalesRepRoutes from "./routes/head-of-sales-rep.js";
import upsellBonusRoutes from "./routes/upsell-bonuses.js";
import repWeeklyTargetRoutes from "./routes/rep-weekly-targets.js";
import upsellPerformanceRoutes from "./routes/upsell-performance.js";
import weeklyReportRoutes from "./routes/weekly-reports.js";
import stockAllocationRoutes from "./routes/stock-allocations.js";
import stockIntelRoutes from "./routes/stock-intel.js";
import stockBuyingRoutes from "./routes/stock-buying.js";
import loanRoutes from "./routes/loans.js";
import waybillCostRoutes from "./routes/waybill-costs.js";
import financeIntelRoutes from "./routes/finance-intel.js";
import productPerformanceRoutes from "./routes/product-performance.js";
import pageVisitRoutes from "./routes/page-visits.js";
import storeActivityRoutes from "./routes/store-activity.js";
import telegramRoutes, { telegramWebhookRouter } from "./routes/telegram.js";
import waybillFollowUpRoutes from "./routes/waybill-follow-ups.js";
import stockCheckRoutes from "./routes/stock-checks.js";
import { runStockCheckJob } from "./lib/stock-check.js";
import logisticsBonusRoutes from "./routes/logistics-bonus.js";
import { runLogisticsBonusJob } from "./lib/logistics-bonus.js";
import customerReviewRoutes from "./routes/customer-reviews.js";
import { runWaybillFollowUpJob } from "./lib/waybill-follow-up.js";
import emailMarketingRoutes from "./routes/email-marketing.js";
import emailTrackingRoutes from "./routes/email-tracking.js";
import { runEmailMarketingJob } from "./lib/email-marketing.js";
import { runDailyHealth } from "./lib/email-health.js";
import { runAutomations } from "./lib/email-automations.js";
import { runLoyaltyEarning } from "./lib/loyalty.js";
import publicReviewRoutes from "./routes/public-reviews.js";
import { runBotHealthChecks, runLowStock, runReports, runRetries, runSendOutSoon, runTelegramCleanup } from "./lib/telegram.js";
import fineAppealRoutes from "./routes/fine-appeals.js";
import fineSwitchRoutes from "./routes/fine-switches.js";
import featureSwitchRoutes from "./routes/feature-switches.js";
import orderReceiptRoutes from "./routes/order-receipts.js";
import notificationRoutingRoutes from "./routes/notification-routing.js";
import managerFundsRoutes from "./routes/manager-funds.js";
import logMissRoutes from "./routes/log-misses.js";
import salesScriptRoutes from "./routes/sales-scripts.js";
import salesScriptingRoutes from "./routes/sales-scripting.js";
import bugReportRoutes, { runIssueResponseAlerts } from "./routes/bug-reports.js";
import callRecordingRoutes, { deleteOldCallRecordings } from "./routes/call-recordings.js";
import { runCallRecorderAlerts } from "./lib/call-recorder-health.js";
import { closeRecorderDays, recordRecorderSlot } from "./lib/call-recorder-fines.js";
import { runCoverageAlerts } from "./lib/call-coverage.js";
import { runWeeklyReportReminders } from "./lib/weekly-report-data.js";
import { runHeadOfSalesDeliveryAlerts } from "./lib/hos-delivery-alerts.js";
import recoveryRepKpiRoutes from "./routes/recovery-rep-kpi.js";
import recoveryTemplateRoutes from "./routes/recovery-templates.js";
import personalDeliveryAgentRoutes from "./routes/personal-delivery-agents.js";
import publicAgentApplicationRoutes from "./routes/public-agent-application.js";
import customerRetentionRoutes from "./routes/customer-retention.js";
import salesLeadsRoutes from "./routes/sales-leads.js";
import managerDashboardAlertRoutes from "./routes/manager-dashboard-alerts.js";
import salesBonusRoutes from "./routes/sales-bonuses.js";
import remittanceTransactionRoutes from "./routes/remittance-transactions.js";
import stockRoutes    from "./routes/stock.js";
import deliveredStockReconciliationRoutes from "./routes/delivered-stock-reconciliation.js";
import stateReplenishmentNoteRoutes from "./routes/state-replenishment-notes.js";
import branchRoutes from "./routes/branches.js";
import expenseRoutes  from "./routes/expenses.js";
import expenseIntelRoutes from "./routes/expense-intel.js";
import { runExpenseReportEmails } from "./lib/expense-report-email.js";
import payrollRoutes  from "./routes/payroll.js";
import customerRoutes from "./routes/customers.js";
import notifRoutes         from "./routes/notifications.js";
import waybillRoutes       from "./routes/waybills.js";
import emailSettingsRoutes from "./routes/email-settings.js";
import emailReportsRoutes  from "./routes/email-reports.js";
import smsSettingsRoutes   from "./routes/sms-settings.js";
import metaCapiSettingsRoutes from "./routes/meta-capi-settings.js";
import deliveryDistanceAuditRoutes from "./routes/delivery-distance-audits.js";
import whatsappSettingsRoutes from "./routes/whatsapp-settings.js";
import whatsappUserAccountRoutes from "./routes/whatsapp-user-account.js";
import whatsappDestinationRoutes from "./routes/whatsapp-destinations.js";
import whatsappConversationRoutes from "./routes/whatsapp-conversations.js";
import cartRoutes          from "./routes/carts.js";
import publicCartRoutes    from "./routes/public-carts.js";
import publicOrderRoutes   from "./routes/public-orders.js";
import publicProductRoutes from "./routes/public-products.js";
import publicSmsRoutes from "./routes/public-sms.js";
import publicBrandingRoutes from "./routes/public-branding.js";
import publicReceiptRoutes from "./routes/public-receipts.js";
import publicPwaRoutes from "./routes/public-pwa.js";
import embedSettingsRoutes       from "./routes/embed-settings.js";
import publicEmbedSettingsRoutes from "./routes/public-embed-settings.js";
import payStructureRoutes  from "./routes/pay-structures.js";
import salesTeamRoutes     from "./routes/sales-teams.js";
import penaltyRoutes       from "./routes/penalties.js";
import followUpKpiRoutes   from "./routes/follow-up-kpi.js";
import pushRoutes          from "./routes/push.js";
import userRoutes          from "./routes/users.js";
import marketingLinkVariantRoutes from "./routes/marketing-link-variants.js";
import marketingSpendRoutes from "./routes/marketing-spend.js";
import { REPORT_ROW_CEILING } from "./lib/query-limits.js";

const app = express();
const PORT = process.env.PORT ?? 4000;
const ENABLE_BACKGROUND_JOBS = !["0", "false", "no", "off"].includes((process.env.ENABLE_BACKGROUND_JOBS ?? "true").trim().toLowerCase());
const ENABLE_WHATSAPP_RUNTIME = !["0", "false", "no", "off"].includes((process.env.ENABLE_WHATSAPP_RUNTIME ?? "true").trim().toLowerCase());
const DATA_PROFILE = runtimeDataProfile();
const AUTHENTICATED_API_RATE_LIMIT_15M = Math.max(500, Number(process.env.AUTHENTICATED_API_RATE_LIMIT_15M ?? 3000) || 3000);
const ANONYMOUS_API_RATE_LIMIT_15M = Math.max(100, Number(process.env.ANONYMOUS_API_RATE_LIMIT_15M ?? 500) || 500);

const normalizeOrigin = (value: string) => value.trim().replace(/\/+$/, "");

const configuredFrontendOrigins = [
  process.env.FRONTEND_URL,
  process.env.FRONTEND_URLS
]
  .flatMap((value) => (value ?? "").split(/[,\n]/))
  .map((value) => value.trim())
  .filter(Boolean)
  .map(normalizeOrigin);

const defaultFrontendOrigins = [
  "http://localhost:5173",
  "http://localhost",
  "https://localhost",
  "capacitor://localhost",
  "https://protohub-zeta.vercel.app",
  // Own-domain address: Airtel blocks *.vercel.app (1 Jan 2027).
  "https://app.protoolshardwareventures.com.ng",
  "https://brightpathhubs.com",
  "https://www.brightpathhubs.com"
].map(normalizeOrigin);

const allowedFrontendOrigins = Array.from(new Set([
  ...defaultFrontendOrigins,
  ...configuredFrontendOrigins
]));
const UUID_LIKE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isLoopbackIp(ip: string | undefined) {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function isAllowedLocalOrigin(origin: string | undefined) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
  } catch {
    return false;
  }
}

function isAllowedFrontendOrigin(origin: string | undefined) {
  if (!origin) return true;
  return isAllowedLocalOrigin(origin) || allowedFrontendOrigins.includes(normalizeOrigin(origin));
}

function rateLimitUserId(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string") {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim();
    if (token) {
      const parts = token.split(".");
      if (parts.length >= 2) {
        try {
          const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
          const sub = typeof payload?.sub === "string" ? payload.sub.trim() : "";
          if (UUID_LIKE_PATTERN.test(sub)) return sub;
        } catch {
          // Fall back to IP-based limiting when the header isn't a valid JWT.
        }
      }
    }
  }
  return null;
}

function rateLimitBucketKey(req: express.Request) {
  const userId = rateLimitUserId(req);
  if (userId) return `user:${userId}`;
  return `ip:${req.ip ?? "unknown"}`;
}

// Trust the first proxy hop so req.ip reflects the real client IP behind
// Railway/Vercel/Cloudflare. Required for accurate login_audit IP capture
// and per-IP rate limiting.
app.set("trust proxy", 1);

// Read endpoints can be revalidated briefly; writes remain uncached. This
// prevents repeated dashboard refreshes from transferring the same large JSON
// lists while keeping mutations immediately visible after a write.
app.use("/api", (_req, res, next) => {
  if (_req.method === "GET" || _req.method === "HEAD") {
    res.set("Cache-Control", "private, max-age=20, stale-while-revalidate=60");
  } else {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  }
  next();
});

// ── Compression ───────────────────────────────────────────
// Every response was going out raw. This API returns large JSON lists, which
// compress by roughly 85-90%, and Railway bills egress by the gigabyte - the
// bill was 801GB/month for an app with a dozen staff.
//
// Declared before the routes so it wraps every response, and before helmet so
// the security headers it sets are themselves compressed with the body.
// Before compression so each request is measured from its very start.
app.use(watchRequestMemory);
app.use(compression({
  // Below about a KB the gzip header costs more than it saves.
  threshold: 1024,
  filter: (req, res) => {
    // Lets a client opt out with `x-no-compression` when debugging a payload.
    if (req.headers["x-no-compression"]) return false;
    return compression.filter(req, res);
  }
}));

// ── Security ──────────────────────────────────────────────
app.use(helmet());

// Public endpoints are designed to be hit from customer-owned domains hosting
// the embed iframe — they need wildcard CORS. Authenticated endpoints stay
// restricted to known app origins.
app.use("/api/public", cors({ origin: "*", credentials: false, maxAge: 86400 }));
app.use(cors({
  origin(origin, callback) {
    if (isAllowedFrontendOrigin(origin)) {
      callback(null, true);
      return;
    }
    logger.warn("cors_origin_blocked", { origin, allowedFrontendOrigins });
    callback(null, false);
  },
  credentials: true,
  maxAge: 86400,
  // The browser must be able to read it for a bug report (Issue Management).
  exposedHeaders: ["X-Request-Id"]
}));
// Global rate limit — skip for local development
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: (req) => rateLimitUserId(req) ? AUTHENTICATED_API_RATE_LIMIT_15M : ANONYMOUS_API_RATE_LIMIT_15M,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitBucketKey,
  skip: (req) =>
    isLoopbackIp(req.ip) ||
    req.path === "/api/auth/refresh" ||
    req.path.startsWith("/api/public/branding/") ||
    // ManyChat posts every comment and message; the secret address guards it.
    req.path.startsWith("/api/public/social-leads/manychat/") ||
    // Meta delivers comments/messages in bursts; the signature check guards it.
    req.path.startsWith("/api/public/social-leads/meta/") ||
    req.path.startsWith("/api/public/pwa/")
}));

// Rate limit on auth endpoints — 20 failed attempts per 15 minutes per IP.
// The limit is per-IP and reps behind the same NAT share a budget, so successful
// login/refresh calls must not burn the office's allowance.
const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: (req) => isLoopbackIp(req.ip),
  message: { error: "Too many attempts. Please try again in 15 minutes." }
});

// ── Plain-words errors (Bright, 26 Nov 2026) ─────────────
// ⚠️ Registered BEFORE every route on purpose. ~700 routes send the raw
// database text as { error }; this rewrites only technical texts into "what
// happened + what to do" and keeps the original as `detail` for bug reports.
// A route's own plain message passes through untouched (lib/friendly-error.ts).
app.use((req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (res.statusCode >= 400 && body && typeof body === "object" && !Array.isArray(body) && typeof body.error === "string" && !body.detail) {
      const friendly = friendlyError(body.error);
      if (friendly) {
        logger.warn("error rewritten for the user", { method: req.method, path: req.path, status: res.statusCode, detail: friendly.detail });
        return sendJson({ ...body, error: friendly.message, detail: friendly.detail });
      }
    }
    return sendJson(body);
  }) as typeof res.json;
  next();
});

// ── Body parsing ──────────────────────────────────────────
// Package carousel images can be uploaded as data URLs. 10 MB files expand
// after encoding, and admins may save several images at once.
// Direct Meta checks Meta's signature on the exact bytes sent, so it reads the body itself.
app.use("/api/public/social-leads/meta", publicMetaDirectRoutes);
app.use(express.json({ limit: "90mb" }));

// ── Request logger (before routes so every request is captured) ───
// Every response carries a short request ID, also in this log line, so a
// failed request attached to a bug report can be found in the server logs.
app.use((req, res, next) => {
  const requestId = `REQ-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  res.setHeader("X-Request-Id", requestId);
  logger.info("request", { method: req.method, path: req.path, requestId });
  next();
});

// ── Health check ──────────────────────────────────────────
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    gitCommit: process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT_SHA ?? null,
    dataMode: DATA_PROFILE.dataMode,
    localSandbox: DATA_PROFILE.localSandbox,
    backgroundJobsEnabled: ENABLE_BACKGROUND_JOBS,
    whatsappRuntimeEnabled: ENABLE_WHATSAPP_RUNTIME,
    // Memory is the largest line on the Railway bill - charged per GB per
    // minute the container runs - and there was no way to see it without
    // reading it off a graph. rss is what Railway actually bills; heapUsed says
    // how much of that is live JavaScript, which is what separates a leak from
    // a library that is simply large.
    memory: (() => {
      const usage = process.memoryUsage();
      const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
      return {
        rssMb: mb(usage.rss),
        heapUsedMb: mb(usage.heapUsed),
        heapTotalMb: mb(usage.heapTotal),
        externalMb: mb(usage.external),
        arrayBuffersMb: mb(usage.arrayBuffers),
        uptimeMinutes: Math.round(process.uptime() / 60),
        // The system's split of rss: program memory vs library files (lib/memory-watch.ts).
        process: processMemory(),
        allocator: memoryAllocator()
      };
    })()
  });
});

// ── Public short-link redirector (no auth) ───────────────
app.use("/r", shortLinkRoutes);
// ── Campaign email links: open counter, click redirect, unsubscribe (no auth) ──
app.use("/e", emailTrackingRoutes);

// ── Spy middleware (Owner/Admin can pass X-Spy-User-Id to see another user's data) ──
app.use("/api", applySpyHeader);

// ── Routes ────────────────────────────────────────────────
app.use("/api/auth/login",    authRateLimit);
app.use("/api/auth/register", authRateLimit);
app.use("/api/auth/refresh",  authRateLimit);
app.use("/api/auth",          authRoutes);
app.use("/api/system",        systemRoutes);
app.use("/api/target-periods", targetPeriodRoutes);
app.use("/api/products",      productRoutes);
app.use("/api/product-media", productMediaRoutes);
app.use("/api/orders",        salesExpansionOrderRoutes);
app.use("/api/orders",        orderRoutes);
app.use("/api/sales-expansion", salesExpansionRoutes);
app.use("/api/batches",       batchRoutes);
app.use("/api/finance-summary", financeSummaryRoutes);
app.use("/api/weekly-accounting", weeklyAccountingRoutes);
app.use("/api/bonus-coach", bonusCoachRoutes);
app.use("/api/manager-bonuses", managerBonusRoutes);
app.use("/api/manager-product-challenges", managerProductChallengeRoutes);
app.use("/api/product-launch", productLaunchRoutes);
app.use("/api/team-challenges", teamChallengeRoutes);
app.use("/api/delivery-goals", deliveryGoalRoutes);
app.use("/api/cash-flow", cashFlowRoutes);
app.use("/api/head-of-sales-rep", headOfSalesRepRoutes);
app.use("/api/upsell-bonuses", upsellBonusRoutes);
app.use("/api/rep-weekly-targets", repWeeklyTargetRoutes);
app.use("/api/upsell-performance", upsellPerformanceRoutes);
app.use("/api/weekly-reports", weeklyReportRoutes);
app.use("/api/stock-allocations", stockAllocationRoutes);
app.use("/api/stock-intel", stockIntelRoutes);
app.use("/api/stock-buying", stockBuyingRoutes);
app.use("/api/loans", loanRoutes);
app.use("/api/waybill-costs", waybillCostRoutes);
app.use("/api/finance-intel", financeIntelRoutes);
app.use("/api/product-performance", productPerformanceRoutes);
app.use("/api/page-visits", pageVisitRoutes);
app.use("/api/store-activity", storeActivityRoutes);
// Telegram calls the webhook without a login (secret header); mounted first.
app.use("/api/telegram/webhook", telegramWebhookRouter);
app.use("/api/telegram", telegramRoutes);
app.use("/api/waybill-follow-ups", waybillFollowUpRoutes);
app.use("/api/logistics-bonus", logisticsBonusRoutes);
app.use("/api/stock-checks", stockCheckRoutes);
app.use("/api/social-leads", socialLeadRoutes);
app.use("/api/email-marketing", emailMarketingRoutes);
app.use("/api/customer-reviews", customerReviewRoutes);
app.use("/api/fine-appeals", fineAppealRoutes);
app.use("/api/fine-switches", fineSwitchRoutes);
app.use("/api/feature-switches", featureSwitchRoutes);
app.use("/api/order-receipts", orderReceiptRoutes);
app.use("/api/notification-routing", notificationRoutingRoutes);
app.use("/api/manager-funds", managerFundsRoutes);
app.use("/api/log-misses", logMissRoutes);
app.use("/api/sales-scripts", salesScriptRoutes);
app.use("/api/sales-scripting", salesScriptingRoutes);
app.use("/api/bug-reports", bugReportRoutes);
app.use("/api/call-recordings", callRecordingRoutes);
app.use("/api/tracking-hub", trackingHubRoutes);
app.use("/api/recovery-rep-kpi", recoveryRepKpiRoutes);
app.use("/api/recovery-templates", recoveryTemplateRoutes);
app.use("/api/personal-delivery-agents", personalDeliveryAgentRoutes);
app.use("/api/public/agent-application", publicAgentApplicationRoutes);
app.use("/api/customer-retention", customerRetentionRoutes);
app.use("/api/sales-leads", salesLeadsRoutes);
app.use("/api/manager-dashboard", managerDashboardAlertRoutes);
app.use("/api/sales-bonuses", salesBonusRoutes);
app.use("/api/agents",        agentRoutes);
app.use("/api/weekend-stock-summary", weekendStockSummaryRoutes);
app.use("/api/remittance-transactions", remittanceTransactionRoutes);
app.use("/api/stock",         stockRoutes);
app.use("/api/delivered-stock-reconciliation", deliveredStockReconciliationRoutes);
app.use("/api/state-replenishment-notes", stateReplenishmentNoteRoutes);
app.use("/api/branches", branchRoutes);
app.use("/api/expenses",      expenseRoutes);
app.use("/api/expense-intel", expenseIntelRoutes);
app.use("/api/payroll",       payrollRoutes);
app.use("/api/customers",     customerRoutes);
app.use("/api/notifications",  notifRoutes);
app.use("/api/waybills",       waybillRoutes);
app.use("/api/email-settings", emailSettingsRoutes);
app.use("/api/email",          emailReportsRoutes);
app.use("/api/sms-settings",   smsSettingsRoutes);
app.use("/api/meta-capi-settings", metaCapiSettingsRoutes);
app.use("/api/delivery-distance-audits", deliveryDistanceAuditRoutes);
app.use("/api/whatsapp-settings", whatsappSettingsRoutes);
app.use("/api/whatsapp-user-account", whatsappUserAccountRoutes);
app.use("/api/whatsapp-destinations", whatsappDestinationRoutes);
app.use("/api/whatsapp/conversations", whatsappConversationRoutes);
app.use("/api/public/carts",           publicCartRoutes);
app.use("/api/public/orders",          publicOrderRoutes);
app.use("/api/public/social-leads",    publicSocialLeadRoutes);
// Reviews & UGC (Bright, 8 Nov 2026): a customer's personal review link.
app.use("/api/public/reviews",         publicReviewRoutes);
// sendBeacon posts text/plain; the tracking route parses it itself.
app.use("/api/public/tracking",        express.text({ type: "text/plain", limit: "16kb" }), publicTrackingRoutes);
app.use("/api/public/products",        publicProductRoutes);
app.use("/api/public/sms",             publicSmsRoutes);
app.use("/api/public/branding",        publicBrandingRoutes);
app.use("/api/public/receipts",        publicReceiptRoutes);
app.use("/api/public/pwa",             publicPwaRoutes);
app.use("/api/public/embed-settings",  publicEmbedSettingsRoutes);
app.use("/api/embed-settings",         embedSettingsRoutes);
app.use("/api/carts",           cartRoutes);
app.use("/api/pay-structures",  payStructureRoutes);
app.use("/api/sales-teams",     salesTeamRoutes);
app.use("/api/penalties",       penaltyRoutes);
app.use("/api/follow-up-kpi",   followUpKpiRoutes);
app.use("/api/push",            pushRoutes);
app.use("/api/users",           userRoutes);
app.use("/api/marketing-link-variants", marketingLinkVariantRoutes);
app.use("/api/marketing-spend", marketingSpendRoutes);

// ── Global error handler ──────────────────────────────────
app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err.status === 413 || err.type === "entity.too.large") {
    res.status(413).json({ error: "Upload is too large. Use fewer carousel images or compress them before saving." });
    return;
  }
  logger.error("unhandled error", { message: err.message, stack: err.stack?.split("\n")[1]?.trim() });
  res.status(500).json({ error: "Internal server error." });
});

app.listen(PORT, () => {
  logger.info("server started", {
    port: PORT,
    dataMode: DATA_PROFILE.dataMode,
    localSandbox: DATA_PROFILE.localSandbox,
    backgroundJobsEnabled: ENABLE_BACKGROUND_JOBS,
    whatsappRuntimeEnabled: ENABLE_WHATSAPP_RUNTIME
  });
  if (ENABLE_WHATSAPP_RUNTIME) {
    // Only ONE backend instance may run the Baileys socket — two clients on one
    // WhatsApp number cause session conflicts/ban risk and both rewrite the shared
    // session row (the contention that seized the DB). Lease-elect a single leader.
    runAsSingleton("whatsapp_runtime", () => {
      void startWhatsAppRuntime().catch((error) => {
        logger.warn("whatsapp runtime bootstrap failed", { error: error instanceof Error ? error.message : String(error) });
      });
    });
  } else {
    logger.info("whatsapp runtime disabled by env");
  }

  // ⚠️ Announce at boot whether PostgREST is truncating reads. 112 queries in
  // this codebase rely on a project setting no code can see; without this, a
  // wrong setting shows up months later as a number quietly missing from a
  // report - which is exactly how it showed up this time.
  void logRowCapAtBoot().catch(() => undefined);
});

// ── Call recordings: delete after 60 days — daily 03:20 ──
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("20 3 * * *", async () => {
  try {
    const removed = await deleteOldCallRecordings();
    if (removed > 0) logger.info("cron: old call recordings deleted", { removed });
  } catch (e) { logger.error("cron: call recording cleanup crashed", { error: (e as Error).message }); }
});
}

// ── Issue Management: response-time alert — hourly ──
// A P0/P1/P2 ticket nobody has answered tells the team once, at 75% of its
// target (4h / 24h / 72h).
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("7 * * * *", async () => {
  try {
    const { sent } = await runIssueResponseAlerts();
    if (sent > 0) logger.info("cron: issue response alerts", { sent });
  } catch (e) { logger.error("cron: issue response alerts crashed", { error: (e as Error).message }); }
});
}

// ── Server-side cart auto-submit — every 2 minutes ───────
// Catches customers who closed the tab before the client-side countdown fired.
// Only runs on complete carts (6/6 fields) idle for 2–15 min with no order yet.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("*/2 * * * *", async () => {
  try { await runCartAutoSubmit(); }
  catch (e) { logger.error("cron: cart auto-submit crashed", { error: (e as Error).message }); }
});
}

// ── Abandoned cart round-robin — every 2 minutes ──
// The half-finished carts the converter above cannot touch: a phone number
// typed, then they stopped before the address or the size. Nothing can be
// delivered from that, so they used to sit with no owner until somebody
// noticed. Ten minutes quiet and the least-loaded rep gets it.
//
// ⚠️ RUNS AFTER THE CONVERTER, NOT INSTEAD OF IT. A complete cart becomes a
// real order in about two minutes and is assigned then - this must never race
// it for the same record, which is why it only takes carts the converter has
// already ruled out.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("*/2 * * * *", async () => {
  try { await runCartAutoAssign(); }
  catch (e) { logger.error("cron: cart auto-assign crashed", { error: (e as Error).message }); }
});
}

// ── Order not sent out in 15 working minutes — every minute, working hours ──
// Tells Admin / Manager / Owner once per late order (Bright, 23 Oct 2026).
// Rules in lib/late-send-rules.ts. Nothing is charged here.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("* 10-17 * * 1-6", async () => {
  try {
    const { sent } = await runLateSendAlerts();
    if (sent > 0) logger.info("cron: late order send alerts", { sent });
  } catch (e) { logger.error("cron: late order send alerts crashed", { error: (e as Error).message }); }
}, { timezone: "Africa/Lagos" });
// One customer with 2+ reps (Bright, 26 Nov 2026) - every 10 min, 7am-9pm.
cron.schedule("*/10 7-20 * * *", async () => {
  try {
    const { alerted } = await runSameCustomerAlerts();
    if (alerted > 0) logger.info("cron: same customer, other rep", { alerted });
  } catch (e) { logger.error("cron: same customer alerts crashed", { error: (e as Error).message }); }
}, { timezone: "Africa/Lagos" });
}

// ── Follow-up KPI nightly close — 22:00 Africa/Lagos (21:00 UTC) ──
// Call recorder health (Bright, 7 Dec 2026): a rep's recorder off, or their
// phone quiet for 3 hours, alerts leaders once a day. Working hours are checked
// in Lagos time inside the job, so the cron itself can run wide.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("*/15 * * * *", async () => {
  try {
    const sent = await runCallRecorderAlerts();
    if (sent > 0) logger.info("cron: call recorder alerts", { sent });
  } catch (e) { logger.error("cron: call recorder alerts crashed", { error: (e as Error).message }); }
  // ₦500 call recorder fine (Bright, 7 Dec 2026): a slot every 15 min, days judged after 18:00.
  try {
    await recordRecorderSlot();
    const charged = await closeRecorderDays();
    if (charged > 0) logger.info("cron: call recorder fines", { charged });
  } catch (e) { logger.error("cron: call recorder fines crashed", { error: (e as Error).message }); }
});
// Logged calls vs recorded calls (Bright, 7 Dec 2026): noon Lagos, Mon–Sat, for the last work day.
cron.schedule("0 12 * * 1-6", async () => {
  try {
    const sent = await runCoverageAlerts();
    if (sent > 0) logger.info("cron: call coverage alerts", { sent });
  } catch (e) { logger.error("cron: call coverage alerts crashed", { error: (e as Error).message }); }
}, { timezone: "Africa/Lagos" });
}

// Recovery callbacks. A rep promising "I'll call you Thursday" had nothing
// reminding them: the order follow-up notifier fires on the DELIVERY schedule
// and skips Failed/Cancelled, which is every order a Recovery Rep owns.
// Business hours only - a callback reminder at 3am helps nobody and trains
// people to silence the app.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("*/15 7-18 * * 1-6", async () => {
  try {
    const { sent } = await syncRecoveryNextActionReminders();
    if (sent > 0) logger.info("cron: recovery next-action reminders", { sent });
  } catch (e) { logger.error("cron: recovery next-action reminders crashed", { error: (e as Error).message }); }
});
}

// After the working day ends, record a ₦50 miss for every due-but-unattended
// follow-up and approve it (Bright, 6 Nov 2026: "always approve so it enters
// the weekly report"). Sundays are skipped inside the job.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("0 21 * * *", async () => {
  logger.info("cron: follow-up KPI nightly close");
  try { await runFollowUpCloseAllOrgs(); }
  catch (e) { logger.error("cron: follow-up KPI close crashed", { error: (e as Error).message }); }
});
// And once a minute after start-up, so misses still waiting (follow-ups and,
// since "use auto", missed cart logs) are approved before their week's report
// is locked, not at the next 10pm.
setTimeout(() => { void approvePendingLogMissesAllOrgs(); }, 60_000);
}

// ── Target period daily snapshot — 22:30 UTC (23:30 Lagos) ──
// Late enough that the Lagos day is essentially complete, early enough that it
// still lands on the day it is recording. The tab never reads this table - it
// computes live - so a missed night costs the trend a row, not the screen its
// numbers.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("30 22 * * *", async () => {
  logger.info("cron: target period snapshots");
  try {
    const result = await runDailyTargetSnapshots();
    if (result.failed > 0) logger.warn("cron: target snapshots finished with failures", result);
    else if (result.targets > 0) logger.info("cron: target snapshots written", result);
  } catch (e) { logger.error("cron: target snapshots crashed", { error: (e as Error).message }); }
});
}

// ── Cart journey events retention — daily 02:30 UTC (03:30 Lagos) ──
// Append-only event log that grew unbounded to 120 MB (62% of the DB). Prune to
// a rolling window nightly at a low-traffic hour so it stops running away.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("30 2 * * *", async () => {
  logger.info("cron: pruning old cart journey events");
  try { const deleted = await pruneOldCartJourneyEvents(); logger.info("cron: cart journey prune done", { deleted }); }
  catch (e) { logger.error("cron: cart journey prune crashed", { error: (e as Error).message }); }
});
}

// Delete read notification history after 30 days and KYC uploads that never
// became part of a submitted record. A seven-day grace period protects files
// belonging to an application that is still being completed over several days.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("45 2 * * *", async () => {
  logger.info("cron: running data retention cleanup");
  await runStorageRetention();
  const { data: removed, error } = await supabase.rpc("cleanup_stale_user_presence_sessions");
  if (error) logger.error("cron: presence session cleanup failed", { error: error.message });
  else logger.info("cron: stale presence sessions removed", { removed: Number(removed ?? 0) });
});
}

// ── Inventory reconciliation monitor — every 15 minutes, around the clock ──
// Atomic writes prevent ordinary drift; this catches a privileged/manual write,
// a bad migration, or a stale aggregate quickly instead of waiting for a shelf
// count. One replica runs it, once at boot and then continuously.
if (ENABLE_BACKGROUND_JOBS) {
  runAsSingleton("inventory_reconciliation_monitor", () => {
    const check = async () => {
      logger.info("monitor: inventory reconciliation check");
      try {
        const result = await runAgentStockDriftCheck();
        if (result.flagged > 0) logger.warn("monitor: inventory drift found", result);
        else logger.info("monitor: inventory reconciliation clean", result);
      } catch (e) { logger.error("monitor: inventory reconciliation crashed", { error: (e as Error).message }); }
    };
    setTimeout(() => { void check(); }, 15_000);
    cron.schedule("*/15 * * * *", () => { void check(); });
  });
}

// ── Weekly salary daily drip — daily 05:00 UTC (06:00 Lagos) ──
// Continues an already-activated week's salary spread one weekday at a time —
// Sunday only ever starts via a manual "Spread Week N" click; this just drops
// Mon/Tue/Wed automatically on their own actual date once the day before them
// already exists, so it never dumps all 4 days at once. No-op on Thu/Fri/Sat.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("0 5 * * *", async () => {
  logger.info("cron: dropping due daily salary spread");
  try { const result = await dropDueDailySalaryForAllOrgs(); logger.info("cron: salary drip done", result); }
  catch (e) { logger.error("cron: salary drip crashed", { error: (e as Error).message }); }
});
}

// ── WhatsApp abandoned-cart recovery — every minute ──────
// Sends a recovery message (product image + short tracked continue-link) to carts
// that left the form 3+ min ago or have been idle 5+ min and didn't convert.
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("* * * * *", async () => {
  try { await runCartRecoveryWhatsApp(); }
  catch (e) { logger.error("cron: cart recovery whatsapp crashed", { error: (e as Error).message }); }
});
}

// ── SMS delivery-report sync — every 10 minutes ──────────
if (ENABLE_BACKGROUND_JOBS) {
cron.schedule("*/10 * * * *", async () => {
  logger.info("cron: syncing sms delivery reports");
  try {
    await syncSmsDeliveryReports();
  } catch (e) {
    logger.error("cron: sms delivery report sync crashed", { error: (e as Error).message });
  }
});

// ── SMS follow-up reminders — every 15 minutes ───────────
// Team Challenges alerts: lead changes, milestones, linked orders, deadline reminders.
cron.schedule("*/15 * * * *", async () => {
  try { await runTeamChallengeWatch(); } catch (error: any) { console.warn("[cron] team challenge watch failed:", error?.message ?? error); }
});

cron.schedule("*/15 * * * *", async () => {
  logger.info("cron: syncing due sms follow-up reminders");
  try {
    await syncDueFollowUpSms();
  } catch (e) {
    logger.error("cron: sms follow-up reminder sync crashed", { error: (e as Error).message });
  }
});

// ── WhatsApp follow-up reminders — every 15 minutes ──────
cron.schedule("*/15 * * * *", async () => {
  logger.info("cron: syncing due whatsapp follow-up reminders");
  try {
    await syncDueFollowUpWhatsApp();
  } catch (e) {
    logger.error("cron: whatsapp follow-up reminder sync crashed", { error: (e as Error).message });
  }
});

// ── Rep/order follow-up notifications — every 5 minutes ──
cron.schedule("*/5 * * * *", async () => {
  logger.info("cron: syncing due order follow-up notifications");
  try {
    await syncDueOrderFollowUpNotifications();
  } catch (e) {
    logger.error("cron: order follow-up notification sync crashed", { error: (e as Error).message });
  }
});

// ── Cart callbacks that have come due — every 15 minutes ──
// A promise to ring somebody back is only worth writing down if something
// reminds you on the day. Each cart fires once per day at most.
cron.schedule("*/15 * * * *", async () => {
  try {
    const result = await syncDueCartCallbacks();
    if (result.notified > 0) logger.info("cron: cart callbacks due", { notified: result.notified });
  } catch (e) {
    logger.error("cron: cart callback sync crashed", { error: (e as Error).message });
  }
});

// ── Cart call alerts (Bright, 24 Nov 2026) ───────────────
// The old 8am "Carts going quiet" digest is replaced by the 9am chase below,
// so reps get one morning alert, not two (sendCartFollowUpDigest is kept).
// Every 2 minutes in the day: carts not called at the branch's call time remind
// the rep; at twice that, the rep AND the Head of Sales; after an hour, both
// again. Working hours / Sundays are checked per branch inside the job.
cron.schedule("*/2 7-18 * * *", async () => {
  try {
    const result = await runCartCallEscalations();
    if (result.sent > 0) logger.info("cron: cart call escalations", { sent: result.sent });
    // Interested carts not turned into an order: 24 hrs rep, 48 hrs rep + supervisors.
    const interested = await runInterestedChasers();
    if (interested.sent > 0) logger.info("cron: interested cart chasers", { sent: interested.sent });
    // Past Interested back on the list: one notice per rep, and the rush-close watch.
    const backfill = await runInterestedBackfillWatch();
    if (backfill.sent > 0) logger.info("cron: interested backfill watch", { sent: backfill.sent });
  } catch (e) {
    logger.error("cron: cart call escalations crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
// 9am and 2pm: every rep's carts not logged today, and the Head of Sales summary.
cron.schedule("0 9 * * *", async () => {
  try { logger.info("cron: cart morning chase", await runCartChase("morning")); }
  catch (e) { logger.error("cron: cart morning chase crashed", { error: (e as Error).message }); }
}, { timezone: "Africa/Lagos" });
cron.schedule("0 14 * * *", async () => {
  try { logger.info("cron: cart afternoon chase", await runCartChase("afternoon")); }
  catch (e) { logger.error("cron: cart afternoon chase crashed", { error: (e as Error).message }); }
}, { timezone: "Africa/Lagos" });

// ── Smart low-stock alerts — every hour ──────────────────
// Fires only for (state, product) pairs that sold this week AND are < 3 days
// of stock at the current sell rate. 24-hour dedupe prevents notification spam.
cron.schedule("0 * * * *", async () => {
  logger.info("cron: scanning for smart stock alerts");
  try {
    const summary = await runSmartStockAlerts();
    if (summary.firedAlerts > 0) {
      logger.info("cron: smart stock alerts fired", summary);
    }
  } catch (e) {
    logger.error("cron: smart stock alert scan crashed", { error: (e as Error).message });
  }
});

// ── Phantom-stock safety net — daily at 06:00 ────────────
// Flags any order marked Delivered whose agent stock was never actually deducted
// (no "Order Fulfilled" movement). Should never fire given the deduction guards;
// notifies Owners/Admins in-app if it ever does, so it's caught in a day not weeks.
cron.schedule("0 6 * * *", async () => {
  logger.info("cron: phantom-stock audit");
  try {
    const summary = await runPhantomStockCheck();
    if (summary.phantomOrders > 0) {
      logger.warn("cron: phantom-stock audit found undeducted deliveries", summary);
    }
  } catch (e) {
    logger.error("cron: phantom-stock audit crashed", { error: (e as Error).message });
  }
});

// ── Meta delivered-sale events — every 10 minutes ────────
// Off unless a Meta setting switches it on (send_delivered_event).
cron.schedule("*/10 * * * *", async () => {
  try {
    await runMetaDeliveredEvents();
  } catch (e) {
    logger.error("cron: meta delivered events crashed", { error: (e as Error).message });
  }
});

// ── Tracking Hub alerts — hourly, 08:00-20:00 Lagos ──────
// One notification per issue per day, only the kinds switched on in
// Tracking Hub → Settings → Alert & Notifications.
cron.schedule("7 * * * *", async () => {
  try {
    await runTrackingAlerts();
  } catch (e) {
    logger.error("cron: tracking alerts crashed", { error: (e as Error).message });
  }
});

// ── Tracking Hub ad spend — every 30 minutes ─────────────
// Today's Meta spend so far (and yesterday until it is final) for branches
// with Auto Sync on (Tracking Hub → Ad Spend).
cron.schedule("13,43 * * * *", async () => {
  try {
    await runAdSpendAutoSync();
  } catch (e) {
    logger.error("cron: ad spend sync crashed", { error: (e as Error).message });
  }
  // Low ad account funds (Bright, 12 Nov 2026): lib/ad-funds.ts.
  try {
    const { alerted } = await runAdFundsCheck();
    if (alerted) logger.info("cron: low ad funds alerts", { alerted });
  } catch (e) {
    logger.error("cron: ad funds check crashed", { error: (e as Error).message });
  }
});

// Stock Intelligence: supply hubs short for their network + stock a nearby
// agent can spare. Morning and early afternoon, Lagos (each reads 60 days of
// deliveries per branch, so not hourly).
cron.schedule("40 7,13 * * *", async () => {
  try {
    const summary = await runStockIntelAlerts();
    if (summary.alerts > 0) logger.info("cron: stock intelligence alerts", summary);
  } catch (e) {
    logger.error("cron: stock intelligence alerts crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });

// ── Telegram Automation Center (Bright, 6 Nov 2026) ──
// "5 min left" before the 15-minute send-out limit: every minute in working
// hours (the rule's own clock decides; Monday's 11am start included).
cron.schedule("* 10-17 * * 1-6", async () => {
  try {
    const { sent } = await runSendOutSoon();
    if (sent) logger.info("cron: telegram send-out reminders", { sent });
  } catch (e) {
    logger.error("cron: telegram send-out reminders crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
// Low stock at a hub: every 30 minutes through the working day.
cron.schedule("5,35 8-19 * * *", async () => {
  try {
    const { sent } = await runLowStock();
    if (sent) logger.info("cron: telegram low stock", { sent });
  } catch (e) {
    logger.error("cron: telegram low stock crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
// Daily / weekly reports at each automation's own hour (Lagos).
cron.schedule("0 * * * *", async () => {
  try {
    const { sent } = await runReports();
    if (sent) logger.info("cron: telegram reports", { sent });
  } catch (e) {
    logger.error("cron: telegram reports crashed", { error: (e as Error).message });
  }
});
// Send again what did not go through (server restarted mid-send, Telegram busy).
cron.schedule("*/5 * * * *", async () => {
  try {
    const { resent } = await runRetries();
    if (resent) logger.info("cron: telegram retries", { resent });
  } catch (e) {
    logger.error("cron: telegram retries crashed", { error: (e as Error).message });
  }
});
// Message records older than 90 days, old connect codes.
cron.schedule("40 3 * * *", async () => {
  try { await runTelegramCleanup(); } catch (e) {
    logger.error("cron: telegram cleanup crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
// Webhook check: the Overview's "Uptime" and "Webhook" come from this.
cron.schedule("*/15 * * * *", async () => {
  try { await runBotHealthChecks(); } catch (e) {
    logger.error("cron: telegram health crashed", { error: (e as Error).message });
  }
});
// Logistics weekly bonus (Bright, 2 Dec 2026): each hour, write the ₦50-a-piece
// charges for deliveries not logged by 8 AM. Insert-only and worked out from
// the times, so an hour's delay never changes what is owed.
cron.schedule("2 * * * *", async () => {
  try { await runLogisticsBonusJob(); } catch (e) {
    logger.error("cron: logistics bonus crashed", { error: (e as Error).message });
  }
});

// Daily Stock Check (Bright, 2 Dec 2026): at the deadline, save which hubs
// were due and charge the missed ones; charge counts not fixed in 30 minutes.
cron.schedule("*/5 * * * *", async () => {
  try { await runStockCheckJob(); } catch (e) {
    logger.error("cron: stock check crashed", { error: (e as Error).message });
  }
});

// Waybill Follow-Up Center (Bright, 7 Nov 2026): reminders ten minutes
// before each session, and the ₦500 charges as each session closes.
cron.schedule("*/5 * * * *", async () => {
  try { await runWaybillFollowUpJob(); } catch (e) {
    logger.error("cron: waybill follow-ups crashed", { error: (e as Error).message });
  }
});
// Email Marketing (Bright, 8 Nov 2026): copies new order emails into the
// list, starts due campaigns, feeds automations and sends within the daily
// limit; counts orders that came from an email every 10 minutes.
cron.schedule("* * * * *", async () => {
  // Automations first, so the emails they queue go out in the same minute.
  try { await runAutomations(Date.now()); } catch (e) {
    logger.error("cron: email automations crashed", { error: (e as Error).message });
  }
  try { await runEmailMarketingJob(); } catch (e) {
    logger.error("cron: email marketing crashed", { error: (e as Error).message });
  }
});
// Audience Health, once a day: problems found or closed, the day's snapshot,
// and an alert for each new Critical or High problem (lib/email-health.ts).
cron.schedule("40 7 * * *", async () => {
  try { await runDailyHealth(); } catch (e) {
    logger.error("cron: email audience health crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
// Loyalty & Rewards (Bright, 8 Nov 2026): points for newly delivered orders,
// once each, while a points program is on (lib/loyalty.ts).
cron.schedule("3-59/10 * * * *", async () => {
  try { await runLoyaltyEarning(); } catch (e) {
    logger.error("cron: loyalty points crashed", { error: (e as Error).message });
  }
});

// ── Social Leads Inbox (Bright, 12 Nov 2026) ── every minute: hand out
// waiting leads, the response clock (nudge / managers / another rep) and
// follow-ups due (lib/social-leads.ts).
cron.schedule("* * * * *", async () => {
  try {
    const result = await runSocialLeadsJob();
    if (result.assigned || result.escalated || result.moved) logger.info("cron: social leads", result);
  } catch (e) {
    logger.error("cron: social leads crashed", { error: (e as Error).message });
  }
});

// ── Campaigns with no order for 3 days (Bright, 5 Nov 2026) ──
// Scheduled expense reports (Reports & Forecasts): Mondays for last week,
// the 1st for last month, 7:30am Lagos (lib/expense-report-email.ts).
cron.schedule("30 7 * * *", async () => {
  try {
    const { sent } = await runExpenseReportEmails();
    if (sent) logger.info("cron: expense report emails", { sent });
  } catch (e) {
    logger.error("cron: expense report emails crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });

// After the :13 ad spend sync, four times a day (Lagos): one alert per
// campaign per dry spell (lib/campaign-drought-alerts.ts).
cron.schedule("20 9,13,17,20 * * *", async () => {
  try {
    const { sent } = await runCampaignDroughtAlerts();
    if (sent) logger.info("cron: campaign no-order alerts", { sent });
  } catch (e) {
    logger.error("cron: campaign no-order alerts crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });

// ── SMS retry / deferred queue — every 10 minutes ────────
cron.schedule("*/10 * * * *", async () => {
  logger.info("cron: processing queued sms");
  try {
    await processQueuedSms();
  } catch (e) {
    logger.error("cron: sms queue processor crashed", { error: (e as Error).message });
  }
});

// ── WhatsApp retry / deferred queue — every 10 minutes ───
cron.schedule("*/10 * * * *", async () => {
  logger.info("cron: processing queued whatsapp");
  try {
    await processQueuedWhatsApp();
  } catch (e) {
    logger.error("cron: whatsapp queue processor crashed", { error: (e as Error).message });
  }
});

// ── Deferred email queue — every 10 minutes ──────────────
cron.schedule("*/10 * * * *", async () => {
  logger.info("cron: processing queued emails");
  try {
    await processQueuedEmails();
  } catch (e) {
    logger.error("cron: email queue processor crashed", { error: (e as Error).message });
  }
});

// ── Abandoned-cart recovery SMS — hourly ─────────────────
cron.schedule("0 * * * *", async () => {
  logger.info("cron: syncing abandoned cart sms follow-ups");
  try {
    await syncDueAbandonedCartSms();
  } catch (e) {
    logger.error("cron: abandoned cart sms sync crashed", { error: (e as Error).message });
  }
});

// ── Abandoned-cart staleness cron — daily at 9:00 AM ─────
// Fires an in-app notification per org for every cart that has been
// sitting in 'Open abandoned' or 'Assigned' status for more than 3 days
// without any activity.
cron.schedule("0 9 * * *", async () => {
  logger.info("cron: checking stale abandoned carts");
  try {
    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    const { data: staleCarts, error } = await supabase
      .from("abandoned_carts")
      .select("org_id")
      .limit(REPORT_ROW_CEILING)
      .in("status", ["Open abandoned", "Assigned"])
      .lt("last_activity", cutoff);
    if (error) { logger.error("cron: stale carts query failed", { error: error.message }); return; }

    // Group by org
    const countByOrg: Record<string, number> = {};
    for (const cart of staleCarts ?? []) {
      countByOrg[cart.org_id] = (countByOrg[cart.org_id] ?? 0) + 1;
    }

    for (const [orgId, count] of Object.entries(countByOrg)) {
      // Skip if an unread notification of this type was sent in the last 24h
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: existing } = await supabase
        .from("system_notifications")
        .select("id")
        .eq("org_id", orgId)
        .eq("type", "info")
        .ilike("message", "Stale abandoned carts%")
        .eq("read", false)
        .gte("created_at", since)
        .limit(1);
      if (existing && existing.length > 0) continue;

      const message = `Stale abandoned carts: ${count} cart${count === 1 ? "" : "s"} with no activity for 3+ days — follow up now.`;
      await supabase.from("system_notifications").insert({
        org_id:  orgId,
        type:    "info",
        title:   "Stale Abandoned Carts",
        message,
        link:    "/dashboard/admin/abandoned-carts"
      });
      const branding = await getOrgPushBranding(orgId);
      await sendPushToRoles(orgId, ["Owner", "Admin"], {
        title: "Stale Abandoned Carts",
        body: message,
        kind: "stale_carts",
        url: "/dashboard/admin/abandoned-carts",
        tag: `stale-carts-${orgId}`,
        brandName: branding.brandName,
        brandLogo: branding.brandLogo
      });
    }
    logger.info("cron: stale carts done", { orgsNotified: Object.keys(countByOrg).length });
  } catch (e) {
    logger.error("cron: stale carts job crashed", { error: (e as Error).message });
  }
});

// ── Remittance overdue cron — daily at 9:05 AM ────────────
// Fires a 'remittance_overdue' notification per org for every delivered
// order whose agent has not remitted cash within 7 days of delivery.
cron.schedule("5 9 * * *", async () => {
  logger.info("cron: checking overdue remittances");
  try {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0]; // date only
    const { data: overdueOrders, error } = await supabase
      .from("orders")
      .select("org_id, id, amount, amount_remitted, logistics_cost")
      .limit(REPORT_ROW_CEILING)
      .eq("status", "Delivered")
      .neq("remittance_status", "Paid")
      .lte("delivered_date", cutoff);
    if (error) { logger.error("cron: overdue remittance query failed", { error: error.message }); return; }

    // Group by org
    const summaryByOrg: Record<string, { count: number; outstanding: number }> = {};
    for (const order of overdueOrders ?? []) {
      const net = (order.amount ?? 0) - (order.logistics_cost ?? 0);
      const paid = order.amount_remitted ?? 0;
      const owed = Math.max(0, net - paid);
      if (owed <= 0) continue;
      if (!summaryByOrg[order.org_id]) summaryByOrg[order.org_id] = { count: 0, outstanding: 0 };
      summaryByOrg[order.org_id].count++;
      summaryByOrg[order.org_id].outstanding += owed;
    }

    for (const [orgId, { count, outstanding }] of Object.entries(summaryByOrg)) {
      // Skip if an unread remittance_overdue notification was sent in the last 24h
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: existing } = await supabase
        .from("system_notifications")
        .select("id")
        .eq("org_id", orgId)
        .eq("type", "remittance_overdue")
        .eq("read", false)
        .gte("created_at", since)
        .limit(1);
      if (existing && existing.length > 0) continue;

      const formatted = outstanding.toLocaleString("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 });
      const message = `Remittance overdue: ${count} delivered order${count === 1 ? "" : "s"} unpaid for 7+ days — ${formatted} outstanding.`;
      await supabase.from("system_notifications").insert({
        org_id:  orgId,
        type:    "remittance_overdue",
        title:   "Remittance Overdue",
        message,
        link:    "/dashboard/admin/finance-accounting"
      });
      const branding = await getOrgPushBranding(orgId);
      await sendPushToRoles(orgId, ["Owner", "Admin"], {
        title: "Remittance Overdue",
        body: message,
        kind: "remittance_overdue",
        url: "/dashboard/admin/finance-accounting",
        tag: `remittance-overdue-${orgId}`,
        brandName: branding.brandName,
        brandLogo: branding.brandLogo
      });
    }
    logger.info("cron: overdue remittances done", { orgsNotified: Object.keys(summaryByOrg).length });
  } catch (e) {
    logger.error("cron: overdue remittances job crashed", { error: (e as Error).message });
  }
});

// ── Manager Needs Attention digest cron — daily at 8:00 AM ──────────
// Every check in the Manager Dashboard's "Needs Attention" tab (src/App.tsx,
// renderNeedsAttentionPanel) is otherwise purely client-side, only visible
// when someone has that tab open. This recomputes the same conditions
// server-side (backend/src/lib/manager-needs-attention.ts) and fires one
// consolidated digest notification per org if anything's flagged, so a real
// leak (like a product+state combo with a majority-Failed delivery rate)
// doesn't stay invisible until someone happens to go looking.
cron.schedule("0 8 * * *", async () => {
  logger.info("cron: checking manager needs-attention items");
  try {
    const { data: orgs, error } = await supabase.from("organizations").select("id");
    if (error) { logger.error("cron: needs-attention org list query failed", { error: error.message }); return; }

    let orgsNotified = 0;
    for (const org of orgs ?? []) {
      const orgId = org.id as string;
      const summary = await computeNeedsAttentionSummary(orgId);
      if (summary.total === 0) continue;

      // Skip if an unread needs_attention notification was sent in the last 20h
      const since = new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString();
      const { data: existing } = await supabase
        .from("system_notifications")
        .select("id")
        .eq("org_id", orgId)
        .eq("type", "needs_attention")
        .eq("read", false)
        .gte("created_at", since)
        .limit(1);
      if (existing && existing.length > 0) continue;

      const parts = [
        summary.reviewHold > 0 ? `${summary.reviewHold} on review hold` : null,
        summary.skippedDeduction > 0 ? `${summary.skippedDeduction} skipped stock deduction${summary.skippedDeduction === 1 ? "" : "s"}` : null,
        summary.stockMismatch > 0 ? `${summary.stockMismatch} stock deduction mismatch${summary.stockMismatch === 1 ? "" : "es"}` : null,
        summary.unassigned > 0 ? `${summary.unassigned} unassigned order${summary.unassigned === 1 ? "" : "s"}` : null,
        summary.stuckInNew > 0 ? `${summary.stuckInNew} stuck in New` : null,
        summary.thinFailedNotes > 0 ? `${summary.thinFailedNotes} thin failed-order note${summary.thinFailedNotes === 1 ? "" : "s"}` : null,
        summary.feeTypos > 0 ? `${summary.feeTypos} excessive delivery fee${summary.feeTypos === 1 ? "" : "s"}` : null,
        summary.upgradeGaps > 0 ? `${summary.upgradeGaps} upgrade${summary.upgradeGaps === 1 ? "" : "s"} outside any bonus rule` : null,
        summary.deliveryLeaks > 0 ? `${summary.deliveryLeaks} low-delivery-rate product/state leak${summary.deliveryLeaks === 1 ? "" : "s"}` : null
      ].filter(Boolean);
      const message = `${summary.total} item${summary.total === 1 ? "" : "s"} need attention: ${parts.join(", ")}.`;

      await supabase.from("system_notifications").insert({
        org_id:  orgId,
        type:    "needs_attention",
        title:   "Manager Dashboard: Needs Attention",
        message,
        link:    "/dashboard/admin/manager-dashboard"
      });
      const branding = await getOrgPushBranding(orgId);
      await sendPushToRoles(orgId, ["Owner", "Admin", "Manager"], {
        title: "Manager Dashboard: Needs Attention",
        body: message,
        kind: "needs_attention",
        url: "/dashboard/admin/manager-dashboard",
        tag: `needs-attention-${orgId}`,
        brandName: branding.brandName,
        brandLogo: branding.brandLogo
      });
      orgsNotified += 1;
    }
    logger.info("cron: manager needs-attention digest done", { orgsNotified });
  } catch (e) {
    logger.error("cron: manager needs-attention digest job crashed", { error: (e as Error).message });
  }
});

// ── Weekly report cron — every Sunday at 7:00 AM ──────────
cron.schedule("0 7 * * 0", async () => {
  logger.info("cron: sending weekly reports");
  try {
    const { data: orgs, error } = await supabase.from("organizations").select("id");
    if (error) { logger.error("cron: failed to fetch orgs", { error: error.message }); return; }
    let sent = 0;
    let failed = 0;
    for (const org of orgs ?? []) {
      try {
        await sendWeeklyReport(org.id);
        sent++;
      } catch (e) {
        failed++;
        logger.error("cron: weekly report failed for org", { orgId: org.id, error: (e as Error).message });
      }
    }
    logger.info("cron: weekly reports done", { sent, failed, total: orgs?.length ?? 0 });
  } catch (e) {
    logger.error("cron: weekly report job crashed", { error: (e as Error).message });
  }
});

// ── Low delivery rate → Head of Sales (Bright, 17 Oct 2026) ──
// 10:00 Lagos, Monday to Saturday: reps under 60% (urgent) and under 65%
// this week, so she can push them. See lib/hos-delivery-alerts.ts.
cron.schedule("0 10 * * 1-6", async () => {
  try {
    const result = await runHeadOfSalesDeliveryAlerts();
    logger.info("cron: head of sales delivery alerts sent", result);
  } catch (e) {
    logger.error("cron: head of sales delivery alerts crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });

// ── Weekly Report reminders (Bright, 1 Oct 2026) ─────────
// Reports are due at the end of the Tuesday after the week. Tuesday 09:00
// Lagos: "due today" to reps who have not submitted. Wednesday 09:00:
// "overdue" to those reps, and the list to the managers.
cron.schedule("0 9 * * 2", async () => {
  try {
    const result = await runWeeklyReportReminders("due_today");
    logger.info("cron: weekly report due reminders sent", result);
  } catch (e) {
    logger.error("cron: weekly report due reminders crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
cron.schedule("0 9 * * 3", async () => {
  try {
    const result = await runWeeklyReportReminders("overdue");
    logger.info("cron: weekly report overdue reminders sent", result);
  } catch (e) {
    logger.error("cron: weekly report overdue reminders crashed", { error: (e as Error).message });
  }
}, { timezone: "Africa/Lagos" });
} else {
  logger.info("background jobs disabled by env");
}
