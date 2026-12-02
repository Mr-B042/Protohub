// Reading from Meta (Bright, 2 Oct 2026) with a data source's token (a
// System User token with ads_read / ads_management). Protohub used to only
// SEND to Meta; the Tracking Hub also needs Meta's own numbers: events a
// dataset received, and purchases Meta attributes to each campaign.

// META_GRAPH_BASE lets the local sandbox point at a stand-in Meta; never set in production.
const GRAPH = `${(process.env.META_GRAPH_BASE || "https://graph.facebook.com").replace(/\/+$/, "")}/${(process.env.META_GRAPH_VERSION || "v23.0").replace(/^\/+|\/+$/g, "")}`;

type GraphResult<T> = { ok: true; data: T } | { ok: false; message: string; status?: number };

async function graphGet<T>(path: string, token: string, params: Record<string, string> = {}): Promise<GraphResult<T>> {
  const url = new URL(`${GRAPH}/${path.replace(/^\//, "")}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  try {
    const response = await fetch(url, { method: "GET" });
    const json: any = await response.json().catch(() => ({}));
    if (!response.ok || json?.error) {
      return { ok: false, status: response.status, message: json?.error?.error_user_msg || json?.error?.message || `Meta returned HTTP ${response.status}` };
    }
    return { ok: true, data: json as T };
  } catch (error: any) {
    return { ok: false, message: error?.message ?? "Could not reach Meta." };
  }
}

/**
 * Read several Meta objects by id, one request each (10 at a time). Meta
 * dropped the `?ids=a,b,c` lookup in Graph v26 ("The ids query parameter is
 * deprecated"), which had broken ad links and campaign details since 1 Dec 2026.
 * Fails as a whole only when every lookup failed, so one deleted ad or
 * campaign never hides the rest.
 */
export async function graphEach<T>(ids: string[], token: string, fields: string, concurrency = 10): Promise<{ ok: true; results: Map<string, GraphResult<T>> } | { ok: false; message: string }> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const results = new Map<string, GraphResult<T>>();
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const id = unique[next++];
      results.set(id, await graphGet<T>(id, token, { fields }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, worker));
  const failures = Array.from(results.values()).filter((result): result is Extract<GraphResult<T>, { ok: false }> => !result.ok);
  if (unique.length && failures.length === unique.length) return { ok: false, message: failures[0].message };
  return { ok: true, results };
}

/** Is the token able to see this dataset? Also returns when it last received an event. */
export async function checkDataset(pixelId: string, token: string) {
  const result = await graphGet<{ id: string; name?: string; last_fired_time?: string; is_unavailable?: boolean }>(pixelId, token, { fields: "id,name,last_fired_time,is_unavailable" });
  if (!result.ok) return { ok: false as const, message: result.message, status: result.status };
  return { ok: true as const, name: result.data.name ?? null, lastFiredAt: result.data.last_fired_time ?? null, unavailable: Boolean(result.data.is_unavailable) };
}

/** Events the dataset received in the last N days, by event name. */
export async function datasetEventCounts(pixelId: string, token: string, days = 7) {
  const start = Math.floor((Date.now() - days * 86_400_000) / 1000);
  const result = await graphGet<{ data?: Array<{ data?: Array<{ value: string; count: number }> }> }>(`${pixelId}/stats`, token, { aggregation: "event", start_time: String(start) });
  if (!result.ok) return { ok: false as const, message: result.message };
  const counts: Record<string, number> = {};
  for (const bucket of result.data.data ?? []) {
    for (const row of bucket.data ?? []) counts[row.value] = (counts[row.value] ?? 0) + Number(row.count || 0);
  }
  return { ok: true as const, counts };
}

const PURCHASE_ACTIONS = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
const pickAction = (rows: Array<{ action_type: string; value: string }> | undefined) => {
  for (const type of PURCHASE_ACTIONS) {
    const row = (rows ?? []).find((item) => item.action_type === type);
    if (row) return Number(row.value) || 0;
  }
  return 0;
};

export type CampaignDay = { day: string; campaignId: string; campaignName: string; purchases: number; purchaseValue: number; spend: number };

/** Purchases Meta attributes to each campaign, per day, for one ad account. */
export async function campaignPurchases(adAccountId: string, token: string, since: string, until: string): Promise<{ ok: true; rows: CampaignDay[] } | { ok: false; message: string }> {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  const rows: CampaignDay[] = [];
  let path = `${account}/insights`;
  let params: Record<string, string> = {
    level: "campaign", time_increment: "1", limit: "500",
    fields: "campaign_id,campaign_name,spend,actions,action_values,date_start",
    time_range: JSON.stringify({ since, until })
  };
  for (let page = 0; page < 20; page += 1) {
    const result = await graphGet<{ data?: any[]; paging?: { next?: string } }>(path, token, params);
    if (!result.ok) return { ok: false, message: result.message };
    for (const row of result.data.data ?? []) {
      rows.push({
        day: row.date_start, campaignId: String(row.campaign_id), campaignName: String(row.campaign_name ?? ""),
        purchases: pickAction(row.actions), purchaseValue: pickAction(row.action_values), spend: Number(row.spend) || 0
      });
    }
    const next = result.data.paging?.next;
    if (!next) break;
    const nextUrl = new URL(next);
    path = nextUrl.pathname.replace(/^\/v[\d.]+\//, "");
    params = Object.fromEntries(Array.from(nextUrl.searchParams.entries()).filter(([key]) => key !== "access_token"));
  }
  return { ok: true, rows };
}

// ------------------------------------------------- Tracking Hub v2 (2 Oct 2026)

/**
 * Events the dataset received: this week vs the week before, and the last
 * 24 hours vs the 24 before (Data Sources "Events (7d)" and "Recent Events").
 * Meta returns hourly buckets with a start_time.
 */
export async function datasetEventStats(pixelId: string, token: string) {
  const now = Date.now();
  const start = Math.floor((now - 14 * 86_400_000) / 1000);
  const result = await graphGet<{ data?: Array<{ start_time?: string; data?: Array<{ value: string; count: number }> }> }>(`${pixelId}/stats`, token, { aggregation: "event", start_time: String(start) });
  if (!result.ok) return { ok: false as const, message: result.message };
  const bucket = () => ({} as Record<string, number>);
  const counts7d = bucket(); const prev7d = bucket(); const counts24h = bucket(); const prev24h = bucket();
  for (const row of result.data.data ?? []) {
    const at = row.start_time ? Date.parse(row.start_time) : now;
    const age = now - at;
    for (const item of row.data ?? []) {
      const add = (target: Record<string, number>) => { target[item.value] = (target[item.value] ?? 0) + Number(item.count || 0); };
      if (age <= 7 * 86_400_000) add(counts7d); else add(prev7d);
      if (age <= 86_400_000) add(counts24h); else if (age <= 2 * 86_400_000) add(prev24h);
    }
  }
  return { ok: true as const, counts7d, prev7d, counts24h, prev24h };
}

/**
 * Event Match Quality from Meta's Dataset Quality API. Not every token or
 * dataset can read it; then null is returned and the page says so.
 */
export async function datasetQuality(pixelId: string, token: string): Promise<Record<string, number> | null> {
  const result = await graphGet<{ web?: Array<{ event_name?: string; event_match_quality?: { composite_score?: number } }> }>("dataset_quality", token, {
    dataset_id: pixelId, fields: "web{event_name,event_match_quality{composite_score}}"
  });
  if (!result.ok) return null;
  const scores: Record<string, number> = {};
  for (const row of result.data.web ?? []) {
    const score = row.event_match_quality?.composite_score;
    if (row.event_name && typeof score === "number") scores[row.event_name] = Math.round(score * 10) / 10;
  }
  return Object.keys(scores).length ? scores : null;
}

export type AdDay = CampaignDay & { adsetId: string; adsetName: string; adId: string; adName: string; linkClicks: number; impressions: number; landingPageViews: number };

/** Purchases Meta attributes to each AD per day (Reconciliation views). */
export async function adPurchases(adAccountId: string, token: string, since: string, until: string): Promise<{ ok: true; rows: AdDay[] } | { ok: false; message: string }> {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  const rows: AdDay[] = [];
  let path = `${account}/insights`;
  let params: Record<string, string> = {
    level: "ad", time_increment: "1", limit: "500",
    fields: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,actions,action_values,date_start,inline_link_clicks,impressions",
    time_range: JSON.stringify({ since, until })
  };
  for (let page = 0; page < 40; page += 1) {
    const result = await graphGet<{ data?: any[]; paging?: { next?: string } }>(path, token, params);
    if (!result.ok) return { ok: false, message: result.message };
    for (const row of result.data.data ?? []) {
      rows.push({
        day: row.date_start, campaignId: String(row.campaign_id), campaignName: String(row.campaign_name ?? ""),
        adsetId: String(row.adset_id ?? ""), adsetName: String(row.adset_name ?? ""), adId: String(row.ad_id), adName: String(row.ad_name ?? ""),
        purchases: pickAction(row.actions), purchaseValue: pickAction(row.action_values), spend: Number(row.spend) || 0,
        // CPC on the Weekly Check-up (Bright, 5 Nov 2026).
        linkClicks: Number(row.inline_link_clicks) || 0, impressions: Number(row.impressions) || 0,
        // Funnel (Bright, 15 Nov 2026): people whose page actually loaded after the click.
        landingPageViews: Number(((row.actions ?? []) as Array<{ action_type: string; value: string }>).find((a) => a.action_type === "landing_page_view")?.value) || 0
      });
    }
    const next = result.data.paging?.next;
    if (!next) break;
    const nextUrl = new URL(next);
    path = nextUrl.pathname.replace(/^\/v[\d.]+\//, "");
    params = Object.fromEntries(Array.from(nextUrl.searchParams.entries()).filter(([key]) => key !== "access_token"));
  }
  return { ok: true, rows };
}

/** Objective, status and dates of an ad account's campaigns. */
export async function campaignInfo(adAccountId: string, token: string) {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  const result = await graphGet<{ data?: Array<{ id: string; name?: string; objective?: string; effective_status?: string; start_time?: string; stop_time?: string }> }>(`${account}/campaigns`, token, {
    fields: "id,name,objective,effective_status,start_time,stop_time", limit: "500"
  });
  if (!result.ok) return { ok: false as const, message: result.message };
  return { ok: true as const, rows: result.data.data ?? [] };
}

/**
 * Which campaigns of an ad account are delivering RIGHT NOW (Bright, 5 Nov
 * 2026): the campaigns of its ACTIVE ads. An ad is only ACTIVE when its ad set
 * and campaign are on too, while a campaign stays "ACTIVE" at its own level
 * with every ad set paused. One cheap call per account (asking each campaign
 * for its ads made Meta answer 500).
 */
/** Campaigns with an ad delivering right now (ids), and those ads (adIds). */
export async function deliveringCampaigns(adAccountId: string, token: string): Promise<{ ok: true; ids: Set<string>; adIds: Set<string> } | { ok: false; message: string }> {
  // Big pages make Meta fail on large accounts (15 Nov 2026: 40 campaigns
  // "could not be checked"): ask 100 at a time, then once more with 25.
  const first = await deliveringCampaignsPaged(adAccountId, token, 100);
  return first.ok ? first : deliveringCampaignsPaged(adAccountId, token, 25);
}

async function deliveringCampaignsPaged(adAccountId: string, token: string, pageSize: number): Promise<{ ok: true; ids: Set<string>; adIds: Set<string> } | { ok: false; message: string }> {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  const ids = new Set<string>();
  const adIds = new Set<string>();
  let path = `${account}/ads`;
  let params: Record<string, string> = { fields: "id,campaign_id", effective_status: JSON.stringify(["ACTIVE"]), limit: String(pageSize) };
  for (let page = 0; page < 200; page += 1) {
    const result = await graphGet<{ data?: Array<{ id?: string; campaign_id?: string }>; paging?: { next?: string } }>(path, token, params);
    if (!result.ok) return { ok: false, message: result.message };
    for (const ad of result.data.data ?? []) {
      if (ad.campaign_id) ids.add(String(ad.campaign_id));
      if (ad.id) adIds.add(String(ad.id));
    }
    const next = result.data.paging?.next;
    if (!next) break;
    const nextUrl = new URL(next);
    path = nextUrl.pathname.replace(/^\/v[\d.]+\//, "");
    params = Object.fromEntries(Array.from(nextUrl.searchParams.entries()).filter(([key]) => key !== "access_token"));
  }
  return { ok: true, ids, adIds };
}

/** Details for just these campaigns, instead of every campaign the account ever had. */
export async function campaignsByIds(ids: string[], token: string) {
  const rows: Array<{ id: string; name?: string; objective?: string; effective_status?: string; start_time?: string; stop_time?: string }> = [];
  const looked = await graphEach<{ id: string; name?: string; objective?: string; effective_status?: string; start_time?: string; stop_time?: string }>(ids, token, "id,name,objective,effective_status,start_time,stop_time");
  if (!looked.ok) return { ok: false as const, message: looked.message };
  for (const result of looked.results.values()) if (result.ok) rows.push(result.data);
  return { ok: true as const, rows };
}

/**
 * "Scan Website": load a page and find the Meta Pixel ids it starts
 * (fbq('init', '...')) and whether a Protohub order form is embedded. Only
 * what is in the page's HTML - a Pixel added later by a tag manager is not
 * visible here, so "not found" is reported as such, never as "no Pixel".
 */
export async function scanPage(url: string) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const response = await fetch(url, { headers: { "User-Agent": "ProtohubTrackingHub/1.0 (+scan)" }, signal: controller.signal, redirect: "follow" });
    clearTimeout(timer);
    const html = (await response.text()).slice(0, 2_000_000);
    const pixels = new Set<string>();
    for (const match of html.matchAll(/fbq\(\s*['"]init['"]\s*,\s*['"](\d{8,25})['"]/g)) pixels.add(match[1]);
    for (const match of html.matchAll(/facebook\.com\/tr\?id=(\d{8,25})/g)) pixels.add(match[1]);
    const usesTagManager = /googletagmanager\.com\/gtm\.js/.test(html);
    return {
      url, ok: response.ok, status: response.status,
      pixels: Array.from(pixels),
      protohubForm: /ordo-order-embed|#\/order-form\/embed/.test(html),
      purchaseOnPage: /fbq\(\s*['"]track['"]\s*,\s*['"]Purchase['"]/.test(html),
      usesTagManager
    };
  } catch (error: any) {
    return { url, ok: false, status: 0, pixels: [] as string[], protohubForm: false, purchaseOnPage: false, usesTagManager: false, error: error?.name === "AbortError" ? "The page took too long to load." : (error?.message ?? "Could not load the page.") };
  }
}

// ------------------------------------------------- Meta Business connections
// (Bright, 2 Oct 2026) Connect a business once, then find its Pixels and ad
// accounts. A Pixel or ad account the System User has not been given shows as
// "no access" - Meta lists it for the business but the token cannot use it.

async function graphAll<T>(path: string, token: string, params: Record<string, string>, max = 500): Promise<GraphResult<T[]>> {
  const rows: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20 && rows.length < max; page += 1) {
    const result = await graphGet<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(path, token, { ...params, limit: "100", ...(after ? { after } : {}) });
    if (!result.ok) return result;
    rows.push(...(result.data.data ?? []));
    after = result.data.paging?.next ? result.data.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return { ok: true, data: rows };
}

/** Who the token belongs to (the System User) and the businesses it can see. */
export async function metaWhoAmI(token: string) {
  const me = await graphGet<{ id: string; name?: string }>("me", token, { fields: "id,name" });
  if (!me.ok) return { ok: false as const, message: me.message, status: me.status };
  const businesses = await graphAll<{ id: string; name?: string }>("me/businesses", token, { fields: "id,name" });
  return {
    ok: true as const, userId: me.data.id, userName: me.data.name ?? null,
    businesses: businesses.ok ? businesses.data.map((row) => ({ id: row.id, name: row.name ?? "" })) : [],
    businessesError: businesses.ok ? null : businesses.message
  };
}

/**
 * Is this ID a Meta Business (portfolio)? Asks for a field only a business
 * has; if that fails but the ID has a name, it is something else (often the
 * System User's own ID, shown on the System Users page) and we say so.
 */
export async function metaBusiness(businessId: string, token: string) {
  const result = await graphGet<{ id: string; name?: string }>(businessId, token, { fields: "id,name,verification_status" });
  if (result.ok) return { ok: true as const, id: result.data.id, name: result.data.name ?? "" };
  const other = await graphGet<{ id: string; name?: string }>(businessId, token, { fields: "id,name" });
  if (other.ok) return { ok: false as const, notBusiness: true as const, name: other.data.name ?? "", message: `That ID belongs to "${other.data.name ?? "another Meta object"}", not a business.` };
  return { ok: false as const, notBusiness: false as const, name: "", message: result.message };
}

export type DiscoveredPixel = { id: string; name: string; lastFiredAt: string | null; hasAccess: boolean; owned: boolean };
export type DiscoveredAdAccount = { accountId: string; name: string; currency: string | null; timezone: string | null; status: number | null; hasAccess: boolean };

export type ListResult = { ok: true; count: number } | { ok: false; message: string };

/** The business's Pixels / datasets (owned and shared with it), and whether the token can use each. */
export async function discoverPixels(businessId: string, token: string): Promise<{ ok: true; pixels: DiscoveredPixel[]; lists: { owned: ListResult; shared: ListResult } } | { ok: false; message: string }> {
  const fields = "id,name,last_fired_time";
  const [owned, client] = await Promise.all([graphAll<any>(`${businessId}/owned_pixels`, token, { fields }), graphAll<any>(`${businessId}/client_pixels`, token, { fields })]);
  if (!owned.ok && !client.ok) return { ok: false, message: owned.message };
  const byId = new Map<string, DiscoveredPixel>();
  for (const [rows, isOwned] of [[owned.ok ? owned.data : [], true], [client.ok ? client.data : [], false]] as Array<[any[], boolean]>) {
    for (const row of rows) if (row?.id && !byId.has(String(row.id))) byId.set(String(row.id), { id: String(row.id), name: row.name ?? "", lastFiredAt: row.last_fired_time ?? null, hasAccess: false, owned: isOwned });
  }
  // Access = the token can read the Pixel itself (it has been given to the System User).
  for (const pixel of byId.values()) {
    const check = await graphGet<{ id: string }>(pixel.id, token, { fields: "id" });
    pixel.hasAccess = check.ok;
  }
  const list = (result: GraphResult<any[]>): ListResult => (result.ok ? { ok: true, count: result.data.length } : { ok: false, message: result.message });
  return { ok: true, pixels: Array.from(byId.values()), lists: { owned: list(owned), shared: list(client) } };
}

/**
 * The business's ad accounts from Meta's three lists - owned by the business,
 * shared with it by another owner, given to the System User - each reported
 * on its own (count, or Meta's refusal), so "none" is only said when all
 * three were read and are empty.
 */
export async function discoverAdAccounts(businessId: string, token: string): Promise<{ ok: true; accounts: DiscoveredAdAccount[]; lists: { owned: ListResult; shared: ListResult; assigned: ListResult } } | { ok: false; message: string }> {
  const fields = "account_id,name,currency,timezone_name,account_status";
  const [owned, client, mine] = await Promise.all([
    graphAll<any>(`${businessId}/owned_ad_accounts`, token, { fields }), graphAll<any>(`${businessId}/client_ad_accounts`, token, { fields }), graphAll<any>("me/adaccounts", token, { fields })
  ]);
  if (!owned.ok && !client.ok && !mine.ok) return { ok: false, message: owned.message };
  const assigned = new Set((mine.ok ? mine.data : []).map((row) => String(row.account_id)));
  const byId = new Map<string, DiscoveredAdAccount>();
  for (const row of [...(owned.ok ? owned.data : []), ...(client.ok ? client.data : []), ...(mine.ok ? mine.data : [])]) {
    const id = String(row?.account_id ?? "");
    if (!id || byId.has(id)) continue;
    byId.set(id, { accountId: id, name: row.name ?? "", currency: row.currency ?? null, timezone: row.timezone_name ?? null, status: typeof row.account_status === "number" ? row.account_status : null, hasAccess: assigned.has(id) });
  }
  const list = (result: GraphResult<any[]>): ListResult => (result.ok ? { ok: true, count: result.data.length } : { ok: false, message: result.message });
  return { ok: true, accounts: Array.from(byId.values()), lists: { owned: list(owned), shared: list(client), assigned: list(mine) } };
}

/**
 * The Pixel an ad set optimises on (its promoted_object), for sending a sale
 * to that one Pixel only. Read at order time, so it gives up after 2.5s.
 */
export async function adsetPixel(adsetId: string, token: string): Promise<{ ok: true; pixelId: string | null; campaignId: string | null; accountId: string | null } | { ok: false; message: string }> {
  const url = new URL(`${GRAPH}/${encodeURIComponent(adsetId)}`);
  url.searchParams.set("fields", "promoted_object,campaign_id,account_id");
  url.searchParams.set("access_token", token);
  try {
    const response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(2500) });
    const json: any = await response.json().catch(() => ({}));
    if (!response.ok || json?.error) return { ok: false, message: json?.error?.message || `Meta returned HTTP ${response.status}` };
    const pixel = json?.promoted_object?.pixel_id;
    return { ok: true, pixelId: pixel ? String(pixel) : null, campaignId: json?.campaign_id ? String(json.campaign_id) : null, accountId: json?.account_id ? String(json.account_id) : null };
  } catch (error: any) {
    return { ok: false, message: error?.message ?? "Could not reach Meta." };
  }
}

/** Every ad set in an account with the Pixel it optimises on (Refresh Data warms the one-Pixel cache). */
export async function accountAdsetPixels(adAccountId: string, token: string) {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  // Names and status too (11 Nov 2026): the Pixel picker shows each Pixel's ad sets.
  const result = await graphAll<{ id: string; name?: string; campaign_id?: string; campaign?: { name?: string }; effective_status?: string; promoted_object?: { pixel_id?: string } }>(`${account}/adsets`, token, {
    fields: "id,name,campaign_id,campaign{name},effective_status,promoted_object"
  }, 2000);
  if (!result.ok) return { ok: false as const, message: result.message };
  return { ok: true as const, rows: result.data.map((row) => ({
    adsetId: String(row.id), campaignId: row.campaign_id ? String(row.campaign_id) : null, pixelId: row.promoted_object?.pixel_id ? String(row.promoted_object.pixel_id) : null,
    name: row.name ?? null, campaignName: row.campaign?.name ?? null, status: row.effective_status ?? null
  })) };
}

// ------------------------------------------------- Since Start (8 Oct 2026)

export type AdLifetime = {
  campaignId: string; campaignName: string; adsetId: string; adsetName: string; adId: string; adName: string;
  firstDay: string | null; lastDay: string | null;
  spend: number; impressions: number; linkClicks: number; video3s: number; thruplays: number; purchases: number;
};

const actionCount = (rows: Array<{ action_type: string; value: string }> | undefined, type: string) => Number((rows ?? []).find((row) => row.action_type === type)?.value) || 0;

/**
 * Each ad's numbers over its WHOLE life (date_preset=maximum), for just these
 * campaigns. Hook rate = 3-second plays ("video_view") ÷ impressions; hold
 * rate = ThruPlays ÷ 3-second plays.
 */
export async function adLifetime(adAccountId: string, token: string, campaignIds: string[]): Promise<{ ok: true; rows: AdLifetime[] } | { ok: false; message: string }> {
  const account = adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
  const rows: AdLifetime[] = [];
  const unique = Array.from(new Set(campaignIds.filter(Boolean)));
  for (let i = 0; i < unique.length; i += 50) {
    let path = `${account}/insights`;
    let params: Record<string, string> = {
      level: "ad", date_preset: "maximum", limit: "500",
      fields: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,inline_link_clicks,actions,video_thruplay_watched_actions,date_start,date_stop",
      filtering: JSON.stringify([{ field: "campaign.id", operator: "IN", value: unique.slice(i, i + 50) }])
    };
    for (let page = 0; page < 40; page += 1) {
      const result = await graphGet<{ data?: any[]; paging?: { next?: string } }>(path, token, params);
      if (!result.ok) return { ok: false, message: result.message };
      for (const row of result.data.data ?? []) {
        rows.push({
          campaignId: String(row.campaign_id), campaignName: String(row.campaign_name ?? ""), adsetId: String(row.adset_id ?? ""), adsetName: String(row.adset_name ?? ""),
          adId: String(row.ad_id), adName: String(row.ad_name ?? ""), firstDay: row.date_start ?? null, lastDay: row.date_stop ?? null,
          spend: Number(row.spend) || 0, impressions: Number(row.impressions) || 0, linkClicks: Number(row.inline_link_clicks) || 0,
          video3s: actionCount(row.actions, "video_view"), thruplays: actionCount(row.video_thruplay_watched_actions, "video_view"), purchases: pickAction(row.actions)
        });
      }
      const next = result.data.paging?.next;
      if (!next) break;
      const nextUrl = new URL(next);
      path = nextUrl.pathname.replace(/^\/v[\d.]+\//, "");
      params = Object.fromEntries(Array.from(nextUrl.searchParams.entries()).filter(([key]) => key !== "access_token"));
    }
  }
  return { ok: true, rows };
}

// ------------------------------------------- Pixel → ad accounts (11 Nov 2026)

export type PixelAdAccount = { accountId: string; name: string; owner: boolean };
/** The ad accounts a Pixel is shared with (in this business) and the one that owns it, if any. */
export async function pixelAdAccounts(pixelId: string, businessId: string | null, token: string): Promise<{ ok: true; accounts: PixelAdAccount[] } | { ok: false; message: string }> {
  const out = new Map<string, PixelAdAccount>();
  const owner = await graphGet<{ owner_ad_account?: { account_id?: string; name?: string } }>(pixelId, token, { fields: "owner_ad_account{account_id,name}" });
  if (owner.ok && owner.data.owner_ad_account?.account_id) {
    const row = owner.data.owner_ad_account;
    out.set(String(row.account_id), { accountId: String(row.account_id), name: row.name ?? "", owner: true });
  }
  let shared: GraphResult<Array<{ account_id?: string; id?: string; name?: string }>> | null = null;
  if (businessId) {
    shared = await graphAll<{ account_id?: string; id?: string; name?: string }>(`${pixelId}/shared_accounts`, token, { business: businessId, fields: "account_id,name" });
    if (shared.ok) for (const row of shared.data) {
      const id = String(row.account_id ?? String(row.id ?? "").replace(/^act_/, ""));
      if (id && !out.has(id)) out.set(id, { accountId: id, name: row.name ?? "", owner: false });
    }
  }
  if (!owner.ok && (!shared || !shared.ok)) return { ok: false, message: owner.message };
  return { ok: true, accounts: [...out.values()] };
}


/**
 * An ad account's money: prepaid balance (funding source words), spending
 * limit and spent so far, and whether Meta stopped it for an unpaid bill
 * (Bright, 12 Nov 2026: low funds alert). Money fields are in kobo.
 */
export async function adAccountFunds(adAccountId: string, token: string) {
  const id = String(adAccountId).replace(/^act_/, "");
  return graphGet<{
    id: string; name?: string; currency?: string; is_prepay_account?: boolean; account_status?: number; disable_reason?: number;
    balance?: string; amount_spent?: string; spend_cap?: string; funding_source_details?: { id?: string; display_string?: string; type?: number } | null;
  }>(`act_${id}`, token, { fields: "name,currency,is_prepay_account,account_status,disable_reason,balance,amount_spent,spend_cap,funding_source_details" });
}

/**
 * How many campaigns are really running: campaigns with at least one ad that
 * is DELIVERING (the ad, its ad set and its campaign all switched on - Meta's
 * ad effective_status ACTIVE). Bright, 25 Nov 2026: counting campaigns marked
 * ACTIVE was wrong - a campaign stays ACTIVE when its ad sets or ads are
 * switched off. Each ad's status is checked here too, never trusting the
 * filter alone. At most 5 pages of 500 ads.
 */
export async function activeCampaignCount(adAccountId: string, token: string) {
  const id = String(adAccountId).replace(/^act_/, "");
  const live = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = await graphGet<{ data?: Array<{ id: string; campaign_id?: string; effective_status?: string }>; paging?: { cursors?: { after?: string }; next?: string } }>(
      `act_${id}/ads`, token, {
        fields: "campaign_id,effective_status", limit: "500",
        filtering: JSON.stringify([{ field: "effective_status", operator: "IN", value: ["ACTIVE"] }]),
        ...(after ? { after } : {})
      });
    if (!result.ok) return { ok: false as const, message: result.message };
    for (const ad of result.data.data ?? []) if (ad.effective_status === "ACTIVE" && ad.campaign_id) live.add(String(ad.campaign_id));
    after = result.data.paging?.next ? result.data.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return { ok: true as const, count: live.size };
}

/**
 * The account's most recent successful top-up (Bright, 19 Nov 2026: "last real
 * time it was funded"). Meta logs every "Add funds" payment as an activity
 * `funding_event_successful` with its time and amount. Newest first; `since`
 * (unix seconds) skips history already read. At most 5 pages of 100.
 */
export async function lastFundingEvent(adAccountId: string, token: string, since?: number) {
  const id = String(adAccountId).replace(/^act_/, "");
  const params: Record<string, string> = { fields: "event_type,event_time,extra_data", limit: "100" };
  if (since) params.since = String(since);
  let after: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = await graphGet<{ data?: Array<{ event_type?: string; event_time?: string; extra_data?: string }>; paging?: { cursors?: { after?: string }; next?: string } }>(
      `act_${id}/activities`, token, { ...params, ...(after ? { after } : {}) });
    if (!result.ok) return { ok: false as const, message: result.message };
    const hit = (result.data.data ?? []).find((row) => row.event_type === "funding_event_successful");
    if (hit) return { ok: true as const, event: { time: String(hit.event_time ?? ""), extraData: hit.extra_data ?? null } };
    after = result.data.paging?.next ? result.data.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return { ok: true as const, event: null };
}

/**
 * Each ad's destination link (Bright, 15 Nov 2026: tell an ad's product from
 * its landing page). One call per ad; an ad Meta shows no link for gets null.
 */
export async function adLinks(adIds: string[], token: string): Promise<{ ok: true; links: Map<string, string | null> } | { ok: false; message: string }> {
  const links = new Map<string, string | null>();
  const fields = "creative{object_story_spec,asset_feed_spec,link_url,object_url,template_url}";
  const pick = (value: unknown, out: string[]) => {
    if (typeof value === "string") { if (/^https?:\/\//i.test(value)) out.push(value); return; }
    if (Array.isArray(value)) { for (const v of value) pick(v, out); return; }
    if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (/link|url|website/i.test(k) || typeof v === "object") pick(v, out);
  };
  const looked = await graphEach<{ creative?: unknown }>(adIds, token, fields);
  if (!looked.ok) return { ok: false, message: looked.message };
  for (const [id, result] of looked.results) {
    // Meta says the ad isn't there (deleted / no access): no link, so it isn't asked again for 14 days.
    // Any other failure (network, rate limit): left out, so the next run tries it again.
    if (!result.ok) { if (result.status === 400 || result.status === 404) links.set(id, null); continue; }
    const found: string[] = [];
    pick(result.data.creative, found);
    // The first link that isn't Facebook's own (image/video files live on fbcdn).
    links.set(id, found.find((url) => !/fbcdn|facebook\.com|fb\.me|instagram\.com/i.test(url)) ?? null);
  }
  return { ok: true, links };
}
