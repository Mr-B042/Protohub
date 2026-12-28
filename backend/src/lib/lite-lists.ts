/**
 * Lighter order / cart lists (Bright, 30 Oct 2026: "the web app is slow and
 * hangs on low-end phones and laptops"). Every device loaded all orders and
 * all carts with every field - about 50 MB, growing daily. The biggest part is
 * the order form's context: the full landing link, the browser's description
 * of itself and a few session details, shown ONLY in the order / cart detail
 * window. With ?lite=1 the lists leave those out and say so
 * (form_context_trimmed); the detail window fetches the full record by id.
 */
export const DISPLAY_ONLY_FORM_KEYS = [
  "landingUrl", "userAgent", "formVersion", "clientTimezone", "clientLocale", "contextEvent", "deviceType",
  // Not read by any screen.
  "metaLeadEventId", "productCacheStatus", "settingsCacheStatus", "visitorId"
] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function trimFormContext(context: unknown): unknown {
  if (!isPlainObject(context)) return context;
  const copy: Record<string, unknown> = { ...context };
  for (const key of DISPLAY_ONLY_FORM_KEYS) delete copy[key];
  return copy;
}

export const liteOrder = (row: any) => (isPlainObject(row?.form_context)
  ? { ...row, form_context: trimFormContext(row.form_context), form_context_trimmed: true }
  : row);

export const liteCart = (row: any) => (isPlainObject(row?.capture_payload) && isPlainObject(row.capture_payload.formContext)
  ? { ...row, capture_payload: { ...row.capture_payload, formContext: trimFormContext(row.capture_payload.formContext) }, form_context_trimmed: true }
  : row);

/**
 * Slim lists (Phase 3A, 28 Dec 2026, approved by Bright and Luna). With the
 * Owner's "lists.slim" switch on, and only for a browser that asks (slim=1),
 * order and cart lists carry only what list screens read. Every field was
 * checked against every line of the app; the field-by-field table is on the
 * Phase 3 plan page. The detail windows already reload the full record when
 * form_context_trimmed is set, exactly as with lite=1.
 *
 * ⚠️ Notes and timelines are NOT trimmed: about 15 save actions write the list
 * copy back to the database, so a trimmed copy would wipe real history.
 */

/** Order fields no browser code reads (checked 28 Dec 2026 against src/). */
export const ORDER_FIELDS_NOT_IN_LISTS = [
  "agent_phone_snapshot", "agent_base_state_snapshot", "agent_coverage_city_snapshot",
  "remittance_variance_reviewed_by", "remittance_variance_review_note",
  "remittance_edit_opened_by", "remittance_edit_opened_at",
  "cogs_snapshot_at", "cogs_snapshot_source",
  "stock_reconciliation_lines_snapshot", "stock_reconciled_by",
  "submission_key", "win_back_by"
] as const;

/**
 * Order form keys list screens read: the auto-submit badge, the TikTok badge,
 * Ad Tracking / Marketing attribution and the Marketer's own-orders scope.
 * Both spellings, because older forms saved snake_case.
 */
export const ORDER_FORM_KEYS_IN_LISTS = [
  "autoSubmitted", "autoSubmitSource", "ttclid",
  "mediaBuyer", "mediaBuyerId", "media_buyer", "media_buyer_id",
  "buyer", "buyerId", "buyer_id", "marketer_user_id", "marketerUserId",
  "creativeId", "creative_id", "adId", "ad_id", "utmContent", "utm_content",
  "placement", "campaignId", "campaign_id"
] as const;

/** Cart form keys the cart list reads (the embed label fallback). */
export const CART_FORM_KEYS_IN_LISTS = ["embedLabel", "embed_label", "formLabel", "form_label", "label"] as const;

function keepKeys(context: unknown, keys: readonly string[]): unknown {
  if (!isPlainObject(context)) return context;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(context, key)) out[key] = context[key];
  }
  return out;
}

export const slimOrder = (row: any) => {
  if (!isPlainObject(row)) return row;
  const copy: Record<string, unknown> = { ...row };
  for (const key of ORDER_FIELDS_NOT_IN_LISTS) delete copy[key];
  if (isPlainObject(row.form_context)) {
    copy.form_context = keepKeys(row.form_context, ORDER_FORM_KEYS_IN_LISTS);
    copy.form_context_trimmed = true;
  }
  return copy;
};

export const slimCart = (row: any) => (isPlainObject(row?.capture_payload) && isPlainObject(row.capture_payload.formContext)
  ? { ...row, capture_payload: { ...row.capture_payload, formContext: keepKeys(row.capture_payload.formContext, CART_FORM_KEYS_IN_LISTS) }, form_context_trimmed: true }
  : row);
