import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage<{ branchId: string }>();

export const runWithBranchScope = <T>(branchId: string, callback: () => T): T =>
  storage.run({ branchId }, callback);

// ⚠️ A TABLE ONLY BELONGS HERE ONCE IT HAS A branch_id ON EVERY ROW.
// Listing one before then hides its existing records instead of separating
// them: the filter becomes `branch_id = eq.X` against a column full of nulls
// and the table reads as empty. Every table below was backfilled from its
// parent in migration 258 and verified at 0 nulls before being added.
const BRANCH_TABLES = new Set([
  // ⚠️ NOT here (15 Nov 2026 audit): settings stored ONCE per company (unique on
  // org_id) — embed_settings, sms_settings, whatsapp_settings, email_settings and
  // the bonus / KPI settings. Scoping them hid the company row from every other
  // branch (blank screens) and a save there overwrote the company's settings.

  // The records a branch owns outright.
  "orders", "agents", "agent_stock", "stock_movements", "abandoned_carts",
  // Product Trend stock decisions (migration 307).
  "stock_allocation_decisions", "stock_allocation_events",
  // Stock Intelligence settings (migration 364, branch_id NOT NULL from day one).
  "stock_supply_routes", "stock_lead_time_settings", "stock_buys", "stock_buy_settings", "stock_fund_settings", "stock_fund_moves", "stock_capital_weeks",
  "agent_locations", "agent_location_stock", "delivered_stock_reconciliation_lines",

  // An order's own history. Without these, Accra opens a Nigerian order's
  // audit trail and call notes - the parent was separated, the story was not.
  "order_audit", "order_field_edits", "order_contact_attempts",
  "order_sales_expansion_attempts", "order_sales_expansion_offer_lines",
  "follow_up_tasks", "follow_up_misses", "recovery_order_claims",
  "delivery_distance_audits", "whatsapp_order_dispatches", "recovery_template_sends",

  // A cart's history, same reasoning.
  "cart_journey_events", "cart_contact_attempts", "cart_log_misses", "cart_contact_taps", "cart_spot_checks", "cart_interested_followups",

  // What an agent covers, holds and is measured on.
  "agent_coverage", "agent_stock_audit", "agent_stock_drift_baseline",
  "agent_balance_weekly_snapshots", "agent_balance_weekly_followups",
  "user_agent_assignments", "inventory_balance_baselines",

  // Stock and the paperwork that moves it. stock_movements was already
  // separated while waybills were not, so half of that pair was leaking.
  "waybill_records", "stock_count_sessions", "stock_count_entries",
  "inventory_valuation_snapshots", "inventory_valuation_snapshot_lines",
  "state_replenishment_notes",
  // Waybill Follow-Up Center (migration 328): each row carries its waybill's branch.
  "waybill_follow_up_logs", "waybill_follow_up_misses", "logistics_log_charges", "stock_checks", "stock_check_charges",
  // Waybill checks (migration 388): each flag carries its waybill's or movement's branch.
  "waybill_check_flags",
  // Loan Turnover (migration 389): loans and their ticked waybills, branch_id NOT NULL.
  "loans", "loan_waybills",
  // Waybill costs (migration 391): each row carries its waybill's branch.
  "waybill_cost_weeks",
  // Social Leads Inbox (migration 351): every row has a branch.
  "social_leads", "social_lead_messages", "social_lead_settings",
  // "I've informed the agent's group" ticks (migration 332): the waybill's branch.
  "waybill_agent_notices",
  // Customer Reviews (migration 329): each row carries its order's branch.
  "customer_reviews", "customer_review_incentives", "customer_review_events",
  // Call recordings (migration 380): branch_id NOT NULL from the first row, the customer's branch.
  "call_recordings",
  // Reviews & UGC personal review links (migration 341).
  "review_links",
  // Email Marketing (migration 334): every row is written with its branch.
  "email_contacts", "email_segments", "email_campaigns", "email_campaign_sends", "email_campaign_clicks", "email_saved_blocks", "email_marketing_settings",
  "email_tags", "email_contact_tags", "email_custom_fields", "email_imports",
  // Audience Health (migration 335).
  "email_health_issues", "email_health_snapshots",
  // Automations (migration 336).
  "email_automations", "email_automation_runs",
  // Loyalty & Rewards (migration 339): every row is written with its branch.
  "loyalty_programs", "loyalty_rewards", "loyalty_settings", "loyalty_earnings", "loyalty_redemptions", "loyalty_adjustments",

  // Team Challenges (migration 287): every row carries a non-null branch_id.
  "team_challenges", "team_challenge_teams", "team_challenge_entries", "team_challenge_payouts", "team_challenge_log",

  // Operational records with no parent to inherit from.
  "recovery_actions", "sales_call_reviews", "customer_flags",

  // How each branch hands abandoned carts to reps. Seeded one row per branch
  // by migration 265 with branch_id NOT NULL, so it satisfies the rule above
  // from the moment it exists. Lagos, Accra and Nairobi keep their own working
  // hours, which is the whole reason it is per branch rather than per company.
  "cart_assignment_settings",

  // The books. Each branch trades in its own currency - naira, cedi,
  // shilling - so one shared ledger cannot hold three. A delivery expense
  // follows the waybill it paid for and a remittance follows the order whose
  // cash came in; the rest were created in Nigeria and stay there.
  "expenses", "remittance_transactions", "rep_penalties", "fine_appeals",
  "payroll_runs", "pay_structures",
  "bank_accounts", "bank_account_transfers",
  "cash_opening_balances", "cash_opening_balance_sources",
  "cash_reserves", "cash_reserve_releases",
  "weekly_cash_verifications", "weekly_cash_verification_accounts",
  "cash_variance_investigations", "cash_variance_investigation_events",
  "account_reconciliations", "account_reconciliation_matches",
  "account_reconciliation_adjustments",
  "period_closes", "period_close_checks",
  "batch_economics", "batch_cost_tiers", "batch_status_tier_map",

  // People, targets and bonuses. A Ghana rep must not be measured against a
  // Nigerian target, and a bonus rule written in naira must not pay in cedi.
  "sales_teams", "sales_leads", "sales_bonus_programs", "sales_bonus_rules",
  "sales_closer_bonus_monthly_records",
  "manager_product_challenges",
  "manager_product_challenge_allocations", "manager_activity_logs",
  "head_of_sales_weekly_reports",
  "head_of_sales_bonus_weekly_records", "sales_scripts", "order_script_uses", "head_of_sales_bonus_releases",
  "sales_script_items", "sales_script_versions", "sales_script_uses", "sales_script_views", "sales_script_settings", "sales_script_audit", "meta_capi_events",
  "tracking_data_sources", "tracking_websites", "tracking_profiles", "tracking_browser_events", "tracking_meta_insights", "tracking_settings", "tracking_meta_ad_insights", "tracking_meta_campaigns", "tracking_reconciliation_notes", "tracking_audit", "tracking_alert_log", "tracking_meta_connections", "tracking_meta_ad_accounts", "tracking_extra_pixel_sends",
  "rep_weekly_targets", "rep_coaching_plans", "rep_coaching_action_items",
  "target_periods", "daily_target_snapshots", "incentive_rules",
  "sales_expansion_compliance_waivers", "recovery_templates", "sales_initiatives", "sales_initiative_learnings",
  // Weekly Report approvals (migration 269). branch_id is NOT NULL from the
  // first row and every key is per branch, so these are safe to list at once.
  "rep_weekly_reports", "company_weekly_reports",
  "weekly_report_corrections", "weekly_report_audit", "weekly_bonus_queries",
  // The manager's change to a rep's payout (migration 299), branch_id NOT NULL from the first row.
  "weekly_report_payout_changes",
  // A charge or skip on each flagged order of the weekly review (migration 311), branch_id NOT NULL from the first row.
  "weekly_review_order_decisions",
  "weekly_report_questions",
  // Manager Funds & Expenses (migration 271), branch_id NOT NULL from the first row.
  "manager_fund_settings", "manager_fund_transactions", "manager_fund_weeks", "manager_fund_adjustment_requests",
  // Missed-log disputes (migration 272), branch_id NOT NULL from the first row.
  "log_miss_disputes",

  // Retention and marketing.
  "customer_retention_touchpoints", "customer_retention_action_events",
  "customer_retention_tasks", "customer_retention_referrals",
  "marketing_spend_records", "marketing_link_variants",

  // Personal delivery agents: people holding a branch's stock and its cash.
  // ⚠️ A DIFFERENT MODULE FROM `agents`. Their paperwork, fees and
  // remittances follow the rider, and the rider belongs to the branch that
  // signed them.
  "personal_delivery_agents", "pda_agent_stock", "pda_agreement_acceptances",
  "pda_application_links", "pda_blocked_applicants", "pda_cod_discrepancies",
  "pda_documents", "pda_earning_payouts", "pda_fee_negotiations", "pda_fee_rules",
  "pda_guarantors", "pda_incidents", "pda_inventory_baselines", "pda_kyc_items",
  "pda_notes", "pda_order_assignments", "pda_remittance_allocations",
  "pda_remittances", "pda_reports", "pda_stock_discrepancies",
  "pda_stock_ledger", "pda_stock_transfers",

  // Messaging, and the settings that drive it. Ghana sends from its own
  // number and runs its own order form, so its message history and alerts
  // stay in Ghana too.
  //
  // ⚠️ THE PUBLIC ORDER FORM STILL WORKS. Public and background callers have
  // no request scope, so branchScopedFetch leaves them alone - a customer
  // filling in the form is never inside a branch session.
  "system_notifications", "short_links",
  "sms_messages", "sms_inbound_messages", "sms_opt_outs", "email_messages",
  // email_settings is NOT here: it is ONE row per company (the email account), so a
  // Zambia screen must see the account saved under Nigeria (15 Nov 2026).
  "whatsapp_messages", "whatsapp_inbox_messages", "whatsapp_opt_outs",
  "whatsapp_user_accounts", "whatsapp_user_destinations",
  "meta_capi_configs",

  // The catalogue. A full split, chosen deliberately: one shared price list
  // cannot hold naira, cedi and shilling at once.
  //
  // ⚠️ THIS IS WHY ACCRA'S PRODUCTS PAGE IS EMPTY. All 25 products were
  // created in Nigeria and stay there. A new branch has no catalogue until
  // somebody adds products to it - that is the split working, not a fault.
  //
  // The public order form is not affected: it fetches a product by the id in
  // the embed link rather than listing a catalogue, and public callers carry
  // no request scope, so this filter never touches them.
  "products", "product_packages", "product_pricings",
  "product_cost_changes", "product_dedicated_handlers", "product_delivery_goals",
  // Products & Stock gallery (migration 304): every row is written with its
  // branch from the start, so listing them hides nothing.
  "product_categories", "product_media", "product_catalog_settings", "product_stock_daily", "product_media_events"
]);

/**
 * Supabase service-role requests bypass RLS. This fetch wrapper adds the
 * request's branch as an unavoidable AND filter to every read/update/delete
 * of branch-owned operational tables. Background jobs have no request scope
 * and intentionally retain organisation-wide access.
 */
export async function branchScopedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const context = storage.getStore();
  if (!context) return fetch(input, init);

  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/rest\/v1\/([^/]+)$/);
  const table = match ? decodeURIComponent(match[1]) : "";
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

  if (BRANCH_TABLES.has(table) && ["GET", "HEAD", "PATCH", "DELETE"].includes(method)) {
    // Existing explicit route filters remain valid; avoid adding a duplicate.
    if (!url.searchParams.has("branch_id")) url.searchParams.set("branch_id", `eq.${context.branchId}`);
    input = input instanceof Request ? new Request(url, input) : url;
  }
  return fetch(input, init);
}
