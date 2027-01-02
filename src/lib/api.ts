// ProtoHub API client
// All requests go through `request()` which attaches the Bearer token
// and auto-refreshes if the token has expired (401).

import { setEmailBrand } from "./email-brand-store";
import { restoreSharedPictures } from "./shared-pictures";
import type { LateSendWeek } from "../components/WeeklyReportParts";
import type { MissingFeeDetail } from "../pages/weekly-report-model";
import { recordFailedRequest } from "./error-recorder";
import { auth, type AuthSessionSnapshot } from "./auth";
import { fetchWithApiFailover, getApiBaseCandidates } from "./backend-origin";
// Leave-page beacons go straight to the server, not through Vercel (25 Dec 2026).
const publicApiBase = () => getApiBaseCandidates()[0] ?? "";
import { snakeToCamel } from "./normalize";
import { expandCompactResponse } from "./compact-rows";
const TRANSIENT_RETRYABLE_STATUSES = new Set([502, 503, 504]);
const TRANSIENT_GET_RETRY_LIMIT = 2;
const PRE_REQUEST_REFRESH_SKEW_MS = 5 * 60 * 1000;
const BACKGROUND_REFRESH_SKEW_MS = 10 * 60 * 1000;
const AUTH_REFRESH_LOCK_KEY = "protohub.authRefreshLock";
const AUTH_REFRESH_LOCK_TTL_MS = 15_000;
const AUTH_REFRESH_LOCK_WAIT_MS = 12_000;
const AUTH_REFRESH_LOCK_POLL_MS = 250;
const INVALID_REFRESH_GRACE_MS = 90_000;
const REFRESH_LOCK_OWNER = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export type AuthRefreshResult =
  | { ok: true }
  | {
      ok: false;
      reason: "missing" | "invalid" | "transient";
      session: AuthSessionSnapshot;
      status?: number;
      message?: string;
      /** The refresh request got no answer at all (connection, not the login). */
      noAnswer?: boolean;
    };

let refreshInFlight: Promise<AuthRefreshResult> | null = null;

export type BranchWorkspace = {
  id: string;
  countryCode: string;
  countryName: string;
  name: string;
  stateOrRegion?: string | null;
  city?: string | null;
  currency: string;
  active: boolean;
  createdAt: string;
  /** The branch this person opens when their device has none saved. */
  isDefault?: boolean;
};

const toSnakeKey = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

const normalizeBooleanMapKeys = (value: unknown): Record<string, boolean> => {
  const out: Record<string, boolean> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[toSnakeKey(key)] = !!entry;
  }
  return out;
};

const normalizeTemplateMapKeys = <T extends Record<string, unknown>>(value: unknown): Record<string, T> => {
  const out: Record<string, T> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry && typeof entry === "object") {
      out[toSnakeKey(key)] = entry as T;
    }
  }
  return out;
};

const normalizeEmailSettingsResponse = (value: any) => ({
  ...value,
  triggers: normalizeBooleanMapKeys(value?.triggers),
  templates: normalizeTemplateMapKeys<{ subject: string; body: string }>(value?.templates)
});

const normalizeSmsSettingsResponse = (value: any) => ({
  ...value,
  triggers: normalizeBooleanMapKeys(value?.triggers),
  templates: normalizeTemplateMapKeys<{ body: string }>(value?.templates)
});

const normalizeWhatsappSettingsResponse = (value: any) => ({
  ...value,
  assistantOutcomeAutofillEnabled: value?.assistantOutcomeAutofillEnabled !== false && value?.assistant_outcome_autofill_enabled !== false,
  triggers: normalizeBooleanMapKeys(value?.triggers),
  templates: normalizeTemplateMapKeys<{ body: string }>(value?.templates)
});

class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
    // Every failed request is remembered as an error for the message box (offline, session, server).
    rememberErrorMessage(message);
  }
}

// ── Plain-words errors (Bright, 26 Nov 2026) ───────────────
// "Always give them an error message instead of silent - this will teach them
// why it didn't proceed and what to do." The server already rewrites database
// texts (backend lib/friendly-error.ts); these cover what reaches the app
// another way: form-check messages keyed by a code field name, and any raw
// technical text that still slips through.

// Names people see on screen for common form fields (code name -> screen name).
const FIELD_SCREEN_NAMES: Record<string, string> = {
  outcomecode: "What happened", customoutcome: "Reason", outcomenote: "Note", nextactionat: "Call-back date",
  customerreached: "Did you speak to the customer", channel: "Call or WhatsApp", phone: "Phone number",
  whatsapp: "WhatsApp number", customer: "Customer name", customername: "Customer name", amount: "Amount",
  quantity: "Quantity", qty: "Quantity", productid: "Product", agentid: "Delivery agent", assignedrepid: "Sales rep",
  repid: "Sales rep", state: "State", city: "Town", address: "Address", deliveryfee: "Delivery fee",
  logisticscost: "Delivery fee", amountremitted: "Amount sent", email: "Email", password: "Password",
  name: "Name", date: "Date", status: "Status", reason: "Reason", note: "Note", notes: "Note", role: "Role"
};

/** "nextActionAt" / "next_action_at" -> "Call-back date" (or "Next action at" when not listed). */
function fieldName(key: string) {
  const known = FIELD_SCREEN_NAMES[key.replace(/[_-]/g, "").toLowerCase()];
  if (known) return known;
  const words = key.replace(/Id$/, "").replace(/_id$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "A box on the form";
}

/**
 * One form-check message in plain words: what is wrong with which box, and
 * what to do. A full sentence the server wrote for people stands on its own.
 */
export function plainFieldMessage(key: string, message: string) {
  const text = message.trim();
  const field = fieldName(key);
  if (/^required$/i.test(text) || /received (null|undefined)$/i.test(text)) return `"${field}" is empty. Fill it in, then save again.`;
  const expected = text.match(/^Expected (\w+), received (\w+)$/i);
  if (expected) {
    if (/integer/i.test(expected[1])) return `"${field}" must be a whole number, like 3 (not 2.5). Change it, then save again.`;
    if (/number|bigint/i.test(expected[1])) return `"${field}" must be a number. Type numbers only, with no commas, spaces or ₦ sign (write 5000, not 5,000).`;
    if (/boolean/i.test(expected[1])) return `"${field}" needs a Yes or No. Tap one, then save again.`;
    if (/date/i.test(expected[1])) return `"${field}" needs a date. Pick it from the calendar, then save again.`;
    return `"${field}" is not filled in properly. Check it, then save again.`;
  }
  const choice = text.match(/^Invalid enum value\. Expected (.+), received '([^']*)'$/i);
  if (choice) return `"${field}": "${choice[2]}" is not one of the options. Pick one from the list, then save again.`;
  if (/^String must contain at least \d+ character/i.test(text)) return `"${field}" is empty or too short. Write a bit more, then save again.`;
  const tooLong = text.match(/^String must contain at most (\d+) character/i);
  if (tooLong) return `"${field}" is too long. Keep it under ${tooLong[1]} letters, then save again.`;
  const min = text.match(/^Number must be greater than (or equal to )?(-?[\d.]+)/i);
  if (min) return `"${field}" must be ${min[1] ? "at least" : "more than"} ${min[2]}. Change it, then save again.`;
  const max = text.match(/^Number must be less than (or equal to )?(-?[\d.]+)/i);
  if (max) return `"${field}" must be ${max[1] ? "at most" : "less than"} ${max[2]}. Change it, then save again.`;
  if (/^Expected integer/i.test(text)) return `"${field}" must be a whole number, like 3 (not 2.5). Change it, then save again.`;
  if (/^Invalid email$/i.test(text)) return `"${field}" is not a proper email address. It should look like name@gmail.com.`;
  if (/^Invalid (date|datetime)$/i.test(text)) return `"${field}" is not a proper date. Pick it again from the calendar.`;
  if (/^Invalid (url)$/i.test(text)) return `"${field}" is not a proper web link. It should start with https://`;
  if (/^Invalid( input| uuid)?$/i.test(text)) return `"${field}" is not filled in properly. Check it, then save again.`;
  // A sentence the server wrote for people (starts with a capital, 4+ words): no code name in front.
  if (/^[A-Z"“]/.test(text) && text.split(/\s+/).length >= 4) return text;
  return `"${field}": ${text}`;
}

const TECHNICAL_TEXT = /violates (check|not-null|unique|foreign key) constraint|relation "[^"]+"|column "[^"]+"|invalid input (syntax|value) for|duplicate key value|PGRST\d{3}|schema cache|Cannot read propert(y|ies) of (undefined|null)|^[\w$.]+ is not (a function|defined)$|^(TypeError|ReferenceError|SyntaxError)\b|^Internal server error\.?$/i;

/** Any raw technical text that still reaches the app, in plain words. */
export function plainErrorMessage(message: string) {
  return TECHNICAL_TEXT.test(message)
    ? "Not saved. Something broke on our side. You did nothing wrong. Try once more. If it happens again, tap Report a Bug so we can fix it."
    : message;
}

/** When the server gave no message of its own: plain words by the kind of failure. */
export function statusMessage(status: number) {
  if (status === 400 || status === 422) return "Not saved. Something on the form is not filled in properly. Check each box, then save again.";
  if (status === 401) return "You were signed out because it has been a while. Sign in again, then try once more.";
  if (status === 403) return "Your account isn't allowed to do this. If you need it for your work, ask the Owner to give you access.";
  if (status === 404) return "This can't be found. Someone may have deleted or moved it. Refresh the page.";
  if (status === 409) return "Someone else changed this while you were working. Refresh the page, then try again.";
  if (status === 413) return "Not saved. It's too big to send. Use a smaller photo or fewer files.";
  if (status === 429) return "Too many tries in a short time. Wait a minute, then try again.";
  return "Not saved. Something broke on our side. You did nothing wrong. Try once more. If it happens again, tap Report a Bug so we can fix it.";
}

// Messages of recent failed saves/loads, so the app's message box can show
// them as errors (on top of any open form, until dismissed) whatever their
// first word is. A server message like "Pick the exact date..." is an error
// to the person even though it does not start with "Failed".
const recentErrorMessages = new Map<string, number>();
function rememberErrorMessage(message: string) {
  const now = Date.now();
  recentErrorMessages.forEach((at, text) => { if (now - at > 30_000) recentErrorMessages.delete(text); });
  recentErrorMessages.set(message.trim(), now);
}
/** True when this text came from a request that failed in the last 30 seconds (it may be wrapped: "Could not save: <message>."). */
export function isRecentErrorMessage(text: string) {
  const now = Date.now();
  for (const [message, at] of recentErrorMessages) {
    if (now - at <= 30_000 && message && text.includes(message)) return true;
  }
  return false;
}

function extractErrorMessage(payload: any, fallback: string) {
  const flattenFieldErrors = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return null;
    const parts: string[] = [];
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (Array.isArray(entry)) {
        const lines = entry
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim());
        if (lines.length) parts.push(...lines.map((line) => plainFieldMessage(key, line)));
      } else if (typeof entry === "string" && entry.trim()) {
        parts.push(plainFieldMessage(key, entry));
      }
    }
    return parts.length ? parts.join("\n") : null;
  };

  const structured = [
    flattenFieldErrors(payload?.error),
    flattenFieldErrors(payload?.message),
    flattenFieldErrors(payload?.errors)
  ];
  for (const candidate of structured) {
    if (candidate) return candidate;
  }

  const direct = [
    payload?.error,
    payload?.message,
    typeof payload === "string" ? payload : null
  ];
  for (const candidate of direct) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

type AuthRefreshLock = { owner: string; expiresAt: number };

function readAuthRefreshLock(): AuthRefreshLock | null {
  try {
    const raw = localStorage.getItem(AUTH_REFRESH_LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthRefreshLock>;
    if (typeof parsed.owner !== "string" || typeof parsed.expiresAt !== "number") return null;
    return { owner: parsed.owner, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

function acquireAuthRefreshLock(): boolean {
  try {
    const now = Date.now();
    const current = readAuthRefreshLock();
    if (current && current.expiresAt > now && current.owner !== REFRESH_LOCK_OWNER) {
      return false;
    }

    localStorage.setItem(AUTH_REFRESH_LOCK_KEY, JSON.stringify({
      owner: REFRESH_LOCK_OWNER,
      expiresAt: now + AUTH_REFRESH_LOCK_TTL_MS
    }));

    return readAuthRefreshLock()?.owner === REFRESH_LOCK_OWNER;
  } catch {
    // If localStorage is unavailable, keep the app usable in this tab.
    return true;
  }
}

function releaseAuthRefreshLock() {
  try {
    const current = readAuthRefreshLock();
    if (!current || current.owner === REFRESH_LOCK_OWNER) {
      localStorage.removeItem(AUTH_REFRESH_LOCK_KEY);
    }
  } catch { /* ignore */ }
}

function authSessionChanged(accessToken: string | null, refreshToken: string | null) {
  return auth.getAccessToken() !== accessToken || auth.getRefreshToken() !== refreshToken;
}

async function waitForOtherTabRefresh(accessToken: string | null, refreshToken: string | null): Promise<boolean> {
  const deadline = Date.now() + AUTH_REFRESH_LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    if (authSessionChanged(accessToken, refreshToken)) return true;
    const lock = readAuthRefreshLock();
    if (!lock || lock.expiresAt <= Date.now() || lock.owner === REFRESH_LOCK_OWNER) return false;
    await sleep(AUTH_REFRESH_LOCK_POLL_MS);
  }
  return authSessionChanged(accessToken, refreshToken);
}

function invalidRefreshCanBeRetried(accessToken: string | null, refreshToken: string | null) {
  // Supabase refresh tokens rotate. If another tab/device refreshed first, the
  // token this tab attempted may be stale even though the browser already has a
  // newer session. Also, when the current access token still has breathing room,
  // do not kick the user out on one failed refresh - retry on the next tick.
  return authSessionChanged(accessToken, refreshToken) || !auth.isAccessTokenExpired(INVALID_REFRESH_GRACE_MS);
}

// These routes are part of starting/recovering a session, so a 401 from them
// is the actual form error (for example "Invalid email or password"), not a
// stale dashboard session that should refresh/reload the app.
const SESSION_START_ENDPOINTS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/reset-password",
  "/api/auth/refresh"
]);

// ── Spy mode: the app sets this when the Owner is viewing-as another user ──
let _spyUserId: string | null = null;
export function setApiSpyUserId(userId: string | null) {
  _spyUserId = userId;
}

// ── Preview read-only ──────────────────────────────────────
// While the Owner is previewing a role, every screen shows REAL data - which is
// the point, since an empty screen tells you nothing about layout under load.
// The risk is that clicking anything then changes a real order.
//
// Enforced here rather than by disabling buttons: there are hundreds of write
// paths and one of them would always be missed. Every non-GET goes through this
// function, so a single check covers all of them, including any added later.
let _previewReadOnly = false;
export function setApiPreviewReadOnly(readOnly: boolean) {
  _previewReadOnly = readOnly;
}
export class PreviewReadOnlyError extends Error {
  constructor() {
    super("Preview is read-only. Turn it off in the preview bar to make real changes.");
    rememberErrorMessage(this.message);
    this.name = "PreviewReadOnlyError";
  }
}

// ── When a request gets no answer at all ───────────────────
// (Bright, 2 Oct 2026: error messages must say what actually happened.)
// The browser only says "failed", so we check: is the device offline? Does
// the Protohub website itself still load? Then we say which one it was.
// Status stays 0 so callers that treat "no answer" as an outage still do.
export type NoAnswerKind = "offline" | "connection_lost" | "server_unreachable";
export const NO_ANSWER_MESSAGE: Record<NoAnswerKind, string> = {
  offline: "You're offline. Check your internet or data connection. We'll try again when you're back.",
  connection_lost: "Your internet connection dropped. Nothing was saved or lost. Try again once you're connected.",
  server_unreachable: "Your internet is working, but Protohub's server didn't answer. This is on our side. Try again in a minute."
};

async function websiteStillLoads(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), 4000) : null;
  try {
    const res = await fetch(`${window.location.origin}/?connection-check=${Date.now()}`, { method: "HEAD", cache: "no-store", signal: controller?.signal });
    return res.status > 0;
  } catch {
    return false;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export async function diagnoseNoAnswer(): Promise<NoAnswerKind> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  return (await websiteStillLoads()) ? "server_unreachable" : "connection_lost";
}

async function noAnswerError() {
  const kind = await diagnoseNoAnswer();
  return new ApiError(0, NO_ANSWER_MESSAGE[kind], kind);
}

/** True when the request got no answer (offline, dropped, or server silent). */
export function isNoAnswerError(error: unknown): boolean {
  return typeof (error as { status?: unknown })?.status === "number" && (error as { status: number }).status === 0;
}

// ── Core request helper ────────────────────────────────────
async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  retried = false,
  transientAttempt = 0
): Promise<T> {
  // Reads always pass. Auth endpoints pass too - refreshing a token or signing
  // out is not a change to the business.
  if (_previewReadOnly && method !== "GET" && !SESSION_START_ENDPOINTS.has(path) && !path.startsWith("/api/auth/")) {
    throw new PreviewReadOnlyError();
  }
  const isSessionStartEndpoint = SESSION_START_ENDPOINTS.has(path);
  let token = auth.getAccessToken();
  if (token && !isSessionStartEndpoint && auth.isAccessTokenExpiringWithin(PRE_REQUEST_REFRESH_SKEW_MS)) {
    const refresh = await refreshAuthSession();
    if (refresh.ok) {
      token = auth.getAccessToken();
    } else if (auth.isAccessTokenExpired(30_000)) {
      if (refresh.reason === "invalid" || refresh.reason === "missing") {
        if (auth.clearIfSessionMatches(refresh.session)) {
          throw new ApiError(401, "Your session expired. Please sign in again.");
        }
        token = auth.getAccessToken();
      } else {
        if (refresh.noAnswer) throw await noAnswerError();
        throw new ApiError(503, "Could not refresh your session right now. Please retry in a moment - you have not been logged out.");
      }
    }
  }
  let res: Response;
  let branchId: string | null = null;
  try {
    // This TAB's branch first (Bright, 15 Nov 2026: a Zambia tab saved into
    // Nigeria because another tab had switched the shared setting).
    const storedBranchId = readActiveBranch();
    // The initial selector uses temporary labels until /api/branches has
    // hydrated real database UUIDs. Never send a placeholder as scope.
    branchId = storedBranchId && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(storedBranchId) ? storedBranchId : null;
  } catch { /* private mode */ }
  try {
    res = await fetchWithApiFailover(path, {
      method,
      cache: "no-store", // never read from or write to HTTP cache
      headers: {
        "Content-Type": "application/json",
        ...(token && !isSessionStartEndpoint ? { Authorization: `Bearer ${token}` } : {}),
        ...(branchId && !isSessionStartEndpoint ? { "X-Branch-Id": branchId } : {}),
        ...(_spyUserId ? { "X-Spy-User-Id": _spyUserId } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    if (method === "GET" && transientAttempt < TRANSIENT_GET_RETRY_LIMIT) {
      await sleep(400 * (transientAttempt + 1));
      return request<T>(method, path, body, retried, transientAttempt + 1);
    }
    recordFailedRequest({ method, path, status: 0, message: "No answer from the server" });
    throw await noAnswerError();
  }

  if (method === "GET" && TRANSIENT_RETRYABLE_STATUSES.has(res.status) && transientAttempt < TRANSIENT_GET_RETRY_LIMIT) {
    await sleep(400 * (transientAttempt + 1));
    return request<T>(method, path, body, retried, transientAttempt + 1);
  }

  // Auto-refresh on 401 (token expired)
  if (res.status === 401 && !retried && !isSessionStartEndpoint) {
    const refreshed = await refreshAuthSession();
    if (refreshed.ok) return request<T>(method, path, body, true, transientAttempt);
    if (!auth.sessionMatches(refreshed.session)) {
      return request<T>(method, path, body, true, transientAttempt);
    }
    if (refreshed.reason === "transient") {
      if (refreshed.noAnswer) throw await noAnswerError();
      throw new ApiError(503, "Could not refresh your session right now. Please retry in a moment - you have not been logged out.");
    }
    if (refreshed.reason === "invalid" && !auth.isAccessTokenExpired(30_000)) {
      throw new ApiError(503, "Could not refresh your session right now. Please retry in a moment - you have not been logged out.");
    }
    auth.clearIfSessionMatches(refreshed.session);
    throw new ApiError(401, "Your session expired. Please sign in again.");
  }

  if (!res.ok) {
    const payload = await res.json().catch(() => ({ error: res.statusText }));
    // No message of its own (only the browser's "Bad Request" / "Not Found"): say it in plain words.
    const own = extractErrorMessage(payload, "");
    const shown = own && own !== res.statusText ? plainErrorMessage(own) : statusMessage(res.status);
    // Kept in this tab only, for a bug report to attach (error-recorder.ts).
    // ⚠️ The TECHNICAL text (payload.detail) goes to the bug report; the person sees plain words.
    recordFailedRequest({ method, path, status: res.status, message: typeof payload?.detail === "string" ? payload.detail : extractErrorMessage(payload, res.statusText || "Request failed."), requestId: res.headers.get("x-request-id") ?? undefined });
    throw new ApiError(res.status, shown, typeof payload?.code === "string" ? payload.code : undefined);
  }

  if (res.status === 204) return undefined as T;
  const json = await res.json();
  // Phase 3A: compact lists are rebuilt into the same rows before anything reads them.
  return snakeToCamel<T>(expandCompactResponse(json));
}

/**
 * Phase 3A: order and cart lists ask for the slim, compact format (slim=1).
 * The server sends it only while the Owner's "lists.slim" switch is on.
 * Open the app with ?useOldLists=1 to force the old format in this tab
 * (?useOldLists=0 clears it).
 */
const useOldLists = (() => {
  try {
    if (typeof window === "undefined") return false;
    const asked = `${window.location.search}${window.location.hash}`.match(/[?&]useOldLists=([01])/);
    if (asked?.[1] === "1") window.sessionStorage.setItem("protohub.useOldLists", "1");
    if (asked?.[1] === "0") window.sessionStorage.removeItem("protohub.useOldLists");
    return window.sessionStorage.getItem("protohub.useOldLists") === "1";
  } catch {
    return false;
  }
})();
const withSlimLists = <P extends Record<string, string>>(params: P): P =>
  params.lite === "1" && !params.id && !useOldLists ? { ...params, slim: "1" } : params;

function isTransientRefreshStatus(status: number) {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

export async function refreshAuthSession(): Promise<AuthRefreshResult> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const session = auth.getSessionSnapshot();
    const { accessToken, refreshToken } = session;
    if (!refreshToken) return { ok: false, reason: "missing", session };
    let lockAcquired = acquireAuthRefreshLock();
    if (!lockAcquired) {
      const otherTabRefreshed = await waitForOtherTabRefresh(accessToken, refreshToken);
      if (otherTabRefreshed) return { ok: true };
      lockAcquired = acquireAuthRefreshLock();
      if (!lockAcquired) {
        return { ok: false, reason: "transient", session, message: "Another browser tab is refreshing your session." };
      }
    }
    try {
      const res = await fetchWithApiFailover("/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken })
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({ error: res.statusText }));
        const reason = isTransientRefreshStatus(res.status) || invalidRefreshCanBeRetried(accessToken, refreshToken)
          ? "transient"
          : "invalid";
        return {
          ok: false,
          reason,
          session,
          status: res.status,
          message: extractErrorMessage(payload, res.statusText || "Session refresh failed.")
        };
      }
      const data = await res.json();
      if (!data?.accessToken || !data?.refreshToken) {
        return { ok: false, reason: "transient", session, message: "Session refresh response was incomplete." };
      }
      // Fetch fresh profile so role/name stay in sync
      let user = auth.getUser();
      try {
        const meRes = await fetchWithApiFailover("/api/auth/me", {
          headers: { Authorization: `Bearer ${data.accessToken}` }
        });
        if (meRes.ok) {
          const me = await meRes.json();
          if (me.user) user = snakeToCamel(me.user);
        }
      } catch { /* keep existing user if /me fails */ }
      // A login or another tab may have installed a newer session while this
      // request was in flight. Never overwrite that session with stale tokens.
      if (user && auth.sessionMatches(session)) {
        auth.save(data.accessToken, data.refreshToken, user);
      }
      return { ok: true };
    } catch (error: any) {
      return { ok: false, reason: "transient", session, message: error?.message ?? "Session refresh failed.", noAnswer: true };
    } finally {
      if (lockAcquired) releaseAuthRefreshLock();
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function ensureFreshAuthSession(skewMs = BACKGROUND_REFRESH_SKEW_MS): Promise<AuthRefreshResult> {
  if (!auth.getAccessToken()) {
    return { ok: false, reason: "missing", session: auth.getSessionSnapshot() };
  }
  if (!auth.isAccessTokenExpiringWithin(skewMs)) return { ok: true };
  return refreshAuthSession();
}

const get  = <T>(path: string)            => request<T>("GET",    path);
const post = <T>(path: string, body: unknown) => request<T>("POST",   path, body);
const put = <T>(path: string, body: unknown) => request<T>("PUT", path, body);
const patch = <T>(path: string, body: unknown) => request<T>("PATCH",  path, body);
const del  = <T>(path: string)            => request<T>("DELETE", path);

// ── Auth ──────────────────────────────────────────────────
export const authApi = {
  register: (body: { orgName: string; name: string; email: string; password: string }) =>
    post<{ message: string }>("/api/auth/register", body),

  login: (email: string, password: string) =>
    post<{ accessToken: string; refreshToken: string; user: { id: string; orgId: string; name: string; role: string; email: string; readOnly?: boolean } }>(
      "/api/auth/login", { email, password }
    ),

  me: () => get<{
    user: { id: string; orgId: string; name: string; role: string; email: string };
    cacheVersion?: number;
    branding?: { name: string; logoUrl: string };
    payroll?: { topPerformerBonusEnabled: boolean; topPerformerBonusAmount: number };
    timezone?: string;
    adminCartNotifications?: boolean;
    workingScheduleEnabled?: boolean;
    workingDays?: string[];
    workingDayStart?: string;
    workingDayEnd?: string;
    smartStockRules?: {
      demandLookbackDays: number;
      dormantDays: number;
      criticalDaysCover: number;
      watchDaysCover: number;
      lowStockThreshold: number;
    };
    adTrackingLabels?: {
      campaigns: Record<string, string>;
      creatives: Record<string, string>;
    };
    adTrackingLabelsShared?: boolean;
  }>("/api/auth/me"),
  bumpCacheVersion: () => post<{ cacheVersion: number }>("/api/auth/bump-cache-version", {}),
  updateBranding: (body: {
    name?: string;
    logoUrl?: string;
    topPerformerBonusEnabled?: boolean;
    topPerformerBonusAmount?: number;
    timezone?: string;
    adminCartNotifications?: boolean;
    workingScheduleEnabled?: boolean;
    workingDays?: string[];
    workingDayStart?: string;
    workingDayEnd?: string;
    smartStockRules?: {
      demandLookbackDays: number;
      dormantDays: number;
      criticalDaysCover: number;
      watchDaysCover: number;
      lowStockThreshold: number;
    };
  }) =>
    patch<{
      name: string;
      logoUrl: string;
      topPerformerBonusEnabled: boolean;
      topPerformerBonusAmount: number;
      timezone: string;
      adminCartNotifications: boolean;
      workingScheduleEnabled: boolean;
      workingDays: string[];
      workingDayStart: string;
      workingDayEnd: string;
      smartStockRules?: {
        demandLookbackDays: number;
        dormantDays: number;
        criticalDaysCover: number;
        watchDaysCover: number;
        lowStockThreshold: number;
      };
    }>("/api/auth/org-branding", body),
  saveAdTrackingLabels: (body: {
    campaigns?: Record<string, string>;
    creatives?: Record<string, string>;
  }) =>
    patch<{
      shared?: boolean;
      campaigns: Record<string, string>;
      creatives: Record<string, string>;
    }>("/api/auth/ad-tracking-labels", body),
  adTrackingLabels: () =>
    get<{
      shared?: boolean;
      campaigns: Record<string, string>;
      creatives: Record<string, string>;
    }>("/api/auth/ad-tracking-labels"),

  invite: (body: { name: string; email: string; phone?: string; password: string; role: string; marketingAttributionTags?: string[] }) =>
    post<{ message: string }>("/api/auth/invite", body),

  resetPassword: (email: string) =>
    post<{ message: string }>("/api/auth/reset-password", { email }),

  // userId is optional - when omitted, the backend resolves the target from
  // the Bearer token (used by the recovery flow, where we have no profile yet).
  setPassword: (passwordOrUserId: string, password?: string) =>
    post<{ message: string }>(
      "/api/auth/set-password",
      password === undefined ? { password: passwordOrUserId } : { userId: passwordOrUserId, password }
    ),
  presence: (sessionId: string) => post<{ ok: boolean; lastSeenAt: string }>("/api/auth/presence", { sessionId }),
  presenceOffline: (sessionId: string) => post<{ ok: boolean }>("/api/auth/presence/offline", { sessionId })
};

// ── Users ────────────────────────────────────────────────
export const usersApi = {
  list: () => get<any[]>("/api/users"),
  presence: () => get<{
    serverTime: string;
    activeWindowSeconds: number;
    users: Array<{ id: string; active: boolean; online: boolean; lastSeenAt?: string | null }>;
  }>("/api/users/presence"),
  update: (id: string, body: { name?: string; email?: string; phone?: string; active?: boolean }) =>
    patch<any>(`/api/users/${id}`, body),
  // Which branches one person may open. Not a second account - the same login
  // switches between them from the picker in the top bar.
  branches: (id: string) => get<UserBranchMembership[]>(`/api/users/${id}/branches`),
  setBranches: (id: string, body: { branchIds: string[]; defaultBranchId?: string | null }) =>
    put<UserBranchMembership[]>(`/api/users/${id}/branches`, body)
};

export type UserBranchMembership = {
  branchId: string;
  name: string;
  countryName: string;
  currency: string;
  /** Where this person lands when they sign in. Exactly one is true. */
  isDefault: boolean;
};

// ── Products ──────────────────────────────────────────────
/**
 * ⚠️ A ROLE THAT CANNOT SEE PRICING STILL GETS A PRODUCT SHAPE.
 *
 * The server strips `pricings` and `dedicated_handlers` outright for
 * "Inventory Manager & Logistics Operations" - correct, that role must not see
 * money - but it REMOVES the keys rather than emptying them. The client types
 * both as required arrays, so nothing forced a guard, and the first read of
 * `product.pricings.find(...)` threw
 *
 *   TypeError: Cannot read properties of undefined (reading 'find')
 *
 * which took the whole app down for that role. Normalising here fixes every
 * reader at once instead of guarding dozens of call sites, and it is the right
 * place: the shape a role is allowed to see is still a valid product shape.
 */
const normaliseProductRow = (row: any) => ({
  ...row,
  pricings: Array.isArray(row?.pricings) ? row.pricings : [],
  packages: Array.isArray(row?.packages) ? row.packages : [],
  dedicatedHandlers: Array.isArray(row?.dedicatedHandlers) ? row.dedicatedHandlers
    : Array.isArray(row?.dedicated_handlers) ? row.dedicated_handlers : []
});

export const productsApi = {
  list: async () => {
    // Repeated add-on pictures come once and are put back here (lib/shared-pictures.ts).
    const rows = await get<any[]>("/api/products?shared_pictures=1");
    return Array.isArray(rows) ? restoreSharedPictures(rows).map(normaliseProductRow) : rows;
  },
  // Every recorded unit-cost move, so a historical line can be costed at what
  // it cost THEN instead of what the product record says today.
  costChanges: () => get<{ changes: any[] }>("/api/products/cost-changes"),
  // Products & Stock "View landing page": each product's pages, from its Tracking Hub links.
  landingPages: () => get<{ pages: Array<{ productId: string; url: string; label: string }> }>("/api/products/landing-pages"),
  landingPageFrameCheck: (url: string) => get<{ blocked: string | null }>(`/api/products/landing-pages/frame-check?url=${encodeURIComponent(url)}`),
  // Public storefront view of one product, with cross-sells + free-gifts inlined.
  // Raw fetch so embed forms never inherit stale auth headers or 401 refresh logic.
  public: async (id: string) => {
    const res = await fetchWithApiFailover(`/api/public/products/${encodeURIComponent(id)}`, {
      // Stable form configuration may use the browser/proxy's short HTTP
      // cache. State-specific stock is fetched separately and submit is always
      // validated by the server, so this does not permit stale orders.
      cache: "default"
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, typeof payload?.error === "string" && payload.error.trim() ? plainErrorMessage(payload.error) : statusMessage(res.status));
    }
    const payload = snakeToCamel<{ product: any; related: any[]; media?: Record<string, string> }>(await res.json());
    const hydrateCompanionMedia = (product: any) => {
      for (const pkg of product?.packages ?? []) {
        for (const companion of pkg?.companionProducts ?? []) {
          for (const field of ["imageUrl", "videoUrl", "embedHtml"] as const) {
            const reference = companion?.mediaRefs?.[field];
            if (reference && payload.media?.[reference]) companion[field] = payload.media[reference];
          }
          delete companion.mediaRefs;
        }
      }
    };
    hydrateCompanionMedia(payload.product);
    payload.related.forEach(hydrateCompanionMedia);
    return { product: payload.product, related: payload.related };
  },
  publicPackageAvailability: async (id: string, state: string, packageSet?: string, forceStockCheck = false) => {
    const qs = new URLSearchParams({ state });
    if (packageSet?.trim()) qs.set("packageSet", packageSet.trim());
    if (forceStockCheck) qs.set("forceStockCheck", "1");
    const res = await fetchWithApiFailover(`/api/public/products/${encodeURIComponent(id)}/package-availability?${qs.toString()}`, {
      cache: "no-store"
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, typeof payload?.error === "string" && payload.error.trim() ? plainErrorMessage(payload.error) : statusMessage(res.status));
    }
    return snakeToCamel<{
      packages: Array<{
        packageId: string;
        stateAllowed: boolean;
        stockReady: boolean;
        visible: boolean;
        requiresStateStock: boolean;
      }>;
      companions?: Array<{
        packageId: string;
        companionId: string;
        productId: string;
        targetPackageId: string | null;
        stateAllowed: boolean;
        stockReady: boolean;
        visible: boolean;
        requiresStateStock: boolean;
      }>;
    }>(await res.json());
  },
  publicFreeDeliverySlots: async (id: string) => {
    const res = await fetchWithApiFailover(`/api/public/products/${encodeURIComponent(id)}/free-delivery-slots`, {
      cache: "no-store"
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, typeof payload?.error === "string" && payload.error.trim() ? plainErrorMessage(payload.error) : statusMessage(res.status));
    }
    return snakeToCamel<{
      enabled: boolean;
      limit?: number;
      claimed?: number;
      manualClaimed?: number;
      liveClaimed?: number;
      remaining?: number;
      full?: boolean;
      windowStart?: string;
      nextResetAt?: string;
      resetIntervalMinutes?: number;
    }>(await res.json());
  },
  create: (body: unknown) => post<any>("/api/products", body),
  update: (id: string, body: unknown) => patch<any>(`/api/products/${id}`, body),
  delete: (id: string) => del<void>(`/api/products/${id}`),
  resetDedicatedHandlerCounts: (id: string) => post<{ ok: true }>(`/api/products/${id}/dedicated-handlers/reset-counts`, {}),
  createPricing: (productId: string, body: unknown) => post<any>(`/api/products/${productId}/pricings`, body),
  listPackages: (productId: string) => get<any[]>(`/api/products/${productId}/packages`),
  createPackage: (productId: string, body: unknown) => post<any>(`/api/products/${productId}/packages`, body),
  updatePackage: (productId: string, pkgId: string, body: unknown) => patch<any>(`/api/products/${productId}/packages/${pkgId}`, body),
  uploadPackageImage: (dataUrl: string, filename?: string) =>
    post<{ url: string; path: string }>(`/api/products/package-images/upload`, { dataUrl, filename }),
  uploadProductVideo: (dataUrl: string, filename?: string) =>
    post<{ url: string; path: string }>(`/api/products/product-videos/upload`, { dataUrl, filename }),
  deletePricing: (productId: string, currency: string) => del<void>(`/api/products/${productId}/pricings/${currency}`),
  deletePackage: (productId: string, pkgId: string) => del<void>(`/api/products/${productId}/packages/${pkgId}`)
};

// ── Orders ────────────────────────────────────────────────
// Returned once on approval. tempPassword is never stored and never re-shown.
export type PdaLoginResult = { created: boolean; email?: string; tempPassword?: string; reason?: string };

export type PersonalDeliveryAgentRow = {
  id: string;
  agentCode: string;
  fullName: string;
  phone: string;
  whatsappPhone?: string | null;
  email?: string | null;
  state?: string | null;
  city?: string | null;
  residentialAddress?: string | null;
  photoUrl?: string | null;
  serviceAreas: string[];
  serviceRadiusKm?: number | null;
  transportMethod?: string | null;
  vehicleModel?: string | null;
  vehiclePlate?: string | null;
  accountStatus: string;
  kycStatus: string;
  trustLevel: string;
  availability: string;
  maxStockUnits?: number | null;
  maxCodExposure?: number | null;
  maxActiveOrders?: number | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
  approvedAt?: string | null;
  probationEndsAt?: string | null;
  kycExpiresAt?: string | null;
  restrictionReason?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PdaOverviewAgent = {
  id: string; agentCode: string; fullName: string; phone: string; photoUrl?: string | null;
  accountStatus: string; kycStatus: string; availability: string; state: string;
  serviceArea: string; serviceRadiusKm: number | null;
  activeOrders: number; inProgress: number;
  inventoryUnits: number; inventoryValue: number;
  codHeld: number; codOrders: number;
  /** null = no closed orders yet, which is not the same as a 0% rate. */
  performancePct: number | null;
};

export type PersonalDeliveryAgentOverview = {
  pendingMigration?: boolean;
  totals: {
    totalAgents: number;
    operational: number;
    pendingApplications: number;
    restricted: number;
    terminated: number;
    rejected: number;
    availableNow: number;
    onProbation: number;
    kycExpiringSoon: number;
    kycItemsOutstanding: number;
    guarantorsOutstanding: number;
    inventoryHeld: number;
    inventoryAvailable: number;
    inventoryOutForDelivery: number;
    inventoryUnaccounted: number;
    stockInTransit: number;
    openStockReports: number;
    codOutstanding: number;
    agentsHoldingCash: number;
    ordersWithCashOutstanding: number;
    earningsAvailable: number;
    earningsPending: number;
    ordersAssignedToday: number;
    ordersAwaitingAcceptance: number;
    dispatchesInProgress: number;
    deliveredToday: number;
    failedToday: number;
    staleOpenOrders: number;
  } | null;
  byStatus?: Record<string, number>;
  /** Real day-over-day deltas; null where yesterday had nothing to compare to. */
  comparisons?: {
    ordersAssignedDeltaPct: number | null;
    deliveredDeltaPct: number | null;
    codCollectedDeltaPct: number | null;
    successRatePct: number | null;
  };
  kycBreakdown?: { verified: number; pending: number; incomplete: number; rejected: number };
  ordersToday?: { inProgress: number; awaitingCustomer: number; readyForPickup: number; delivered: number; failed: number };
  inventory?: { totalUnits: number; totalValue: number; unaccounted: number };
  codOverview?: { collectedToday: number; outstanding: number; overdue: number };
  agents?: PdaOverviewAgent[];
  // Capabilities that do not exist yet, named so the UI can say so rather than
  // showing a zero that would read as "nothing outstanding".
  unavailable?: Record<string, string>;
};

export type PdaKycItem = {
  id: string; itemKey: string; label: string; mandatory: boolean; status: string;
  filePath?: string | null; reviewedAt?: string | null; reviewNote?: string | null;
  rejectionReason?: string | null; fileName?: string | null; fileSizeBytes?: number | null;
};

export type PdaGuarantor = {
  id: string; slot: number; guarantorType?: string | null; fullName: string;
  relationship?: string | null; phone: string; whatsappPhone?: string | null;
  address?: string | null; occupation?: string | null;
  idDocumentPath?: string | null; photoPath?: string | null; signedFormPath?: string | null;
  consentGiven: boolean; verificationStatus: string; verificationNotes?: string | null;
  verifiedAt?: string | null; callScheduledAt?: string | null;
};

export type PdaDocument = {
  id: string; documentKey: string; label: string; version: string;
  signedFilePath?: string | null; uploadedAt?: string | null; status: string;
  approvedAt?: string | null; rejectionReason?: string | null;
  fileName?: string | null; fileSizeBytes?: number | null;
  acceptance?: PdaAgreementAcceptance | null;
  content?: PdaAgreementContent | null;
};

export type PdaAgreementSection = {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
};

export type PdaAgreementContent = {
  key: string; title: string; shortTitle: string; purpose: string;
  summary: string[]; sections: PdaAgreementSection[];
  version: string; companyName: string; applicantName: string;
  reference: string; issuedOn: string; opening: string;
  declaration: string; governingLaw: string; contentHash: string;
};

export type PdaAgreementAcceptance = {
  typedName: string; acceptedAt: string; contentHash: string;
  declaration: string; companyName: string; applicantName: string;
  applicationReference: string; content: PdaAgreementContent;
};

export type PdaAgentDetail = {
  agent: PersonalDeliveryAgentRow & {
    verificationPhrase?: string | null; verificationPhraseIssuedAt?: string | null;
    applicantStatusToken?: string | null;
  };
  kycItems: PdaKycItem[];
  guarantors: PdaGuarantor[];
  documents: PdaDocument[];
  /** Every outstanding requirement. Empty means the application can be approved. */
  blockers: string[];
};

export type PdaAssignment = {
  id: string; orderId: string; agentId: string;
  assignmentStatus: string; offeredAt: string; declineReason?: string | null;
  customerContactStatus: string; lastContactAt?: string | null; customerReadyAt?: string | null;
  deliveryStatus: string; dispatchStartedAt?: string | null; expectedArrivalAt?: string | null;
  deliveredAt?: string | null; failureReason?: string | null; failureNote?: string | null;
  rescheduledTo?: string | null; rescheduleReason?: string | null; stockReserved: boolean;
  deliveryFee: number; feeStatus: string;
  amountCollected?: number | null; paymentMethod?: string | null; proofType?: string | null;
  order?: {
    id: string; customer: string; phone: string; address?: string | null; city?: string | null; state?: string | null;
    productName?: string | null; quantity?: number | null; amount: number;
  } | null;
};

export type PdaMySummary = {
  agent: {
    id: string; fullName: string; agentCode: string; accountStatus: string;
    trustLevel: string; availability: string; probationEndsAt?: string | null;
  };
  counts: {
    awaitingAcceptance: number; awaitingCustomerConfirmation: number; readyToDispatch: number;
    inProgress: number; rescheduled: number; deliveredToday: number;
  };
  /** null values mean "not built yet", never "zero" - see the route comment. */
  /** The agent's OWN money only - never any company-wide figure. */
  wallet: { available: number; pending: number; codToRemit: number };
};

export type PdaCodRow = {
  assignmentId: string; orderId: string; customer?: string | null; orderValue: number;
  amountCollected: number; paymentMethod?: string | null; deliveryFee: number;
  /** Always the FULL collected amount - never reduced by the agent's fee. */
  amountDue: number; amountRemitted: number; difference: number;
  reconciliationStatus: string; earningStatus: string; deliveredAt?: string | null;
};

export type PdaCodView = {
  position: {
    outstanding: number; pendingEarnings: number; availableEarnings: number;
    deliveredOrders: number; ordersWithCashOutstanding: number;
  };
  rows: PdaCodRow[];
  remittances: any[];
  payouts: any[];
};

export type PdaWallet = {
  codToRemit: number; ordersWithCashOutstanding: number;
  availableEarnings: number; pendingEarnings: number;
  recentPayouts: Array<{ amount: number; paid_at: string; reference?: string | null }>;
  codLimit: number | null;
};

export type PdaDispatchRow = {
  id: string; orderId: string; customer?: string | null; state?: string | null;
  productName?: string | null; orderValue: number;
  agentId: string; agentName?: string | null; agentPhone?: string | null; agentAvailability?: string | null;
  assignmentStatus: string; customerContactStatus: string; deliveryStatus: string;
  declineReason?: string | null; failureReason?: string | null;
  deliveryFee: number; expectedArrivalAt?: string | null; dispatchStartedAt?: string | null;
  deliveredAt?: string | null; rescheduledTo?: string | null; lastUpdatedAt?: string | null;
  /** Management only - a rep monitoring a delivery never receives these. */
  amountCollected?: number | null; amountRemitted?: number; reconciliationStatus?: string;
};

export type PdaCandidateView = {
  order: { id: string; customer: string; state?: string | null; productName?: string | null; quantity?: number | null; amount: number };
  candidates: Array<{ agentId: string; fullName: string; eligible: boolean; reasons: string[]; score: number }>;
};

export type PdaFeeRule = {
  id: string; scope: string; matchValue?: string | null;
  distanceMinKm?: number | null; distanceMaxKm?: number | null;
  fee: number; sameDaySurcharge: number; active: boolean; note?: string | null;
};

export type PdaIncident = {
  id: string; agent_id: string; order_id?: string | null; incident_type: string;
  severity: string; description: string; amount_at_risk: number; status: string;
  resolution?: string | null; final_decision?: string | null;
  reported_by_name?: string | null; created_at: string; resolved_at?: string | null;
};

export type PdaReportRow = {
  agentId: string; fullName: string; agentCode: string; accountStatus: string;
  trustLevel: string; state?: string | null;
  ordersOffered: number; ordersAccepted: number; ordersDeclined: number;
  /** null means no data yet - never conflate that with 0%. */
  acceptanceRatePct: number | null;
  delivered: number; failed: number; deliveryRatePct: number | null; rescheduled: number;
  cashOutstanding: number; earningsAvailable: number; earningsPaid: number;
  openIncidents: number; amountAtRisk: number;
  unitsHeld: number; unitsUnaccounted: number;
};

export type PdaSettings = {
  probationDays: number;
  probationMaxStock: number; probationMaxCod: number; probationMaxActiveOrders: number;
  verifiedMaxStock: number; verifiedMaxCod: number; verifiedMaxActiveOrders: number;
  trustedMaxStock: number; trustedMaxCod: number; trustedMaxActiveOrders: number;
  staleOrderHours: number; remittanceGraceDays: number;
  workingHoursStart: string; workingHoursEnd: string; kycValidMonths: number;
};

export type PdaApplicationRow = {
  id: string; applicationId: string; fullName: string; phone: string; location: string; state: string;
  photoUrl?: string | null; status: string; accountStatus: string;
  kycApproved: number; kycTotal: number; kycPct: number;
  /** What the APPLICANT supplied. kycPct above is what the reviewer approved -
   *  it reads 0% for everyone until a review happens, so only these separate a
   *  complete application from an empty one. */
  kycSupplied: number; kycSuppliedPct: number; formComplete: boolean; missingItems: string[];
  guarantorStatus: string; guarantorsVerified: number; guarantorsTotal: number;
  documentsPending: number; submittedOn: string; approvedAt?: string | null;
  submittedVia?: string | null; applicationLinkId?: string | null; statusReason?: string | null;
  blockers: string[];
};

export type PdaApplicationsView = {
  rows: PdaApplicationRow[];
  counts: {
    total: number; submitted: number; kycIncomplete: number; guarantorPending: number;
    readyForApproval: number; approvedThisMonth: number;
    /** null when there is no prior month to compare against. */
    approvedDeltaVsLastMonth: number | null;
  };
};

export type PdaNote = { id: string; body: string; authorName?: string | null; createdAt: string };
export type PdaActivityEntry = { label: string; at: string; by?: string | null; tone: "done" | "pending" };

export type PdaGuarantorFull = PdaGuarantor & {
  email?: string | null; workplace?: string | null; yearsKnown?: string | null;
  referenceStatement?: string | null; preferredContactTime?: string | null;
  callAttempts: number; lastAttemptAt?: string | null; assignedToName?: string | null;
};

export type PdaGuarantorQueueRow = PdaGuarantorFull & {
  agentId: string; applicantName?: string | null; applicationId: string; applicantState: string;
};

export type PdaDocumentViewRow = {
  key: string; kind: "kyc" | "agreement"; id: string;
  label: string; subtitle: string;
  fileName?: string | null; fileSizeBytes?: number | null; path?: string | null;
  status: string; reviewedByName?: string | null; reviewedAt?: string | null;
  hasElectronicAcceptance?: boolean;
};

export type PdaVerificationCategory = {
  category: string; detail: string; status: string;
  reviewedByName?: string | null; reviewedAt?: string | null;
};

export type PdaReviewView = {
  agent: PersonalDeliveryAgentRow & {
    verificationPhrase?: string | null; applicationId: string; applicantStatusToken?: string | null;
  };
  progress: { approved: number; total: number; pct: number };
  kycItems: PdaKycItem[];
  guarantors: PdaGuarantorFull[];
  documents: PdaDocument[];
  notes: PdaNote[];
  activity: PdaActivityEntry[];
  documentsView: PdaDocumentViewRow[];
  verificationSummary: PdaVerificationCategory[];
  blockers: string[];
  summary: { submittedOn: string; lastUpdated: string; source: string };
};

export type PdaGuarantorDetail = {
  guarantor: PdaGuarantorFull;
  applicant: { id: string; fullName: string; phone: string; applicationId: string } | null;
  notes: PdaNote[];
  activity: PdaActivityEntry[];
};

export type PdaActiveAgentRow = {
  id: string; agentCode: string; fullName: string; phone: string; location: string; state: string;
  accountStatus: string; availability: string; trustLevel: string;
  transportMethod?: string | null; hasPortalLogin?: boolean;
  vehicleModel?: string | null; vehiclePlate?: string | null;
  joinedAt: string; deliveries: number; deliveriesThisMonth: number;
  /** Delivery success out of 5. NOT a customer rating - none are collected. Null until they close an order. */
  performanceScore: number | null;
  deliveryRatePct: number | null;
  earningsThisMonth: number; activeOrders: number;
};

export type PdaActiveAgentsView = {
  rows: PdaActiveAgentRow[];
  counts: {
    totalActive: number; joinedThisMonth: number; onlineNow: number; onDelivery: number;
    deliveriesThisMonth: number; deliveriesDeltaPct: number | null;
    averageScore: number | null; ratedAgents: number;
    paidThisMonth: number; paidDeltaPct: number | null;
  };
};

export type PdaDispatchSummary = {
  counts: {
    total: number; confirmed: number; dispatched: number; pendingDispatch: number;
    delivered: number; cancelled: number; cod: number;
    totalDeltaPct: number | null; confirmedDeltaPct: number | null; dispatchedDeltaPct: number | null;
    pendingDeltaPct: number | null; cancelledDeltaPct: number | null; codDeltaPct: number | null;
  };
  topAgents: Array<{ agentId: string; fullName: string; deliveries: number }>;
  recentActivity: Array<{ label: string; at: string; kind: string }>;
  agentsOnline: number;
};

export type PdaInventoryAgentRow = {
  agentId: string; fullName: string; phone: string; location: string; state: string; accountStatus: string;
  productsHeld: number; totalUnits: number; available: number; reserved: number;
  outForDelivery: number; damagedMissing: number; stockValue: number;
  openIssues: number;
  /** null = never reconciled. A movement is not a count. */
  lastCountAt: string | null;
};

export type PdaInventoryOverview = {
  counts: {
    agentsHoldingStock: number; totalUnits: number; available: number; reserved: number;
    outForDelivery: number; damagedMissing: number; inTransit: number;
    inTransitDeltaPct: number | null; totalValue: number; openDiscrepancies: number;
  };
  agents: PdaInventoryAgentRow[];
  lowStock: Array<{ productId: string; available: number; floor: number }>;
  recentActivity: Array<{ id: string; movement: string; quantity: number; productId: string; productName?: string | null; agentName: string; at: string }>;
};

export type PdaLedgerRow = {
  id: string; at: string; movement: string; productId: string; productName?: string | null;
  agentId: string; agentName: string; location: string;
  quantity: number; balanceAfter: number;
  orderId?: string | null; transferId?: string | null; note?: string | null; recordedByName: string;
};

export type PdaStockLedgerView = {
  rows: PdaLedgerRow[];
  counts: {
    total: number; received: number; issued: number; reserved: number; delivered: number;
    returned: number; adjusted: number;
    totalDeltaPct: number | null; receivedDeltaPct: number | null; issuedDeltaPct: number | null;
    reservedDeltaPct: number | null; deliveredDeltaPct: number | null; returnedDeltaPct: number | null;
  };
};

export type PdaCodAgentRow = {
  agentId: string; agentCode: string; fullName: string; agentState: string;
  ordersDelivered: number; codCollected: number;
  /** null - Protohub does not record refunds. Not the same as zero refunds. */
  refunds: number | null;
  netCollected: number; remitted: number; pending: number; status: string;
};

export type PdaCodOverview = {
  counts: {
    collected: number; collectedDeltaPct: number | null;
    toRemit: number; remitted: number; remittedDeltaPct: number | null;
    pending: number; overdue: number;
    discrepancyAmount: number; discrepancyCases: number;
    collectionRatePct: number | null; graceDays: number;
  };
  agents: PdaCodAgentRow[];
  topAgents: Array<{ agentId: string; fullName: string; amount: number }>;
  remittances: Array<{ id: string; agentId: string; agentName: string; amount: number; method: string; reference?: string | null; receivedAt: string; receivedByName?: string | null }>;
  discrepancies: Array<{ id: string; kind: "incident" | "reconciliation"; agentName: string; orderId?: string | null; amount: number; detail: string; status: string; at: string }>;
  recentActivity: Array<{ label: string; at: string; kind: string }>;
};

export type PdaAgentRemittance = {
  agent: { id: string; agentCode: string; fullName: string; phone: string; location: string;
    bankName?: string | null; bankAccountNumber?: string | null; bankAccountName?: string | null };
  stats: {
    ordersDelivered: number; codCollected: number; refunds: number | null;
    expectedRemittance: number; amountRemitted: number; outstanding: number;
    graceEndsAt: string | null; daysLeft: number | null; graceDays: number;
  };
  orders: Array<{
    assignmentId: string; orderId: string; customer?: string | null; phone?: string | null;
    deliveredAt?: string | null; codCollected: number; refund: number | null;
    amountDue: number; amountRemitted: number; remittanceStatus: string; paymentStatus: string;
  }>;
};

export type PdaPaymentsView = {
  rows: Array<{
    id: string; paymentCode: string; agentId: string; agentName: string; agentCode: string;
    amount: number; method: string; reference?: string | null; receivedAt: string;
    recordedByName: string; status: string; verifiedByName?: string | null;
  }>;
  summary: {
    totalRemitted: number; pending: number; rejected: number;
    topAgents: Array<{ agentId: string; fullName: string; amount: number }>;
  };
};

export type PdaCodDiscrepancyView = {
  rows: Array<{
    id: string; code: string; agentId: string; agentName: string; agentCode: string;
    orderId?: string | null; customerName?: string | null; discrepancyType: string;
    expected: number; actual: number; variance: number; status: string;
    note?: string | null; resolutionNote?: string | null; createdAt: string;
  }>;
  stats: {
    cases: number; totalAmount: number; pending: number; resolved: number;
    overpayment: number; underpayment: number;
    byType: Array<{ type: string; amount: number }>;
    topAgents: Array<{ agentId: string; fullName: string; amount: number }>;
  };
};

export type PdaIncidentRow = {
  id: string; code: string; agentId: string; agentName: string; agentCode: string; agentState: string;
  orderId?: string | null; incidentType: string; severity: string; status: string;
  description: string; amountAtRisk: number; reportedByName?: string | null;
  resolution?: string | null; createdAt: string; resolvedAt?: string | null;
};

export type PdaIncidentsOverview = {
  rows: PdaIncidentRow[];
  counts: {
    total: number; open: number; inProgress: number; resolved: number; closed: number;
    totalDeltaPct: number | null; openDeltaPct: number | null; inProgressDeltaPct: number | null;
    resolvedDeltaPct: number | null; closedDeltaPct: number | null;
  };
  byType: Array<{ label: string; count: number }>;
  byPriority: Array<{ label: string; count: number }>;
  recentActivity: Array<{ code: string; label: string; agentName: string; at: string; resolved: boolean }>;
};

export type PdaGeneratedReport = {
  id: string; code: string; name: string; category: string; description?: string | null;
  dateFrom?: string | null; dateTo?: string | null; status: string; rowCount?: number | null;
  generatedByName: string; generatedByRole: string; generatedAt: string;
  downloadedCount: number; isScheduled: boolean;
};

export type PdaReportsView = {
  rows: PdaGeneratedReport[];
  counts: {
    total: number; generated: number; scheduled: number; downloaded: number; failed: number;
    totalDeltaPct: number | null; generatedDeltaPct: number | null; scheduledDeltaPct: number | null;
    downloadedDeltaPct: number | null; failedDeltaPct: number | null;
  };
  byCategory: Array<{ label: string; count: number }>;
};

export type PdaSettingsGroup = {
  key: string; title: string; description: string; bullets: string[];
  /** The number of settings that ACTUALLY exist in this group. */
  settings: number;
  configurable: boolean; note?: string; managedOn?: string;
};

export type PdaSettingsOverview = {
  groups: PdaSettingsGroup[];
  counts: {
    configurableTotal: number; groupsConfigurable: number; groupsFixed: number;
    feeRules: number; agents: number; graceDays: number; probationDays: number;
  };
  lastUpdatedAt: string | null;
};

export type PdaBlockedApplicant = {
  id: string; phoneDigits: string; displayPhone?: string | null; fullName?: string | null;
  reason: string; agentId?: string | null; applicationLinkId?: string | null;
  blockedByName?: string | null; createdAt: string;
};

export type PdaApplicationLink = {
  id: string; token: string; label?: string | null; active: boolean;
  expiresAt?: string | null; maxSubmissions?: number | null; submissionCount: number;
  createdByName?: string | null; createdAt: string; revokedAt?: string | null;
};


// ── Agent Access ──────────────────────────────────────────
// Portal state is its own axis, deliberately separate from accountStatus: an
// agent can be on Probation and signing in fine, or Active with a blocked
// login while a cash problem is sorted out.
export type PortalAccessState = "Active" | "Setup Required" | "Blocked";

export type AgentAccessRow = {
  id: string; agentCode: string; fullName: string; phone: string;
  contactEmail: string | null;
  city: string; state: string; location: string; fullLocation: string;
  accountStatus: string; trustLevel: string | null;
  portalAccess: PortalAccessState;
  /** What the agent actually types to sign in (phone, or a legacy email). */
  loginId: string | null;
  /** The number a new login would be created under. */
  loginPhone: string | null;
  hasLogin: boolean; userId: string | null;
  accountCreatedAt: string | null;
  /** Last successful sign-in. Null means the account has never been used. */
  lastLoginAt: string | null;
  mustChangePassword: boolean;
  twoFactorRequired: boolean;
  recentFailedAttempts: number;
  /** Plain-English reasons this account needs a look. Empty when it does not. */
  securityReasons: string[];
  activeOrders: number; stockUnitsHeld: number; codExposure: number; openIncidents: number;
  /** What is still outstanding against them, shown before standing them down. */
  blockers: string[];
};

export type AgentAccessView = {
  rows: AgentAccessRow[];
  counts: { activeAccounts: number; setupRequired: number; suspended: number; securityAttention: number };
};

export type AgentLoginEvent = {
  id: string; at: string; success: boolean; ip: string | null; device: string | null;
};

/** Per-channel outcome. "Created but WhatsApp failed" is not "not created". */
export type CredentialDelivery = { channel: string; ok: boolean; error?: string };

export type PortalCredentialResult = {
  created: boolean; email?: string; loginPhone?: string; tempPassword?: string; reason?: string;
  delivery?: CredentialDelivery[];
};

export type PortalSendOptions = {
  tempPassword?: string;
  requirePasswordChange?: boolean;
  sendWhatsApp?: boolean;
  sendSms?: boolean;
  copyToMyEmail?: boolean;
};


// ── Delivery goals (Manager Dashboard product cards) ──────
export type DeliveryGoalBasis = "period" | "month" | "all_time";

export type ProductDeliveryGoal = {
  productId: string;
  useCustomGoals: boolean;
  primaryTarget: number;
  stretchTarget: number;
  goalBasis: DeliveryGoalBasis;
  showProgressBar: boolean;
  updatedAt?: string | null;
};

export type DeliveryGoalsView = {
  companyDefault: { primaryTarget: number; stretchTarget: number };
  /** Only products with their own settings. Everything else follows the default. */
  products: ProductDeliveryGoal[];
};


// ── Cash Flow ─────────────────────────────────────────────
import type { CashFlowView, OpeningBalanceRow } from "../pages/CashFlowPage";
import type { WeeklyOpeningView } from "../pages/WeeklyOpeningCashWizard";

export type BankAccountRow = {
  id: string; name: string; accountType: "bank" | "cash";
  bankName: string; accountNumberLast4: string;
  isPrimary: boolean; active: boolean;
  openingBalance: number; openingBalanceDate: string | null;
  currentBalance: number; availableBalance: number; pendingIn: number; pendingOut: number;
};

export type BankTransferRow = {
  id: string; fromAccountId: string; toAccountId: string;
  amount: number; transferredAt: string; clearedAt: string | null; note: string;
};

export type BankAccountsView = {
  accounts: BankAccountRow[];
  totals: { totalLiquid: number; totalBank: number; cashInHand: number; pendingToClear: number };
  /** Cash recorded before accounts existed - belongs to no account. */
  unassigned: number;
  transfers: BankTransferRow[];
};

export type ReconciliationStatusKey =
  | "not_verified" | "balanced" | "needs_investigation" | "investigating" | "resolved";

export type ReconciliationAccount = {
  id: string; name: string; bankName: string;
  accountType: "bank" | "cash"; accountNumberLast4: string;
  /** What the books say this account holds as at the end of the week. */
  systemBalance: number;
};

export type VerificationAccountEntry = {
  bankAccountId: string | null; accountLabel: string;
  systemBalance: number; actualBalance: number;
};

export type VarianceInvestigationEvent = {
  id: string; kind: string; detail: string;
  amount: number | null; actorName: string; createdAt: string;
};

export type WeeklyReconciliationView = {
  weekStart: string; weekEnd: string;
  openingCash: number;
  /** False when the opening figure is derived rather than counted. */
  openingVerified: boolean;
  cashIn: number; cashOut: number; expectedClosing: number;
  accounts: ReconciliationAccount[];
  unassigned: number;
  verification: {
    id: string; status: string;
    expectedClosing: number; actualClosing: number;
    notes: string; verifiedByName: string; verifiedAt: string | null;
    accounts: VerificationAccountEntry[];
  } | null;
  investigation: {
    id: string; status: "in_progress" | "submitted" | "resolved";
    varianceAmount: number; reason: string; amountExplained: number;
    description: string; occurredOn: string | null; category: string;
    evidenceName: string; evidenceUrl: string; createdByName: string;
    events: VarianceInvestigationEvent[];
  } | null;
  activity: {
    ordersPlaced: number; ordersDelivered: number; deliveryRatePct: number;
    agentRemittances: number; expectedRemittances: number; remittanceCoveragePct: number;
    adSpend: number; adSpendPct: number;
    stockPurchases: number; stockPurchasesPct: number;
    otherExpenses: number; otherExpensesPct: number;
  };
  highlights: {
    topCashIn: { label: string; amount: number; at: string } | null;
    topCashOut: { label: string; amount: number; at: string } | null;
    topTransfer: { label: string; amount: number; at: string } | null;
  };
};

export type ReconciliationHistoryWeek = {
  id: string; weekStart: string; weekEnd: string;
  expectedClosing: number; actualClosing: number; variance: number;
  amountExplained: number; status: ReconciliationStatusKey;
  verifiedByName: string; verifiedAt: string | null;
};

export type ReserveCategoryKey =
  | "payroll" | "tax" | "supplier" | "advertising" | "emergency" | "owner" | "other";

export type ReserveRow = {
  id: string; refCode: string; name: string; purpose: string;
  bankAccountId: string | null; accountLabel: string;
  amount: number; releasedAmount: number; outstanding: number;
  availableToUse: boolean; expectedReleaseDate: string | null;
  category: ReserveCategoryKey; status: "active" | "released" | "cancelled";
  displayStatus: "active" | "due_soon" | "overdue" | "released" | "cancelled";
  createdByName: string; createdAt: string;
};

export type ReservesView = {
  reserves: ReserveRow[];
  summary: {
    totalReserved: number; totalLiquidCash: number;
    /** Liquid cash minus what is still held. Can be negative. */
    freeOperatingCash: number; reservedPct: number;
    activeCount: number; overCommitted: boolean;
  };
  breakdown: { slices: Array<{ id: string; label: string; amount: number; sharePct: number }>; total: number };
  insights: Array<{ kind: "healthy" | "warning" | "info" | "critical"; title: string; detail: string }>;
  upcoming: Array<{ id: string; name: string; amount: number; releaseDate: string; daysLeft: number }>;
  today: string;
};

export type StockConditionKey = "healthy" | "slow_moving" | "at_risk" | "damaged";

export type ValuedProductRow = {
  productId: string; name: string; sku: string; imageUrl: string | null;
  catalogType: string; units: number; damagedUnits: number;
  unitCost: number; costValue: number; retailValue: number;
  condition: StockConditionKey; weekTrend: number;
  /** True when stock is held with no unit cost on file - it values at ₦0. */
  missingCost: boolean;
};

export type InventoryValueView = {
  weekStart: string; weekEnd: string;
  products: ValuedProductRow[];
  totals: {
    totalUnits: number; totalCostValue: number; totalRetailValue: number;
    averageUnitCost: number; productLines: number;
    unpricedLines: number; unpricedUnits: number;
  };
  health: {
    slices: Array<{ condition: StockConditionKey; label: string; amount: number; units: number; sharePct: number }>;
    total: number;
  };
  byLocation: Array<{ key: string; label: string; amount: number; units: number; sharePct: number }>;
  byAgent: Array<{ key: string; label: string; amount: number; units: number; sharePct: number }>;
  byType: Array<{ key: string; label: string; amount: number; units: number; sharePct: number }>;
  movements: {
    stockInUnits: number; stockInValue: number;
    stockOutUnits: number; stockOutValue: number;
    adjustmentUnits: number; adjustmentValue: number;
    netUnits: number; netValue: number;
  };
  lowStock: ValuedProductRow[];
  snapshot: {
    id: string; status: "draft" | "final";
    totalUnits: number; totalValue: number; notes: string;
    capturedByName: string; capturedAt: string;
    lines: Array<{
      productId: string | null; productName: string; units: number;
      unitCost: number; value: number; condition: StockConditionKey; note: string;
    }>;
  } | null;
  slowMovingWindowDays: number;
};

export type AccountReconciliationRow = {
  id: string; bankAccountId: string; accountName: string; bankName: string;
  accountType: "bank" | "cash"; accountNumberLast4: string;
  statementDate: string; statementBalance: number; bookBalance: number;
  adjustmentCount: number;
  /** Statement minus books, after adjustments. Negative = bank holds less. */
  remainingDifference: number;
  settled: boolean;
  status: "in_progress" | "reconciled";
  notes: string; reconciledByName: string; reconciledAt: string | null; createdAt: string;
};

export type ReconBookItem = {
  sourceType: "expense" | "remittance" | "transfer";
  sourceId: string; occurredOn: string; description: string;
  amount: number; direction: "in" | "out";
};

export type ReconAdjustment = {
  id: string; occurredOn: string | null; description: string;
  amount: number; direction: "in" | "out";
  kind: "bank_charge" | "interest" | "vat" | "transfer" | "other";
};

export type AccountReconciliationsView = {
  reconciliations: AccountReconciliationRow[];
  summary: {
    total: number; reconciled: number; inProgress: number; unreconciled: number;
    reconciledPct: number; inProgressPct: number; unreconciledPct: number;
    totalVariance: number; varianceCount: number;
    bands: Record<"matched" | "small" | "large", { amount: number; count: number; sharePct: number }>;
  };
  accounts: Array<{ id: string; name: string; bankName: string; accountType: "bank" | "cash"; accountNumberLast4: string }>;
};

export type ReconciliationWorkspace = {
  account: { id: string; name: string; bankName: string; accountType: "bank" | "cash"; accountNumberLast4: string };
  statementDate: string; periodFrom: string; bookBalance: number;
  existing: {
    id: string; statementBalance: number; bookBalance: number;
    status: "in_progress" | "reconciled"; notes: string;
    reconciledByName: string; reconciledAt: string | null;
  } | null;
  items: ReconBookItem[];
  unmatched: ReconBookItem[];
  matches: Array<{ sourceType: string; sourceId: string }>;
  adjustments: ReconAdjustment[];
  lastReconciled: { statementDate: string; at: string | null; byName: string } | null;
};

export type CloseCheckRow = {
  key: string; group: string; label: string;
  /** "computed" is a fact read from data; "manual" is someone's claim. */
  kind: "computed" | "manual";
  required: boolean; done: boolean; evidence: string;
  doneByName?: string; doneAt?: string | null;
};

export type PeriodCloseView = {
  weekStart: string; weekEnd: string;
  status: "open" | "draft" | "closed" | "reopened";
  closingNotes: string; closedByName: string; closedAt: string | null; approvedByName: string;
  profit: {
    totalRevenue: number; totalCogs: number; grossProfit: number;
    operatingExpenses: number; netProfit: number; netMarginPct: number;
  };
  cashPosition: {
    totalLiquidCash: number; codWithAgents: number; inventoryAtCost: number;
    reservedCash: number; freeOperatingCash: number;
  };
  expectedClosingCash: number; actualClosingCash: number;
  cashVariance: number; varianceSettled: boolean;
  progress: {
    checks: CloseCheckRow[]; total: number; completed: number;
    blocking: CloseCheckRow[];
    computedTotal: number; computedDone: number;
    manualTotal: number; manualDone: number;
    progressPct: number; canClose: boolean;
  };
  /** False: closing never writes next week's opening cash. */
  setsNextWeekOpening: boolean;
};

export type WeekMovement = { current: number; previous: number; delta: number; pct: number | null };

export type WeeklyOverviewView = {
  weekStart: string; weekEnd: string; previousWeekStart: string;
  headline: {
    netProfit: WeekMovement; cashIn: WeekMovement; cashOut: WeekMovement;
    expectedClosing: WeekMovement; cashVariance: number; varianceVerified: boolean;
  };
  summary: Array<{ label: string } & WeekMovement>;
  cashPosition: {
    bankAccounts: number; cashInHand: number; codWithAgents: number;
    reservedCash: number; freeOperatingCash: number; totalLiquid: number;
  };
  health: Array<{ key: string; label: string; rating: "good" | "fair" | "poor" | "unknown"; detail: string }>;
  /** variance is null for a week nobody counted - never plotted as zero. */
  varianceTrend: Array<{ weekStart: string; weekEnd: string; variance: number | null; counted: boolean }>;
  highlights: Array<{ key: string; label: string; value: number; format: "naira" | "pct"; movement: WeekMovement }>;
  topCashIn: Array<{ label: string; amount: number; sharePct: number }>;
  topCashOut: Array<{ label: string; amount: number; sharePct: number }>;
  openingCounted: boolean;
};

/** Naira per one unit of a branch currency (staff pay is naira; profit is branch money). */
export const payRateApi = {
  get: (currency: string) => get<{ currency: string; nairaPer: number | null }>(`/api/system/pay-rate?currency=${encodeURIComponent(currency)}`)
};

export const cashFlowApi = {
  summary: (from: string, to: string) =>
    get<CashFlowView>(`/api/cash-flow?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  accounts: () => get<BankAccountsView>("/api/cash-flow/accounts"),
  addAccount: (body: unknown) => post<{ account: BankAccountRow }>("/api/cash-flow/accounts", body),
  updateAccount: (id: string, body: unknown) => patch<{ account: BankAccountRow }>(`/api/cash-flow/accounts/${id}`, body),
  transfer: (body: unknown) => post<{ id: string }>("/api/cash-flow/transfers", body),
  clearTransfer: (id: string) => post<{ ok: boolean }>(`/api/cash-flow/transfers/${id}/clear`, {}),
  deleteAccount: (id: string) => del<{ ok: boolean; deleted: string }>(`/api/cash-flow/accounts/${id}`),
  weeklyOpening: (weekStart?: string) =>
    get<WeeklyOpeningView>(`/api/cash-flow/weekly-opening${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`),
  saveWeeklyOpening: (body: { weekStart: string; reason: string; sources: Array<{ bankAccountId: string | null; accountLabel: string; amount: number }> }) =>
    post<{ id: string; weekStart: string; total: number }>("/api/cash-flow/weekly-opening", body),
  assignAccount: (body: unknown) => post<{ remittances: number; expenses: number }>("/api/cash-flow/assign-account", body),
  openingHistory: () => get<{ rows: OpeningBalanceRow[] }>("/api/cash-flow/opening-balances"),
  setOpeningCash: (body: { amount: number; effectiveAt: string; method: "manual" | "carry_forward"; reason: string }) =>
    post<{ row: OpeningBalanceRow }>("/api/cash-flow/opening-balances", body),
  reconciliation: (weekStart?: string) =>
    get<WeeklyReconciliationView>(`/api/cash-flow/reconciliation${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`),
  saveVerification: (body: {
    weekStart: string; status: "draft" | "verified"; notes: string;
    accounts: VerificationAccountEntry[];
  }) => post<{ id: string; weekStart: string; expectedClosing: number; actualClosing: number; variance: number; status: ReconciliationStatusKey }>(
    "/api/cash-flow/reconciliation", body),
  saveInvestigation: (body: {
    weekStart: string; status: "in_progress" | "submitted" | "resolved";
    reason: string | null; amountExplained: number; description: string;
    occurredOn: string | null; category: string; evidenceName: string; evidenceUrl: string;
  }) => post<{ id: string; weekStart: string; variance: number; progress: { variance: number; explained: number; unexplained: number; pct: number } }>(
    "/api/cash-flow/reconciliation/investigation", body),
  reconciliationHistory: () =>
    get<{ weeks: ReconciliationHistoryWeek[] }>("/api/cash-flow/reconciliation/history"),
  reserves: () => get<ReservesView>("/api/cash-flow/reserves"),
  addReserve: (body: unknown) => post<{ id: string; refCode: string }>("/api/cash-flow/reserves", body),
  updateReserve: (id: string, body: unknown) => patch<{ ok: boolean }>(`/api/cash-flow/reserves/${id}`, body),
  releaseReserve: (id: string, body: { amount: number; note: string }) =>
    post<{ remaining: number }>(`/api/cash-flow/reserves/${id}/release`, body),
  deleteReserve: (id: string) => del<{ ok: boolean; cancelled: boolean }>(`/api/cash-flow/reserves/${id}`),
  inventory: (weekStart?: string) =>
    get<InventoryValueView>(`/api/cash-flow/inventory${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`),
  saveInventorySnapshot: (body: {
    weekStart: string; status: "draft" | "final"; notes: string;
    lines: Array<{ productId: string | null; productName: string; units: number; unitCost: number; condition: StockConditionKey; note: string }>;
  }) => post<{ id: string; weekStart: string; totalUnits: number; totalValue: number }>(
    "/api/cash-flow/inventory/snapshot", body),
  accountReconciliations: () => get<AccountReconciliationsView>("/api/cash-flow/account-reconciliations"),
  reconciliationWorkspace: (accountId: string, statementDate: string) =>
    get<ReconciliationWorkspace>(
      `/api/cash-flow/account-reconciliations/workspace?accountId=${encodeURIComponent(accountId)}&statementDate=${encodeURIComponent(statementDate)}`),
  saveAccountReconciliation: (body: {
    bankAccountId: string; statementDate: string; statementBalance: number;
    status: "in_progress" | "reconciled"; notes: string;
    matches: Array<{ sourceType: "expense" | "remittance" | "transfer"; sourceId: string }>;
  }) => post<{ id: string; bookBalance: number; remainingDifference: number; settled: boolean }>(
    "/api/cash-flow/account-reconciliations", body),
  addReconAdjustment: (id: string, body: {
    occurredOn: string | null; description: string; amount: number;
    direction: "in" | "out"; kind: "bank_charge" | "interest" | "vat" | "transfer" | "other";
  }) => post<{ ok: boolean }>(`/api/cash-flow/account-reconciliations/${id}/adjustments`, body),
  removeReconAdjustment: (id: string, adjustmentId: string) =>
    del<{ ok: boolean }>(`/api/cash-flow/account-reconciliations/${id}/adjustments/${adjustmentId}`),
  reopenAccountReconciliation: (id: string) =>
    post<{ ok: boolean }>(`/api/cash-flow/account-reconciliations/${id}/reopen`, {}),
  periodClose: (weekStart?: string) =>
    get<PeriodCloseView>(`/api/cash-flow/period-close${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`),
  setCloseCheck: (body: { weekStart: string; checkKey: string; done: boolean }) =>
    post<{ ok: boolean }>("/api/cash-flow/period-close/check", body),
  savePeriodClose: (body: {
    weekStart: string; closingNotes: string; approvedByUserId: string | null; status: "draft" | "closed";
  }) => post<{ id: string; weekStart: string; status: string }>("/api/cash-flow/period-close", body),
  reopenPeriod: (weekStart: string) =>
    post<{ ok: boolean }>("/api/cash-flow/period-close/reopen", { weekStart }),
  weeklyOverview: (weekStart?: string) =>
    get<WeeklyOverviewView>(`/api/cash-flow/weekly-overview${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`)
};

export const deliveryGoalsApi = {
  list: () => get<DeliveryGoalsView>("/api/delivery-goals"),
  saveProduct: (body: Omit<ProductDeliveryGoal, "updatedAt">) =>
    put<{ goal: ProductDeliveryGoal }>("/api/delivery-goals/product", body),
  saveCompanyDefault: (body: { primaryTarget: number; stretchTarget: number }) =>
    put<{ companyDefault: { primaryTarget: number; stretchTarget: number } }>("/api/delivery-goals/company-default", body)
};

export type TargetLever = {
  actual: number; target: number; percentAchieved: number | null;
  expectedByToday: number; variance: number; projected: number;
};

export type TargetForecast = {
  trendStart: string; trendEnd: string;
  dailyAverageContribution: number; dailyAverageOrders: number;
  dailyAverageDelivered: number; dailyAveragePieces: number;
  projectedContribution: number; projectedOrders: number;
  projectedDelivered: number; projectedPieces: number;
  projectedPercent: number | null;
  status: "on_track" | "at_risk" | "behind" | "achieved";
  daysElapsed: number; daysRemainingInclusive: number; daysAfterToday: number;
};

export type TargetRequiredPace = {
  remainingContribution: number; remainingOrders: number;
  remainingDelivered: number; remainingPieces: number;
  contributionPerDay: number; ordersPerDay: number;
  deliveredPerDay: number; piecesPerDay: number;
  daysRemainingInclusive: number;
};

export type TargetWeeklyMilestone = {
  week: number; startDate: string; endDate: string; days: number;
  targetContribution: number; actualContribution: number; percentAchieved: number | null;
};

export type TargetPeriod = {
  id: string; productId: string; productName: string | null; name: string;
  periodStart: string; periodEnd: string;
  contributionMinimum: number; contributionTarget: number; contributionExceptional: number;
  orderTarget: number; deliveredTarget: number; piecesTarget: number;
  deliveryRateTarget: number; adSpendCeiling: number;
  status: "draft" | "active" | "closed" | "settled";
  incentive: {
    id: string; managerId: string | null; baseReward: number;
    minimumMultiplier: number; targetMultiplier: number; exceptionalMultiplier: number;
    verificationStatus: string; verificationGates: Record<string, boolean>; finalPayout: number | null;
  } | null;
};

export type TargetProgressView = {
  targetId: string; periodStart: string; periodEnd: string;
  // ⚠️ false until the incentive slice lands: the contribution figure is
  // BEFORE commissions and therefore reads slightly high. The UI must say so
  // rather than presenting it as final.
  commissionsIncluded: boolean;
  breakdown: {
    revenue: number; cogs: number; logistics: number; commissions: number;
    adSpend: number; contributionBeforeAds: number; contribution: number;
  };
  contribution: TargetLever;
  ordersPlaced: TargetLever;
  delivered: TargetLever;
  pieces: TargetLever;
  deliveryRate: TargetLever;
  adSpend: TargetLever & { overCeiling: boolean };
  weeklyMilestones: TargetWeeklyMilestone[];
  forecast: TargetForecast;
  requiredPace: TargetRequiredPace;
  recoveryPlan: TargetRecoveryPlan;
  incentive: TargetIncentive | null;
  incentiveStatus: string | null;
};

export type TargetRecoveryPlan = {
  planCode: "A" | "B" | "C" | "D" | "E";
  problem: "none" | "orders" | "delivery_rate" | "pieces" | "contribution";
  headline: string;
  actions: { label: string; detail: string; impact: number }[];
};

export type TargetIncentive = {
  tier: "none" | "minimum" | "target" | "exceptional";
  tierLabel: string;
  multiplier: number;
  amount: number;
  projectedTier: "none" | "minimum" | "target" | "exceptional";
  projectedAmount: number;
  nextTier: { name: string; threshold: number; shortfall: number; perDay: number } | null;
  gatesMet: string[];
  gatesOutstanding: string[];
  settleable: boolean;
};

export const targetPeriodsApi = {
  list: () => get<{ targets: TargetPeriod[] }>("/api/target-periods"),
  progress: (id: string) => get<TargetProgressView>(`/api/target-periods/${id}/progress`),
  create: (body: Record<string, unknown>) => post<{ target: TargetPeriod }>("/api/target-periods", body),
  update: (id: string, body: Record<string, unknown>) =>
    patch<{ target: TargetPeriod }>(`/api/target-periods/${id}`, body),
  setStatus: (id: string, status: TargetPeriod["status"]) =>
    put<{ target: TargetPeriod }>(`/api/target-periods/${id}/status`, { status }),
  saveIncentive: (id: string, body: Record<string, unknown>) =>
    put<{ incentive: unknown }>(`/api/target-periods/${id}/incentive`, body),
  remove: (id: string) => del<{ deleted: boolean; snapshotsRemoved: number }>(`/api/target-periods/${id}`),
  suggest: (params: { productId: string; periodStart: string; periodEnd: string; months?: number; stretch?: number }) =>
    get<TargetSuggestion>(`/api/target-periods/suggest?${new URLSearchParams({
      productId: params.productId,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      months: String(params.months ?? 2),
      stretch: String(params.stretch ?? 10)
    }).toString()}`)
};

export type SuggestedTargetValues = {
  contributionTarget: number; contributionMinimum: number; contributionExceptional: number;
  orderTarget: number; deliveredTarget: number; piecesTarget: number;
  deliveryRateTarget: number; adSpendCeiling: number;
};

export type TargetSuggestion = {
  productId: string;
  productName: string;
  basedOn: Array<{
    monthKey: string; periodStart: string; periodEnd: string; days: number;
    contribution: number; ordersPlaced: number; delivered: number; pieces: number; adSpend: number;
    isPartial?: boolean;
  }>;
  skipped: string[];
  excludedMonths: Array<{ monthKey: string; reason: string }>;
  daysInTargetPeriod: number;
  stretchPct: number;
  baseline: SuggestedTargetValues;
  suggested: SuggestedTargetValues;
  notes: string[];
};

export const personalDeliveryAgentsApi = {
  detail: (id: string) => get<PdaAgentDetail>(`/api/personal-delivery-agents/${id}`),
  applications: () => get<PdaApplicationsView>("/api/personal-delivery-agents/applications"),
  applicationLinks: () => get<{ rows: PdaApplicationLink[] }>("/api/personal-delivery-agents/application-links"),
  createApplicationLink: (body: unknown) =>
    post<{ row: { id: string; token: string; label?: string | null; expiresAt?: string | null } }>("/api/personal-delivery-agents/application-links", body),
  revokeApplicationLink: (id: string) =>
    post<{ ok: boolean }>(`/api/personal-delivery-agents/application-links/${id}/revoke`, {}),
  activeAgents: () => get<PdaActiveAgentsView>("/api/personal-delivery-agents/active-agents"),
  agentAccess: () => get<AgentAccessView>("/api/personal-delivery-agents/agent-access"),
  agentLoginHistory: (id: string) =>
    get<{ rows: AgentLoginEvent[] }>(`/api/personal-delivery-agents/${id}/login-history`),
  suspendPortalAccess: (id: string, reason: string) =>
    post<{ ok: boolean; portalAccess: PortalAccessState }>(`/api/personal-delivery-agents/${id}/portal/suspend`, { reason }),
  restorePortalAccess: (id: string) =>
    post<{ ok: boolean; portalAccess: PortalAccessState }>(`/api/personal-delivery-agents/${id}/portal/restore`, {}),
  signOutAllDevices: (id: string) =>
    post<{ ok: boolean; sessionsRevoked: number }>(`/api/personal-delivery-agents/${id}/portal/sign-out-all`, {}),
  setTwoFactorRequired: (id: string, required: boolean) =>
    post<{ ok: boolean; twoFactorRequired: boolean }>(`/api/personal-delivery-agents/${id}/portal/two-factor`, { required }),
  linkPortalLogin: (id: string, userId: string | null) =>
    post<{ ok: boolean; linkedTo?: string; unlinked?: boolean }>(`/api/personal-delivery-agents/${id}/link-login`, { userId: userId ?? "" }),
  inventoryOverview: () => get<PdaInventoryOverview>("/api/personal-delivery-agents/inventory-overview"),
  codOverview: () => get<PdaCodOverview>("/api/personal-delivery-agents/cod-overview"),
  incidentsOverview: () => get<PdaIncidentsOverview>("/api/personal-delivery-agents/incidents-overview"),
  reportsList: () => get<PdaReportsView>("/api/personal-delivery-agents/reports-list"),
  createReport: (body: unknown) => post<{ row: any }>("/api/personal-delivery-agents/reports-list", body),
  markReportDownloaded: (id: string) => post<{ ok: boolean }>(`/api/personal-delivery-agents/reports-list/${id}/downloaded`, {}),
  settingsOverview: () => get<PdaSettingsOverview>("/api/personal-delivery-agents/settings-overview"),
  agentRemittance: (agentId: string) => get<PdaAgentRemittance>(`/api/personal-delivery-agents/cod/agent/${agentId}/remittance`),
  codPayments: () => get<PdaPaymentsView>("/api/personal-delivery-agents/cod/payments"),
  setPaymentStatus: (paymentId: string, body: unknown) =>
    post<{ row: any; reversed: boolean }>(`/api/personal-delivery-agents/cod/payments/${paymentId}/status`, body),
  codDiscrepancies: () => get<PdaCodDiscrepancyView>("/api/personal-delivery-agents/cod/discrepancies"),
  createCodDiscrepancy: (body: unknown) => post<{ row: any }>("/api/personal-delivery-agents/cod/discrepancies", body),
  resolveCodDiscrepancy: (id: string, body: unknown) =>
    post<{ row: any }>(`/api/personal-delivery-agents/cod/discrepancies/${id}/resolve`, body),
  stockLedger: () => get<PdaStockLedgerView>("/api/personal-delivery-agents/stock-ledger"),
  dispatchSummary: () => get<PdaDispatchSummary>("/api/personal-delivery-agents/dispatch-summary"),
  applicationReview: (id: string) => get<PdaReviewView>(`/api/personal-delivery-agents/applications/${id}/review`),
  guarantorQueue: () => get<{ rows: PdaGuarantorQueueRow[]; counts: { total: number; outstanding: number } }>("/api/personal-delivery-agents/guarantors/queue"),
  guarantorDetail: (id: string) => get<PdaGuarantorDetail>(`/api/personal-delivery-agents/guarantors/${id}/detail`),
  logGuarantorCall: (id: string, reached: boolean) =>
    post<{ row: PdaGuarantorQueueRow }>(`/api/personal-delivery-agents/guarantors/${id}/call-attempt`, { reached }),
  addNote: (body: { agentId?: string; guarantorId?: string; body: string }) =>
    post<{ row: PdaNote }>("/api/personal-delivery-agents/notes", body),
  reviewKycItem: (itemId: string, body: unknown) =>
    patch<{ row: PdaKycItem }>(`/api/personal-delivery-agents/kyc-items/${itemId}`, body),
  issueVerificationPhrase: (id: string) =>
    post<{ phrase: string }>(`/api/personal-delivery-agents/${id}/verification-phrase`, {}),
  saveGuarantor: (id: string, body: unknown) =>
    post<{ row: PdaGuarantor }>(`/api/personal-delivery-agents/${id}/guarantors`, body),
  verifyGuarantor: (guarantorId: string, body: unknown) =>
    patch<{ row: PdaGuarantor }>(`/api/personal-delivery-agents/guarantors/${guarantorId}`, body),
  seedDocuments: (id: string) =>
    post<{ seeded: number }>(`/api/personal-delivery-agents/${id}/documents/seed`, {}),
  reviewDocument: (documentId: string, body: unknown) =>
    patch<{ row: PdaDocument }>(`/api/personal-delivery-agents/documents/${documentId}`, body),
  approve: (id: string) =>
    post<{ row: PersonalDeliveryAgentRow; login?: PdaLoginResult }>(`/api/personal-delivery-agents/${id}/approve`, {}),
  createPortalLogin: (id: string, body: PortalSendOptions = {}) =>
    post<PortalCredentialResult>(`/api/personal-delivery-agents/${id}/create-login`, body),
  deleteAgent: (id: string) =>
    del<{ ok: boolean; deleted: string }>(`/api/personal-delivery-agents/${id}`),
  resetPortalPassword: (id: string, body: PortalSendOptions = {}) =>
    post<PortalCredentialResult>(`/api/personal-delivery-agents/${id}/reset-login-password`, body),
  applicantStatusLink: (id: string, body: { origin: string; send?: "whatsapp" }) =>
    post<{ token: string; url: string; phone: string | null; sent: { ok: boolean; error?: string } | null }>(
      `/api/personal-delivery-agents/${id}/status-link`, body),
  rejectApplication: (id: string, body: { reason: string; blockApplicant: boolean }) =>
    post<{ ok: boolean; blocked: boolean }>(`/api/personal-delivery-agents/${id}/reject`, body),
  blockedApplicants: () =>
    get<{ rows: PdaBlockedApplicant[] }>("/api/personal-delivery-agents/blocked-applicants"),
  unblockApplicant: (blockId: string) =>
    del<{ ok: boolean }>(`/api/personal-delivery-agents/blocked-applicants/${blockId}`),
  setStatus: (id: string, body: unknown) =>
    post<{ row: PersonalDeliveryAgentRow }>(`/api/personal-delivery-agents/${id}/status`, body),
  uploadMedia: (dataUrl: string) =>
    post<{ path: string }>("/api/personal-delivery-agents/media/upload", { dataUrl }),
  signedMediaUrl: (path: string) =>
    get<{ url: string }>(`/api/personal-delivery-agents/media/signed?path=${encodeURIComponent(path)}`),
  assign: (id: string, body: unknown) => post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/${id}/assign`, body),
  // The agent's own portal
  // agentId previews another agent's portal (management only, read-only).
  mySummary: (agentId?: string) =>
    get<PdaMySummary>(`/api/personal-delivery-agents/my/summary${agentId ? `?agentId=${agentId}` : ""}`),
  myOrders: (agentId?: string) =>
    get<{ rows: PdaAssignment[] }>(`/api/personal-delivery-agents/my/orders${agentId ? `?agentId=${agentId}` : ""}`),
  respond: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/respond`, body),
  setContact: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/contact`, body),
  dispatch: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/dispatch`, body),
  markDelivered: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/delivered`, body),
  markFailed: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/failed`, body),
  reschedule: (assignmentId: string, body: unknown) =>
    post<{ row: PdaAssignment; stockReleased: boolean }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/reschedule`, body),
  setAvailability: (availability: string) =>
    post<{ availability: string }>("/api/personal-delivery-agents/my/availability", { availability }),
  // Inventory
  sendStock: (id: string, body: unknown) => post<{ row: any }>(`/api/personal-delivery-agents/${id}/stock/send`, body),
  agentStock: (id: string) => get<{ stock: any[]; ledger: any[]; transfers: any[] }>(`/api/personal-delivery-agents/${id}/stock`),
  myStock: (agentId?: string) =>
    get<{ stock: any[]; incoming: any[]; ledger: any[] }>(`/api/personal-delivery-agents/my/stock${agentId ? `?agentId=${agentId}` : ""}`),
  confirmTransfer: (transferId: string, body: unknown) =>
    post<{ received: number; short: boolean }>(`/api/personal-delivery-agents/my/transfers/${transferId}/confirm`, body),
  reportDiscrepancy: (body: unknown) =>
    post<{ row: any; note: string }>("/api/personal-delivery-agents/my/stock/discrepancy", body),
  reviewDiscrepancy: (discrepancyId: string, body: unknown) =>
    post<{ row: any }>(`/api/personal-delivery-agents/stock/discrepancies/${discrepancyId}/review`, body),
  // COD & Reconciliation
  agentCod: (id: string) => get<PdaCodView>(`/api/personal-delivery-agents/${id}/cod`),
  recordRemittance: (id: string, body: unknown) =>
    post<{ row: any; applied: number; unallocated: number; note?: string }>(`/api/personal-delivery-agents/${id}/remittances`, body),
  payEarnings: (id: string, body: unknown) =>
    post<{ row: any; orders: number; amount: number }>(`/api/personal-delivery-agents/${id}/earnings/pay`, body),
  myWallet: (agentId?: string) =>
    get<PdaWallet>(`/api/personal-delivery-agents/my/wallet${agentId ? `?agentId=${agentId}` : ""}`),
  // Orders & Dispatch
  assignments: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<{ rows: PdaDispatchRow[]; scope: "management" | "rep" }>(`/api/personal-delivery-agents/assignments${qs}`);
  },
  candidates: (orderId: string) =>
    get<PdaCandidateView>(`/api/personal-delivery-agents/assignments/candidates?orderId=${encodeURIComponent(orderId)}`),
  // Fees & Earnings
  feeRules: () => get<{ rows: PdaFeeRule[] }>("/api/personal-delivery-agents/fees/rules"),
  createFeeRule: (body: unknown) => post<{ row: PdaFeeRule }>("/api/personal-delivery-agents/fees/rules", body),
  deleteFeeRule: (ruleId: string) => del<{ ok: boolean }>(`/api/personal-delivery-agents/fees/rules/${ruleId}`),
  negotiations: () => get<{ rows: any[] }>("/api/personal-delivery-agents/fees/negotiations"),
  decideNegotiation: (id: string, body: unknown) =>
    post<{ ok: boolean }>(`/api/personal-delivery-agents/fees/negotiations/${id}/decide`, body),
  proposeFee: (assignmentId: string, body: unknown) =>
    post<{ row: any }>(`/api/personal-delivery-agents/my/orders/${assignmentId}/propose-fee`, body),
  // Incidents
  incidents: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<{ rows: PdaIncident[] }>(`/api/personal-delivery-agents/incidents${qs}`);
  },
  createIncident: (body: unknown) =>
    post<{ row: PdaIncident; agentSuspended: boolean }>("/api/personal-delivery-agents/incidents", body),
  updateIncident: (id: string, body: unknown) =>
    patch<{ row: PdaIncident }>(`/api/personal-delivery-agents/incidents/${id}`, body),
  // Reports & settings
  reports: () => get<{ rows: PdaReportRow[] }>("/api/personal-delivery-agents/reports"),
  settings: () => get<{ settings: PdaSettings }>("/api/personal-delivery-agents/settings"),
  saveSettings: (body: unknown) => put<{ settings: PdaSettings }>("/api/personal-delivery-agents/settings", body),
  list: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<{ rows: PersonalDeliveryAgentRow[]; pendingMigration?: boolean }>(`/api/personal-delivery-agents${qs}`);
  },
  overview: () => get<PersonalDeliveryAgentOverview>("/api/personal-delivery-agents/overview"),
  create: (body: unknown) => post<{ row: PersonalDeliveryAgentRow }>("/api/personal-delivery-agents", body)
};

export const branchesApi = {
  list: () => get<BranchWorkspace[]>("/api/branches"),
  create: (body: Omit<BranchWorkspace, "id" | "active" | "createdAt">) => post<{ branch: BranchWorkspace }>("/api/branches", body)
};

export const ordersApi = {
  list: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(withSlimLists(params)).toString() : "";
    return get<{ data: any[]; total: number; page: number; pageSize: number }>(`/api/orders${qs}`);
  },
  create: (body: unknown) => post<any>("/api/orders", body),
  updateStatus: (id: string, body: unknown) => patch<any>(`/api/orders/${id}/status`, body),
  /** "Copy to WhatsApp group" tapped: notes the first time (migration 324). */
  groupCopied: (id: string) => post<{ groupSentAt: string | null }>(`/api/orders/${id}/group-copied`, {}),
  changeDate: (id: string, body: { createdAt: string; reason: string }) => patch<any>(`/api/orders/${id}/date`, body),
  update: (id: string, body: unknown) => patch<any>(`/api/orders/${id}`, body),
  reviewRemittanceVariance: (id: string, body: { action: "approve" | "reject"; note?: string }) =>
    patch<any>(`/api/orders/${id}/remittance-variance`, body),
  winBack: (id: string, body: { decision: "can_win" | "cannot_win" | null; reason?: string | null; note?: string | null }) =>
    post<any>(`/api/orders/${encodeURIComponent(id)}/win-back`, body),
  openRemittanceForEdit: (orderIds: string[]) => post<{ opened: number }>("/api/orders/open-remittance", { orderIds }),
  delete: (id: string) => del<void>(`/api/orders/${id}`),
  audit: (id: string) => get<any[]>(`/api/orders/${id}/audit`),
  // { [orderId]: ISO date the order was Failed/Cancelled }, from order_audit.
  closureDates: () => get<{ closedAt: Record<string, string> }>("/api/orders/closure-dates"),
  fieldEdits: (id: string) => get<any[]>(`/api/orders/${id}/field-edits`),
  feeStamps: (ids: string[]) => post<Array<{ orderId: string; at: string; by: string | null }>>("/api/orders/fee-stamps", { ids }),
  followUpTasks: (id: string) => get<any[]>(`/api/orders/${id}/follow-up-tasks`),
  contactAttempts: (id: string) => get<any[]>(`/api/orders/${id}/contact-attempts`),
  logContactAttempt: (id: string, body: unknown) => post<any>(`/api/orders/${id}/contact-attempts`, body),
  // Raw fetch (not the JSON `request` helper) — this endpoint returns a PDF
  // buffer, not JSON, so it needs its own Authorization header + blob read.
  downloadReceipt: async (id: string): Promise<Blob> => {
    const token = auth.getAccessToken();
    const res = await fetchWithApiFailover(`/api/orders/${encodeURIComponent(id)}/receipt`, {
      method: "GET",
      cache: "no-store",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, extractErrorMessage(payload, res.statusText || "Could not download receipt."));
    }
    return res.blob();
  }
};

export const salesExpansionApi = {
  settings: () => get<any>("/api/sales-expansion/settings"),
  updateSettings: (body: unknown) => patch<any>("/api/sales-expansion/settings", body),
  context: (orderId: string) => get<any>(`/api/orders/${orderId}/sales-expansion-context`),
  submit: (orderId: string, body: unknown) => post<any>(`/api/orders/${orderId}/sales-expansion-attempts`, body),
  attempts: (params?: Record<string, string>) => {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : "";
    return get<any[]>(`/api/sales-expansion/attempts${qs}`);
  },
  summary: (params?: Record<string, string>) => {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : "";
    return get<any>(`/api/sales-expansion/summary${qs}`);
  },
  audit: (id: string, body: { status: "verified" | "flagged"; note: string }) => patch<any>(`/api/sales-expansion/attempts/${id}/audit`, body),
  voidForCorrection: (id: string, reason: string) => patch<any>(`/api/sales-expansion/attempts/${id}/correction`, { reason }),
  dailyCompliance: (params: { weekStart: string; repId?: string }) => {
    const qs = new URLSearchParams({ weekStart: params.weekStart });
    if (params.repId) qs.set("repId", params.repId);
    return get<{ weekStart: string; days: Array<{ date: string; eligibleCount: number; loggedCount: number }> }>(`/api/sales-expansion/daily-compliance?${qs.toString()}`);
  },
  setComplianceWaiver: (repId: string, weekStart: string, body: { active: boolean; reason: string }) =>
    put<any>(`/api/sales-expansion/compliance-waivers/${repId}/${weekStart}`, body)
};

// ── Follow-up KPI: daily logging scoreboard + miss review ────
export type FollowUpCheckFlagLog = { orderId: string; savedAt: string; savedTime: string; outcome: string; channels: string[]; self: boolean; customer?: string; slot?: "morning" | "later" | null; shownTime?: string };
export type FoulPlayRep = {
  repId: string; name: string; role: string; logs: number; flaggedLogs: number; flaggedPct: number; red: number; amber: number;
  morningLate: number; pairs: number; burstLogs: number; burstRed: number; sameWords: number; lateHour: number; eveningPct: number; busiestHour: number | null;
  worstBurst: { count: number; from: string; to: string; day: string } | null;
  /** Carts only: "talked" saved seconds after tapping Call, and logs with no Call/WhatsApp tap first. */
  quickTap?: number; noTap?: number;
  worst: Array<{ orderId: string; savedAt: string; savedTime: string; day: string; why: string; level: "red" | "amber"; customer: string }>;
};
export type FoulPlaySummary = { from: string; to: string; truncated: boolean; reps: FoulPlayRep[] };
export type FollowUpCheckFlag = { level: "red" | "amber"; code: string; text: string; logs?: FollowUpCheckFlagLog[] };
export type FollowUpCheck = {
  /** "cart": an abandoned cart's check (order.id is the cart id). */
  kind?: "order" | "cart";
  order: { id: string; customer: string; phone: string; product: string; status: string; buyerHealth: string | null; nextFollowUpAt: string | null };
  rep: { id: string; name: string };
  frame: { assignedAt: string; firstLogAt: string | null; hoursToFirst: number | null; lastLogAt: string | null; logs: number; daysLogged: number; workingDays: number; missedDays: number; longestGapDays: number };
  timeline: Array<{ id: string; orderId: string; at: string; savedAt: string; day: string; savedDay: string; slot: "morning" | "later" | null; savedTime: string; shownTime: string; channels: string[]; outcome: string; reached: boolean | null; others: number; flags: FollowUpCheckFlag[];
    /** Carts: seconds from the Call/WhatsApp tap to the save, and which was tapped. */
    tapGapSeconds?: number | null; tapChannel?: string | null }>;
  red: number; amber: number; verdict: "clean" | "check" | "suspicious";
  recorderOn: boolean; recordedCalls: number; talkTimeSeconds: number; logsByOtherReps: number;
};

export const followUpKpiApi = {
  /** Leaders only: every rep's follow-up logs in a period, run through the foul-play checks. */
  foulPlay: (from: string, to: string) => get<FoulPlaySummary>(`/api/follow-up-kpi/foul-play?from=${from}&to=${to}`),
  /** Leaders only: one order's follow-up by its rep, with timings and checks. */
  check: (orderId: string, repId?: string | null) => get<FollowUpCheck>(`/api/follow-up-kpi/check/${encodeURIComponent(orderId)}${repId ? `?repId=${encodeURIComponent(repId)}` : ""}`),
  board: (params?: { repId?: string; date?: string }) => {
    const qs = new URLSearchParams();
    if (params?.repId) qs.set("repId", params.repId);
    if (params?.date) qs.set("date", params.date);
    const s = qs.toString();
    return get<any>(`/api/follow-up-kpi/board${s ? `?${s}` : ""}`);
  },
  grid: (params?: { repId?: string; weekStart?: string }) => {
    const qs = new URLSearchParams();
    if (params?.repId) qs.set("repId", params.repId);
    if (params?.weekStart) qs.set("weekStart", params.weekStart);
    const s = qs.toString();
    return get<any>(`/api/follow-up-kpi/grid${s ? `?${s}` : ""}`);
  },
  log: (body: { orderId: string; text: string; channels: string[]; promisedDate?: string | null; promisedTime?: string | null; recoveryBucket?: string | null; outcomeGroup?: string | null; slot?: "morning" | "later" | null }) => post<any>("/api/follow-up-kpi/log", body),
  misses: (state: string = "pending") => get<any[]>(`/api/follow-up-kpi/misses?state=${encodeURIComponent(state)}`),
  approveMiss: (id: string) => post<any>(`/api/follow-up-kpi/misses/${id}/approve`, {}),
  waiveMiss: (id: string) => post<any>(`/api/follow-up-kpi/misses/${id}/waive`, {})
};

// ── Batch unit-economics ─────────────────────────────────
export const batchesApi = {
  list: () => get<any[]>("/api/batches"),
  create: (body: unknown) => post<any>("/api/batches", body),
  update: (id: string, body: unknown) => patch<any>(`/api/batches/${id}`, body),
  delete: (id: string) => del<void>(`/api/batches/${id}`),
  assignOrders: (id: string, body: unknown) => post<{ assigned: number }>(`/api/batches/${id}/assign-orders`, body),
  economics: (id: string) => get<any>(`/api/batches/${id}/economics`),
  autofill: (id: string) => get<{ suggestions: Record<string, number>; meta: any }>(`/api/batches/${id}/autofill`),
  getConfig: () => get<{ tiers: any[]; statusMap: any[] }>("/api/batches/config/tiers"),
  updateConfig: (body: unknown) => patch<{ tiers: any[]; statusMap: any[] }>("/api/batches/config/tiers", body)
};

export const weeklyAccountingApi = {
  summary: (params: { weekStart: string; productIds?: string }) => {
    const qs = new URLSearchParams({
      weekStart: params.weekStart,
      ...(params.productIds ? { productIds: params.productIds } : {})
    }).toString();
    return get<any>(`/api/weekly-accounting?${qs}`);
  }
};

export const financeSummaryApi = {
  summary: (params: { dateFrom: string; dateTo: string; productIds?: string }) => {
    const qs = new URLSearchParams({
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      ...(params.productIds ? { productIds: params.productIds } : {})
    }).toString();
    return get<any>(`/api/finance-summary?${qs}`);
  }
};

export const remittanceTransactionsApi = {
  list: (params: { dateFrom: string; dateTo: string; productIds?: string }) => {
    const qs = new URLSearchParams({
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      ...(params.productIds ? { productIds: params.productIds } : {})
    }).toString();
    return get<any>(`/api/remittance-transactions?${qs}`);
  },
  backfill: (body?: { dryRun?: boolean; dateMode?: "updated_at" | "delivered_date" | "created_at" }) => {
    return post<any>("/api/remittance-transactions/backfill", body ?? {});
  }
};

// ── Agents ────────────────────────────────────────────────
export const agentsApi = {
  list: () => get<any[]>("/api/agents"),
  create: (body: unknown) => post<any>("/api/agents", body),
  update: (id: string, body: unknown) => patch<any>(`/api/agents/${id}`, body),
  delete: (id: string) => del<void>(`/api/agents/${id}`),
  getStock: (id: string) => get<any[]>(`/api/agents/${id}/stock`),
  assignStock: (id: string, body: unknown) => post<any>(`/api/agents/${id}/stock`, body),
  reconcile: (id: string, body: unknown) => post<any>(`/api/agents/${id}/reconcile`, body)
};

export const deliveryDistanceAuditsApi = {
  list: (params?: { orderIds?: string[] }) => {
    const qs = params?.orderIds?.length ? `?${new URLSearchParams({ orderIds: params.orderIds.join(",") }).toString()}` : "";
    return get<any[]>(`/api/delivery-distance-audits${qs}`);
  },
  calculate: (orderId: string, body?: unknown) => post<any>(`/api/delivery-distance-audits/orders/${orderId}/calculate`, body ?? {}),
  updateOrderCoordinates: (orderId: string, body: unknown) => patch<any>(`/api/delivery-distance-audits/orders/${orderId}/coordinates`, body),
  updateAgentLocationCoordinates: (locationId: string, body: unknown) => patch<any>(`/api/delivery-distance-audits/agent-locations/${locationId}/coordinates`, body)
};

export const weekendStockSummaryApi = {
  weekly: (params?: Record<string, string>) => {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : "";
    return get<any>(`/api/weekend-stock-summary/weekly${qs}`);
  }
};

// ── Stock ─────────────────────────────────────────────────
export const stockApi = {
  movements: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<{ data: any[]; total: number }>(`/api/stock/movements${qs}`);
  },
  createMovement: (body: unknown) => post<any>("/api/stock/movements", body),
  update: (body: unknown) => post<any>("/api/stock/update", body),
  countSessions: () => get<any[]>("/api/stock/count-sessions"),
  createSession: (body: unknown) => post<any>("/api/stock/count-sessions", body),
  updateEntry: (entryId: string, body: unknown) => patch<any>(`/api/stock/count-entries/${entryId}`, body),
  adjustEntry: (entryId: string, body: unknown) => post<any>(`/api/stock/count-entries/${entryId}/adjust`, body),
  closeSession: (sessionId: string) => patch<any>(`/api/stock/count-sessions/${sessionId}/close`, {}),
  runSmartAlerts: () => post<{ scannedOrgs: number; firedAlerts: number }>(`/api/stock/smart-alerts/run`, {})
};

export type DeliveredStockReconciliationRow = {
  id: string;
  orderId: string;
  agentId: string;
  agentLocationId: string;
  state: string;
  agentName: string;
  customer: string;
  productId: string;
  productName: string;
  quantity: number;
  status: "pending" | "exception" | "reconciled";
  deliveredAt: string;
  reconciledAt?: string | null;
  reconciledBy?: string | null;
  movementId?: string | null;
  issueNote?: string | null;
  currentStock: number;
};

export const deliveredStockReconciliationApi = {
  list: () => get<{ generatedAt: string; rows: DeliveredStockReconciliationRow[] }>("/api/delivered-stock-reconciliation"),
  reconcile: (lineIds: string[]) => post<{ reconciledLines: number; movements: unknown[] }>("/api/delivered-stock-reconciliation/reconcile", { lineIds }),
  flag: (lineIds: string[], note: string) => post<{ flagged: number }>("/api/delivered-stock-reconciliation/flag", { lineIds, note }),
  resolve: (lineId: string) => post<{ resolved: boolean }>(`/api/delivered-stock-reconciliation/${encodeURIComponent(lineId)}/resolve`, {})
};

// ── State replenishment notes ─────────────────────────────
// The only stored part of the State Replenishment page. Everything else there
// is derived in the browser from stock, orders and waybills.
export type StateReplenishmentNote = {
  id: string;
  stateKey: string;
  stateLabel: string;
  productId: string | null;
  productName: string;
  body: string;
  createdBy: string | null;
  createdByName: string;
  createdAt: string;
};
export const stateReplenishmentNotesApi = {
  list: () => get<{ notes: StateReplenishmentNote[] }>("/api/state-replenishment-notes"),
  create: (body: { stateKey: string; stateLabel: string; productId: string | null; productName: string; body: string }) =>
    post<{ note: StateReplenishmentNote }>("/api/state-replenishment-notes", body),
  remove: (id: string) => del<{ deleted: boolean }>(`/api/state-replenishment-notes/${encodeURIComponent(id)}`)
};

// ── Expenses ──────────────────────────────────────────────
export const expensesApi = {
  list: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<any[]>(`/api/expenses${qs}`);
  },
  create: (body: unknown) => post<any>("/api/expenses", body),
  delete: (id: string) => del<void>(`/api/expenses/${id}`),
  /** What the manager's wallet already paid toward this week's waybills (Bright, 9 Oct 2026). */
  waybillWeek: (date: string, productId?: string | null) => get<WaybillWeekPosition>(`/api/expenses/waybill-week?date=${encodeURIComponent(date)}${productId ? `&productId=${encodeURIComponent(productId)}` : ""}`)
};
export type WaybillWeekPosition = {
  weekStart: string; weekEnd: string; active: boolean;
  walletPayments: Array<{ id: string; amount: number; productId: string | null; description: string }>;
  typedTotals: Array<{ id: string; declared: number; booked: number; productId: string | null; description: string }>;
};

// ── Payroll ───────────────────────────────────────────────
export const payrollApi = {
  list: () => get<any[]>("/api/payroll"),
  preview: (body: { period: string }) => post<any>("/api/payroll/preview", body),
  generate: (body: { period: string; label?: string; notes?: string }) => post<any>("/api/payroll/generate", body),
  approve: (id: string) => patch<any>(`/api/payroll/${id}/approve`, {}),
  markPaid: (id: string) => patch<any>(`/api/payroll/${id}/mark-paid`, {}),
  spreadWeeklySalary: (month: string, week: number) => post<any>("/api/payroll/spread-weekly-salary", { month, week })
};

export const bonusCoachApi = {
  me: (weekStart: string) => get<any>(`/api/bonus-coach/me?${new URLSearchParams({ weekStart }).toString()}`),
  rep: (repId: string, weekStart: string) => get<any>(`/api/bonus-coach/rep/${repId}?${new URLSearchParams({ weekStart }).toString()}`)
};

export const managerBonusApi = {
  settings: () => get<any>("/api/manager-bonuses/settings"),
  summary: (weekStart: string, productIds?: string[]) => {
    const params = new URLSearchParams({ weekStart });
    if (productIds && productIds.length > 0) params.set("productIds", productIds.join(","));
    return get<any>(`/api/manager-bonuses/summary?${params.toString()}`);
  },
  updateSettings: (body: unknown) => patch<any>("/api/manager-bonuses/settings", body)
};

// Product Launch (Bright, 1 Nov 2026): Owner-only page moving a product between
// Silent Test, Soft Launch and Live (backend/src/routes/product-launch.ts).
export type ProductLaunchProduct = {
  id: string; name: string; sku: string | null; active: boolean; onOrderForm: boolean; imageUrl: string | null;
  stage: import("./product-launch").LaunchStage; settings: import("./product-launch").LaunchSettings;
};
export type ProductLaunchOrder = {
  id: string; productId: string; stage: import("./product-launch").LaunchStage; status: string;
  repId: string | null; repName: string | null; createdAt: string; revealedAt: string | null;
  deliveredDate: string | null; amount: number; quantity: number;
};
export type ProductLaunchEvent = {
  id: string; productId: string; from: import("./product-launch").LaunchStage; to: import("./product-launch").LaunchStage;
  ordersRevealed: number; note: string | null; by: string | null; at: string;
  /** Set when the test was ended: its hidden orders were cancelled or handed to the team. */
  endedWith: "cancelled" | "delivered" | null; ordersCancelled: number;
  /** The test's held abandoned carts: handed out to reps, or closed as Lost. */
  cartsHandedOut: number; cartsClosed: number;
};
export type ProductLaunchCart = {
  id: string; productId: string; status: string; repId: string | null; repName: string | null; createdAt: string;
};
export const productLaunchApi = {
  list: () => get<{ products: ProductLaunchProduct[]; orders: ProductLaunchOrder[]; carts: ProductLaunchCart[]; events: ProductLaunchEvent[] }>("/api/product-launch"),
  setStage: (productId: string, stage: import("./product-launch").LaunchStage, note?: string) =>
    put<{ productId: string; from: string; to: string; revealed: number }>(`/api/product-launch/${productId}/stage`, { stage, ...(note ? { note } : {}) }),
  /** A test that did not sell: switch the product off; hidden orders cancelled quietly or handed to the team. */
  endTest: (productId: string, orders: "cancel" | "deliver", note?: string) =>
    post<{ productId: string; ended: true; cancelled: number; revealed: number; cartsClosed: number }>(`/api/product-launch/${productId}/end`, { orders, ...(note ? { note } : {}) }),
  saveSettings: (productId: string, settings: Partial<import("./product-launch").LaunchSettings>) =>
    put<{ productId: string; settings: import("./product-launch").LaunchSettings }>(`/api/product-launch/${productId}/settings`, settings)
};

export const managerProductChallengesApi = {
  list: (window?: { from?: string; to?: string }) => {
    const params = new URLSearchParams();
    if (window?.from) params.set("from", window.from);
    if (window?.to) params.set("to", window.to);
    const query = params.toString();
    return get<any>(`/api/manager-product-challenges${query ? `?${query}` : ""}`);
  },
  create: (body: unknown) => post<any>("/api/manager-product-challenges", body),
  update: (id: string, body: unknown) => patch<any>(`/api/manager-product-challenges/${id}`, body),
  remove: (id: string) => del<void>(`/api/manager-product-challenges/${id}`),
  saveAllocations: (id: string, allocations: unknown[]) => put<any>(`/api/manager-product-challenges/${id}/allocations`, { allocations }),
  markIncentivePaid: (id: string, body: { note?: string; people: Array<{ kind: string; personId: string | null; personName: string; earned: number; rate: number | null }> }) =>
    post<any>(`/api/manager-product-challenges/${id}/incentive/paid`, body),
  undoIncentivePaid: (id: string, body: { kind: string; personId: string | null }) =>
    request<any>("DELETE", `/api/manager-product-challenges/${id}/incentive/paid`, body)
};

export const upsellBonusApi = {
  settings: () => get<any>("/api/upsell-bonuses/settings"),
  updateSettings: (body: unknown) => patch<any>("/api/upsell-bonuses/settings", body)
};

export type HeadOfSalesScorecardMetric = {
  key: string; label: string; weight: number;
  targetMode: "baseline" | "manual"; targetValue: number | null;
};

export const headOfSalesApi = {
  // range is optional: when the picker resolves to something other than a
  // full Sunday week (Today, Yesterday, a custom range) the server computes
  // over the real dates instead of snapping onto the containing week.
  overview: (repId: string, weekStart?: string, range?: { from: string; to: string }) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    if (range?.from && range?.to) { params.set("dateFrom", range.from); params.set("dateTo", range.to); }
    return get<any>(`/api/head-of-sales-rep/overview?${params.toString()}`);
  },
  scorecard: (repId: string, weekStart?: string) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    return get<any>(`/api/head-of-sales-rep/scorecard?${params.toString()}`);
  },
  // range is optional: when the picker resolves to something other than a
  // full Sunday week (Today, Yesterday, a custom range) the server computes
  // over the real dates instead of snapping onto the containing week.
  teamPerformance: (repId: string, weekStart?: string, range?: { from: string; to: string }) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    if (range?.from && range?.to) { params.set("dateFrom", range.from); params.set("dateTo", range.to); }
    return get<any>(`/api/head-of-sales-rep/team-performance?${params.toString()}`);
  },
  // range is optional: when the picker resolves to something other than a
  // full Sunday week (Today, Yesterday, a custom range) the server computes
  // over the real dates instead of snapping onto the containing week.
  upsellCrossSell: (repId: string, weekStart?: string, range?: { from: string; to: string }) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    if (range?.from && range?.to) { params.set("dateFrom", range.from); params.set("dateTo", range.to); }
    return get<any>(`/api/head-of-sales-rep/upsell-cross-sell?${params.toString()}`);
  },
  scorecardSettings: (repId: string) =>
    get<{ metrics: HeadOfSalesScorecardMetric[]; isDefault: boolean; defaults: HeadOfSalesScorecardMetric[] }>(
      `/api/head-of-sales-rep/scorecard-settings?repId=${encodeURIComponent(repId)}`),
  updateScorecardSettings: (metrics: Array<{ key: string; weight: number; targetMode: "baseline" | "manual"; targetValue: number | null }>) =>
    patch<{ metrics: HeadOfSalesScorecardMetric[]; isDefault: boolean }>(
      "/api/head-of-sales-rep/scorecard-settings", { metrics }),
  repCoaching: (repId: string, selectedRepId?: string, weekStart?: string) => {
    const params = new URLSearchParams({ repId });
    if (selectedRepId) params.set("selectedRepId", selectedRepId);
    if (weekStart) params.set("weekStart", weekStart);
    return get<any>(`/api/head-of-sales-rep/rep-coaching?${params.toString()}`);
  },
  callReviews: (repId: string, selectedRepId: string, weekStart?: string, weekEnd?: string) => {
    const params = new URLSearchParams({ repId, selectedRepId });
    if (weekStart) params.set("weekStart", weekStart);
    if (weekEnd) params.set("weekEnd", weekEnd);
    return get<any>(`/api/head-of-sales-rep/call-reviews?${params.toString()}`);
  },
  logCallReview: (body: {
    repId: string; selectedRepId: string; customerName: string; calledAt: string;
    durationSeconds?: number; outcome: string; starScore?: number; reviewerNotes?: string;
  }) => post<any>("/api/head-of-sales-rep/call-reviews", body),
  coachingPlan: (repId: string, selectedRepId: string) => {
    const params = new URLSearchParams({ repId, selectedRepId });
    return get<any>(`/api/head-of-sales-rep/coaching-plan?${params.toString()}`);
  },
  addCoachingActionItem: (body: {
    repId: string; selectedRepId: string; description: string; targetCount?: number; targetIsPercentage?: boolean; dueDate?: string;
  }) => post<any>("/api/head-of-sales-rep/coaching-plan/action-items", body),
  updateCoachingActionItem: (itemId: string, body: {
    repId: string; status?: string; completedCount?: number; description?: string; targetCount?: number; targetIsPercentage?: boolean; dueDate?: string | null;
  }) => patch<any>(`/api/head-of-sales-rep/coaching-plan/action-items/${itemId}`, body),
  deleteCoachingActionItem: (itemId: string, repId: string) =>
    del<any>(`/api/head-of-sales-rep/coaching-plan/action-items/${itemId}?${new URLSearchParams({ repId }).toString()}`),
  initiatives: (repId: string, weekStart?: string) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    return get<any>(`/api/head-of-sales-rep/initiatives?${params.toString()}`);
  },
  createInitiative: (body: {
    repId: string; title: string; description?: string; targetMetric?: string; startedAt?: string; targetDate?: string;
    initiativeType?: string; targetSegment?: string; priority?: string; expectedImpact?: string;
  }) => post<any>("/api/head-of-sales-rep/initiatives", body),
  updateInitiative: (initiativeId: string, body: {
    repId: string; title?: string; description?: string | null; status?: string; targetMetric?: string | null;
    startedAt?: string | null; targetDate?: string | null; outcomeSummary?: string | null; wasSuccessful?: boolean | null;
    initiativeType?: string; targetSegment?: string | null; customersOffered?: number; customersAccepted?: number;
    customersDelivered?: number; incrementalRevenue?: number; impactLevel?: string | null; priority?: string | null;
    expectedImpact?: string | null;
  }) => patch<any>(`/api/head-of-sales-rep/initiatives/${initiativeId}`, body),
  deleteInitiative: (initiativeId: string, repId: string) =>
    del<any>(`/api/head-of-sales-rep/initiatives/${initiativeId}?${new URLSearchParams({ repId }).toString()}`),
  initiativeLearnings: (initiativeId: string, repId: string) =>
    get<any>(`/api/head-of-sales-rep/initiatives/${initiativeId}/learnings?${new URLSearchParams({ repId }).toString()}`),
  addInitiativeLearning: (initiativeId: string, body: { repId: string; note: string; tag?: string }) =>
    post<any>(`/api/head-of-sales-rep/initiatives/${initiativeId}/learnings`, body),
  weeklyReport: (repId: string, weekStart?: string) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    return get<any>(`/api/head-of-sales-rep/weekly-report?${params.toString()}`);
  },
  saveWeeklyReport: (body: {
    repId: string; weekStart: string; summaryWins?: string; summaryChallenges?: string; nextWeekPlan?: string;
    keyLearnings?: string; additionalNotes?: string; focusTargetAov?: number; focusTargetDeliveryRate?: number; focusTargetUpsellRate?: number;
  }) => put<any>("/api/head-of-sales-rep/weekly-report", body),
  submitWeeklyReport: (body: { repId: string; weekStart: string }) =>
    post<any>("/api/head-of-sales-rep/weekly-report/submit", body),
  bonusSettings: (repId: string) =>
    get<any>(`/api/head-of-sales-rep/bonus-settings?${new URLSearchParams({ repId }).toString()}`),
  updateBonusSettings: (body: { repId: string; currency?: string; tiers: any[] }) =>
    patch<any>("/api/head-of-sales-rep/bonus-settings", body),
  bonusPayouts: (repId: string, weekStart?: string) => {
    const params = new URLSearchParams({ repId });
    if (weekStart) params.set("weekStart", weekStart);
    return get<any>(`/api/head-of-sales-rep/bonus-payouts?${params.toString()}`);
  },
  saveBonusPayout: (body: {
    repId: string; weekStart: string; upsellImprovement?: boolean; initiativeSuccess?: boolean; notes?: string;
  }) => put<any>("/api/head-of-sales-rep/bonus-payouts", body),
  markBonusPaid: (body: { repId: string; weekStart: string }) =>
    post<any>("/api/head-of-sales-rep/bonus-payouts/mark-paid", body)
};

// Upsell & Cross-Selling Performance (Manager Dashboard). The call log only -
// upsell offers and answers per confirmation call, plus each rep's latest
// weekly target. The money is worked out in the browser, by the same
// calculation as the Upsell & Cross-Sell Bonus tab.
export type UpsellPerformanceOffer = {
  response: "accepted" | "declined" | "consider_later" | "not_appropriate" | "waived_no_offer";
  refusalReason: string | null;
  offeredQuantity: number | null;
  offeredPackageName: string | null;
  offeredProductName: string | null;
};
export type UpsellPerformanceLogRow = {
  orderId: string;
  repId: string;
  attemptedAt: string;
  attemptedKey: string;
  eligible: boolean;
  exemptionReason: string | null;
  productId: string | null;
  productName: string;
  originalQuantity: number;
  upsell: UpsellPerformanceOffer | null;
};
export type UpsellPerformanceLog = {
  dateFrom: string;
  dateTo: string;
  attempts: UpsellPerformanceLogRow[];
  targets: Array<{ repId: string; targetPct: number; weekStart: string }>;
};
export const upsellPerformanceApi = {
  log: (dateFrom: string, dateTo: string) =>
    get<UpsellPerformanceLog>(`/api/upsell-performance/log?${new URLSearchParams({ dateFrom, dateTo }).toString()}`)
};

export const repWeeklyTargetsApi = {
  list: (weekStart: string) => get<any>(`/api/rep-weekly-targets?${new URLSearchParams({ weekStart }).toString()}`),
  save: (body: unknown) => patch<any>("/api/rep-weekly-targets", body)
};

export const managerDashboardAlertsApi = {
  stockMismatches: () => get<{ rows: any[] }>("/api/manager-dashboard/stock-mismatches")
};

export type RecoveryCandidateRow = {
  id: string; customer: string; phone: string; status: string;
  amount: number; currency: string;
  productName?: string | null; packageName?: string | null; quantity?: number | null;
  addOns?: Array<{ name: string; quantity: number }>;
  freeGifts?: Array<{ name: string; quantity: number }>;
  upgradedFrom?: number | null; upgradedTo?: number | null;
  location?: string | null; callOutcome?: string | null; response?: string | null;
  // The candidate card shows these before a claim, and a Recovery Rep's
  // GET /api/orders never contains an unclaimed candidate to fall back on.
  state?: string | null; city?: string | null; address?: string | null;
  closedAt: string; createdAt: string; reason: string;
};
export type RecoveryWorklistRow = {
  orderId: string; customer: string; phone: string;
  state?: string | null; city?: string | null;
  productName?: string | null; amount: number; currency: string; status: string;
  category: string; categoryCode: string; categoryLabel: string; priority: number;
  lastOutcome?: string | null; scheduledDate?: string | null; daysSinceClosed?: number | null;
  assignedRepId?: string | null; customerOrders: number; customerDelivered: number;
};
export type RecoveryWorklistView = {
  rows: RecoveryWorklistRow[];
  counts: Record<string, number>;
  dormantDays: number;
  categories: Record<string, { code: string; label: string; blurb: string }>;
  notTracked: string[];
};
export type RecoveryCandidatesView = {
  rows: RecoveryCandidateRow[];
  cap: number; held: number; remaining: number; canClaim: boolean;
};

export type RecoveryCalendarDay = {
  day: string;
  followUp: number;
  retention: number;
  delivered: number;
  claimed: number;
  heldAtStart?: number;
  status: "none" | "rest" | "critical" | "below" | "above";
  attainment: number | null;
  /** Board was full, so no claim was possible - not counted as a miss. */
  claimCapped: boolean;
};

export type RecoveryCalendarView = {
  from: string;
  to: string;
  targets: { followUp: number; retention: number; delivered: number; claimed: number } | null;
  bonusPerRecoveredOrder: number;
  monthlyRecoveredTarget: number;
  days: RecoveryCalendarDay[];
  followUpTotal: number;
  retentionTotal: number;
  deliveredTotal: number;
  claimedTotal: number;
  claimDaysMet: number;
  claimDaysMissed: number;
  claimDaysAtCap: number;
  claimCap: number;
  belowTargetDays: number;
  aboveTargetDays: number;
  restDays: number;
};

export type RecoveryFollowUpEntry = {
  at: string; outcome: string; note: string; reached: boolean; channel: string; repName: string;
};
/** Per order: the rep's own newest attempt, and the newest by anyone else. */
export type RecoveryFollowUpPairs = Record<string, {
  mine: RecoveryFollowUpEntry | null;
  prior: RecoveryFollowUpEntry | null;
}>;

export type RecoveryDayActivity = {
  day: string;
  followUps: Array<{
    orderId: string; customer: string; phone: string; status: string;
    at: string; channel: string; outcome: string; note: string;
    reached: boolean; nextActionAt: string | null;
    /** Identical saves collapsed into one row - see the endpoint's warning. */
    repeats: number;
  }>;
  retention: Array<{ orderId: string; customer: string; at: string; stage: string; outcome: string; response: string }>;
  claimed: Array<{ orderId: string; customer: string; phone: string; status: string; amount: number }>;
  delivered: Array<{ orderId: string; customer: string; amount: number }>;
};

export const recoveryRepKpiApi = {
  dayActivity: (day: string, repId?: string) => {
    const qs = new URLSearchParams({ day });
    if (repId) qs.set("repId", repId);
    return get<RecoveryDayActivity>(`/api/recovery-rep-kpi/day-activity?${qs.toString()}`);
  },
  followUpPairs: (repId?: string) =>
    get<{ pairs: RecoveryFollowUpPairs }>(
      `/api/recovery-rep-kpi/follow-up-pairs${repId ? `?repId=${encodeURIComponent(repId)}` : ""}`),
  calendar: (params: { repId?: string; dateFrom?: string; dateTo?: string }) => {
    const qs = new URLSearchParams();
    if (params.repId) qs.set("repId", params.repId);
    if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
    if (params.dateTo) qs.set("dateTo", params.dateTo);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return get<RecoveryCalendarView>(`/api/recovery-rep-kpi/calendar${suffix}`);
  },
  candidates: (repId?: string) =>
    get<RecoveryCandidatesView>(`/api/recovery-rep-kpi/candidates${repId ? `?repId=${encodeURIComponent(repId)}` : ""}`),
  worklist: (dormantDays?: number) =>
    get<RecoveryWorklistView>(`/api/recovery-rep-kpi/worklist${dormantDays ? `?dormantDays=${dormantDays}` : ""}`),
  claimCandidate: (orderId: string, repId?: string) =>
    post<{ ok: boolean; held: number; cap: number; remaining: number; claimedAt: string }>(
      "/api/recovery-rep-kpi/claim", { orderId, repId }),
  summary: (params: { repId?: string; month?: string; dateFrom?: string; dateTo?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.repId) qs.set("repId", params.repId);
    if (params.dateFrom && params.dateTo) {
      qs.set("dateFrom", params.dateFrom);
      qs.set("dateTo", params.dateTo);
    } else if (params.month) {
      qs.set("month", params.month);
    }
    const suffix = qs.toString();
    return get<any>(`/api/recovery-rep-kpi/summary${suffix ? `?${suffix}` : ""}`);
  },
  updateSettings: (body: unknown) => patch<any>("/api/recovery-rep-kpi/settings", body)
};

export type RetentionDueStage = "satisfaction_check" | "review_referral" | "retention_sale" | "needs_resolution" | "win_back" | null;
export type RetentionPriorityBand = "critical" | "overdue" | "high_value" | "satisfaction_due" | "review_referral_due" | "revenue_opportunity";
export type RetentionLifecycleStage = "delivered" | "satisfaction_check" | "review_testimonial" | "referral" | "repeat_sale" | "win_back" | "needs_resolution";

export interface RetentionWorklistRow {
  orderId: string;
  customerName: string;
  phone: string;
  deliveredDate: string;
  daysSinceDelivery: number;
  dueStage: RetentionDueStage;
  lifecycleStage: RetentionLifecycleStage;
  stageEnteredDate: string;
  stageDueDate: string;
  overdueBy: number;
  priorityBand: RetentionPriorityBand;
  orderAmount: number;
  orderCurrency: string;
  productName: string;
  assignedRepId: string | null;
  assignedRepName: string | null;
  lastTouchpoint: {
    stage: string;
    loggedAt: string;
    satisfactionOutcome: string | null;
    reachStatus: string | null;
    customerResponse: string | null;
    nextAction: string | null;
    reviewCollected: boolean;
    referralCollected: boolean;
    retentionOutcome: string | null;
  } | null;
  lastContactAt: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  nextActionNote: string | null;
  followUpStatus: "scheduled" | "due" | "overdue" | null;
  discountOwed: boolean;
  reviewRequested: boolean;
  reviewCollected: boolean;
  referralRequested: boolean;
  referralCollected: boolean;
  doNotContact: boolean;
}

export interface RetentionCustomerRow {
  id: string;
  name: string;
  phone: string;
  city: string;
  state: string;
  customerSince: string;
  totalOrders: number;
  deliveredOrders: number;
  rejectedOrders: number;
  totalSpent: number;
  // Delivered-only, and excluding the first order (acquisition, not
  // retention) - so repeatRevenue can never exceed totalSpent.
  repeatOrders: number;
  repeatRevenue: number;
  firstOrderAmount: number;
  daysSinceLastOrder: number | null;
  lastOrderAmount: number;
  currency: string;
  lastOrderId: string;
  lastProduct: string;
  lastPackage: string;
  lastQuantity?: number;
  lastOrderDate: string;
  productsPurchased: string[];
  lifecycleStage: RetentionLifecycleStage;
  stageEnteredDate: string;
  stageDueDate: string;
  lastContactAt: string | null;
  nextAction: string;
  nextActionAt: string | null;
  nextActionOrderId: string;
  assignedRepId: string | null;
  assignedRepName: string | null;
  priorityBand: RetentionPriorityBand;
  complaintOpen: boolean;
  doNotContact: boolean;
  activeRetention: boolean;
  reviewStatus: "received" | "requested" | "not_requested";
  referralStatus: "received" | "requested" | "not_requested";
  repeatSaleStatus: string;
  status: "active" | "repeat_customer" | "high_value" | "unresolved_issue" | "do_not_contact";
  lastOutcome: string | null;
}

export interface RetentionBonusSummary {
  dateFrom: string;
  dateTo: string;
  userId: string;
  satisfactionChecksLogged: number;
  writtenReviewsCollected: number;
  videoTestimonialsCollected: number;
  referralsCollected: number;
  // Accepted repeat sales whose order has not delivered yet. The bonus vests
  // on delivery, so these are earned-but-not-yet-payable rather than lost.
  retentionSalesPendingDelivery?: number;
  retentionSalesConverted: Array<{ resultingOrderId: string; amount: number }>;
  breakdown: {
    satisfactionBonus: number;
    reviewBonus: number;
    videoBonus: number;
    referralBonus: number;
    retentionSaleBonus: number;
    total: number;
  };
}

export interface RetentionBonusSettings {
  satisfactionCheckBonus: number;
  writtenReviewBonus: number;
  videoTestimonialBonus: number;
  referralBonus: number;
  retentionSaleBonusPct: number;
  customerDiscountPct: number;
  highValueOrderThreshold: number;
  monthlyBonusTarget: number;
}

export interface RetentionTouchpointPayload {
  orderId: string;
  stage: "satisfaction_check" | "review_referral" | "retention_sale";
  reachStatus?: "reached" | "not_reached" | "not_reachable" | "wrong_number";
  customerResponse?: "satisfied" | "neutral" | "complaint";
  nextAction?: "request_review" | "request_referral" | "offer_another_product" | "schedule_follow_up" | "needs_resolution" | "not_interested" | "do_not_contact";
  nextActionAt?: string;
  nextActionNote?: string;
  callDurationSeconds?: number | null;
  // satisfaction_check
  satisfactionOutcome?: string;
  satisfactionNotes?: string;
  // review_referral
  reviewCollected?: boolean;
  reviewText?: string;
  reviewIsVideo?: boolean;
  mediaUrls?: string[];
  adPermissionGranted?: boolean;
  referralCollected?: boolean;
  referralContactName?: string;
  referralContactPhone?: string;
  customerDiscountOwed?: boolean;
  customerDiscountNote?: string;
  reviewRequested?: boolean;
  referralRequested?: boolean;
  // retention_sale
  offeredProductId?: string;
  offeredPackageId?: string;
  retentionOutcome?: "accepted" | "declined" | "no_response";
  resultingOrderId?: string;
}

export interface RetentionDashboardSummary {
  dateFrom: string;
  dateTo: string;
  kpis: {
    dueToday: number;
    overdue: number;
    contacted: number;
    issuesResolved: number;
    reviews: number;
    referrals: number;
    repeatCustomers: number;
    repeatSalesRevenue: number;
  };
  lifecyclePipeline: {
    delivered: number;
    satisfactionDue: number;
    reviewDue: number;
    referralDue: number;
    retentionSaleDue: number;
    winBack: number;
    needsResolution: number;
  };
  reviewsReferrals: {
    reviewsRequested: number;
    reviewsReceived: number;
    reviewConversionPct: number | null;
    referralsRequested: number;
    referralsReceived: number;
    referralConversionPct: number | null;
  };
  retentionRevenue: {
    repeatSalesRevenue: number;
    repeatCustomers: number;
    avgRepeatOrder: number;
    grossContribution: number;
    retentionRepCost: number;
    roi: number | null;
  };
  repPerformance: {
    tasksAssigned: number;
    tasksCompleted: number;
    completionRatePct: number;
    customersReached: number;
    contactRatePct: number;
    issuesResolved: number;
    reviewsReceived: number;
    referralsGenerated: number;
    repeatPurchases: number;
    retentionRevenue: number;
    avgRepeatOrder: number;
    roi: number | null;
    revenueOverTime: Array<{ label: string; current: number }>;
    revenueBySource: Array<{ label: string; amount: number; pct: number }>;
  };
  repBreakdown?: Array<{
    repId: string; repName: string; tasksAssigned: number; tasksCompleted: number; completionRatePct: number;
    issuesResolved: number; reviewConversionPct: number | null; referralConversionPct: number | null; retentionRevenue: number;
  }>;
  bonus: { earned: number; target: number; progressPct: number };
}

// One order, itemised: main product + upsell + cross-sell add-ons + free
// gifts. mainAmount is the order total minus the cross-sell lines, so main
// and add-ons always reconcile to `amount`.
export interface RetentionOrderBreakdown {
  orderId: string;
  product: string;
  package: string;
  quantity: number;
  mainAmount: number;
  crossSellTotal: number;
  amount: number;
  currency: string;
  deliveredDate: string | null;
  createdAt: string | null;
  status: string;
  crossSells: Array<{
    productId: string | null;
    productName: string;
    quantity: number;
    amount: number;
    addedByName: string | null;
    addedByRole: string | null;
    addedAt: string | null;
    selectionSource: string | null;
  }>;
  freeGifts: Array<{ productName: string; quantity: number; source: "package" | "added" }>;
  upsell: { fromQty: number | null; toQty: number | null; note: string | null } | null;
}

export interface RetentionCustomerDetail {
  customer: { name: string; phone: string; address: string; city: string; state: string; customerSince: string; status: string };
  summary: { totalOrders: number; totalSpent: number; delivered: number; wrongDamagedReportsCount: number; ltv: number };
  latestOrder: RetentionOrderBreakdown | null;
  orderHistory: RetentionOrderBreakdown[];
  timeline: Array<{ type: string; at: string; detail: string }>;
  nextAction: {
    recommendedText: string;
    dueStage: string | null;
    orderId: string | null;
    dueAt: string | null;
    source: "lifecycle" | "scheduled_follow_up";
  };
}

export interface RetentionProductTiming {
  satisfactionDays?: number;
  reviewDays?: number;
  repeatSaleStartDays?: number;
  repeatSaleEndDays?: number;
  winBackEndDays?: number;
}

// Manually-created retention tasks (migration 178). These sit alongside the
// derived lifecycle worklist and are deliberately NOT part of the bonus or
// KPI math - a manual task is a reminder, not a business event.
export type RetentionManualTaskType =
  | "satisfaction_check" | "complaint_follow_up" | "review_request" | "referral_request"
  | "repeat_sale_offer" | "win_back_call" | "scheduled_follow_up" | "general_check_in";

export interface RetentionManualTask {
  id: string;
  orderId: string | null;
  customerName: string;
  customerPhone: string;
  taskType: RetentionManualTaskType;
  title: string;
  note: string | null;
  priority: "high" | "medium" | "low";
  status: "pending" | "completed" | "cancelled";
  dueAt: string;
  assignedRepId: string | null;
  assignedRepName: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface RetentionManualTaskInput {
  orderId?: string | null;
  customerName: string;
  customerPhone: string;
  taskType: RetentionManualTaskType;
  title: string;
  note?: string | null;
  priority: "high" | "medium" | "low";
  dueAt: string;
  assignedRepId?: string | null;
}

// Referrals (migration 181) have their own lifecycle: a lead becomes
// converted only when the referee actually places an order, and the reward
// is tracked separately from the conversion.
export interface RetentionReferral {
  id: string;
  referrerOrderId: string | null;
  referrerName: string;
  referrerPhone: string;
  refereeName: string;
  refereePhone: string;
  productInterested: string | null;
  source: "whatsapp" | "facebook" | "instagram" | "website" | "phone" | "other";
  status: "new_lead" | "in_progress" | "converted" | "not_converted";
  referralDate: string;
  convertedAt: string | null;
  convertedOrderId: string | null;
  rewardAmount: number;
  rewardStatus: "not_eligible" | "pending" | "paid";
  rewardPaidAt: string | null;
  assignedRepId: string | null;
  assignedRepName: string | null;
  notes: string | null;
  createdAt: string;
}

export interface RetentionReferralInput {
  referrerOrderId?: string | null;
  referrerName: string;
  referrerPhone: string;
  refereeName: string;
  refereePhone: string;
  productInterested?: string | null;
  source: RetentionReferral["source"];
  assignedRepId?: string | null;
  notes?: string | null;
}

export interface RetentionActivityLogRow {
  id: string;
  activityType: "outcome" | "call" | "whatsapp";
  orderId: string;
  customerName: string;
  phone: string;
  productName: string;
  orderAmount: number;
  orderCurrency: string;
  stage: "satisfaction_check" | "review_referral" | "retention_sale" | null;
  loggedBy: string | null;
  loggedByName: string;
  loggedAt: string;
  reachStatus: string | null;
  customerResponse: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  nextActionNote: string | null;
  // Migration 179. Null means the rep did not record a duration (every
  // touchpoint before that migration) - averages must skip those.
  callDurationSeconds: number | null;
  satisfactionOutcome: string | null;
  satisfactionNotes: string | null;
  reviewRequestedAt: string | null;
  reviewCollected: boolean | null;
  reviewIsVideo: boolean | null;
  reviewText: string | null;
  // Migration 180. Null rating = not scored; averages must skip those.
  reviewRating: number | null;
  reviewSource: string | null;
  // Null status = not yet triaged; the UI treats it as pending so nothing
  // is auto-published without a human.
  reviewStatus: "pending" | "published" | "not_approved" | "rejected" | null;
  reviewSharedCount: number;
  mediaUrls: string[] | null;
  adPermissionGranted: boolean | null;
  referralRequestedAt: string | null;
  referralCollected: boolean | null;
  referralContactName: string | null;
  referralContactPhone: string | null;
  customerDiscountOwed: boolean | null;
  customerDiscountClearedAt: string | null;
  offeredProductId: string | null;
  offeredPackageId: string | null;
  retentionOutcome: string | null;
  resultingOrderId: string | null;
}

export const customerRetentionApi = {
  customers: (params: { repId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.repId && params.repId !== "all") qs.set("repId", params.repId);
    const suffix = qs.toString();
    return get<{ rows: RetentionCustomerRow[] }>(`/api/customer-retention/customers${suffix ? `?${suffix}` : ""}`);
  },
  activityLog: (params: { dateFrom?: string; dateTo?: string; stage?: string; repId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
    if (params.dateTo) qs.set("dateTo", params.dateTo);
    if (params.stage) qs.set("stage", params.stage);
    if (params.repId) qs.set("repId", params.repId);
    if (params.search) qs.set("search", params.search);
    const suffix = qs.toString();
    return get<{ rows: RetentionActivityLogRow[] }>(`/api/customer-retention/activity-log${suffix ? `?${suffix}` : ""}`);
  },
  customerDetail: (phone: string) => get<RetentionCustomerDetail>(`/api/customer-retention/customer/${encodeURIComponent(phone)}`),
  dashboardSummary: (params: { dateFrom?: string; dateTo?: string; repId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
    if (params.dateTo) qs.set("dateTo", params.dateTo);
    if (params.repId) qs.set("repId", params.repId);
    const suffix = qs.toString();
    return get<RetentionDashboardSummary>(`/api/customer-retention/dashboard-summary${suffix ? `?${suffix}` : ""}`);
  },
  worklist: (params: { stage?: string; search?: string; minValue?: number; priority?: string; product?: string; assignedRepId?: string; includeAll?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.stage && params.stage !== "all") qs.set("stage", params.stage);
    if (params.search) qs.set("search", params.search);
    if (typeof params.minValue === "number") qs.set("minValue", String(params.minValue));
    if (params.priority && params.priority !== "all") qs.set("priority", params.priority);
    if (params.product && params.product !== "all") qs.set("product", params.product);
    if (params.assignedRepId && params.assignedRepId !== "all") qs.set("assignedRepId", params.assignedRepId);
    if (params.includeAll) qs.set("includeAll", "true");
    const suffix = qs.toString();
    return get<{ rows: RetentionWorklistRow[] }>(`/api/customer-retention/worklist${suffix ? `?${suffix}` : ""}`);
  },
  retentionSuggestion: (orderId: string) => get<{ suggestion: { productId: string; packageId: string | null } | null }>(`/api/customer-retention/order/${encodeURIComponent(orderId)}/retention-suggestion`),
  trackAction: (body: { orderId: string; actionType: "call" | "whatsapp"; context?: string }) =>
    post<{ row: Record<string, unknown> }>("/api/customer-retention/action-events", body),
  logTouchpoint: (body: RetentionTouchpointPayload) => post<{ row: Record<string, unknown> }>("/api/customer-retention/touchpoints", body),
  updateTouchpoint: (id: string, body: { mediaUrls?: string[]; customerDiscountCleared?: boolean; resultingOrderId?: string }) =>
    patch<{ row: Record<string, unknown> }>(`/api/customer-retention/touchpoints/${id}`, body),
  uploadMedia: (dataUrl: string) => post<{ url: string; path: string }>("/api/customer-retention/media/upload", { dataUrl }),
  bonusSummary: (params: { dateFrom?: string; dateTo?: string; userId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
    if (params.dateTo) qs.set("dateTo", params.dateTo);
    if (params.userId) qs.set("userId", params.userId);
    const suffix = qs.toString();
    return get<RetentionBonusSummary>(`/api/customer-retention/bonus-summary${suffix ? `?${suffix}` : ""}`);
  },
  settings: () => get<{ settings: RetentionBonusSettings }>("/api/customer-retention/settings"),
  updateSettings: (body: Partial<RetentionBonusSettings>) => patch<{ settings: RetentionBonusSettings }>("/api/customer-retention/settings", body),
  productTiming: () => get<{ products: Array<{ id: string; name: string; timing: RetentionProductTiming | null }> }>("/api/customer-retention/product-timing"),
  updateProductTiming: (productId: string, timing: RetentionProductTiming) =>
    patch<{ product: { id: string; name: string; timing: RetentionProductTiming | null } }>(`/api/customer-retention/product-timing/${encodeURIComponent(productId)}`, timing),
  // Manual tasks live alongside the derived lifecycle worklist - see
  // migration 178. `pendingMigration` lets the Tasks page degrade to
  // derived-only rather than erroring if 178 has not been applied yet.
  tasks: () => get<{ rows: RetentionManualTask[]; pendingMigration?: boolean }>("/api/customer-retention/tasks"),
  createTask: (body: RetentionManualTaskInput) => post<{ row: RetentionManualTask }>("/api/customer-retention/tasks", body),
  updateTask: (id: string, body: Partial<Pick<RetentionManualTask, "status" | "priority" | "dueAt" | "assignedRepId" | "title" | "note">>) =>
    patch<{ row: RetentionManualTask }>(`/api/customer-retention/tasks/${encodeURIComponent(id)}`, body),
  bulkAssignTasks: (taskIds: string[], assignedRepId: string | null) =>
    post<{ updated: number }>("/api/customer-retention/tasks/bulk-assign", { taskIds, assignedRepId }),
  importTasks: (tasks: RetentionManualTaskInput[]) =>
    post<{ imported: number }>("/api/customer-retention/tasks/import", { tasks }),
  // Review moderation (migration 180) - status/rating/source are editorial
  // decisions made after the review was captured.
  moderateReview: (touchpointId: string, body: {
    reviewStatus?: "pending" | "published" | "not_approved" | "rejected";
    reviewRating?: number | null;
    reviewSource?: string | null;
    incrementShared?: boolean;
  }) => patch<{ ok: true }>(`/api/customer-retention/reviews/${encodeURIComponent(touchpointId)}`, body),
  referrals: () => get<{ rows: RetentionReferral[]; pendingMigration?: boolean }>("/api/customer-retention/referrals"),
  createReferral: (body: RetentionReferralInput) => post<{ row: RetentionReferral }>("/api/customer-retention/referrals", body),
  updateReferral: (id: string, body: Partial<Pick<RetentionReferral, "status" | "convertedOrderId" | "rewardAmount" | "rewardStatus" | "assignedRepId" | "productInterested" | "notes">>) =>
    patch<{ row: RetentionReferral }>(`/api/customer-retention/referrals/${encodeURIComponent(id)}`, body)
};

// ── Sales Closer: manually logged social-DM leads ──────────────────────
export type SalesLead = {
  id: string;
  fullName: string;
  phone: string;
  alternatePhone: string;
  whatsappNumber: string;
  email: string;
  preferredContactMethod: "whatsapp" | "call" | "sms" | "email";
  state: string;
  city: string;
  address: string;
  source: "whatsapp" | "instagram" | "tiktok" | "facebook" | "website" | "phone" | "referral" | "other";
  campaign: string;
  interestedProductIds: string[];
  packageId: string | null;
  notes: string;
  status: "new_lead" | "contacted" | "qualified" | "follow_up" | "order_created" | "not_interested";
  tags: string[];
  priority: "low" | "medium" | "high";
  assignedCloserId: string | null;
  followUpAt: string | null;
  convertedOrderId: string | null;
  convertedAt: string | null;
  lastActivityAt: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

// convertedOrderId/convertedAt ARE settable here - Convert to Order writes
// them once a real order exists (the id/lastActivityAt/createdBy/timestamps
// below stay server-only).
export type SalesLeadInput = Partial<Omit<SalesLead, "id" | "lastActivityAt" | "createdBy" | "createdAt" | "updatedAt">>;

export type SalesLeadKpi = { value: number; deltaVsYesterday: number };
export type SalesCloserOverview = {
  kpis: { newLeads: SalesLeadKpi; contacted: SalesLeadKpi; qualified: SalesLeadKpi; ordersCreated: SalesLeadKpi; delivered: SalesLeadKpi };
  funnel: { newLeads: number; contacted: number; qualified: number; ordersCreated: number; delivered: number };
  conversionRates: { leadToOrder: number; leadToDelivered: number; orderConversionRate: number };
  followUpsDue: Array<{ id: string; fullName: string; productNames: string[]; followUpAt: string }>;
  performanceThisMonth: { leads: number; ordersCreated: number; deliveredOrders: number; deliveryRate: number; aovDelivered: number; deliveredRevenue: number; upsellRevenue: number; crossSellRevenue: number };
  recentLeads: Array<{ id: string; fullName: string; productNames: string[]; source: string; status: string; createdAt: string }>;
};
export type SalesCloserFollowUpRow = {
  id: string;
  fullName: string;
  phone: string;
  whatsappNumber: string;
  productNames: string[];
  source: string;
  status: string;
  priority: string;
  followUpAt: string;
  lastActivityAt: string;
  overdue: boolean;
};
export type SalesCloserFollowUps = {
  kpis: { totalFollowUps: number; dueToday: number; dueThisWeek: number; overdue: number; converted: number };
  rows: SalesCloserFollowUpRow[];
};

export type SalesCloserOrderKpi = { value: number; deltaVsLastMonth: number };
export type SalesCloserOrderRow = {
  id: string;
  customer: string;
  productName: string;
  packageName: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
  closedByCloserName: string;
  deliveredDate: string | null;
};
export type SalesCloserOrders = {
  kpis: { ordersCreated: SalesCloserOrderKpi; deliveredOrders: SalesCloserOrderKpi; deliveredRevenue: SalesCloserOrderKpi; aov: SalesCloserOrderKpi; deliveryRate: SalesCloserOrderKpi };
  orders: SalesCloserOrderRow[];
  conversionSummaryThisMonth: { leadsCaptured: number; ordersCreated: number; deliveredOrders: number; leadToOrderRate: number; leadToDeliveredRate: number };
  topProducts: Array<{ productName: string; orders: number; revenue: number }>;
};

export type SalesCloserPerformance = {
  funnel: { newLeads: number; contacted: number; qualified: number; ordersCreated: number; delivered: number };
  conversionRates: { leadToOrder: number; leadToDelivered: number; orderConversionRate: number };
  trend: Array<{ date: string; leads: number; orders: number }>;
  leadsBySource: Array<{ source: string; count: number }>;
  topProducts: Array<{ productName: string; orders: number; delivered: number; revenue: number; aov: number; conversionRate: number }>;
  summary: { leadsCaptured: number; ordersCreated: number; deliveredOrders: number; deliveredRevenue: number; aov: number; leadToOrderRate: number; leadToDeliveredRate: number; upsellRevenue: number; crossSellRevenue: number };
};

export type SalesCloserBonusTier = { id: string; label: string; minValue: number; amount: number };
export type SalesCloserBonusComponent = {
  id: string;
  label: string;
  description: string;
  metric: "leadToOrderRate" | "leadToDeliveredRate" | "aov" | "upsellCrossSellRevenue" | "activityScore" | "deliveryRate";
  tiers: SalesCloserBonusTier[];
};
export type SalesCloserBonusSettings = { currency: string; components: SalesCloserBonusComponent[]; allocatedSalaryMonthly: number; packagingCostPerUnit: number; updatedAt: string | null };
export type SalesCloserBonusComponentResult = { id: string; label: string; metric: string; achieved: number; tierId: string | null; tierLabel: string | null; amount: number };
export type SalesCloserBonusRecord = { id: string; monthStart: string; componentResults: SalesCloserBonusComponentResult[]; totalAmount: number; status: "Pending" | "Paid"; notes: string | null; paidAt: string | null };
export type SalesCloserBonus = {
  monthStart: string;
  settings: SalesCloserBonusSettings;
  record: SalesCloserBonusRecord | null;
  preview: { componentResults: SalesCloserBonusComponentResult[]; totalAmount: number } | null;
  summary: { totalEarnedThisMonth: number; totalPotential: number; bonusPaid: number; payoutPending: number };
  history: Array<{ monthStart: string; totalAmount: number; status: "Pending" | "Paid"; paidAt: string | null }>;
};

export type SalesCloserLeaderboardRow = {
  closerId: string;
  closerName: string;
  active: boolean;
  leads: number;
  orders: number;
  leadToOrderRate: number;
  delivered: number;
  leadToDeliveredRate: number;
  aov: number;
  revenue: number;
};

export type SalesCloserCostProfitability = {
  monthStart: string;
  deliveredRevenue: number;
  productCost: number;
  deliveryCost: number;
  packaging: number;
  discounts: number;
  closerBonus: number;
  allocatedSalary: number;
  netProfit: number;
  deliveredOrders: number;
  deliveredUnits: number;
};

export const salesLeadsApi = {
  list: (status?: string) => {
    const qs = status && status !== "all" ? `?status=${encodeURIComponent(status)}` : "";
    return get<{ leads: SalesLead[] }>(`/api/sales-leads${qs}`);
  },
  detail: (id: string) => get<SalesLead>(`/api/sales-leads/${encodeURIComponent(id)}`),
  create: (body: SalesLeadInput) => post<SalesLead>("/api/sales-leads", body),
  update: (id: string, body: SalesLeadInput) => patch<SalesLead>(`/api/sales-leads/${encodeURIComponent(id)}`, body),
  overview: () => get<SalesCloserOverview>("/api/sales-leads/overview"),
  followUps: () => get<SalesCloserFollowUps>("/api/sales-leads/follow-ups"),
  orders: () => get<SalesCloserOrders>("/api/sales-leads/orders"),
  performance: () => get<SalesCloserPerformance>("/api/sales-leads/performance"),
  bonusSettings: () => get<{ settings: SalesCloserBonusSettings }>("/api/sales-leads/bonus-settings"),
  updateBonusSettings: (body: Partial<Pick<SalesCloserBonusSettings, "currency" | "components" | "allocatedSalaryMonthly" | "packagingCostPerUnit">>) => patch<{ settings: SalesCloserBonusSettings }>("/api/sales-leads/bonus-settings", body),
  bonus: (monthStart?: string, closerId?: string) => {
    const qs = new URLSearchParams();
    if (monthStart) qs.set("monthStart", monthStart);
    if (closerId) qs.set("closerId", closerId);
    const suffix = qs.toString();
    return get<SalesCloserBonus>(`/api/sales-leads/bonus${suffix ? `?${suffix}` : ""}`);
  },
  saveBonus: (body: { closerId: string; monthStart: string; notes?: string }) => put<{ id: string; totalAmount: number }>("/api/sales-leads/bonus", body),
  markBonusPaid: (body: { closerId: string; monthStart: string }) => post<{ id: string; status: "Paid" }>("/api/sales-leads/bonus/mark-paid", body),
  closersLeaderboard: (monthStart?: string) => {
    const qs = monthStart ? `?monthStart=${encodeURIComponent(monthStart)}` : "";
    return get<{ monthStart: string; rows: SalesCloserLeaderboardRow[] }>(`/api/sales-leads/closers-leaderboard${qs}`);
  },
  costProfitability: (closerId: string, monthStart?: string) => {
    const qs = new URLSearchParams({ closerId });
    if (monthStart) qs.set("monthStart", monthStart);
    return get<SalesCloserCostProfitability>(`/api/sales-leads/cost-profitability?${qs.toString()}`);
  }
};

// ── Recovery templates: offers, call scripts, broadcast messages ──────────
// Migration 182. Sending is NOT done here - the app dispatches through the
// existing WhatsApp custom-send and then calls recordSend, so the audit trail
// is written by whoever actually sent it.
export interface RecoveryTemplate {
  id: string;
  kind: "offer" | "script" | "message";
  name: string;
  body: string;
  offerType: "discount_pct" | "free_shipping" | "bundle" | "new_arrival" | "other" | null;
  discountPct: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RecoveryTemplateUsage {
  templateId: string;
  name: string;
  kind: string;
  sends: number;
  conversions: number;
  conversionPct: number;
  revenue: number;
}

export interface RecoveryTemplateSendInput {
  templateId?: string | null;
  orderId?: string | null;
  customerName?: string | null;
  customerPhone: string;
  channel?: "whatsapp" | "sms" | "call" | "other";
}

export const recoveryTemplatesApi = {
  list: (kind?: RecoveryTemplate["kind"]) =>
    get<{ rows: RecoveryTemplate[]; pendingMigration?: boolean }>(`/api/recovery-templates${kind ? `?kind=${kind}` : ""}`),
  create: (body: Omit<RecoveryTemplate, "id" | "createdAt" | "updatedAt" | "active"> & { active?: boolean }) =>
    post<{ row: RecoveryTemplate }>("/api/recovery-templates", body),
  update: (id: string, body: Partial<Pick<RecoveryTemplate, "name" | "body" | "offerType" | "discountPct" | "active">>) =>
    patch<{ row: RecoveryTemplate }>(`/api/recovery-templates/${encodeURIComponent(id)}`, body),
  deactivate: (id: string) => del<{ ok: boolean }>(`/api/recovery-templates/${encodeURIComponent(id)}`),
  recordSend: (sends: RecoveryTemplateSendInput[]) =>
    post<{ recorded: number }>("/api/recovery-templates/record-send", { sends }),
  usage: () => get<{ rows: RecoveryTemplateUsage[]; pendingMigration?: boolean }>("/api/recovery-templates/usage")
};

export const customerOptOutApi = {
  optOut: (phone: string, reason?: string) => post<any>("/api/customers/opt-out", { phone, reason }),
  clearOptOut: (phone: string) => del<void>(`/api/customers/opt-out/${encodeURIComponent(phone)}`)
};

export const salesBonusesApi = {
  programs: (params?: { includeDeleted?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.includeDeleted) qs.set("includeDeleted", "1");
    const suffix = qs.toString();
    return get<any[]>(`/api/sales-bonuses/programs${suffix ? `?${suffix}` : ""}`);
  },
  createProgram: (body: unknown) => post<any>("/api/sales-bonuses/programs", body),
  updateProgram: (id: string, body: unknown) => patch<any>(`/api/sales-bonuses/programs/${id}`, body),
  duplicateProgram: (id: string) => post<any>(`/api/sales-bonuses/programs/${id}/duplicate`, {}),
  deleteProgram: (id: string) => del<void>(`/api/sales-bonuses/programs/${id}`),
  createRule: (programId: string, body: unknown) => post<any>(`/api/sales-bonuses/programs/${programId}/rules`, body),
  updateRule: (id: string, body: unknown) => patch<any>(`/api/sales-bonuses/rules/${id}`, body),
  deleteRule: (id: string) => del<void>(`/api/sales-bonuses/rules/${id}`),
  progress: (weekStart: string) => get<any>(`/api/sales-bonuses/progress?${new URLSearchParams({ weekStart }).toString()}`),
  progressForRep: (repId: string, weekStart: string) => get<any>(`/api/sales-bonuses/progress/${repId}?${new URLSearchParams({ weekStart }).toString()}`),
  orderBonusMap: (dateTo: string, dateFrom?: string) => {
    const qs = new URLSearchParams({ dateTo });
    if (dateFrom) qs.set("dateFrom", dateFrom);
    return get<Record<string, number>>(`/api/sales-bonuses/order-bonus-map?${qs.toString()}`);
  },
  orderBonusSettlementMap: (dateTo: string, dateFrom?: string) => {
    const qs = new URLSearchParams({ dateTo });
    if (dateFrom) qs.set("dateFrom", dateFrom);
    return get<Record<string, { earnedBeforeCompliance: number; payable: number; complianceReduction: number }>>(
      `/api/sales-bonuses/order-bonus-settlement-map?${qs.toString()}`
    ).catch(async () => {
      const payable = await get<Record<string, number>>(`/api/sales-bonuses/order-bonus-map?${qs.toString()}`);
      return Object.fromEntries(Object.entries(payable).map(([orderId, amount]) => [orderId, {
        earnedBeforeCompliance: amount,
        payable: amount,
        complianceReduction: 0
      }]));
    });
  },
  orderExpansionAttributionMap: (dateTo: string, dateFrom?: string) => {
    const qs = new URLSearchParams({ dateTo });
    if (dateFrom) qs.set("dateFrom", dateFrom);
    return get<Record<string, Array<{ ruleName: string; ruleType: string; amount: number; earnedBeforeCompliance: number; complianceReduction: number }>>>(
      `/api/sales-bonuses/order-expansion-attribution-map?${qs.toString()}`
    );
  },
  orderAttribution: (orderId: string) =>
    get<Array<{ ruleName: string; ruleType: string; amount: number; earnedBeforeCompliance: number; complianceReduction: number }>>(`/api/sales-bonuses/order-attribution/${orderId}`)
};

// ── Customers ─────────────────────────────────────────────
export const customersApi = {
  list: () => get<any[]>("/api/customers"),
  flags: () => get<{ phone: string; reason: string; flagged_at?: string; flagged_by?: string }[]>("/api/customers/flags"),
  flag: (body: { phone: string; reason: string }) => post<any>("/api/customers/flags", body),
  unflag: (phone: string) => del<void>(`/api/customers/flags/${phone}`)
};

// ── Notifications ─────────────────────────────────────────
export const notificationsApi = {
  list: () => get<any[]>("/api/notifications"),
  create: (body: { type: string; message: string; productId?: string; title?: string; link?: string; orderId?: string }) => post<any>("/api/notifications", body),
  createStockRiskAlerts: (body: {
    signals: Array<{
      productId: string;
      productName: string;
      state: string;
      stock: number;
      warehouseStock?: number;
      recentUnits: number;
      openOrders: number;
      daysCover?: number;
      lookbackDays?: number;
      severity: "stockout" | "critical" | "watch";
      salesRepRecipientIds?: string[];
    }>;
  }) => post<any[]>("/api/notifications/stock-risk", body),
  markAllRead: () => patch<{ message: string }>("/api/notifications/read-all", {}),
  markRead: (id: string) => patch<any>(`/api/notifications/${id}/read`, {}),
  deleteRead: () => del<void>("/api/notifications/read")
};

// ── Waybills ──────────────────────────────────────────────
export type CartRecoveryStat = {
  assigned: number; worked: number; reached: number; converted: number; delivered: number;
  revenue: number;
  counts: { converted: number; not_interested: number; unresponsive: number; wrong_number: number; pending: number };
  /** Median hours from assignment to the first logged attempt. Null when no
   *  cart in the set has ever been contacted. */
  medianFirstContactHours: number | null;
  unloggedToday: number;
  /** Of the carts that did NOT convert, how many got 3+ attempts. */
  deepAttempts: number; unconverted: number;
};

export type CartRecoverySummary = {
  from: string | null; to: string | null; todayKey?: string;
  totals: CartRecoveryStat;
  reps: Array<CartRecoveryStat & {
    repId: string; repName: string;
    /** Same shape as the team flags, scoped to this rep - so a flag can name
     *  who owns it without a second request. */
    flags: { quickClose: number; bulkClose: number; weakFollowUp: number; closedUnworked: number; closesWithTimestamp: number };
  }>;
  flags: { quickClose: number; bulkClose: number; weakFollowUp: number; closedUnworked: number; closesWithTimestamp: number };
  days: Array<CartRecoveryStat & { key: string }>;
};

export const waybillsApi = {
  list: () => get<any[]>("/api/waybills"),
  create: (body: unknown) => post<any>("/api/waybills", body),
  update: (id: string, body: unknown) => patch<any>(`/api/waybills/${id}`, body),
  updateStatus: (id: string, body: unknown) => patch<any>(`/api/waybills/${id}/status`, body),
  delete: (id: string) => del<{ deleted: boolean; restoredUnits?: number }>(`/api/waybills/${id}`)
};

// ── Team (users in org) ───────────────────────────────────
export const teamApi = {
  list: () => get<any[]>("/api/auth/team"),
  update: (id: string, body: unknown) => patch<any>(`/api/auth/team/${id}`, body),
  updateAgentAssignments: (id: string, agentIds: string[]) =>
    request<{ userId: string; agentIds: string[] }>("PUT", `/api/auth/team/${id}/agent-assignments`, { agentIds }),
  delete: (id: string) => del<void>(`/api/auth/team/${id}`),
  updateRoundRobin: (order: string[]) => request<{ ok: boolean }>("PUT", "/api/auth/team/round-robin", { order })
};

// ── Email Settings ────────────────────────────────────────
export const embedSettingsApi = {
  get:    ()                  => get<any>("/api/embed-settings"),
  patch:  (body: unknown)     => patch<any>("/api/embed-settings", body),
  // Public: read settings unauthenticated (used by the customer-facing embed form)
  public: async (orgId: string) => {
    const res = await fetchWithApiFailover(`/api/public/embed-settings/${orgId}`, { cache: "default" });
    if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => res.statusText));
    return snakeToCamel<any>(await res.json());
  }
};

// ── Marketing Link Variants ──────────────────────────────
export const marketingLinkVariantsApi = {
  list: (params?: { productId?: string }) => {
    const qs = params?.productId ? `?${new URLSearchParams({ productId: params.productId }).toString()}` : "";
    return get<any[]>(`/api/marketing-link-variants${qs}`);
  },
  create: (body: unknown) => post<any>("/api/marketing-link-variants", body),
  delete: (id: string) => del<void>(`/api/marketing-link-variants/${encodeURIComponent(id)}`),
  traffic: () => get<Record<string, { carts: number; orders: number; lastActivity: string | null }>>("/api/marketing-link-variants/traffic")
};

// ── Marketing Spend Ledger ───────────────────────────────
export type MarketingPerformanceFilters = {
  productId?: string;
  campaign?: string;
  source?: string;
  mediaBuyer?: string;
};

export type MarketingLeaderboardRow = {
  key: string;
  label: string;
  kind: "paid" | "organic" | "unattributed";
  campaigns: number;
  products: number;
  ordersPlaced: number;
  confirmed: number;
  confirmationRate: number | null;
  delivered: number;
  deliveryRate: number | null;
  adSpend: number | null;
  costPerDeliveredOrder: number | null;
  deliveredAov: number | null;
  deliveredRevenue: number;
  netProfit: number | null;
  margin: number | null;
  roas: number | null;
  status: "profitable" | "losing" | "high_value" | "check_tag" | "spend_unknown";
};

export type MarketingPerformance = {
  from: string;
  to: string;
  /** The last day actually counted - today, when the window runs past it. */
  countedTo: string;
  previousFrom: string;
  previousTo: string;
  totals: {
    /** ⚠️ null means the spend is not known - never treat it as zero. */
    adSpend: number | null;
    spendBasis: "actual" | "budget" | "mixed" | "none";
    spendRecords: number;
    companySpend: number;
    buyerSpend: number;
    /** A filter asked for a split the spend was never recorded at. */
    spendNotSplittable: boolean;
    daysWithoutSpend: number;
    periodDays: number;
    leads: number | null;
    ordersPlaced: number;
    placedValue: number;
    confirmed: number;
    delivered: number;
    confirmedPending: number;
    awaitingConfirmation: number;
    lost: number;
    deliveredRevenue: number;
    productCost: number;
    deliveryCost: number;
    trueNetProfit: number | null;
    profitMargin: number | null;
    costPerLead: number | null;
    costPerOrder: number | null;
    costPerConfirmed: number | null;
    costPerDeliveredOrder: number | null;
    placedAov: number | null;
    deliveredAov: number | null;
    roas: number | null;
    breakEvenCostPerDelivered: number | null;
    breakEvenHeadroom: number | null;
    /** Logistics paid per successful delivery. Known without any ad spend. */
    avgDeliveryCost: number | null;
    /** Ads plus delivery per delivered order - CPDO alone is the ads half. */
    totalCostToDeliver: number | null;
    /** The most ads + delivery can cost per delivered order and still break even. */
    breakEvenTotalCostToDeliver: number | null;
    /** Delivered orders whose delivery fee was never entered. */
    deliveredWithoutFee: number;
    /** Delivery fees paid on orders that failed - spent, nothing sold. */
    failedDeliveryCost: number;
    /** APDO: profit per delivered order before salaries, rent and running costs. */
    profitPerDeliveredOrder: number | null;
    /** Rep bonuses earned on these delivered orders - both bonus systems. */
    repBonuses: number;
    /** Salaries, waybill, airtime, other - this selection's share under a filter. */
    overheadByCategory: Array<{ category: string; amount: number }>;
    overheadCost: number;
    /** Running costs were split by share of delivered revenue (a filter is on). */
    overheadShared: boolean;
    /** The bonus rules could not be worked out, so net is unknown. */
    bonusesUnavailable: boolean;
    netProfit: number | null;
    /** Average net profit per delivered order - after salaries and running costs. */
    netProfitPerDeliveredOrder: number | null;
    leadToOrderRate: number | null;
    confirmationRate: number | null;
    deliveryRateOfConfirmed: number | null;
    /** Delivered ÷ placed - the Orders page's "X delivered of Y". */
    deliveryRate: number | null;
    /** Placed orders that are neither delivered nor lost yet. */
    inProgress: number;
  };
  /** Change against the same number of days just before; null when not comparable. */
  deltas: {
    adSpend: number | null;
    ordersPlaced: number | null;
    deliveredRevenue: number | null;
    costPerOrder: number | null;
    costPerDeliveredOrder: number | null;
    placedAov: number | null;
    deliveredAov: number | null;
    roas: number | null;
    avgDeliveryCost: number | null;
    totalCostToDeliver: number | null;
    profitPerDeliveredOrder: number | null;
    netProfitPerDeliveredOrder: number | null;
    /** Percentage points (0.05 = +5 pts), not a relative change. */
    deliveryRate: number | null;
  };
  leaderboard: MarketingLeaderboardRow[];
  options: {
    products: Array<{ id: string; name: string }>;
    campaigns: string[];
    sources: string[];
    mediaBuyers: string[];
  };
};

export const marketingSpendApi = {
  /** Ad spend through to profit for one period. */
  performance: (from: string, to: string, filters: MarketingPerformanceFilters = {}) => {
    const qs = new URLSearchParams({ from, to });
    for (const [key, value] of Object.entries(filters)) if (value) qs.set(key, value);
    return get<MarketingPerformance>(`/api/marketing-spend/performance?${qs.toString()}`);
  },
  /** Orders placed per day under the page's filters - the period shortcut counts. */
  orderCounts: (from: string, to: string, filters: MarketingPerformanceFilters = {}) => {
    const qs = new URLSearchParams({ from, to });
    for (const [key, value] of Object.entries(filters)) if (value) qs.set(key, value);
    return get<{ days: Record<string, number> }>(`/api/marketing-spend/order-counts?${qs.toString()}`);
  },
  list: (params?: { from?: string; to?: string; productId?: string; marketerUserId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.productId) qs.set("productId", params.productId);
    if (params?.marketerUserId) qs.set("marketerUserId", params.marketerUserId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return get<any[]>(`/api/marketing-spend${suffix}`);
  },
  create: (body: unknown) => post<any>("/api/marketing-spend", body),
  update: (id: string, body: unknown) => patch<any>(`/api/marketing-spend/${encodeURIComponent(id)}`, body),
  delete: (id: string) => del<void>(`/api/marketing-spend/${encodeURIComponent(id)}`)
};

export const metaCapiSettingsApi = {
  list: () => get<any[]>("/api/meta-capi-settings"),
  save: (body: unknown) => post<any>("/api/meta-capi-settings", body),
  toggle: (id: string, active: boolean) => patch<any>(`/api/meta-capi-settings/${encodeURIComponent(id)}/toggle`, { active }),
  test: (body: { id?: string; trackingKey?: string; pixelId?: string; accessToken?: string; testEventCode?: string }) =>
    post<{ ok: boolean; message: string; eventsReceived?: number }>("/api/meta-capi-settings/test", body),
  testTiktok: (body: { id?: string; trackingKey?: string; pixelId?: string; accessToken?: string; testEventCode?: string }) =>
    post<{ ok: boolean; message: string }>("/api/meta-capi-settings/test-tiktok", body),
  delete: (id: string) => del<{ ok: boolean }>(`/api/meta-capi-settings/${encodeURIComponent(id)}`),
  // What Meta got for one order, and the last 7 days (1 Oct 2026).
  events: (orderId: string) => get<MetaCapiEventRow[]>(`/api/meta-capi-settings/events?orderId=${encodeURIComponent(orderId)}`),
  eventsSummary: () => get<{ since: string; counts: Record<string, Record<string, number>>; topProblems: Array<{ message: string; count: number }> }>("/api/meta-capi-settings/events/summary")
};
export type MetaCapiEventRow = {
  eventName: "Purchase" | "Delivered"; metaEventName: string; eventId: string;
  status: "sent" | "dry_run" | "rejected" | "failed" | "duplicate" | "missing_config";
  httpStatus: number | null; message: string | null; testMode: boolean; value: number; currency: string | null; attempts: number; sentAt: string;
};

export const emailSettingsApi = {
  get:  async ()            => normalizeEmailSettingsResponse(await get<any>("/api/email-settings")),
  save: async (body: any) => normalizeEmailSettingsResponse(await request<any>("PUT", "/api/email-settings", {
    ...body,
    triggers: normalizeBooleanMapKeys(body?.triggers),
    templates: normalizeTemplateMapKeys<{ subject: string; body: string }>(body?.templates)
  })),
  test: (to: string)  => post<{ message: string; provider?: string; fallbackFrom?: string | null }>("/api/email-settings/test", { to }),
  messages: (page = 1, limit = 10) => get<{ data: any[]; total: number; page: number; pageSize: number }>(`/api/email-settings/messages?page=${page}&limit=${limit}`)
};

export const smsSettingsApi = {
  get: async () => normalizeSmsSettingsResponse(await get<any>("/api/sms-settings")),
  save: async (body: any) => normalizeSmsSettingsResponse(await request<any>("PUT", "/api/sms-settings", {
    ...body,
    triggers: normalizeBooleanMapKeys(body?.triggers),
    templates: normalizeTemplateMapKeys<{ body: string }>(body?.templates)
  })),
  test: (phone: string) =>
    post<{ message: string; provider?: string; providerMessageId?: string | null; units?: number; segments?: number }>(
      "/api/sms-settings/test",
      { phone }
    ),
  balance: () => get<{ balance: number | null; raw?: unknown }>("/api/sms-settings/balance"),
  messages: (page = 1, limit = 10) => get<{ data: any[]; total: number; page: number; pageSize: number }>(`/api/sms-settings/messages?page=${page}&limit=${limit}`),
  resend: (id: string) => post<{ message: string; deferred?: boolean; logId?: string | null }>(`/api/sms-settings/messages/${id}/resend`, {}),
  optOuts: () => get<any[]>("/api/sms-settings/opt-outs"),
  addOptOut: (body: { phone: string; note?: string }) => post<any>("/api/sms-settings/opt-outs", body),
  removeOptOut: (phone: string) => del<{ normalizedPhone: string }>(`/api/sms-settings/opt-outs/${encodeURIComponent(phone)}`),
  inbound: (limit = 50) => get<any[]>(`/api/sms-settings/inbound?limit=${limit}`),
  rotateWebhookSecret: () => post<{ inboundWebhookSecret: string; inboundWebhookUrl: string }>("/api/sms-settings/webhook-secret/rotate", {})
};

export const whatsappSettingsApi = {
  get: async () => normalizeWhatsappSettingsResponse(await get<any>("/api/whatsapp-settings")),
  save: async (body: any) => normalizeWhatsappSettingsResponse(await request<any>("PUT", "/api/whatsapp-settings", {
    ...body,
    assistant_outcome_autofill_enabled: body?.assistantOutcomeAutofillEnabled,
    triggers: normalizeBooleanMapKeys(body?.triggers),
    templates: normalizeTemplateMapKeys<{ body: string }>(body?.templates)
  })),
  connect: async (body: { mode: "qr" | "pairing_code"; phone?: string }) =>
    normalizeWhatsappSettingsResponse(await post<any>("/api/whatsapp-settings/connect", body)),
  disconnect: async () => normalizeWhatsappSettingsResponse(await post<any>("/api/whatsapp-settings/disconnect", {})),
  test: (phone: string) =>
    post<{ message: string; provider?: string; providerMessageId?: string | null }>(
      "/api/whatsapp-settings/test",
      { phone }
    ),
  customSend: (body: { phone: string; body: string; recipientName?: string; orderId?: string }) =>
    post<{ message: string; provider?: string; providerMessageId?: string | null }>("/api/whatsapp-settings/custom-send", {
      phone: body.phone,
      body: body.body,
      recipient_name: body.recipientName,
      order_id: body.orderId
    }),
  summary: () => get<any>("/api/whatsapp-settings/summary"),
  inbox: (limit = 50) => get<any[]>(`/api/whatsapp-settings/inbox?limit=${limit}`),
  optOuts: () => get<any[]>("/api/whatsapp-settings/opt-outs"),
  addOptOut: (body: { phone: string; note?: string }) => post<any>("/api/whatsapp-settings/opt-outs", body),
  removeOptOut: (phone: string) => del<{ normalizedPhone: string }>(`/api/whatsapp-settings/opt-outs/${encodeURIComponent(phone)}`),
  messages: (page = 1, limit = 10) => get<{ data: any[]; total: number; page: number; pageSize: number }>(`/api/whatsapp-settings/messages?page=${page}&limit=${limit}`),
  upsellStats: () => get<{ total: number; sent7d: number; sent30d: number; delivered: number; failed: number }>("/api/whatsapp-settings/upsell-stats")
};

export const whatsappUserAccountApi = {
  get: () => get<{ account: any; dispatches: any[] }>("/api/whatsapp-user-account/me/connect"),
  // Owner/Admin: fetch another user's account for view-as mode
  getForUser: (userId: string) => get<{ account: any; dispatches: any[] }>(`/api/whatsapp-user-account/user/${encodeURIComponent(userId)}/connect`),
  connect: (body: { mode: "qr" | "pairing_code"; phone?: string; riskAcknowledged?: boolean }) =>
    post<{ account: any }>("/api/whatsapp-user-account/me/connect", body),
  acknowledgeRisk: () =>
    post<{ account: any }>("/api/whatsapp-user-account/me/risk-acknowledgement", { riskAcknowledged: true }),
  disconnect: () => post<{ account: any }>("/api/whatsapp-user-account/me/disconnect", {}),
  // Owner/Admin: switch off a stuck account belonging to someone else
  disconnectUser: (userId: string) =>
    post<{ account: any }>(`/api/whatsapp-user-account/user/${encodeURIComponent(userId)}/disconnect`, {}),
  // Owner/Admin: every account in the org, problems first
  listAccounts: () => get<{ accounts: any[] }>("/api/whatsapp-user-account/accounts"),
  // Owner/Admin: the master switch - disconnects every enabled account
  disableAll: () => post<{ disabled: number; orgDisabled: boolean; total: number }>("/api/whatsapp-user-account/disable-all", {}),
  groups: () => get<{ groups: Array<{ jid: string; subject: string; participants?: number | null }> }>("/api/whatsapp-user-account/me/groups"),
  teamDispatches: () => get<{ dispatches: any[] }>("/api/whatsapp-user-account/dispatches?scope=team")
};

export const whatsappDestinationsApi = {
  list: (includeInactive = false) =>
    get<{ destinations: any[] }>(`/api/whatsapp-destinations${includeInactive ? "?includeInactive=true" : ""}`),
  // Owner/Admin: fetch another user's destinations for view-as mode
  listForUser: (userId: string) => get<{ destinations: any[] }>(`/api/whatsapp-destinations/user/${encodeURIComponent(userId)}`),
  // Owner/Admin: all org destinations enriched with owner + assigned rep names
  listAll: () => get<{ destinations: any[] }>("/api/whatsapp-destinations/org/all"),
  // Owner/Admin: assign multiple reps to a destination
  assignReps: (destinationId: string, repIds: string[]) =>
    patch<{ ok: boolean; repIds: string[] }>(`/api/whatsapp-destinations/${encodeURIComponent(destinationId)}/assign-reps`, { repIds }),
  // Owner/Admin: assign a delivery agent to a destination
  assignAgent: (destinationId: string, agentId: string | null) =>
    patch<{ ok: boolean }>(`/api/whatsapp-destinations/${encodeURIComponent(destinationId)}/assign-agent`, { agentId }),
  create: (body: { label: string; destinationType: "group" | "phone" | "manual_group"; groupJid?: string | null; phone?: string | null; notes?: string | null; active?: boolean; isDefault?: boolean }) =>
    post<any>("/api/whatsapp-destinations", body),
  update: (id: string, body: Partial<{ label: string; destinationType: "group" | "phone" | "manual_group"; groupJid: string | null; phone: string | null; notes: string | null; active: boolean; isDefault: boolean }>) =>
    patch<any>(`/api/whatsapp-destinations/${encodeURIComponent(id)}`, body),
  remove: (id: string) => del<{ ok: boolean }>(`/api/whatsapp-destinations/${encodeURIComponent(id)}`)
};

export const whatsappConversationsApi = {
  list: (limit = 50) => get<{ conversations: any[] }>(`/api/whatsapp/conversations?limit=${limit}`),
  thread: (phone: string) => get<{ messages: any[]; linkedOrder: any | null; unreadCount: number }>(`/api/whatsapp/conversations/${encodeURIComponent(phone)}`),
  send: (phone: string, body: string, linkedOrderId?: string | null, fallbackPhone?: string | null) =>
    post<{ ok: boolean; id: string; confirmedPhone: string; usedFallback: boolean }>(`/api/whatsapp/conversations/${encodeURIComponent(phone)}/send`, { body, linkedOrderId, fallbackPhone }),
  markRead: (phone: string) =>
    patch<{ ok: boolean }>(`/api/whatsapp/conversations/${encodeURIComponent(phone)}/read`, {})
};

export const ordersWhatsAppResendApi = {
  resend: (orderId: string) =>
    post<{ ok: boolean; message: string }>(`/api/orders/${encodeURIComponent(orderId)}/whatsapp-resend`, {}),
  status: (orderId: string) =>
    get<{ messages: Array<{ id: string; trigger: string; status: string; error_message: string | null; created_at: string; body: string }>; normalizedPhone: string }>(`/api/orders/${encodeURIComponent(orderId)}/whatsapp-status`)
};

export const whatsappOrderDispatchApi = {
  preview: (orderId: string) =>
    get<{ orderId: string; body: string; defaultDestination: any | null; account: any | null; canDirect: boolean; directBlockedReason?: string | null; limits: { directPerMinute: number; directPerDay: number } }>(
      `/api/orders/${encodeURIComponent(orderId)}/whatsapp-dispatch/preview`
    ),
  dispatch: (orderId: string, body: { sendMode: "assisted" | "direct"; destinationId?: string; destinationLabel?: string; destinationType?: "group" | "phone" | "manual_group" }) =>
    post<{ dispatch: any; body: string; assisted: boolean }>(`/api/orders/${encodeURIComponent(orderId)}/whatsapp-dispatch`, body)
};

export const emailReportsApi = {
  sendWeeklyReport: () => post<{ message: string }>("/api/email/weekly-report", {})
};

// ── Abandoned Carts ──────────────────────────────────────
// Keys are camelCase: `request()` runs every response through snakeToCamel,
// so the snake_case column names never reach a component.
export type CartAttemptRow = {
  id: string; cartId: string; repName?: string | null; attemptedAt: string;
  channel: string; outcomeCode: string; customOutcome?: string | null;
  outcomeNote?: string | null; customerReached: boolean; nextActionAt?: string | null;
  /** When the rep tapped Call / WhatsApp before this log (null = before taps were recorded, or none). */
  tappedAt?: string | null; tapChannel?: string | null;
};

// ── Cart follow-up integrity (24 Nov 2026 audit) ──
export type CartIntegrityRep = {
  repId: string; repName: string; logs: number; duplicates: number; cartsLogged: number;
  rushedSittings: number; rushedCarts: number; quickConversations: number; untouched: number; contradictions: number;
  repeatedWords: number; lateLogs: number; latePct: number; noTap: number; tapChecked: number;
  saidInterested: number; interestedBecameOrders: number; spotChecked: number; spotDenied: number;
  score: number; level: "high" | "medium" | "low";
};
export type CartIntegrityView = {
  from: string; to: string; reps: CartIntegrityRep[];
  sittings: Array<{ repId: string; startedAt: string; endedAt: string; carts: number; secondsPerCart: number; outcomes: string[] }>;
  flagged: Array<{ id: string; cartId: string; repId: string; repName: string; outcome: string; custom: string | null; note: string | null; reached: boolean; savedAt: string; tappedAt: string | null; reasons: string[] }>;
};
export type InterestedFollowRow = {
  cartId: string; kind: "past" | "new"; customer: string | null; phone: string | null; whatsapp: string | null; product: string | null;
  amount: number; currency: string; repId: string; repName: string; firstInterestedAt: string; fineFrom: string; fineStartsAt: string;
  lastOutcome: string | null; lastNote: string | null; lastLogAt: string | null; loggedToday: boolean;
  state: "grace" | "charging" | "rescheduled"; callbackDay: string | null;
};
export type InterestedClosedRow = Omit<InterestedFollowRow, "state" | "callbackDay"> & {
  closedAt: string; closedOutcome: string; closedReason: string | null; closedNote: string | null; closedWithoutTap: boolean; batch: number;
};
export type CartInterestedRow = {
  cartId: string; customer: string | null; phone: string | null; product: string | null; amount: number; currency: string;
  repId: string | null; repName: string; assignedAt: string | null; interestedAt: string; interestedNote: string | null; interestedBy: string | null;
  lastLogAt: string | null; lastOutcome: string | null; logsAfter: number;
};
export type CartSpotCheck = {
  id: string; weekStart: string; repId: string; repName: string | null; cartId: string; attemptId: string;
  attemptOutcome: string | null; attemptNote: string | null; attemptedAt: string | null; customer: string | null; phone: string | null;
  status: "pending" | "confirmed" | "denied" | "unreachable"; resultNote: string | null; checkedByName: string | null; checkedAt: string | null;
};

export type CartFollowUpRow = {
  id: string; customer: string; phone: string;
  whatsapp?: string | null; email?: string | null;
  city?: string | null; state?: string | null; address?: string | null;
  preferredDelivery?: string | null;
  productId?: string | null; productName?: string | null;
  baseProductName?: string | null; packageName?: string | null;
  amount: number; currency?: string | null; quantity?: number | null;
  source?: string | null; embedLabel?: string | null;
  leftAt?: string | null; recoverySentAt?: string | null;
  status: string; repId: string; repName: string; assignedAt?: string | null;
  createdAt: string; lastActivity: string;
  attempts: number; lastOutcome?: string | null; lastOutcomeNote?: string | null;
  lastAttemptAt?: string | null; lastAttemptBy?: string | null; nextActionAt?: string | null;
  convertedOrderId?: string | null; convertedOrderStatus?: string | null;
  convertedOrderAmount?: number | null; convertedOrderCurrency?: string | null;
  convertedOrderAt?: string | null;
};

export type CartGridCell = {
  attempts: number; channels: string[]; reached: boolean; outcome: string | null;
  entries: Array<{ attemptedAt: string; outcome: string | null; channel: string | null; reached: boolean; note: string | null; repName: string | null }>;
};
export type CartGridRow = {
  id: string; customer: string; phone: string; whatsapp?: string | null;
  productName?: string | null; packageName?: string | null;
  amount: number; currency?: string | null; quantity?: number | null;
  city?: string | null; state?: string | null;
  source?: string | null;
  status: string; repId: string; repName: string; assignedAt?: string | null;
  createdAt: string; createdKey: string;
  convertedOrderId?: string | null; convertedOrderStatus?: string | null;
  /** Finished: order delivered, customer said no, or the number was wrong.
   *  A display state only - logging stays possible if they come back. */
  closed?: boolean; closedReason?: string | null;
  /** When it reached a terminal status. NULL for carts closed before
   *  migration 239 - there was no record then - and NULL while still open. */
  closedAt?: string | null;
  /** Untouched for 2+ days, never contacted, or a promised callback is due. */
  needsLog?: boolean; neverContacted?: boolean; staleDays?: number;
  /** When the rep told the customer they would ring back. */
  nextActionAt?: string | null;
  /** Ranked worst-first. A missed promise outranks a gap, because the
   *  customer was actually told a day and it passed. */
  urgency?: "promise-overdue" | "promise-today" | "never-contacted" | "stale" | null;
  /** Every attempt ever, and the most recent one - so a cart carried in from
   *  an earlier week shows what was already said without opening it. */
  attempts?: number;
  lastOutcome?: string | null; lastOutcomeNote?: string | null;
  lastAttemptAt?: string | null; lastAttemptBy?: string | null;
  cells: Record<string, CartGridCell>;
};
export type CartFollowUpGrid = {
  weekStart: string; isCurrentWeek: boolean; todayKey: string;
  days: Array<{ key: string; label: string; isToday: boolean }>;
  rows: CartGridRow[];
};

export type CartLogRangePreset =
  | "today" | "yesterday" | "this_week" | "last_week" | "this_month" | "last_month" | "all";

export type CartLogMiss = {
  id: string | null; repId: string; repName: string; missDate: string;
  cartsDue: number; cartsLogged: number; cartsMissed: number; amount: number;
  status: "pending" | "approved" | "waived";
  reviewedByName: string; reviewedAt: string | null; reviewNote: string;
  affectedCarts?: Array<{
    id: string; customer: string; phone: string; productName: string; assignedAt: string | null; reason: string;
    /** Last log on the cart before that day (anyone), and who made it. */
    lastContactAt?: string | null; lastContactBy?: string | null; lastOutcome?: string | null;
    /** Other reps who logged it that day (the assigned rep still owes it). */
    loggedThatDayBy?: string[];
    /** The rep logged ANOTHER cart of the same customer (same phone) that day. */
    duplicateCartLogged?: { cartId: string; customer: string } | null;
    /** The rep logged this cart in the first 3 hours after the day closed. */
    loggedJustAfterMidnightAt?: string | null;
  }>;
  /** The carts the rep DID log that day, first time each. */
  loggedThatDay?: Array<{ cartId: string; customer: string; productName: string; at: string }>;
};

export type CartLogPenaltiesView = {
  range: CartLogRangePreset;
  from: string; to: string; todayKey: string;
  phase: { active: boolean; startDate: string; daysUntil: number; label: string };
  missAmount: number;
  chargeableDays: number;
  misses: CartLogMiss[];
  /**
   * Closed days in the CURRENT week, computed outside the range filter - so a
   * rep browsing another period still sees what they already owe.
   */
  owedThisWeek: CartLogMiss[];
  byRep: Array<{ repId: string; repName: string; missedDays: string[]; missedCount: number; missedCarts: number; atRiskAmount: number; clearDays: number }>;
  totals: {
    pendingCount: number; pendingAmount: number;
    approvedCount: number; approvedAmount: number; waivedCount: number;
  };
  /** Present tense, for the rep reading it. Null when viewing all reps. */
  today: {
    dateKey: string; cartsDue: number; logsMade: number;
    /** Carts still untouched right now - what the charge is counted on. */
    cartsRemaining: number;
    status: "not_due" | "clear" | "missed" | "before_go_live";
    atRisk: number; rehearsal: boolean; message: string;
  } | null;
  /** Supervisor view: reps with carts still unlogged today, worst exposure first. */
  repsAtRiskToday: Array<{
    repId: string; repName: string; cartsDue: number; logsMade: number;
    cartsLogged: number; cartsRemaining: number; atRisk: number;
  }>;
};

export type OrderAdditionalLine = {
  id: string; productId: string; productName: string;
  quantity: number; amount: number; bonusEligible: boolean; note: string;
  addedAt: string; addedById: string | null; addedByName: string; addedByRole: string;
};

export const ordersExtraApi = {
  /** Replaces the whole set of extra (non-cross-sell) lines on an order. */
  saveAdditionalLines: (
    orderId: string,
    body: {
      lines: Array<{ productId: string; quantity: number; amount: number; bonusEligible: boolean; note: string }>;
      adjustOrderAmount: boolean;
    }
  ) => put<{
    lines: OrderAdditionalLine[]; amount: number;
    breakdown: { total: number; crossSell: number; additional: number; main: number };
  }>(`/api/orders/${orderId}/additional-lines`, body)
};

export type CostChangeImpact = {
  previousUnitCost: number; newUnitCost: number; delta: number;
  ordersAffected: number; unitsAffected: number;
  /** How much reported profit would move if history were not frozen. */
  reportedProfitShift: number;
  alreadyFrozen: number;
};

export const productCostApi = {
  /** Freeze every delivered order's COGS at today's costs. Idempotent. */
  freezeAll: () => post<{ frozen: number; units: number; message: string }>("/api/products/freeze-cogs", {}),
  preview: (productId: string, newUnitCost: number) =>
    get<{ productId: string; productName: string; currency: string; impact: CostChangeImpact }>(
      `/api/products/${productId}/cost-change-preview?newUnitCost=${encodeURIComponent(String(newUnitCost))}`),
  changeCost: (productId: string, body: { newUnitCost: number; reason: string; freezeHistory: boolean }) =>
    post<{ productId: string; previousUnitCost: number; newUnitCost: number; ordersFrozen: number; unitsFrozen: number }>(
      `/api/products/${productId}/change-cost`, body)
};

export type CartAssignmentPanel = {
  active: boolean;
  mode: "rotation";
  assignmentDelayMinutes: number;
  contactSlaMinutes: number;
  eligibleReps: number;
  totalReps: number;
  unassignedCarts: number;
  workStartMinute: number;
  workEndMinute: number;
  worksSunday: boolean;
  /** Whether carts are being handed out right now. */
  windowOpenNow: boolean;
  /** Only Owner and Admin may change the rules; a Manager watches. */
  canEditRules: boolean;
  /** Only the Owner is told who is online; everyone else gets null. */
  showsPresence: boolean;
  reps: Array<{ id: string; name: string; openCarts: number; isNext: boolean; online: boolean | null }>;
  /** "All carts to one person" (24 Dec 2026). Missing before the server has it. */
  takeover?: { enabled: boolean; userId: string | null; userName: string | null; working: boolean };
  takeoverCandidates?: Array<{ id: string; name: string; role: string }>;
  recentAssignments: Array<{ cartId: string; customer: string; repName: string; assignedAt: string }>;
};

/** The branch's cart hand-out rules - readable by every role (the rep's countdown uses them). */
export type CartHandOutRules = {
  enabled: boolean;
  assignmentDelayMinutes: number;
  contactSlaMinutes: number;
  workStartMinute: number;
  workEndMinute: number;
  worksSunday: boolean;
  /** From this many minutes before closing, a cart goes out after closingRushWaitMinutes. */
  closingRushWindowMinutes: number;
  closingRushWaitMinutes: number;
};

export const cartsApi = {
  /** The branch's hand-out rules, for any role. */
  assignmentRules: () => get<CartHandOutRules>("/api/carts/assignment-rules"),
  /** Who the rotation would pick next, and what each rep is carrying. */
  assignmentPanel: () => get<CartAssignmentPanel>("/api/carts/assignment-panel"),
  /** Send every cart to one Admin / Manager (on), or back to the rotation (off). */
  saveAssignmentTakeover: (body: { enabled: boolean; userId: string | null }) => put<{ saved: true }>("/api/carts/assignment-takeover", body),
  saveAssignmentRules: (body: {
    enabled: boolean;
    assignmentDelayMinutes: number;
    contactSlaMinutes: number;
    workStartMinute: number;
    workEndMinute: number;
    worksSunday: boolean;
  }) => put<{ saved: boolean }>("/api/carts/assignment-rules", body),
  /** Recovery funnel over ANY range - the follow-up grid only knows one week. */
  recoverySummary: (params: { from?: string; to?: string; productId?: string }) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.productId) qs.set("productId", params.productId);
    const query = qs.toString();
    return get<CartRecoverySummary>(`/api/carts/recovery-summary${query ? `?${query}` : ""}`);
  },
  logPenalties: (params?: { range?: CartLogRangePreset; repId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.range) qs.set("range", params.range);
    if (params?.repId) qs.set("repId", params.repId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return get<CartLogPenaltiesView>(`/api/carts/log-penalties${suffix}`);
  },
  reviewLogPenalty: (body: { repId: string; missDate: string; status: "approved" | "waived"; note: string }) =>
    post<{ ok: boolean }>("/api/carts/log-penalties/review", body),
  /** Leaders only: one cart's follow-up by its rep, with timings and checks (same shape as the order check). */
  followUpCheck: (cartId: string, repId?: string | null) => get<FollowUpCheck>(`/api/carts/follow-up-check/${encodeURIComponent(cartId)}${repId ? `?repId=${encodeURIComponent(repId)}` : ""}`),
  /** Leaders only: every rep's cart follow-up logs in a period, run through the foul-play checks. */
  followUpFoulPlay: (from: string, to: string) => get<FoulPlaySummary>(`/api/carts/follow-up-foul-play?from=${from}&to=${to}`),
  followUpGrid: (params?: { weekStart?: string; repId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.weekStart) qs.set("weekStart", params.weekStart);
    if (params?.repId) qs.set("repId", params.repId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return get<CartFollowUpGrid>(`/api/carts/follow-up-grid${suffix}`);
  },
  contactAttempts: (cartId: string) => get<{ rows: CartAttemptRow[] }>(`/api/carts/${cartId}/contact-attempts`),
  /** Recorded when the rep taps Call / WhatsApp / SMS for a cart; a log needs one first. */
  tapContact: (cartId: string, channel: "call" | "whatsapp" | "sms") => post<{ tappedAt: string }>(`/api/carts/${cartId}/contact-taps`, { channel }),
  integrity: (params: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    return get<CartIntegrityView>(`/api/carts/follow-up-integrity${qs.toString() ? `?${qs}` : ""}`);
  },
  spotChecks: (weekStart?: string) => get<{ weekStart: string; rows: CartSpotCheck[] }>(`/api/carts/spot-checks${weekStart ? `?weekStart=${weekStart}` : ""}`),
  saveSpotCheck: (id: string, body: { status: CartSpotCheck["status"]; note?: string }) => put<{ row: CartSpotCheck }>(`/api/carts/spot-checks/${id}`, body),
  /** Carts logged Interested that never became an order (Bright, 24 Nov 2026). */
  /** Interested customers being followed up, with when ₦50 a day starts (rep: own only). */
  myInterested: () => get<{ today: string; rows: InterestedFollowRow[]; closed: InterestedClosedRow[] }>("/api/carts/my-interested"),
  interestedNotOrdered: (days: number) => get<{ days: number; rows: CartInterestedRow[] }>(`/api/carts/interested-not-ordered?days=${days}`),
  logContactAttempt: (cartId: string, body: unknown) =>
    post<{ row: CartAttemptRow; statusMovedTo: string | null }>(`/api/carts/${cartId}/contact-attempts`, body),
  followUpOverview: () => get<{ rows: CartFollowUpRow[] }>("/api/carts/follow-up-overview"),
  /** lite: "1" leaves out form details shown only in the cart window; id: just that cart, full; dateFrom/dateTo: YYYY-MM-DD by created_at. */
  list: (params?: { lite?: "1"; id?: string; dateFrom?: string; dateTo?: string }) => get<any[]>(`/api/carts${params ? `?${new URLSearchParams(withSlimLists(params as Record<string, string>)).toString()}` : ""}`),
  changes: (after: string) => {
    const qs = new URLSearchParams({ after });
    return get<{ rows: any[]; serverTime: string; truncated: boolean }>(`/api/carts/changes?${qs.toString()}`);
  },
  create: (body: unknown) => post<any>("/api/carts", body),
  // Public capture endpoint - no auth required, derives org from product_id.
  // Use this from the embed form so it works inside customer-facing iframes.
  capture: (body: unknown) => post<any>("/api/public/carts", body),
  trackPublicJourney: async (id: string, body: unknown, options?: { keepalive?: boolean }) => {
    const res = await fetchWithApiFailover(`/api/public/carts/${encodeURIComponent(id)}/events`, {
      method: "POST",
      cache: "no-store",
      keepalive: options?.keepalive === true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, extractErrorMessage(payload, "Could not track form activity."));
    }
    return snakeToCamel<any>(await res.json());
  },
  journey: (id: string) => get<any[]>(`/api/carts/${encodeURIComponent(id)}/journey`),
  journeyBulk: (cartIds: string[], options?: { createdAfter?: string; snapshot?: boolean }) =>
    post<Record<string, any[]>>("/api/carts/journey-bulk", {
      cartIds,
      ...(options?.createdAfter ? { createdAfter: options.createdAfter } : {}),
      ...(options?.snapshot ? { snapshot: true } : {})
    }),
  convertedLinkRepairs: () => get<any>("/api/carts/converted-link-repairs"),
  applyConvertedLinkRepairs: () => post<any>("/api/carts/converted-link-repairs/apply", {}),
  applyConvertedLinkRepair: (cartId: string, orderId: string) =>
    post<any>("/api/carts/converted-link-repairs/apply-one", { cartId, orderId }),
  livePulse: (params?: { productIds?: string[]; embedLabels?: string[]; activeWindowMinutes?: number; dateFrom?: string; dateTo?: string }) => {
    const qs = new URLSearchParams();
    if (params?.productIds?.length) {
      qs.set("productIds", params.productIds.join(","));
    }
    if (params?.embedLabels?.length) {
      qs.set("embedLabels", params.embedLabels.join(","));
    }
    if (typeof params?.activeWindowMinutes === "number") {
      qs.set("activeWindowMinutes", String(params.activeWindowMinutes));
    }
    if (params?.dateFrom) {
      qs.set("dateFrom", params.dateFrom);
    }
    if (params?.dateTo) {
      qs.set("dateTo", params.dateTo);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return get<any>(`/api/carts/live-pulse${suffix}`);
  },
  byLabel: (label: string) => get<any[]>(`/api/carts/by-label/${encodeURIComponent(label)}`),
  changeDate: (id: string, body: { createdAt: string; reason: string }) => patch<any>(`/api/carts/${id}/date`, body),
  update: (id: string, body: unknown) => patch<any>(`/api/carts/${id}`, body),
  delete: (id: string) => del<void>(`/api/carts/${id}`),
  liveStatus: (id: string) => get<{ id: string; liveStatus: any; lastActivity: string }>(`/api/carts/${encodeURIComponent(id)}/live`),
  heartbeat: (id: string, body: { action: string; field?: string; section?: string }) =>
    fetch(`${publicApiBase()}/api/public/carts/${encodeURIComponent(id)}/heartbeat`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), keepalive: true
    }).catch(() => {}),
  markLeft: (id: string) =>
    fetch(`${publicApiBase()}/api/public/carts/${encodeURIComponent(id)}/left`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: "{}", keepalive: true
    }).catch(() => {})
};

// ── Public Orders ────────────────────────────────────────
// Raw fetch so we don't pick up the Authorization header (no auth context for
// embed-form customers) and don't trigger request()'s 401 → reload behavior.
/** Coupons & Offers: the offer an email brings to the order form (no code box). */
export type PublicEmailOffer = { code: string; name: string; benefit: "percent" | "fixed"; value: number; minOrder: number; endsAt: string | null; text: string };

export const publicOrdersApi = {
  /** The clicked ad set's Pixel on this link (for Lead), or null to use the link's main Pixel. */
  leadPixel: async (trackingKey: string, adsetId: string): Promise<string | null> => {
    try {
      const res = await fetchWithApiFailover(`/api/public/orders/lead-pixel?key=${encodeURIComponent(trackingKey)}&adset=${encodeURIComponent(adsetId)}`, { method: "GET" });
      if (!res.ok) return null;
      const body = await res.json().catch(() => null);
      return typeof body?.pixelId === "string" && body.pixelId ? body.pixelId : null;
    } catch { return null; }
  },
  /** Never throws: no offer (or no answer) = the normal price. */
  emailOffer: async (token: string, productId: string): Promise<PublicEmailOffer | null> => {
    try {
      const res = await fetchWithApiFailover(`/e/offer?token=${encodeURIComponent(token)}&product=${encodeURIComponent(productId)}`, { method: "GET" });
      if (!res.ok) return null;
      const json = await res.json().catch(() => null);
      return json?.offer ?? null;
    } catch {
      return null;
    }
  },
  create: async (body: unknown) => {
    const res = await fetchWithApiFailover("/api/public/orders", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, typeof payload?.error === "string" ? payload.error : "Order failed.");
    }
    return snakeToCamel<{
      id: string;
      amount: number;
      currency: string;
      crossSellLines: any[];
      /** True when this repeats an order already recorded for the same cart. */
      replayed?: boolean;
      /** On a replay, the original order's Purchase event id (so Meta counts it once). */
      metaPurchaseEventId?: string | null;
      /** The ONE Pixel the server sent this Purchase to; the browser fires only it. */
      metaPixelId?: string | null;
      upsellOffer?: {
        companionId?: string;
        productId: string;
        packageId?: string;
        packageName?: string;
        packageQuantity?: number;
        quantity: number;
        unitPrice: number;
        amount: number;
      } | null;
      upsellToken?: string | null;
      // True when the order was held for manual review (possible duplicate). The
      // form uses this to skip the landing-page redirect (and its Facebook pixel).
      reviewHold?: boolean;
    }>(await res.json());
  },
  acceptUpsell: async (orderId: string, body: { token: string }) => {
    const res = await fetchWithApiFailover(`/api/public/orders/${encodeURIComponent(orderId)}/upsell`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, typeof payload?.error === "string" ? payload.error : "Upsell failed.");
    }
    return snakeToCamel<{ id: string; amount: number; currency: string; crossSellLines: any[] }>(await res.json());
  }
};

// ── Pay Structures ───────────────────────────────────────
export const payStructuresApi = {
  list: () => get<any[]>("/api/pay-structures"),
  save: (body: unknown) => post<any>("/api/pay-structures", body),
  delete: (userId: string) => del<{ message: string; removed: number }>(`/api/pay-structures/${userId}`)
};

// ── Sales Teams ──────────────────────────────────────────
export const salesTeamsApi = {
  list: () => get<any[]>("/api/sales-teams"),
  performance: (params?: Record<string, string>) => {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    return get<{ rows: any[]; summary: any }>(`/api/sales-teams/performance${qs}`);
  },
  logManagerAction: (id: string, body: unknown) => post<any>(`/api/sales-teams/${id}/manager-actions`, body),
  create: (body: unknown) => post<any>("/api/sales-teams", body),
  update: (id: string, body: unknown) => patch<any>(`/api/sales-teams/${id}`, body),
  syncAgentAssignments: (id: string) =>
    post<{ teamId: string; teamName: string; userIds: string[]; agentIds: string[]; userCount: number; agentCount: number; mode: string }>(
      `/api/sales-teams/${id}/sync-agent-assignments`,
      {}
    ),
  delete: (id: string) => del<void>(`/api/sales-teams/${id}`)
};

// ── Penalties ────────────────────────────────────────────
export const penaltiesApi = {
  list: () => get<any[]>("/api/penalties"),
  create: (body: unknown) => post<any>("/api/penalties", body),
  delete: (id: string) => del<void>(`/api/penalties/${id}`)
};

export { ApiError };

// ── Weekly Report approvals (rep → manager → owner) ──────────────────────────
export type WeeklyRepReportStatus = "draft" | "submitted" | "returned" | "manager_approved" | "owner_approved" | "locked";
export type WeeklyCompanyReportStatus = "open" | "submitted_to_owner" | "returned_to_manager" | "locked";
export type WeeklyRepReport = {
  id: string; repId: string; weekStart: string; status: WeeklyRepReportStatus;
  snapshot: any | null; repNote: string | null; submitCount: number; submittedAt: string | null;
  managerReviewedBy: string | null; managerReviewedAt: string | null;
  ownerApprovedBy: string | null; ownerApprovedAt: string | null; lockedAt: string | null; updatedAt: string | null;
};
export type WeeklyCompanyReport = {
  id: string; weekStart: string; status: WeeklyCompanyReportStatus;
  managerNote: string | null; ownerNote: string | null;
  companySnapshot: any | null; managerBonusSnapshot: any | null; submitCount: number;
  submittedBy: string | null; submittedAt: string | null; lockedBy: string | null; lockedAt: string | null;
  reopenedBy: string | null; reopenedAt: string | null; reopenReason: string | null;
};
export type WeeklyReportCorrection = {
  id: string; weekStart: string; repReportId: string | null; companyReportId: string | null;
  kind: "return" | "flag"; section: string; problem: string; comment: string; orderRef: string | null;
  raisedBy: string | null; raisedByName: string | null; raisedByRole: string | null;
  status: "open" | "resolved"; response: string | null; resolvedBy: string | null; resolvedAt: string | null; createdAt: string;
};
export type WeeklyReportAuditEntry = {
  id: string; weekStart: string; repReportId: string | null; companyReportId: string | null; repId: string | null;
  actorId: string | null; actorName: string | null; actorRole: string | null; action: string; detail: any | null; createdAt: string;
};
export type WeeklyReportFineRow = { id: string; repId: string; label: string; amount: number; date: string };
export type WeeklyReportAdjustmentRow = { id: string; repId: string; label: string; amount: number };
/** The manager's change to a rep's final payout: added (+) or taken off (-), with a reason. */
export type WeeklyPayoutChange = {
  id: string; repId: string; repReportId: string; weekStart: string;
  systemAmount: number; amount: number; reason: string;
  changedBy: string | null; changedByName: string | null; changedByRole: string | null; changedAt: string;
};
/** Whether this week's report can be sent yet (last week must be with the owner), and the day it is due. */
export type WeeklySendGate = { blocked: boolean; message: string | null; dueDate: string };
/** A payout change the Owner approved, dated on the last day of its week. */
export type ApprovedPayoutChange = { repId: string; weekStart: string; date: string; amount: number; systemAmount: number; reason: string };
export type WeeklyLogMissRow = {
  kind: "follow_up" | "cart_log"; ref: string; repId: string; missDate: string; amount: number;
  status: "pending" | "approved" | "waived"; label: string; orderId?: string | null; cartsMissed?: number;
};
export type LogMissDispute = {
  id: string; repId: string; kind: "follow_up" | "cart_log"; ref: string; missDate: string; amount: number; orderId: string | null;
  checkVerdict: "miss_confirmed" | "miss_wrong"; checkResult: { findings?: Array<{ level: "issue" | "info" | "ok"; text: string }> };
  repReason: string | null; status: "open" | "cancelled" | "kept" | "awaiting_owner";
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string;
};
export type WeeklyBonusQuery = {
  id: string; repId: string; weekStart: string; orderRefs: string[]; repMessage: string | null;
  checkVerdict: "accurate" | "issues";
  checkResult: { verdict?: string; findings?: Array<{ level: "issue" | "info" | "ok"; text: string; orderId?: string }>; checkedAt?: string; checkedFinalBonus?: number };
  sentDespiteAccurate: boolean; status: "open" | "corrected" | "no_change";
  managerResponse: string | null; correctionAmount: number; correctionWeekStart: string | null;
  resolvedBy: string | null; resolvedByName: string | null; resolvedAt: string | null; createdAt: string;
};
export type WeeklyReportCorrectionInput = { weekStart: string; section: string; problem: string; comment: string; orderRef?: string; fundTransactionId?: string; repIds?: string[] };
export type WeeklyReportResponseInput = { correctionId: string; response: string };

/** Delivered too late for its own week's sent report: paid in this week's (29 Oct 2026). */
/** An order the manager may charge at the review (sent out late / no delivery fee), shown to the rep first. */
export type RepFlaggedOrder = {
  kind: "late_send" | "missing_fee"; orderId: string; customer: string; product: string;
  when: string; detail: string; charged: number | null; explanation: { text: string; at: string } | null;
};
export type WeeklyLateDelivery = { repId: string; orderId: string; deliveredDate: string; deliveredWeek: string; placedAt?: string | null; recordedAt?: string | null };
/** A question to the manager on one rep's figures (29 Oct 2026). */
export type WeeklyQuestionMessage = { kind: "question" | "answer" | "follow_up" | "accepted" | "closed"; text: string; byId: string | null; byName: string; byRole: string; at: string };
export type WeeklyReportQuestion = {
  id: string; weekStart: string; repId: string; source: "owner" | "auto"; checkKey: string | null;
  /** open = waiting for the manager; answered = waiting for the owner; accepted = done. */
  status: "open" | "answered" | "accepted";
  messages: WeeklyQuestionMessage[]; createdAt: string; updatedAt: string; closedAt: string | null;
};

/** The new bonus rules' money for a week paid on them (step 3, 2 Jan 2027). */
export type WeeklyNewRules = { weekStart: string; reportDay: string; currency: string; previousAddOnProfit: number[]; reps: BonusPreviewRep[] };

export const weeklyReportsApi = {
  mine: (weekStart: string) =>
    get<{ weekStart: string; weekEnd: string; report: WeeklyRepReport | null; companyStatus: WeeklyCompanyReportStatus; corrections: WeeklyReportCorrection[]; audit: WeeklyReportAuditEntry[]; fines: WeeklyReportFineRow[]; previousFines: WeeklyReportFineRow[];
      adjustments: WeeklyReportAdjustmentRow[]; previousAdjustments: WeeklyReportAdjustmentRow[];
      /** Customer review bonus lines (reviews approved in the week). Missing before the backend has them. */
      reviewBonuses?: WeeklyReportAdjustmentRow[]; previousReviewBonuses?: WeeklyReportAdjustmentRow[]; bonusQueries: WeeklyBonusQuery[];
      logMisses: WeeklyLogMissRow[]; previousLogMisses: WeeklyLogMissRow[]; logMissDisputes: LogMissDispute[]; fineAppeals?: FineAppeal[]; carriedFines: number;
      payoutChange?: WeeklyPayoutChange | null; gate?: WeeklySendGate; lateDeliveries?: WeeklyLateDelivery[]; flaggedOrders?: RepFlaggedOrder[];
      /** Set when the week is paid on the new bonus rules (from 3 Jan 2027): this rep's money. */
      newRules?: WeeklyNewRules | null }>(
      `/api/weekly-reports/mine?${new URLSearchParams({ weekStart }).toString()}`
    ),
  myHistory: () => get<{ rows: Array<WeeklyRepReport & { openReturns: number; payoutChange?: WeeklyPayoutChange | null }> }>("/api/weekly-reports/mine/history"),
  /** Orders paid in another week than the pay rule gives: { orderId: weekStart }. */
  /** paidAddOns: upsell + cross-sell each sent report pays, { weekStart: { repId: amount } }. */
  payWeeks: () => get<{ moved: Record<string, string>; paidAddOns?: Record<string, Record<string, number>>; paidByOrder?: Record<string, { week: string; upsell: number; cross: number }> }>("/api/weekly-reports/pay-weeks"),
  myPayWeeks: () => get<{ moved: Record<string, string>; paidAddOns?: Record<string, Record<string, number>>; paidByOrder?: Record<string, { week: string; upsell: number; cross: number }> }>("/api/weekly-reports/mine/pay-weeks"),
  explainFlag: (body: { weekStart: string; kind: "late_send" | "missing_fee"; orderId: string; explanation: string }) =>
    post<{ ok: true }>("/api/weekly-reports/mine/flag-explanation", body),
  submitMine: (body: { weekStart: string; snapshot: unknown; note?: string; responses?: WeeklyReportResponseInput[] }) =>
    post<{ ok: true }>("/api/weekly-reports/mine/submit", body),
  week: (weekStart: string) =>
    get<{
      weekStart: string; weekEnd: string; company: WeeklyCompanyReport | null; repReports: WeeklyRepReport[];
      corrections: WeeklyReportCorrection[]; audit: WeeklyReportAuditEntry[]; expectedRepIds: string[];
      editedAfterSubmit: Array<{ repId: string; orderId: string; editedAt: string; what: string; by: string | null }>;
      fines: WeeklyReportFineRow[]; previousFines: WeeklyReportFineRow[];
      adjustments: WeeklyReportAdjustmentRow[]; previousAdjustments: WeeklyReportAdjustmentRow[];
      /** Customer review bonus lines (reviews approved in the week). Missing before the backend has them. */
      reviewBonuses?: WeeklyReportAdjustmentRow[]; previousReviewBonuses?: WeeklyReportAdjustmentRow[]; bonusQueries: WeeklyBonusQuery[];
      logMisses: WeeklyLogMissRow[]; previousLogMisses: WeeklyLogMissRow[]; logMissDisputes: LogMissDispute[]; fineAppeals?: FineAppeal[]; carriedFines: Record<string, number>;
      payoutChanges?: WeeklyPayoutChange[]; gate?: WeeklySendGate;
      /** Per rep: delivered orders with no delivery fee, each with its charge / skip (leadership only). */
      missingFees?: Record<string, MissingFeeDetail>;
      /** Per rep: orders not sent out in 15 working minutes + fines added for them (leadership only). */
      lateSends?: Record<string, LateSendWeek>;
      /** false until migration 311 is applied: decisions are not saved and Approve is not held. */
      orderDecisionsReady?: boolean;
      questions?: WeeklyReportQuestion[];
      questionsReady?: boolean;
      lateDeliveries?: WeeklyLateDelivery[];
      /** Set when the week is paid on the new bonus rules (from 3 Jan 2027): every rep's money. */
      newRules?: WeeklyNewRules | null;
      /** Weeks with reports sent in by reps that have not gone to the owner yet. */
      waitingWeeks?: Array<{ weekStart: string; toApprove: number; approved: number; returned: number }>;
      funds?: Array<{ managerId: string; managerName: string; totals: ManagerFundTotals; readiness: string[]; locked: boolean; varianceExplanation: string | null; notes: string | null; returned: number }>;
    }>(`/api/weekly-reports/week?${new URLSearchParams({ weekStart }).toString()}`),
  history: () => get<{ rows: Array<{ weekStart: string; weekEnd: string; company: WeeklyCompanyReport | null; repStatusCounts: Record<string, number> }> }>("/api/weekly-reports/history"),
  approveRep: (repId: string, body: { weekStart: string; note?: string }) =>
    post<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/approve`, body),
  returnRep: (repId: string, body: WeeklyReportCorrectionInput) =>
    post<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/return`, body),
  flagRep: (repId: string, body: WeeklyReportCorrectionInput) =>
    post<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/flag`, body),
  reworkFigures: (repId: string, body: { weekStart: string; snapshot: unknown }) =>
    post<{ ok: true; already?: boolean }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/rework-figures`, body),
  savePayoutChange: (repId: string, body: { weekStart: string; amount: number; reason: string }) =>
    put<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/payout-change`, body),
  /** Charge or skip one flagged order ("No fee" / "Late send"). */
  decideOrder: (repId: string, body: { weekStart: string; kind: "missing_fee" | "late_send"; orderId: string; decision: "charged" | "skipped"; amount?: number; reason?: string }) =>
    post<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/order-decision`, body),
  undoOrderDecision: (id: string) => del<{ ok: true }>(`/api/weekly-reports/order-decision/${encodeURIComponent(id)}`),
  askQuestion: (repId: string, body: { weekStart: string; text: string }) =>
    post<WeeklyReportQuestion>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/questions`, body),
  answerQuestion: (id: string, text: string) => post<WeeklyReportQuestion>(`/api/weekly-reports/questions/${encodeURIComponent(id)}/answer`, { text }),
  acceptQuestion: (id: string) => post<WeeklyReportQuestion>(`/api/weekly-reports/questions/${encodeURIComponent(id)}/accept`, {}),
  followUpQuestion: (id: string, text: string) => post<WeeklyReportQuestion>(`/api/weekly-reports/questions/${encodeURIComponent(id)}/follow-up`, { text }),
  removeLateSendFine: (id: string) => del<{ ok: true }>(`/api/weekly-reports/late-send-fine/${encodeURIComponent(id)}`),
  removePayoutChange: (repId: string, weekStart: string) =>
    del<{ ok: true }>(`/api/weekly-reports/rep/${encodeURIComponent(repId)}/payout-change?${new URLSearchParams({ weekStart }).toString()}`),
  approvedPayoutChanges: () => get<{ rows: ApprovedPayoutChange[] }>("/api/weekly-reports/payout-changes/approved"),
  submitCompany: (body: { weekStart: string; managerNote?: string; companySnapshot: unknown; managerBonusSnapshot?: unknown; responses?: WeeklyReportResponseInput[] }) =>
    post<{ ok: true }>("/api/weekly-reports/company/submit", body),
  approveLock: (body: { weekStart: string; note?: string }) => post<{ ok: true }>("/api/weekly-reports/company/approve-lock", body),
  returnCompany: (body: WeeklyReportCorrectionInput) => post<{ ok: true }>("/api/weekly-reports/company/return", body),
  reopen: (body: { weekStart: string; reason: string }) => post<{ ok: true }>("/api/weekly-reports/company/reopen", body),
  sendBonusQuery: (body: {
    weekStart: string; orderRefs: string[]; message?: string;
    check: { verdict: "accurate" | "issues"; findings: Array<{ level: "issue" | "info" | "ok"; text: string; orderId?: string }>; checkedFinalBonus?: number };
    sendDespiteAccurate?: boolean;
  }) => post<{ sent: boolean; id?: string }>("/api/weekly-reports/mine/bonus-queries", body),
  resolveBonusQuery: (id: string, body: { outcome: "corrected" | "no_change"; response: string; amount?: number }) =>
    post<{ ok: true; paidWeekStart: string | null }>(`/api/weekly-reports/bonus-queries/${encodeURIComponent(id)}/resolve`, body)
};

// ── Manager Funds & Expenses (manager wallet) ────────────────────────────────
export type FundKindKey = "customer_payment" | "owner_funding" | "company_transfer_in" | "other_in" | "expense" | "remittance_out";
export type ManagerFundTxn = {
  id: string; productId?: string | null; productSplits?: Array<{ productId: string; amount: number }> | null; ownCost?: boolean; waybillIds?: string[]; managerId: string; weekStart: string; kind: FundKindKey; kindLabel: string;
  category: string | null; categoryLabel: string | null; amount: number; occurredAt: string;
  description: string | null; paidTo: string | null; paymentMethod: string | null; reference: string | null;
  orderIds: string[]; counterpartyAccountId: string | null;
  evidence: Array<{ path: string; name: string; mime: string; size: number; uploadedAt: string }>;
  status: "recorded" | "returned" | "voided"; returnReason: string | null; voidReason: string | null;
  adjustsTransactionId: string | null; version: number; createdByName: string | null; createdAt: string; updatedAt: string;
  missingProof: string | null;
  /** Rider fees matched to the orders' own delivery fees: paid from the wallet, not a new cost. */
  countedOnOrders?: number;
  /** Moved the order's existing payment into the wallet: no new income. */
  movedExistingPayment?: boolean;
  /** Made by itself from a waybill's costs paid from this wallet (16 Dec 2026). */
  autoFromWaybill?: string | null;
  autoLoggedByName?: string | null;
  autoCheckedAt?: string | null;
  autoCheckedByName?: string | null;
};
export type ManagerFundOrderCheck = {
  orders: Array<{ id: string; customer: string; status: string; amount: number; deliveryFee: number; received: number; expected: number; left: number; remittanceStatus: string | null }>;
  split: { counted: number; newCost: number } | null;
  /** The order's existing payment that can be moved into the wallet (asked with claim). */
  claim?: { total: number; rows: Array<{ id: string; amount: number; accountId: string | null; accountName: string | null; receivedAt: string | null; loggedBy: string | null }> } | null;
};
export type ManagerFundTotals = {
  opening: number; received: number; receivedBySource: Record<string, number>; spent: number; spentByCategory: Record<string, number>;
  remitted: number; expected: number; actual: number | null; variance: number | null; otherIn: number;
  counts: { in: number; expense: number; out: number }; pending: number;
};
export type ManagerFundWeek = {
  weekStart: string; weekEnd: string;
  manager: { id: string; name: string } | null;
  managers: Array<{ id: string; name: string }>;
  wallet?: { id: string; name: string } | null;
  week?: { opening: number; openingSource: string; openingFromWeek?: string | null; actualClosing: number | null; varianceExplanation: string | null; notes: string | null; locked: boolean; closingSnapshot: ManagerFundTotals | null };
  companyStatus?: string; editable?: boolean; editableReason?: string | null;
  settings?: { expenseProofMin: number; remittanceProofRequired: boolean; ownerFundingReferenceRequired: boolean; otherInProofRequired: boolean };
  totals?: ManagerFundTotals; readiness?: string[];
  transactions: ManagerFundTxn[];
  companyAccounts?: Array<{ id: string; name: string; bankName: string }>;
  adjustments?: Array<{ id: string; transactionId: string; originalAmount: number; requestedAmount: number; reason: string; status: "pending" | "approved" | "rejected"; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string }>;
  daily?: Array<{ date: string; moneyIn: number; expenses: number; remitted: number }>;
  categories?: Array<{ key: string; label: string }>;
  /** For "Waybill": which product's waybills a payment was for. */
  products?: Array<{ id: string; name: string }>;
};
export type ManagerFundLogInput = {
  kind: FundKindKey; category?: string; amount: number; occurredAt: string; description?: string; paidTo?: string;
  paymentMethod?: "cash" | "transfer" | "pos" | "other"; reference?: string; orderId?: string; relatedOrderIds?: string[];
  counterpartyAccountId?: string; varianceReason?: string; productId?: string;
  /** A waybill shared by 2+ products, each with its share. */
  productSplits?: Array<{ productId: string; amount: number }>;
  /** Waybill only: an extra cost on top of the week's waybill total. */
  ownCost?: boolean;
  /** From 13 Dec 2026: the waybill(s) a waybill payment was for. */
  waybillIds?: string[];
  /** Customer payment on an already-paid order: move its existing payment into the wallet. */
  claimExisting?: boolean;
  /** Cash still held from several orders already cleared: move all their payments in one entry. */
  heldOrderIds?: string[];
};
export type ManagerFundHeldOrder = { orderId: string; customer: string | null; product: string | null; receivedAt: string | null; total: number };

export const managerFundsApi = {
  week: (weekStart: string, managerId?: string) => {
    const qs = new URLSearchParams({ weekStart });
    if (managerId) qs.set("managerId", managerId);
    return get<ManagerFundWeek>(`/api/manager-funds/week?${qs.toString()}`);
  },
  log: (body: ManagerFundLogInput) => post<{ id: string }>("/api/manager-funds/transactions", body),
  heldOrders: () => get<{ days: number; orders: ManagerFundHeldOrder[] }>("/api/manager-funds/held-orders"),
  edit: (id: string, body: Partial<Omit<ManagerFundLogInput, "kind" | "orderId">>) => patch<{ ok: true }>(`/api/manager-funds/transactions/${encodeURIComponent(id)}`, body),
  void: (id: string, reason: string) => post<{ ok: true }>(`/api/manager-funds/transactions/${encodeURIComponent(id)}/void`, { reason }),
  check: (id: string) => post<{ ok: true }>(`/api/manager-funds/transactions/${encodeURIComponent(id)}/check`, {}),
  uploadEvidence: (id: string, dataUrl: string, name: string) => post<{ ok: true }>(`/api/manager-funds/transactions/${encodeURIComponent(id)}/evidence`, { dataUrl, name }),
  evidenceUrl: (transactionId: string, path: string) => get<{ url: string }>(`/api/manager-funds/evidence-url?${new URLSearchParams({ transactionId, path }).toString()}`),
  saveWeek: (body: { weekStart: string; actualClosing?: number | null; varianceExplanation?: string | null; notes?: string | null }) =>
    request<{ ok: true }>("PUT", "/api/manager-funds/week", body),
  requestAdjustment: (body: { transactionId: string; requestedAmount: number; reason: string }) => post<{ id: string }>("/api/manager-funds/adjustments", body),
  orderCheck: (ids: string[], options: { amount?: number; category?: string; excludeTxnId?: string; claim?: boolean } = {}) => {
    const qs = new URLSearchParams({ ids: ids.join(",") });
    if (options.claim) qs.set("claim", "1");
    if (options.amount !== undefined) qs.set("amount", String(options.amount));
    if (options.category) qs.set("category", options.category);
    if (options.excludeTxnId) qs.set("excludeTxnId", options.excludeTxnId);
    return get<ManagerFundOrderCheck>(`/api/manager-funds/order-check?${qs.toString()}`);
  },
  decideAdjustment: (id: string, body: { approve: boolean; note?: string }) => post<{ ok: true }>(`/api/manager-funds/adjustments/${encodeURIComponent(id)}/decide`, body),
  saveSettings: (body: { expenseProofMin: number; remittanceProofRequired: boolean; ownerFundingReferenceRequired: boolean; otherInProofRequired: boolean }) =>
    request<{ ok: true }>("PUT", "/api/manager-funds/settings", body)
};

// ── Missed-log charges: check and dispute ────────────────────────────────────
/** A rep's appeal against a fine (Bright, 4 Nov 2026). Missed-log charges use logMissApi. */
export type FineAppeal = {
  id: string; repId: string; repName?: string | null; penaltyId: string; weekStart: string; amount: number; fineType: string | null; fineLabel: string;
  chargedByName: string | null; chargedAt: string | null; repReason: string;
  status: "open" | "awaiting_owner" | "kept" | "cancelled"; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string;
};
export type FineSwitch = { kind: string; label: string; detail: string; who: string; on: boolean; offSince: string | null; why: string | null };
export interface FeatureSwitch { key: string; label: string; detail: string; on: boolean; updatedBy: string | null; updatedAt: string | null }
export const featureSwitchesApi = {
  list: () => get<{ ready: boolean; switches: FeatureSwitch[] }>("/api/feature-switches"),
  set: (key: string, on: boolean) => put<{ ready: boolean; switches: FeatureSwitch[] }>("/api/feature-switches", { key, on })
};

export const fineSwitchesApi = {
  list: () => get<{ ready: boolean; switches: FineSwitch[] }>("/api/fine-switches"),
  set: (kind: string, on: boolean, why = "") => put<{ ready: boolean; switches: FineSwitch[] }>("/api/fine-switches", { kind, on, why })
};

/** New bonus rules preview (Bright, 2 Jan 2027): Owner only, read-only. */
export type BonusPreviewRep = {
  repId: string; name: string; placed: number; delivered: number; deliveredProfit: number; adCost: number;
  upsellProfit: number; crossSellProfit: number; addOnProfit: number; addOnOrders: number;
  lateProfit: number; lateOrders: number; monthlySalary: number;
};
export type BonusPreviewWeek = {
  weekStart: string; weekEnd: string; currency: string; reportDay: string;
  adSpend: number; placedAll: number; adPerOrder: number; previousAddOnProfit: number[];
  reps: BonusPreviewRep[];
  /** True when this week is already paid on the new rules (Owner switch on). */
  paid?: boolean;
};
export type BonusPreviewMine = { on: false; paid?: boolean; weekStart: string } | { on: true; paid?: boolean; weekStart: string; weekEnd: string; currency: string; reportDay: string; adPerOrder: number; rep: BonusPreviewRep | null };
export type BonusPreviewTeam = { on: false; paid?: boolean; weekStart: string } | ({ on: true; paid?: boolean } & BonusPreviewWeek);
export const bonusPreviewApi = {
  week: (weekStart: string) => get<BonusPreviewWeek>(`/api/bonus-preview/week?weekStart=${encodeURIComponent(weekStart)}`),
  /** A rep's own week; `on: false` while the Owner's staff switch is off or the week is last year's. */
  mine: (weekStart: string) => get<BonusPreviewMine>(`/api/bonus-preview/mine?weekStart=${encodeURIComponent(weekStart)}`),
  team: (weekStart: string) => get<BonusPreviewTeam>(`/api/bonus-preview/team?weekStart=${encodeURIComponent(weekStart)}`)
};

export const fineAppealsApi = {
  appeal: (penaltyId: string, reason: string) => post<{ id: string }>("/api/fine-appeals", { penaltyId, reason }),
  decide: (id: string, outcome: "cancel" | "keep", note: string) => post<{ ok: true; status: string }>(`/api/fine-appeals/${encodeURIComponent(id)}/decide`, { outcome, note })
};

export const logMissApi = {
  check: (kind: "follow_up" | "cart_log", ref: string) =>
    post<{ verdict: "miss_confirmed" | "miss_wrong"; findings: Array<{ level: "issue" | "info" | "ok"; text: string }>; status: string; amount: number; disputeId: string | null }>("/api/log-misses/check", { kind, ref }),
  escalate: (kind: "follow_up" | "cart_log", ref: string, reason: string) => post<{ id: string }>("/api/log-misses/escalate", { kind, ref, reason }),
  decide: (id: string, outcome: "cancel" | "keep", note: string) => post<{ ok: true; status: string }>(`/api/log-misses/disputes/${encodeURIComponent(id)}/decide`, { outcome, note })
};

// The Head of Sales bonus on the weekly report and the Owner's release
// (Bright, 1 Oct 2026). "Was a script used" reads the Sales Scripting library.
export type HeadOfSalesRepInfluence = {
  repId: string; repName: string; isHead: boolean;
  upsellRate: number; baselineUpsellRate: number; crossSellRate: number; baselineCrossSellRate: number;
  expansionOrders: number; scriptOrders: number;
  verdict: "influenced" | "mixed" | "own_effort" | "no_improvement" | "no_sales"; label: string;
};
export type HeadOfSalesReview = {
  weekStart: string;
  head: { id: string; name: string } | null;
  scripts?: { live: number; used: Array<{ scriptId: string; title: string; productName: string; category: string; used: number; accepted: number; byOthers: number }> };
  team?: { aov: number; deliveryRate: number; upsellRate: number; crossSellRate: number; baselineUpsellRate: number; baselineCrossSellRate: number };
  evaluation?: { level: string; label: string; amount: number };
  qualitative?: { upsellImprovement: boolean; initiativeSuccess: boolean };
  teamImproved?: boolean;
  reps?: HeadOfSalesRepInfluence[];
  scriptUses?: number;
  hold?: { held: boolean; reasons: string[] };
  record?: { status: string; amount: number; level: string; paidAt: string | null } | null;
  release?: { decision: "released" | "withheld"; wasHeld: boolean; level: string; amount: number; note: string | null; decidedBy: string | null; decidedAt: string } | null;
  weekOver?: boolean;
};
export const salesScriptApi = {
  headReview: (weekStart: string) => get<HeadOfSalesReview>(`/api/sales-scripts/head-review?weekStart=${encodeURIComponent(weekStart)}`),
  release: (body: { weekStart: string; decision: "release" | "withhold"; upsellImprovement?: boolean; initiativeSuccess?: boolean; note?: string }) =>
    post<HeadOfSalesReview>("/api/sales-scripts/head-review/release", body)
};

// Sales Scripting (Bright, 1 Oct 2026): the Head of Sales script library,
// manager approval with versions, the rep's view on an order, usage report.
export type ScriptCategory = "closing" | "upsell" | "cross_sell" | "objection";
// ⚠️ request() camelCases every response KEY, so a map keyed by category
// arrives with "crossSell", not "cross_sell" (the values stay "cross_sell").
// Read category-keyed maps through this.
export const byCategory = <T,>(map: Record<string, T> | undefined, category: ScriptCategory): T | undefined =>
  map ? (map[category] ?? map[category.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())]) : undefined;
export type ScriptVersion = {
  id: string; versionNo: number; status: "draft" | "submitted" | "returned" | "rejected" | "approved" | "archived";
  title: string; scenario: string; objective: string; whenToUse: string; trigger: string; whatToSay: string;
  keyPoints: string[]; mustSay: string[]; neverSay: string[]; desiredAction: string;
  priority: "primary" | "alternative" | "experimental"; impact: "high" | "medium" | "low";
  closingStyle: "direct" | "choice" | "delivery" | "urgency" | "confirmation" | null; objection: string | null;
  upsellFromQty: number | null; upsellToQty: number | null; crossSellProductId: string | null;
  createdByName: string | null; createdAt: string; submittedAt: string | null;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
  approvedAt: string | null; archivedAt: string | null; replacedByVersionId: string | null;
};
export type ScriptSummary = {
  id: string; productId: string; category: ScriptCategory;
  status: "approved" | "pending" | "draft" | "returned" | "rejected" | "deactivated" | "archived";
  live: ScriptVersion | null; latest: ScriptVersion | null; hasPendingChange: boolean; versionsCount: number;
  /** Orders a rep recorded using it on: a used script can be archived, not deleted. */
  usedOnOrders?: number;
  createdByName: string | null; createdAt: string;
  deactivatedAt: string | null; deactivatedByName: string | null; deactivationNote: string | null; archivedAt: string | null;
  outdatedPrices: number[];
};
export type ScriptSettings = {
  minPerCategory: number; minUses: number; highRatio: number; performingRatio: number; underRatio: number; dropPoints: number;
  deliveryOffer: string; productDeliveryOffers: Record<string, string>; defaultMustSay: string[]; defaultNeverSay: string[];
};
export type ScriptProduct = {
  id: string; name: string; imageUrl: string | null; currency: string; scriptCount: number;
  readiness: { percent: number; categories: Record<string, { count: number; min: number; ok: boolean }> };
  packages: Array<{ quantity: number; price: number; name: string }>;
  crossSellProducts: Array<{ id: string; name: string }>;
  deliveryOffer: string;
};
export type ScriptLibrary = {
  canAuthor: boolean; canApprove: boolean; settings: ScriptSettings;
  /** Leadership: what they submit goes live straight away. */
  publishesDirectly?: boolean;
  products: ScriptProduct[]; allProducts: Array<{ id: string; name: string }>;
  scripts: ScriptSummary[]; archivedCount: number;
  kpis: { total: number; approved: number; approvedLast7: number; pending: number; drafts: number };
};
export type ScriptFields = {
  title: string; scenario: string; objective: string; whenToUse: string; trigger: string; whatToSay: string;
  keyPoints: string[]; mustSay: string[]; neverSay: string[]; desiredAction: string;
  priority: ScriptVersion["priority"]; impact: ScriptVersion["impact"];
  closingStyle?: ScriptVersion["closingStyle"]; objection?: string | null;
  upsellFromQty?: number | null; upsellToQty?: number | null; crossSellProductId?: string | null;
};
export type ScriptWarnings = {
  preview: { whatToSay: string; keyPoints: string[]; mustSay: string[] };
  missingPlaceholders: string[]; outdatedPrices: number[];
  duplicates: Array<{ id: string; title: string; reason: "same_purpose" | "same_wording" }>;
};
export type ScriptAuditEntry = { action: string; actorName: string | null; actorRole: string | null; detail: any; at: string; versionId: string | null };
export type RepScript = {
  id: string; versionId: string; versionNo: number; category: ScriptCategory; title: string; scenario: string;
  priority: string; impact: string; whenToUse: string; trigger: string; objection: string | null; closingStyle: string | null;
  whatToSay: string; keyPoints: string[]; mustSay: string[]; neverSay: string[]; desiredAction: string;
  upsellFromQty: number | null; upsellToQty: number | null; crossSellProductName: string | null; extraAmount: string | null; suggested: boolean;
};
export type ScriptFunnel = { shown: number; used: number; accepted: number; delivered: number; acceptanceRate: number; deliveredConversion: number; incrementalRevenue: number };
export type ScriptHealth = "high" | "performing" | "needs_review" | "underperforming" | "insufficient";
export type ScriptUsageReport = {
  period: { from: string; to: string; previousFrom: string; previousTo: string };
  settings: ScriptSettings;
  kpis: { activeApproved: number; pending: number; needsReview: number; used: number; scriptAssistedSales: number; upsellConversion: number; crossSellConversion: number; incrementalRevenue: number };
  scripts: Array<{
    scriptId: string; productId: string; productName: string; category: ScriptCategory; categoryLabel: string; title: string; versionNo: number; live: boolean;
    pairName: string | null; upgradePath: string | null; funnel: ScriptFunnel; previousFunnel: ScriptFunnel; categoryAverage: number;
    health: ScriptHealth; healthLabel: string; healthReason: string; outdatedPrices: number[];
  }>;
  leaders: Array<{
    productName: string; category: ScriptCategory; categoryLabel: string; early: boolean;
    best: { scriptId: string; title: string; used: number; acceptanceRate: number; deliveredConversion: number };
    others: Array<{ scriptId: string; title: string; used: number; acceptanceRate: number; deliveredConversion: number }>;
  }>;
  pairs: Array<ScriptFunnel & { productName: string; pairName: string }>;
};
const scriptQuery = (period?: { from?: string; to?: string }) => {
  const params = new URLSearchParams();
  if (period?.from) params.set("from", period.from);
  if (period?.to) params.set("to", period.to);
  const text = params.toString();
  return text ? `?${text}` : "";
};
export const salesScriptingApi = {
  library: () => get<ScriptLibrary>("/api/sales-scripting/library"),
  archived: () => get<{ scripts: ScriptSummary[] }>("/api/sales-scripting/archived"),
  script: (id: string) => get<{ script: ScriptSummary; versions: Array<ScriptVersion & { used: number; accepted: number }>; audit: ScriptAuditEntry[] }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}`),
  preview: (body: { scriptId?: string | null; productId: string; category: ScriptCategory; fields: Partial<ScriptFields> }) => post<ScriptWarnings>("/api/sales-scripting/preview", body),
  create: (body: { productId: string; category: ScriptCategory; fields: ScriptFields; submit?: boolean }) => post<{ id: string; warnings: ScriptWarnings }>("/api/sales-scripting/scripts", body),
  update: (id: string, body: { fields: ScriptFields; submit?: boolean }) => put<{ id: string; warnings: ScriptWarnings }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}`, body),
  submit: (id: string) => post<{ ok: true }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}/submit`, {}),
  remove: (id: string) => del<{ ok: true }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}`),
  decide: (id: string, action: "approve" | "return" | "reject", note?: string) => post<{ ok: true }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}/decide`, { action, note }),
  retire: (id: string, action: "deactivate" | "reactivate" | "archive", note?: string) => post<{ ok: true }>(`/api/sales-scripting/scripts/${encodeURIComponent(id)}/retire`, { action, note }),
  forOrder: (orderId: string) => get<{ orderId: string; product: { id: string; name: string } | null; quantity: number; sections: Record<string, RepScript[]>; uses: Record<string, { outcome: "accepted" | "declined"; usedAt: string }>; canRecord: boolean }>(`/api/sales-scripting/for-order/${encodeURIComponent(orderId)}`),
  shown: (orderId: string, scriptId: string) => post<{ ok: true }>(`/api/sales-scripting/for-order/${encodeURIComponent(orderId)}/shown`, { scriptId }),
  use: (orderId: string, scriptId: string, outcome: "accepted" | "declined" | null) => post<{ ok: true }>(`/api/sales-scripting/for-order/${encodeURIComponent(orderId)}/use`, { scriptId, outcome }),
  usage: (period?: { from?: string; to?: string }) => get<ScriptUsageReport>(`/api/sales-scripting/usage${scriptQuery(period)}`),
  usageReps: (scriptId: string, period?: { from?: string; to?: string }) => get<{ rows: Array<ScriptFunnel & { repId: string; repName: string }>; categoryAverage: number; diagnosis: string | null; versions: Array<ScriptFunnel & { versionNo: number; status: string }> }>(`/api/sales-scripting/usage/${encodeURIComponent(scriptId)}/reps${scriptQuery(period)}`),
  saveSettings: (settings: Partial<ScriptSettings>) => put<{ settings: ScriptSettings }>("/api/sales-scripting/settings", settings)
};

// Tracking Hub (Bright, 2 Oct 2026; every tab rebuilt to his images the same day). Owner only.
export type HubStrategy = "browser_capi" | "capi_only" | "landing_page";
export type HubPlatform = "meta" | "tiktok" | "google" | "snapchat" | "other";
export type HubLedgerStatus = "deduped" | "server_only" | "browser_only" | "capi_failed" | "test" | "not_tracked" | "page_pixel" | "capi_only" | "sending";
export type HubKpis = { orders: number; purchaseEvents: number; browserEvents: number; serverEvents: number; deduped: number; unmatched: number; failed: number; browserPct: number; serverPct: number; purchasePct: number; dedupRate: number; unmatchedPct: number };
export type HubPeriod = { from: string; to: string; compareFrom: string; compareTo: string; length: number };
export type HubLedgerRow = {
  orderId: string; createdAt: string; product: string; productId: string | null; productImage?: string | null; website: string | null; landingPath: string | null; source: string | null;
  campaignId: string | null; adsetId: string | null; adId: string | null; value: number; currency: string; orderStatus: string | null;
  trackingMode: string; trackingKey: string | null; browser: boolean; browserAt: string | null; serverStatus: string | null; serverAt: string | null; serverTest: boolean; serverPixel: string | null; eventId: string | null;
  status: HubLedgerStatus; statusLabel: string;
};
export type HubDataSource = {
  id: string; name: string; description: string; platform: HubPlatform; businessName: string; adAccountIds: string[]; adAccountLabel: string; pixelId: string;
  datasetName: string | null; currency: string; timezone: string; hasToken: boolean; ownToken: boolean; active: boolean; hasAccess: boolean | null;
  connectionId: string | null; connectionName: string | null; metaLastFiredAt: string | null; testEventCode: string; isMain: boolean; status: "production" | "testing" | "paused";
  lastCheckAt: string | null; lastCheckOk: boolean | null; lastCheckMessage: string | null; metaStatsAt: string | null; emq: Record<string, number> | null;
  events7d: number | null; events7dChange: number | null; eventsFromMeta: boolean; sentByProtohub7d: number;
  health: "healthy" | "testing" | "error" | "no_token" | "unchecked" | "disconnected" | "off" | "no_access"; healthy: boolean; createdAt: string;
};
export type HubConnection = {
  id: string; name: string; businessId: string; systemUserName: string | null; hasToken: boolean; currency: string; timezone: string;
  lastCheckAt: string | null; lastCheckOk: boolean | null; lastCheckMessage: string | null; human: { title: string; action: string } | null;
  lastSyncAt: string | null; lastSyncOk: boolean | null; lastSyncMessage: string | null; status: "connected" | "error" | "disconnected" | "sync_failed";
  pixels: Array<{ sourceId: string; pixelId: string; name: string; active: boolean; hasAccess: boolean | null; lastFiredAt: string | null; health: HubDataSource["health"]; ownToken: boolean }>;
  adAccounts: Array<{ id: string; accountId: string; name: string; currency: string | null; active: boolean; shared?: boolean; hasAccess: boolean; status: number | null }>;
};
export type HubSyncResult = { ok: boolean; message: string; pixels: number; newPixels: number; accounts: number; newAccounts: number; noAccess: number };
export type HubIssue = {
  key: string; severity: "red" | "orange" | "yellow"; level: "critical" | "warning" | "info"; title: string; detail: string; action: string; at: string | null;
  tab: string; affected: string; actionLabel: string; orderIds?: string[]; subjectId?: string | null;
};
export type HubDataSourceDetail = HubDataSource & {
  eventsManagerUrl: string;
  browser: { lastEventAt: string | null; receiving: boolean; emq: number | null };
  capi: { lastEventAt: string | null; connected: boolean; emq: number | null };
  counts7d: Record<string, number> | null; prev7d: Record<string, number> | null;
  recent: Array<{ name: string; count: number; change: number | null }>; recentLoaded: boolean;
  issues: HubIssue[];
  logs: Array<{ at: string; action: string; by: string | null; detail: Record<string, unknown> }>;
  sends: Array<{ at: string; orderId: string; event: string; status: string; message: string | null; test: boolean }>;
};
export type HubScanPage = { url: string; ok: boolean; status: number | null; pixels: string[]; protohubForm: boolean; purchaseOnPage: boolean; usesTagManager: boolean; error?: string; kind: "home" | "landing" | "thank_you" };
export type HubWebsite = {
  id: string; domain: string; label: string; platform: string; dataSourceId: string | null; dataSourceName: string | null; dataSourceIsMain: boolean; dataSourcePlatform: string;
  notes: string | null; forms: number; activeForms: number; orders7d: number; lastBrowserEvent: string | null; lastEvent: string | null; duplicatePixel: boolean; landingPages: string[];
  pixelCount: number; browserPages: number; browserSeenPages: number;
  lastScanAt: string | null; lastScan: { pages: HubScanPage[]; at: string } | null; status: "healthy" | "warning" | "disconnected"; problems: string[]; createdAt: string;
};
export type HubWebsiteDetail = HubWebsite & {
  siteUrl: string;
  dataSource: { id: string; name: string; isMain: boolean; hasToken: boolean; platform: string } | null;
  orders30d: number; orders30dChange: number;
  landingStats: Array<{
    path: string; orders30d: number; link: string | null; linkId: string | null; strategy: string | null;
    expectedPixel: { id: string; name: string; fromDefault: boolean } | null; foundPixels: Array<{ id: string; name: string | null }>;
    extraPixels: Array<{ id: string; name: string; seen: boolean }>;
    lastBrowserEvent: string | null; checkedAt: string | null; status: "ok" | "no_link" | "not_checked" | "missing_pixel" | "two_pixels" | "wrong_pixel";
  }>;
  forms: Array<{ id: string; label: string; landingPath: string | null; strategy: string; active: boolean }>;
  checks: Array<{ key: string; label: string; ok: boolean; value: string }>;
  recent: Array<{ name: string; count: number; change: number }>;
  issues: HubIssue[];
};
export type HubProfile = { id: string; name: string; dataSourceId: string | null; defaultWebsiteId: string | null; strategy: HubStrategy; adAccountLabel: string; status: "production" | "testing" };
export type HubHealthItem = { key: string; label: string; total: number; healthy: number; detail: string };
export type HubOverview = {
  period: HubPeriod; kpis: HubKpis; previous: HubKpis;
  chart: Array<{ day: string; orders: number; browser: number; server: number }>;
  health: { score: number; items: HubHealthItem[] };
  attribution: { orders: number; fields: Array<{ key: string; label: string; pct: number }> };
  dataSources: HubDataSource[]; websites: HubWebsite[]; recent: HubLedgerRow[]; attention: HubIssue[]; issueCount: number;
};
export type HubLinkStats = { views: number; orders: number; conversionRate: number; revenue: number; spark: Array<{ day: string; views: number; orders: number }> };
export type HubLink = {
  id: string; trackingKey: string; label: string; active: boolean; productId: string | null; productName: string | null; productImage: string | null;
  websiteId: string | null; websiteDomain: string | null; landingPageUrl: string; landingPath: string | null; redirectUrl: string; formLabel: string;
  packageSet: string | null; currency: string | null;
  dataSourceId: string | null; dataSourceName: string | null; dataSourcePlatform: string; pixelId: string | null; profileId: string | null; profileName: string | null;
  extraPixels: Array<{ id: string; name: string; pixelId: string; status: "production" | "testing" | "paused"; active: boolean; hasToken: boolean }>;
  strategy: HubStrategy | "off"; mode: string; testEventCode: string;
  checklist: { thankYouPixelRemoved?: boolean; testEventSeen?: boolean; confirmedBy?: string | null; confirmedAt?: string };
  adUrl: string | null; createdAt: string; updatedAt: string; stats: HubLinkStats; healthy: boolean; problems: string[];
  status: "healthy" | "needs_review" | "low_performance" | "paused";
};
export type HubPixelOption = {
  id: string; name: string; pixelId: string; status: string; platform: string; business: string | null; active: boolean; hasAccess: boolean | null;
  health: HubDataSource["health"]; lastFiredAt: string | null;
  /** Ad sets that spent in the last 7 days optimising on this Pixel (biggest spend first). */
  adsets?: Array<{ name: string; campaign: string; spend: number; active: boolean }> | null;
  /** Ad accounts this Pixel is shared with, owned by, or used in by ad sets (most running ad sets first); null = not read yet. */
  adAccounts?: Array<{ accountId: string; name: string; owner: boolean; running: number; adsets: number }> | null;
};
export type HubLinksResponse = {
  period: HubPeriod;
  kpis: { total: number; newThisMonth: number; orders: number; ordersChange: number; pageViews: number; pageViewsChange: number; conversionRate: number; conversionRateChange: number; healthy: number; healthyPct: number };
  links: HubLink[]; products: Array<{ id: string; name: string; packageSets: Array<{ name: string; currency: string | null; packages: number }> }>;
  dataSources: HubPixelOption[];
  websites: Array<{ id: string; domain: string; platform?: string; dataSourceId: string | null; pagePixels: Record<string, string[]> }>; profiles: HubProfile[]; defaultStrategy: HubStrategy; urlParameters: string;
};
export type HubLinkDetail = {
  id: string; label: string; trackingKey: string; adUrl: string | null; landingPageUrl: string; productName: string | null; productImage: string | null; websiteDomain: string | null; dataSourceName: string | null;
  landingPath: string | null; formLabel: string; redirectPath: string; createdAt: string; updatedAt: string; totalOrders: number;
  kpis: { views: number; viewsChange: number; orders: number; ordersChange: number; conversionRate: number; conversionRateChange: number; revenue: number; revenueChange: number };
  chart: Array<{ day: string; views: number; orders: number }>;
  campaigns: Array<{ campaignId: string; orders: number; views: number }>;
  attribution: Array<{ key: string; label: string; pct: number }>; attributionOrders: number; events: HubLedgerRow[];
};
export type HubLedgerResponse = {
  period: HubPeriod; kpis: HubKpis; previous: HubKpis; rows: HubLedgerRow[]; total: number; page: number; pageSize: number; tabCounts: Record<string, number>;
  filters: { dataSources: Array<{ id: string; name: string }>; websites: Array<{ id: string; domain: string }>; products: Array<{ id: string; name: string }> };
  mainPixelUrl: string;
};
export type HubLedgerDetail = HubLedgerRow & {
  productImage: string | null; sku: string | null; packageName: string | null;
  landingPage: string | null; referralUrl: string | null; thankYouPage: string | null; fbclid: string | null; fbp: string | null; fbc: string | null;
  utm: { source: string | null; campaign: string | null; content: string | null; term: string | null; medium: string | null };
  customer: { name: string | null; phone: string | null; state: string | null; city: string | null };
  device: { deviceType: string | null; userAgent: string | null; locale: string | null };
  browserEvent: { firedAt: string; eventId: string; pixelId: string | null; pageUrl: string | null; pixelsOnPage: string[] } | null;
  serverEvent: { sentAt: string; eventId: string; status: string; message: string | null; test: boolean; attempts: number; human: { title: string; action: string } | null } | null;
  deliveredEvent: { sentAt: string; status: string; metaEventName: string; message: string | null } | null;
  mainPixel: { pixelId: string; name: string | null } | null;
  extraPixelSends: Array<{ pixelId: string; name: string | null; status: string; test: boolean; sentAt: string; attempts: number; message: string | null; human: { title: string; action: string } | null }>;
  deliveredDate: string | null; timeline: Array<{ at: string; label: string; detail: string }>;
};
export type HubReconView = "campaign" | "adset" | "ad" | "landing_page" | "product" | "website";
export type HubVerdict = { tone: "ok" | "warn" | "info"; conclusion: string; likely: string };
export type HubReconRow = {
  id: string; name: string; view: HubReconView; image: string | null; productName: string | null; account: string; accountId: string | null; dataSourceName: string | null;
  protohub: number; meta: number | null; difference: number | null; matchRate: number | null; spend: number;
  status: "matched" | "investigate" | "resolved" | "no_meta" | "meta_higher" | "protohub_higher" | "no_campaign"; verdict: HubVerdict;
  /** What is known about the difference - facts only (orders sent, Meta's count, orders after the last load). */
  explanation?: string | null;
  /** Orders placed after Meta's numbers were loaded: not compared yet. */
  pendingMeta?: number;
};
export type HubReconProduct = { id: string; name: string; image: string | null; protohub: number; meta: number; difference: number; pendingMeta: number };
export type HubReconciliation = {
  period: HubPeriod; view: HubReconView; lastFetched: string | null;
  kpis: { protohub: number; protohubChange: number; protohubAll?: number; pendingMeta?: number; noCampaign?: number; loadedAt?: string | null; meta: number | null; difference: number | null; matchRate: number | null; matched: number | null; matchedOf: number | null; investigate: number };
  rows: HubReconRow[];
  products?: HubReconProduct[];
  filters: { accounts: Array<{ id: string; label: string }>; businesses: string[]; websites: Array<{ id: string; domain: string }> };
  sources: Array<{ id: string; name: string; adAccounts: number; hasToken: boolean }>;
};
export type HubReconItem = HubReconRow & {
  chart: Array<{ day: string; protohub: number; meta: number }>;
  details: { adAccount: string | null; businessAccount: string | null; campaignId: string | null; objective: string | null; startDate: string | null; endDate: string | null; campaignStatus: string | null; landingPage: string | null; dataSource: string | null; form: string | null; adsManagerUrl: string };
  orders: HubLedgerRow[];
  metaRows: Array<{ day: string; campaign: string; adset: string; ad: string; purchases: number; value: number; spend: number }>;
  breakdown: { protohubOrders: number; purchaseEvents: number; sentToMeta: number; notSent: number; withoutFbclid: number; duplicates: number; metaPurchases: number | null };
  insights: string[];
  notes: Array<{ note: string | null; resolved: boolean; by: string | null; at: string }>;
};
export type HubDiagnostics = {
  period: HubPeriod;
  kpis: { score: number; ordersTracked: number; orders: number; trackedPct: number; browser: number; browserPct: number; browserMissing: number; server: number; serverPct: number; issues: number; critical: number; warning: number; info: number };
  items: HubHealthItem[];
  flow: Array<{ key: string; label: string; value: number; sub: string; pct: number }>;
  emq: { source: string; scores: Record<string, number> } | null;
  statusCounts: { deduplicated: number; serverOnly: number; browserOnly: number; failed: number; pending: number; pagePixel: number }; totalEvents: number;
  issues: HubIssue[];
  quickChecks: Array<{ label: string; ok: boolean; warn?: boolean; value: string }>;
  topPages: Array<{ path: string; domain: string; orders: number; issues: number }>;
  pixelCapi: HubDataSource[];
  attribution: Array<{ key: string; label: string; pct: number }>; attributionOrders: number;
  duplicates: Array<{ kind: string; detail: string; orderId: string | null }>;
  lostParams: Array<{ orderId: string; at: string; utmSource: string | null; referrer: string | null }>;
  activity: Array<{ at: string; action: string; subject: string | null; by: string | null; detail: Record<string, unknown> }>;
  websites: Array<{ id: string; domain: string }>;
};
export type HubSettings = {
  enabled: boolean; currency: string; timezone: string; sendBrowser: boolean; sendCapi: boolean; multiPlatform: boolean; logAllEvents: boolean;
  /** One extra event to Meta when an order is delivered, and the name Meta shows it under. */
  sendDelivered?: boolean; deliveredEventName?: string;
  trackingMode: "order_based" | "thank_you" | "hybrid"; defaultStrategy: HubStrategy; defaultDataSources: Record<string, string>; defaultEventValue: "order_total";
  defaultWebsiteId: string | null; defaultProfileId: string | null;
  notifications: { capiFailures: boolean; connection: boolean; duplicatePixel: boolean; lostParameters: boolean; dailySummary: boolean };
  urlParameters: string; lowConversionRate: number; investigateBelowMatchRate: number;
};
export type HubSettingsResponse = {
  settings: HubSettings;
  dataSources: Array<{ id: string; name: string; platform: HubPlatform; pixelId: string; health: HubDataSource["health"]; isMain: boolean }>;
  websites: Array<{ id: string; domain: string }>; profiles: HubProfile[];
  health: Array<{ label: string; ok: boolean; value: string }>;
  defaultSource: { id: string; name: string; pixelId: string; health: HubDataSource["health"] } | null;
  lastSentAt: string | null; owners: Array<{ name: string; email: string }>;
};
export type HubAuditEntry = { at: string; action: string; subjectType: string | null; subject: string | null; by: string | null; detail: Record<string, unknown> };
// Tracking Hub -> Ad Spend (Bright, 8 Oct 2026)
export type HubAdSpendView = "product" | "campaign" | "adset" | "ad" | "account" | "business";
export type HubAdSpendLevel = "account" | "campaign" | "adset" | "ad";
export type HubSpendSplit = { productId: string; share: number };
export type HubAdSpendMetrics = { spend: number; orders: number; delivered: number; revenue: number; profit: number; cpa: number | null; cpdo: number | null; deliveredAov: number | null; roas: number | null; confirmed?: number; cpco?: number | null; confirmRate?: number | null; deliveryRate?: number | null;
  impressions?: number | null; linkClicks?: number | null; landingPageViews?: number | null; cpm?: number | null; ctr?: number | null; cpc?: number | null; loadRate?: number | null; convRate?: number | null; breaks?: string | null };
export type HubAdSpendRow = HubAdSpendMetrics & {
  id: string; name: string; image: string | null; campaigns: number; adsets: number; ads: number; accounts: number;
  platform: "meta" | "tiktok" | null; accountId: string | null; accountName: string | null; campaignId: string | null; campaignName: string | null; adsetId: string | null; adsetName: string | null;
  products: Array<{ id: string; name: string }>; mappingSource: HubAdSpendLevel | "link" | "ad_link" | "siblings" | "name" | "mixed" | null; unassignedSpend: number;
  spendChange: number | null; trend: number[];
  /** Running right now (Bright, 22 Nov 2026): campaign / ad set = its campaign; ad = the ad itself. null = not a campaign-level view. */
  live?: HubLive | null;
};
export type HubLive = "live" | "off" | "unknown";
export type HubAdPlatformChoice = "meta" | "tiktok" | "all";
export type HubVerdict2 = "winning" | "keep" | "learning" | "turn_off" | "check_tracking" | "no_target";
export type HubSinceStartRates = { spend: number; impressions: number; linkClicks: number; platformPurchases: number; hookRate: number | null; holdRate: number | null; ctr: number | null; cpm: number | null };
export type HubSinceStartRow = HubSinceStartRates & {
  campaignId: string; campaignName: string; platform: "meta" | "tiktok"; accountId: string; accountName: string; status: string | null; running: boolean;
  /** "live" = asked Meta just now (an ad delivering); "saved" = Meta did not answer, last saved status. */
  runningSource?: "live" | "saved";
  start: string | null; days: number; ordersCountedFrom: string | null; productId: string | null; productName: string | null; products: number;
  orders: number; delivered: number; cpa: number | null; cpdo: number | null; target: number | null; targetSource: "worked_out" | "set_by_you" | "mixed" | null;
  verdict: HubVerdict2; reason: string; advice: string[];
  ads: Array<HubSinceStartRates & { adId: string; adName: string; adsetName: string; firstDay: string | null; orders: number; cpa: number | null }>;
};
/** Campaigns with no order for 3 days (backend lib/campaign-drought.ts). */
/** Low ad account funds (Bright, 12 Nov 2026). */
export type AdFundsAccount = {
  accountId: string; name: string; currency: string; fundsLeft: number | null; source: "prepaid" | "spend_limit" | null;
  lowReason: "low" | "unpaid" | null; accountStatus: number | null; fundingText: string | null;
  checkedAt: string | null; error: string | null; lowSince: string | null; lastAlertAt: string | null;
  /** Meta's most recent successful "Add funds" payment (19 Nov 2026). */
  lastFundedAt: string | null; lastFundedAmount: number | null;
  /** Campaigns running right now (25 Nov 2026); null = not read yet. */
  activeCampaigns: number | null;
};
export type AdFundsView = { settings: { enabled: boolean; threshold: number }; accounts: AdFundsAccount[]; unchecked: number };
export type CampaignDroughtGroup = "off" | "watch" | "adjust";
export type CampaignDrought = {
  campaignId: string; campaignName: string; platform: string; accountName: string; running: boolean; start: string | null;
  spend: number; orders: number; cpa: number | null; productName: string | null;
  group: CampaignDroughtGroup; daysWithoutOrder: number; lastOrderDay: string | null; recentSpend: number; spendSinceLastOrder: number;
  todaySpend?: number; advice: string; episodeKey: string;
};
/** ONE decision per running campaign by its product's break-even (Bright, 15 Nov 2026): backend lib/campaign-verdict.ts. */
/** Campaign Decisions (Bright, 21 Nov 2026): backend lib/campaign-engine.ts. */
export type CampaignVerdictKind = "turn_off" | "pause" | "watch" | "scale" | "keep";
export type CampaignVerdict = {
  campaignId: string; campaignName: string; platform: string; accountName: string; productName: string | null;
  verdict: CampaignVerdictKind; label: string; reason: string; action: string; episodeKey: string; score: number; confidence: string;
};
export type CdMoney = {
  orders: number; delivered: number; pending: number; failed: number;
  deliveredRevenue: number; productCost: number; logistics: number; repBonus: number; failedCost: number;
  grossProfit: number; contributionBeforeAds: number; adSpend: number; netContribution: number;
  expectedFinal: number; projectedFromPending: number;
  deliveryRate: number | null; finalisedRate: number | null; costPerOrder: number | null; costPerDelivered: number | null; bonusesMissing: boolean;
};
export type CdDay = { day: string; spend: number; orders: number; delivered: number; pending: number; failed: number; revenue: number; grossProfit: number; netContribution: number; platformPurchases: number };
export type CdScorePart = { key: "net" | "delivery" | "cpp" | "recent" | "volume" | "safety"; label: string; max: number; points: number; note: string };
export type CdRow = {
  campaignId: string; campaignName: string; platform: string; accountName: string; productId: string | null; productName: string | null; productImage: string | null;
  target: number; targetKnown: boolean; targetSource: "worked_out" | "set_by_you" | "mixed" | null;
  lifetimeSpend: number; lifetimeOrders: number; lifetimeDelivered: number;
  period: CdMoney; previous: CdMoney; week: CdMoney;
  recentSpend: number; recentOrders: number; recentCpo: number | null; priorCpo: number | null; lifetimeCpo: number | null;
  spendSinceLastOrder: number; lastOrderDay: string | null; todaySpend: number; todayOrders: number;
  matureRate: number | null; matureOrders: number; matureRateSource: "campaign" | "product" | null; deliveryTrend: { older: number; newer: number } | null; deliveryHealth: string | null;
  score: number; rating: string; scoreParts: CdScorePart[];
  days: CdDay[]; deliveryDays: Array<{ day: string; delivered: number; revenue: number; contribution: number }>;
  decision: CampaignVerdictKind; confidence: "high" | "medium" | "low"; collectMoreData: boolean; escalate: boolean;
  label: string; why: string; action: string; monitor: string; reconsider: string; budgetChangePct: number | null;
  goingWell: string[]; goingWrong: string[]; episodeKey: string;
  funnel: { impressions: number; linkClicks: number; landingPageViews: number; ctr: number | null; cpc: number | null; cpm: number | null; conversion: number | null } | null;
};
export type CampaignDecisionsView = {
  today: string; periodDays: number; currency: string; checkedAt: string;
  rules: { fallbackTarget: number; scaleDeliveryRate: number; scaleCpoAtMost: number; watchCpoFrom: number; pauseCpoFrom: number; scaleMinOrders: number; pauseNoOrderTimes: number; escalateNoOrderTimes: number; matureFromDays: number; matureToDays: number };
  rows: CdRow[]; totals: CdMoney; previousTotals: CdMoney;
  daily: Array<{ day: string; orders: number; delivered: number; pending: number; failed: number; spend: number; revenue: number; grossProfit: number; netContribution: number; deliveryRate: number | null }>;
  bonusesPartial: boolean; unchecked: number; uncheckedAccounts: Array<{ name: string; message: string }>; linkedShare: number | null;
};
export type CdLine = { name: string; quantity: number; amount: number; by: string | null };
/** One order on the detail view's order card (21 Nov 2026). */
export type CdDayOrder = {
  id: string; createdAt: string; customer: string; phone: string | null; state: string; city: string | null; address: string | null; status: string; source: string | null;
  product: string; packageName: string | null; quantity: number; amount: number; originalAmount: number | null;
  upsell: { from: number; to: number } | null; crossSells: CdLine[]; extras: CdLine[]; freeGifts: CdLine[];
  rep: { id: string; name: string; role: string } | null; agent: { name: string; phone: string | null; zone: string | null } | null;
  assignedAt: string | null; revealedAt: string | null; sentOutAt: string | null; sentOutStatus: string | null; groupSentAt: string | null; deliveredDay: string | null;
  money: { productCost: number; deliveryFee: number; repBonus: number | null; failedFee: number; contributionBeforeAds: number };
  ad: { id: string; adName: string; adsetName: string } | null;
  timeline: Array<{ at: string; from: string | null; to: string | null; by: string | null; note: string | null }>;
  notes: Array<{ text: string; by: string | null; at: string | null }>;
};
/** Bright, 14 Nov 2026: spent over ₦7,500 since the last order ("burn") or over ₦7,500 per order in 2 full days ("pricey"). */
export type CampaignMoneyAlert = {
  kind: "burn" | "pricey"; campaignId: string; campaignName: string; platform: string; accountName: string; productName: string | null;
  spend: number; orders: number; costPerOrder: number | null; todaySpend: number; since: string | null; advice: string; episodeKey: string;
};
/** Order Streaks (Bright, 20 Nov 2026): backend lib/ad-streaks.ts. */
export type HubStreakVerdict = "scale" | "steady_ok" | "steady_costly" | "steady_no_target" | "building" | "patchy";
export type HubStreakRow = {
  adId: string; adName: string; campaignId: string; campaignName: string; adsetId: string; adsetName: string;
  accountId: string; accountName: string; platform: "meta" | "tiktok"; productId: string | null; productName: string | null;
  /** Campaign delivering right now (asked live from Meta); adLive = this ad itself. */
  campaignStatus?: "live" | "off" | "unknown"; adLive?: boolean | null;
  days: Array<{ day: string; spend: number; orders: number }>;
  run: number; activeDays14: number; orderDays14: number; activeDays7: number; orderDays7: number;
  share14: number | null; share7: number | null; orders14: number; confirmed14: number; spend14: number; costPerOrder14: number | null;
  ordersToday: number; spendToday: number; target: number | null; verdict: HubStreakVerdict; reason: string;
};
/** What to do with one ad of a 2+ ad campaign (21 Nov 2026): backend adActionIn. */
export type HubAdAction = "best" | "keep" | "watch" | "turn_off_ad" | "already_off" | "too_soon";
export type HubStreakCampaignAd = HubStreakRow & { action: HubAdAction; actionReason: string; orderShare: number | null };
export type HubStreakCampaign = Omit<HubStreakRow, "adId" | "adName" | "adsetId" | "adsetName" | "adLive"> & {
  campaignStatus: "live" | "off" | "unknown"; ads: HubStreakCampaignAd[]; adCount: number; liveAdCount: number; adsToTurnOff: number;
};
export type HubStreaks = {
  /** By campaign: the campaign's verdict, each ad's own action inside it. */
  campaigns: HubStreakCampaign[];
  rows: HubStreakRow[]; today: string; lastSyncAt: string | null;
  liveFailures?: Array<{ accountId: string; name: string; message: string }>; liveCheckedAt?: string;
  rules: { window: number; recent: number; steadyShare: number; minActiveDays: number; scaleBelow: number; buildingShare: number };
  targets: Array<{ productId: string; name: string; target: number | null; own: boolean }>;
};
export type HubSinceStart = {
  rows: HubSinceStartRow[]; ordersFrom: string; linkedShare: number | null; lastLifetimeAt: string | null;
  rules: { minDays: number; minSpendTimesTarget: number; winningBelow: number; hookWeak: number; hookStrong: number; breakEvenMinOrders: number };
  targets: Array<{ productId: string; name: string; breakEven: number | null; deliveryRate: number | null; margin: number | null; basedOn: number; averages?: { price: number; productCost: number; deliveryFee: number } | null; deliveredRate?: number | null; own: number | null; ownBy: string | null }>;
};
export type HubTikTokConnection = {
  id: string; name: string; hasToken: boolean; lastCheckAt: string | null; lastCheckOk: boolean | null; lastCheckMessage: string | null;
  advertisers: Array<{ id: string; name: string; currency: string | null; timezone: string | null; hasAccess: boolean; active: boolean }>;
};
export type HubAdSpend = {
  period: HubPeriod; view: HubAdSpendView; platform: HubAdPlatformChoice; connected: Array<"meta" | "tiktok">; kpis: HubAdSpendMetrics; previous: HubAdSpendMetrics; rows: HubAdSpendRow[];
  chart: Array<{ day: string; spend: number; orders: number; delivered: number }>;
  byProduct: Array<{ id: string; name: string; spend: number; share: number }>;
  unmapped: { spend: number; campaigns: number };
  leftOut: Array<{ platform: string; orders: number }>;
  /** Live now / Off switch: campaigns + spend this period on each side; null = Meta could not be asked. */
  liveSummary?: Record<HubLive, { campaigns: number; spend: number }> | null;
  status?: "live" | "off" | null;
  liveCheck?: { checkedAt: string; failures: Array<{ accountId: string; name: string; message: string }> } | null;
  final: boolean; autoSync: boolean; hasAccounts: boolean;
  lastSync: { at: string; ok: boolean; message: string | null; trigger: string | null } | null;
  mappings: Array<{ level: HubAdSpendLevel; metaId: string; label: string; splits: HubSpendSplit[]; by: string | null; at: string }>;
  filters: { businesses: Array<{ key: string; name: string }>; accounts: Array<{ id: string; name: string; businessKey: string }>; products: Array<{ id: string; name: string; imageUrl: string | null }> };
};
export type HubUnmappedCampaign = {
  campaignId: string; campaignName: string; accountId: string; accountName: string; spend: number; suggestion: string | null;
  adsets: Array<{ adsetId: string; adsetName: string; spend: number; ads: Array<{ adId: string; adName: string; spend: number }> }>;
};

type HubQuery = Record<string, string | number | undefined | null>;
const hubQuery = (query: HubQuery) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
};
const hubId = (id: string) => encodeURIComponent(id);
/** One published WordPress page of a Tracking Hub website. */
export type HubWebsitePage = { id: string; wpPageId: number; title: string; slug: string; url: string; modifiedAt: string | null; isThankYou: boolean };

export const trackingHubApi = {
  overview: (query: HubQuery) => get<HubOverview>(`/api/tracking-hub/overview${hubQuery(query)}`),
  dataSources: () => get<{ kpis: { total: number; newThisMonth: number; healthy: number; healthyPct: number; needAttention: number; needAttentionPct: number; disconnected: number; disconnectedPct: number; off: number }; platformCounts: Record<HubPlatform, number>; dataSources: HubDataSource[]; connections: HubConnection[]; otherBranchConnections?: Array<{ id: string; name: string; businessId: string; branchName: string }>; profiles: HubProfile[]; websites: Array<{ id: string; domain: string }>; issues: HubIssue[] }>("/api/tracking-hub/data-sources"),
  copyConnection: (id: string) => post<{ id: string; name: string; sync: HubSyncResult | null; syncError: string | null }>(`/api/tracking-hub/connections/copy/${hubId(id)}`, {}),
  dataSource: (id: string) => get<HubDataSourceDetail>(`/api/tracking-hub/data-sources/${hubId(id)}`),
  saveDataSource: (id: string | null, body: Record<string, unknown>) => id ? put<{ id: string; name: string }>(`/api/tracking-hub/data-sources/${hubId(id)}`, body) : post<{ id: string; name: string }>("/api/tracking-hub/data-sources", body),
  deleteDataSource: (id: string) => del<{ ok: true }>(`/api/tracking-hub/data-sources/${hubId(id)}`),
  disconnectDataSource: (id: string) => post<{ ok: true }>(`/api/tracking-hub/data-sources/${hubId(id)}/disconnect`, {}),
  testDataSource: (id: string) => post<{ ok: boolean; message: string; canRead: boolean; lastFiredAt: string | null; human: { title: string; action: string } | null }>(`/api/tracking-hub/data-sources/${hubId(id)}/test`, {}),
  refreshDataSource: (id: string) => post<{ metaStats: Record<string, unknown> }>(`/api/tracking-hub/data-sources/${hubId(id)}/refresh`, {}),
  lookupToken: (accessToken: string) => post<{ userName: string | null; businesses: Array<{ id: string; name: string }>; businessesError: string | null }>("/api/tracking-hub/connections/lookup", { accessToken }),
  connect: (body: { accessToken: string; businessId?: string; currency: string; timezone: string }) => post<{ id: string; name: string; sync: HubSyncResult | null; syncError: string | null }>("/api/tracking-hub/connections", body),
  saveConnection: (id: string, body: { accessToken?: string; businessId?: string; currency: string; timezone: string }) => put<{ ok: true; name: string; sync: HubSyncResult | null; syncError: string | null }>(`/api/tracking-hub/connections/${hubId(id)}`, body),
  testConnection: (id: string) => post<{ ok: boolean; message: string; human: { title: string; action: string } | null }>(`/api/tracking-hub/connections/${hubId(id)}/test`, {}),
  syncConnection: (id: string) => post<HubSyncResult>(`/api/tracking-hub/connections/${hubId(id)}/sync`, {}),
  removeConnection: (id: string) => del<{ ok: true }>(`/api/tracking-hub/connections/${hubId(id)}`),
  disconnectConnection: (id: string) => post<{ ok: true }>(`/api/tracking-hub/connections/${hubId(id)}/disconnect`, {}),
  setPixelActive: (sourceId: string, active: boolean) => put<{ ok: true; linksUsing: number }>(`/api/tracking-hub/data-sources/${hubId(sourceId)}/active`, { active }),
  setAdAccountActive: (id: string, active: boolean) => put<{ ok: true }>(`/api/tracking-hub/ad-accounts/${hubId(id)}/active`, { active }),
  testEvent: (dataSourceId: string) => post<{ ok: boolean; status: string; eventId: string; message: string }>("/api/tracking-hub/test-event", { dataSourceId }),
  saveProfile: (id: string | null, body: Record<string, unknown>) => id ? put<HubProfile>(`/api/tracking-hub/profiles/${hubId(id)}`, body) : post<HubProfile>("/api/tracking-hub/profiles", body),
  deleteProfile: (id: string) => del<{ ok: true }>(`/api/tracking-hub/profiles/${hubId(id)}`),
  websites: () => get<{ kpis: { total: number; newThisMonth: number; wordpress: number; wordpressPct: number; healthy: number; healthyPct: number; withIssues: number; withIssuesPct: number; landingPages: number; externalForms: number }; websites: HubWebsite[]; detected: Array<{ domain: string; orders30d: number }>; dataSources: Array<{ id: string; name: string; platform: string; isMain: boolean }> }>("/api/tracking-hub/websites"),
  website: (id: string) => get<HubWebsiteDetail>(`/api/tracking-hub/websites/${hubId(id)}`),
  saveWebsite: (id: string | null, body: Record<string, unknown>) => id ? put<{ id: string }>(`/api/tracking-hub/websites/${hubId(id)}`, body) : post<{ id: string }>("/api/tracking-hub/websites", body),
  deleteWebsite: (id: string) => del<{ ok: true }>(`/api/tracking-hub/websites/${hubId(id)}`),
  // WordPress page pickers (Bright, 15 Oct 2026): the site's published pages.
  websitePages: (websiteId: string, query: { q?: string; type: "landing" | "thank_you" }) =>
    get<{ pages: HubWebsitePage[]; lastSyncedAt: string | null; syncError: string | null; platform: string }>(
      `/api/tracking-hub/websites/${hubId(websiteId)}/pages?${new URLSearchParams({ type: query.type, ...(query.q ? { q: query.q } : {}) }).toString()}`),
  syncWebsitePages: (websiteId: string) => post<{ ok: true; pages: number; removed: number; syncedAt: string }>(`/api/tracking-hub/websites/${hubId(websiteId)}/pages/sync`, {}),
  scanWebsite: (id: string) => post<{ scan: { pages: HubScanPage[]; at: string }; summary: string[] }>(`/api/tracking-hub/websites/${hubId(id)}/scan`, {}),
  links: (query: HubQuery = {}) => get<HubLinksResponse>(`/api/tracking-hub/links${hubQuery(query)}`),
  link: (id: string, days = 7) => get<HubLinkDetail>(`/api/tracking-hub/links/${hubId(id)}?days=${days}`),
  saveLink: (id: string | null, body: Record<string, unknown>) => id ? put<{ id: string; tracking_key: string }>(`/api/tracking-hub/links/${hubId(id)}`, body) : post<{ id: string; tracking_key: string }>("/api/tracking-hub/links", body),
  duplicateLink: (id: string) => post<{ id: string; tracking_key: string }>(`/api/tracking-hub/links/${hubId(id)}/duplicate`, {}),
  bulkLinks: (ids: string[], action: "activate" | "pause" | "delete") => post<{ ok: true }>("/api/tracking-hub/links/bulk", { ids, action }),
  saveChecklist: (id: string, body: { thankYouPixelRemoved: boolean; testEventSeen: boolean }) => put<{ checklist: HubLink["checklist"] }>(`/api/tracking-hub/links/${hubId(id)}/checklist`, body),
  deleteLink: (id: string) => del<{ ok: true }>(`/api/tracking-hub/links/${hubId(id)}`),
  ledger: (query: HubQuery) => get<HubLedgerResponse>(`/api/tracking-hub/ledger${hubQuery(query)}`),
  ledgerExport: (query: HubQuery) => get<{ filename: string; csv: string }>(`/api/tracking-hub/ledger/export${hubQuery(query)}`),
  ledgerDetail: (orderId: string) => get<HubLedgerDetail>(`/api/tracking-hub/ledger/${hubId(orderId)}`),
  reconciliation: (query: HubQuery) => get<HubReconciliation>(`/api/tracking-hub/reconciliation${hubQuery(query)}`),
  reconciliationItem: (query: HubQuery) => get<HubReconItem>(`/api/tracking-hub/reconciliation/item${hubQuery(query)}`),
  reconciliationNote: (body: { scope: HubReconView; scopeId: string; note?: string; resolved?: boolean }) => post<{ ok: true }>("/api/tracking-hub/reconciliation/notes", body),
  reconciliationTargets: () => get<{ accounts: Array<{ account: string; label: string }> }>("/api/tracking-hub/reconciliation/targets"),
  refreshReconciliation: (period: { from: string; to: string; account?: string }) => post<{ report: Array<{ source: string; account: string; ok: boolean; message: string; rows: number }> }>("/api/tracking-hub/reconciliation/refresh", period),
  diagnostics: (query: HubQuery) => get<HubDiagnostics>(`/api/tracking-hub/diagnostics${hubQuery(query)}`),
  validateUrl: (url: string) => post<{ host: string; path: string; ok: boolean; note: string; checks: Array<{ key: string; label: string; value: string | null; required: boolean; ok: boolean }> }>("/api/tracking-hub/diagnostics/validate-url", { url }),
  settings: () => get<HubSettingsResponse>("/api/tracking-hub/settings"),
  saveSettings: (settings: HubSettings) => put<{ settings: HubSettings }>("/api/tracking-hub/settings", settings),
  audit: () => get<{ entries: HubAuditEntry[] }>("/api/tracking-hub/audit"),
  adSpend: (query: HubQuery) => get<HubAdSpend>(`/api/tracking-hub/ad-spend${hubQuery(query)}`),
  adSpendUnmapped: (query: HubQuery) => get<{ campaigns: HubUnmappedCampaign[] }>(`/api/tracking-hub/ad-spend/unmapped${hubQuery(query)}`),
  saveAdSpendMapping: (body: { level: HubAdSpendLevel; metaId: string; adAccountId?: string | null; label: string; splits: HubSpendSplit[] }) => put<{ ok: true }>("/api/tracking-hub/ad-spend/mappings", body),
  clearAdSpendMapping: (body: { level: HubAdSpendLevel; metaId: string; label: string }) => post<{ ok: true }>("/api/tracking-hub/ad-spend/mappings/clear", body),
  syncAdSpend: (period: { from: string; to: string }) => post<{ ok: boolean; accounts: number; failed: string[]; message: string }>("/api/tracking-hub/ad-spend/sync", period),
  setAdSpendAutoSync: (on: boolean) => put<{ ok: true; autoSync: boolean }>("/api/tracking-hub/ad-spend/auto-sync", { on }),
  orderStreaks: (platform: string) => get<HubStreaks>(`/api/tracking-hub/ad-spend/streaks?platform=${encodeURIComponent(platform)}`),
  sinceStart: (platform: string) => get<HubSinceStart>(`/api/tracking-hub/ad-spend/since-start?platform=${encodeURIComponent(platform)}`),
  adFunds: () => get<AdFundsView>("/api/tracking-hub/ad-funds"),
  saveAdFundsSettings: (body: { enabled?: boolean; threshold?: number }) => put<AdFundsView>("/api/tracking-hub/ad-funds/settings", body),
  checkAdFunds: () => post<AdFundsView>("/api/tracking-hub/ad-funds/check", {}),
  adAccountShares: () => get<{ accounts: Array<{ accountId: string; name: string; currency: string | null; homeBranch: string; shared: boolean }>; campaignsHere: number }>("/api/tracking-hub/ad-account-shares"),
  setAdAccountShare: (accountId: string, on: boolean) => put<{ ok: boolean }>(`/api/tracking-hub/ad-account-shares/${encodeURIComponent(accountId)}`, { on }),
  rebookAdSpendMonth: () => post<{ ok: boolean }>("/api/tracking-hub/ad-spend/rebook-month", {}),
  currencyRate: (from = "NGN", to = "ZMW") => get<{ rate: { from: string; to: string; fromPerTo: number; source: string; setBy: string | null; updatedAt: string | null; isDefault: boolean } | null }>(`/api/tracking-hub/currency-rate?from=${from}&to=${to}`),
  setCurrencyRate: (from: string, to: string, fromPerTo: number) => put<{ rate: { from: string; to: string; fromPerTo: number; source: string; setBy: string | null; updatedAt: string | null; isDefault: boolean } | null }>("/api/tracking-hub/currency-rate", { from, to, fromPerTo }),
  campaignDecisions: (days: number, platform = "all", fresh = false) => get<CampaignDecisionsView>(`/api/tracking-hub/campaign-decisions?days=${days}&platform=${encodeURIComponent(platform)}${fresh ? "&fresh=1" : ""}`),
  campaignDayOrders: (campaignId: string, day: string) => get<{ orders: CdDayOrder[] }>(`/api/tracking-hub/campaign-decisions/${encodeURIComponent(campaignId)}/orders?day=${day}`),
  campaignAlerts: (fresh = false) => get<{ verdicts: CampaignVerdict[]; unchecked: number; uncheckedAccounts?: Array<{ name: string; message: string }>; checkedAt: string }>(`/api/tracking-hub/campaign-alerts${fresh ? "?fresh=1" : ""}`),
  setAdSpendTarget: (productId: string, targetCpa: number | null) => put<{ ok: true }>("/api/tracking-hub/ad-spend/targets", { productId, targetCpa }),
  tiktokConnections: () => get<{ connections: HubTikTokConnection[]; urlParameters: string }>("/api/tracking-hub/tiktok-connections"),
  connectTikTok: (body: { name: string; accessToken: string; advertiserIds: string }) => post<HubTikTokConnection>("/api/tracking-hub/tiktok-connections", body),
  saveTikTok: (id: string, body: { name?: string; accessToken?: string; advertiserIds?: string }) => put<HubTikTokConnection>(`/api/tracking-hub/tiktok-connections/${hubId(id)}`, body),
  setTikTokAdvertiserActive: (id: string, advertiserId: string, active: boolean) => put<{ ok: true }>(`/api/tracking-hub/tiktok-connections/${hubId(id)}/advertisers/${hubId(advertiserId)}/active`, { active }),
  removeTikTok: (id: string) => del<{ ok: true }>(`/api/tracking-hub/tiktok-connections/${hubId(id)}`)
};

// ── Team Challenges (Bright, 3 Oct 2026) ─────────────────────────────────────
export type TeamChallengeMilestone = { key: string; target: number; winnerAmount: number; runnerUpAmount: number; minPerMember: number };
export type TeamChallengeScoring = { onePointFrom: number; twoPointsFrom: number; extraPointEvery: number; packagingPerUnit: number; linkWindowHours: number; productIds: string[]; autoVerifyClean?: boolean };
export type TeamChallengeBreakdown = { revenue: number; productCost: number; logistics: number; repBonus: number; packaging: number; gifts: number; adjustment: number; upgrade: { from: number; to: number } | null; crossSells: number };
export type TeamChallengeBaseline = { computedAt: string; averagePoints: number; months: Array<{ month: string; transactions: number; points: number; contribution: number; byTeam: Record<string, { transactions: number; points: number; contribution: number }>; byRep: Record<string, { transactions: number; points: number }> }> };
export type TeamChallengeEntryStatus = "awaiting_delivery" | "awaiting_payment" | "awaiting_verification" | "verified" | "correction_requested" | "excluded" | "reversed" | "linked";
export type TeamChallengeEntitlement = {
  key: string; target: number; reached: boolean; place: "winner" | "runner_up" | "tie" | null; entitlement: number; step: number; provisional: boolean;
  payout: { id: string; amount: number; perRep: Array<{ repId: string; name: string; amount: number }>; approvedAt: string; approvedBy: string | null; paidAt: string | null; reference: string | null } | null;
};
export type TeamChallengeTeam = {
  id: string; name: string; color: string;
  members: Array<{ id: string; name: string; points: number; orders: number; upsells: number; crossSells: number; pending: number; onePoint: number; twoPoint: number; contribution: number; assigned: number }>;
  linked: number;
  opportunity: { assigned: number; share: number; conversion: number; pointsPer100: number; products: Array<{ name: string; count: number }> };
  points: number; orders: number; upsells: number; crossSells: number; addedValue: number;
  onePoint: number; twoPoint: number; zeroPoint: number; contribution: number;
  reconciliation: { paid: number; entitled: number; over: number } | null;
  memberPending: Array<{ key: string; target: number; short: Array<{ repId: string; need: number; name: string }> }>;
  awaitingDelivery: number; awaitingPayment: number; awaitingVerification: number;
  nextMilestone: { key: string; target: number; away: number } | null;
  entitlements: TeamChallengeEntitlement[]; entitled: number; approved: number; paid: number; outstanding: number;
};
export type TeamChallengeEntry = {
  id: string; orderId: string; repId: string; repName: string; teamId: string | null; customer: string | null; product: string | null; packageName: string | null; orderStatus: string | null;
  category: "upsell" | "cross_sell" | "both"; points: number; verifiedPoints: number | null; ruleLabel: string | null; ruleVersion: number;
  original: { quantity: number | null; amount: number | null } | null;
  revised: { quantity: number | null; amount: number; package?: string; product?: string; crossSells: Array<{ product: string; quantity: number; amount: number }> } | null;
  addedValue: number; deliveredAt: string | null; paidAt: string | null; qualifiedAt: string | null;
  status: TeamChallengeEntryStatus; reason: string | null; decidedBy: string | null; decidedAt: string | null; repNote: string | null; reviewRequestedAt: string | null; updatedAt: string;
  contribution: number | null; breakdown: TeamChallengeBreakdown | null; final: boolean;
  adjustment: number; adjustmentReason: string | null; adjustmentBy: string | null; adjustedAt: string | null;
  escalatedAt: string | null; escalationNote: string | null; linkedTo: string | null;
};
export type TeamChallengeSummary = {
  sellingDays: number;
  teams: Array<{ id: string; name: string; points: number; transactions: number; onePoint: number; twoPoint: number; contribution: number; revenue: number; assigned: number; conversion: number; entitled: number; paid: number; outstanding: number; members: Array<{ id: string; name: string; points: number; transactions: number; contribution: number }> }>;
  milestones: Array<{ target: number; winners: Array<{ team: string; at: string | null }>; others: Array<{ team: string; at: string | null }>; provisional: boolean; tie: boolean }>;
  excluded: number; reversed: number; linked: number;
  exceptions: Array<{ orderId: string; rep: string; status: string; reason: string | null }>;
  entitled: number; paid: number; outstanding: number; maxBudget: number;
  baselineMonthly: number | null; challengeMonthly: number; uplift: number | null;
};
export type TeamChallengeDetail = {
  challenge: {
    id: string; name: string; status: "draft" | "active" | "paused" | "closed"; phase: string;
    sellFrom: string; sellTo: string; graceDays: number; graceUntil: string;
    milestones: TeamChallengeMilestone[]; scoring: TeamChallengeScoring; ruleVersion: number; sponsorNote: string | null;
    approvedBy: string | null; approvedAt: string | null; maxBudget: number; createdAt: string;
    baseline: TeamChallengeBaseline | null;
  };
  teams: TeamChallengeTeam[];
  race: { leaderTeamId: string | null; gap: number; results: Array<{ key: string; target: number; winnerAmount: number; runnerUpAmount: number; reached: Array<{ teamId: string; at: string }>; winnerTeamIds: string[]; runnerUpTeamIds: string[]; tie: boolean; provisional: boolean }> };
  kpis: { verifiedPoints: number; verifiedOrders: number; awaitingDelivery: number; awaitingVerification: number; addedRevenue: number; addedContribution: number; escalated: number; prizeBudget: number };
  entries: TeamChallengeEntry[];
  log: Array<{ id: string; actor: string | null; action: string; detail: Record<string, unknown> | null; at: string }>;
  me: { id: string; teamId: string | null; leader: boolean; owner: boolean };
  summary: TeamChallengeSummary;
};
export type TeamChallengeInput = {
  name: string; sellFrom: string; sellTo: string; graceDays: number;
  milestones: Array<{ target: number; winnerAmount: number; runnerUpAmount: number; minPerMember: number }>;
  scoring: TeamChallengeScoring; sponsorNote?: string;
  teams: Array<{ id?: string; name: string; color: string; memberIds: string[] }>;
  reason?: string;
};
export const teamChallengesApi = {
  list: () => get<{ challenges: Array<{ id: string; name: string; status: string; phase: string; sellFrom: string; sellTo: string; maxBudget: number }> }>("/api/team-challenges"),
  detail: (id: string) => get<TeamChallengeDetail>(`/api/team-challenges/${encodeURIComponent(id)}`),
  meta: () => get<{ reps: Array<{ id: string; name: string }>; products: Array<{ id: string; name: string }>; defaults: { milestones: TeamChallengeMilestone[]; scoring: TeamChallengeScoring } }>("/api/team-challenges/meta/reps"),
  create: (body: TeamChallengeInput) => post<{ id: string }>("/api/team-challenges", body),
  update: (id: string, body: TeamChallengeInput) => request<{ ok: true }>("PUT", `/api/team-challenges/${encodeURIComponent(id)}`, body),
  remove: (id: string) => request<{ ok: true }>("DELETE", `/api/team-challenges/${encodeURIComponent(id)}`),
  publish: (id: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/publish`, {}),
  setStatus: (id: string, status: "paused" | "active" | "closed", reason?: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/status`, { status, reason }),
  decide: (id: string, entryId: string, action: "verify" | "correction" | "exclude", note?: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/decision`, { action, note }),
  respond: (id: string, entryId: string, note: string, requestReview: boolean) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/respond`, { note, requestReview }),
  approvePayout: (id: string, teamId: string, milestoneKey: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/payouts`, { teamId, milestoneKey }),
  adjust: (id: string, entryId: string, amount: number, reason: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/adjust`, { amount, reason }),
  escalate: (id: string, entryId: string, note: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/escalate`, { note }),
  baseline: (id: string) => post<TeamChallengeBaseline>(`/api/team-challenges/${encodeURIComponent(id)}/baseline`, {}),
  markPaid: (id: string, payoutId: string, reference?: string) => post<{ ok: true }>(`/api/team-challenges/${encodeURIComponent(id)}/payouts/${encodeURIComponent(payoutId)}/paid`, { reference })
};

// ── Issue & Feedback Management (Bright, 9 Oct 2026) ──
export type BugReportKind = "issue" | "feature" | "ux" | "other";
export type BugReportStatus =
  | "new" | "triaged" | "assigned" | "in_progress" | "testing" | "resolved" | "closed" | "reopened"
  | "needs_info" | "duplicate" | "wont_fix" | "planned" | "under_review" | "approved" | "in_development" | "released";
export type IssuePriority = "P0" | "P1" | "P2" | "P3";
export type IssueImpact = "low" | "medium" | "high" | "critical";
export type IssueAffected = "only_me" | "one_customer" | "several_users" | "department" | "everyone" | "not_sure";
export type IssueFrequency = "first_time" | "sometimes" | "every_time" | "started_today" | "several_days" | "not_sure";
export type IssueRefKind = "order" | "customer" | "product" | "delivery" | "sales_rep";
export type IssueDetails = {
  tried?: string; actual?: string; expected?: string; errorMessage?: string;
  problem?: string; solution?: string; users?: string[]; usefulness?: string; benefits?: string[]; benefitOther?: string;
  uxProblems?: string[]; uxOther?: string; goal?: string; improvement?: string; more?: string;
};
export type BugReport = {
  id: string; ticketNo: number; code: string;
  reporterId: string | null; reporterName: string; reporterRole: string; department: string | null;
  kind: BugReportKind; title: string; description: string; details: IssueDetails;
  module: string; page: string | null; steps: string[];
  attachments: Array<{ path: string; name: string; mime: string; size: number }>;
  impact: IssueImpact | null; affected: IssueAffected | null; affectedRefKind: IssueRefKind | null; affectedRef: string | null; frequency: IssueFrequency | null;
  environment: Record<string, any>; errorContext?: Record<string, any>;
  wantsUpdates: boolean; mayContact: boolean;
  status: BugReportStatus; statusLabel: string; priority: IssuePriority | null; priorityOverridden: boolean;
  assigneeId: string | null; assigneeName: string | null; duplicateOf: string | null; duplicateOfCode?: string | null;
  affectedCount: number; firstResponseAt: string | null; resolvedAt: string | null; closedAt: string | null; reopenedCount: number;
  statusChangedAt: string | null; createdAt: string; updatedAt: string; following?: boolean;
};
export type BugReportEvent = { id: string; actorId: string | null; actorName: string; kind: string; internal: boolean; body: string | null; meta: Record<string, any>; createdAt: string };
export type BugReportInput = {
  kind: BugReportKind; title: string; details: IssueDetails; module: string; page?: string; steps: string[];
  impact?: IssueImpact; affected?: IssueAffected; affectedRefKind?: IssueRefKind; affectedRef?: string; frequency?: IssueFrequency;
  environment: Record<string, unknown>; errorContext: Record<string, unknown>; wantsUpdates: boolean; mayContact: boolean;
  files: Array<{ name: string; mime: string; size: number }>;
};
export type SimilarIssue = { id: string; code: string; title: string; module: string; status: BugReportStatus; statusLabel: string; affectedCount: number; mine: boolean };
export const bugReportsApi = {
  create: (body: BugReportInput) => post<{ report: BugReport; uploads: Array<{ name: string; path: string; signedUrl: string }> }>("/api/bug-reports", body),
  attach: (id: string, files: Array<{ path: string; name: string }>) => post<{ attached: number; missing: number }>(`/api/bug-reports/${encodeURIComponent(id)}/attachments`, { files }),
  similar: (title: string, module: string, kind: BugReportKind) => get<SimilarIssue[]>(`/api/bug-reports/similar?${new URLSearchParams({ title, module, kind }).toString()}`),
  meToo: (id: string) => post<BugReport>(`/api/bug-reports/${encodeURIComponent(id)}/me-too`, {}),
  mine: () => get<BugReport[]>("/api/bug-reports/mine"),
  all: () => get<BugReport[]>("/api/bug-reports"),
  teamMembers: () => get<Array<{ id: string; name: string; role: string }>>("/api/bug-reports/team-members"),
  get: (id: string) => get<{ report: BugReport; events: BugReportEvent[] }>(`/api/bug-reports/${encodeURIComponent(id)}`),
  update: (id: string, body: { status?: BugReportStatus; priority?: IssuePriority | "auto"; assigneeId?: string | null; duplicateOf?: string | null; note?: string }) => patch<BugReport>(`/api/bug-reports/${encodeURIComponent(id)}`, body),
  message: (id: string, body: string, internal: boolean) => post<{ ok: true }>(`/api/bug-reports/${encodeURIComponent(id)}/messages`, { body, internal }),
  verify: (id: string, fixed: boolean, comment?: string) => post<BugReport>(`/api/bug-reports/${encodeURIComponent(id)}/verify`, { fixed, comment }),
  fileUrl: (id: string, path: string) => get<{ url: string }>(`/api/bug-reports/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`)
};
/** Upload one file straight to storage through a signed link (no server hop). */
export async function uploadToSignedUrl(signedUrl: string, file: Blob) {
  const res = await fetch(signedUrl, { method: "PUT", headers: { "Content-Type": file.type || "application/octet-stream", "x-upsert": "false" }, body: file });
  if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
}

// ── Call recordings (migration 380) ─────────────────────────
// The Android app uploads a call only when the number belongs to an order or
// cart; leaders hear every call, a rep only their own.
export type CallRecordingRow = {
  id: string;
  repId: string | null;
  repName: string;
  phone: string;
  direction: "in" | "out" | null;
  startedAt: string;
  seconds: number;
  bytes: number;
  method: string | null;
  orderId: string | null;
  cartId: string | null;
  matchedBy: "rep_order" | "rep_cart" | "order" | "cart" | "added";
  deleteAfter: string;
  /** Set when the call was made on another order or cart of the same customer. */
  elsewhere?: { kind: "order" | "cart"; id: string; createdAt: string | null } | null;
};
export type CallUploadAnswer =
  | { skip: true; reason: "not_customer" }
  | { already: true; id: string; orderId: string | null; cartId: string | null }
  | { id: string; uploadUrl: string; orderId: string | null; cartId: string | null };

export type ListeningCall = CallRecordingRow & {
  kind: "phone" | "whatsapp" | "iphone";
  customer: string;
  product: string;
  recordStatus: string;
  amount: number | null;
  heardBy: Array<{ userId: string; name: string; at: string }>;
  heardByMe: boolean;
  /** How many marked moments this call has. */
  marks?: number;
  review: { id: string; stars: number | null; outcome: string; notes: string | null; reviewer: string; at: string } | null;
};

export type MyCall = CallRecordingRow & {
  kind: "phone" | "whatsapp" | "iphone";
  customer: string;
  review: { stars: number | null; outcome: string; notes: string | null; reviewer: string; at: string } | null;
  marks: CallMark[];
};
export type CallMark = { id: string; atSeconds: number; note: string; by: string; byId: string | null; at: string };
export type RecorderPhone = {
  userId: string; name: string; role: string; device: string; androidVersion: string; appVersion: string;
  recorderOn: boolean; switchedOn: boolean; micOk: boolean; phoneOk: boolean; callLogOk: boolean; batteryOk: boolean | null; autostartDone: boolean;
  failed: number; waiting: number; lastError: string | null; lastRecordingAt: string | null; checkedAt: string; firstSeenAt: string;
  health: "ok" | "off" | "quiet" | "at_risk" | "paused"; reasons: string[]; leader: boolean;
};

/** An order or cart a rep can put a call on, when the call's number matched nobody. */
/** One rep's day: customers they logged a conversation with, and which have no recording. */
export type CallCoverageRep = {
  repId: string; repName: string; day: string; logged: number; recorded: number;
  missing: Array<{ kind: "order" | "cart"; id: string; at: string; outcome: string; recorded: boolean }>;
  customers: Record<string, string>;
};
export type CallCustomerOption = { kind: "order" | "cart"; id: string; customer: string; phone: string; whatsapp: string; product: string; status: string; createdAt: string };

export const callRecordingsApi = {
  me: () => get<{
    paused: boolean; leader: boolean;
    /** The Owner turned Call Recording on for this rep: the Android app stays locked until setup is done. */
    mustRecord?: boolean;
    phone?: { health: "ok" | "off" | "quiet" | "at_risk" | "paused"; reasons: string[]; checkedAt: string; device: string } | null;
  }>("/api/call-recordings/me"),
  /** Customers to put an unmatched call on (the rep's own; leaders see all). */
  customerSearch: (q: string) => get<{ results: CallCustomerOption[] }>(`/api/call-recordings/customer-search?${new URLSearchParams({ q }).toString()}`),
  startUpload: (body: { clientKey: string; phone: string; direction?: "in" | "out" | null; startedAt: string; seconds: number; bytes: number; method?: string; mimeType?: string; device?: string; orderId?: string; cartId?: string }) =>
    post<CallUploadAnswer>("/api/call-recordings/uploads", body),
  /** iPhone: a recording made with the iPhone's own record button, added to an order or cart. */
  startAdded: (body: { orderId?: string; cartId?: string; mimeType: string; bytes: number; seconds?: number; startedAt?: string }) =>
    post<{ id: string; uploadUrl: string }>("/api/call-recordings/added", body),
  done: (id: string) => post<{ ok: true; orderId: string | null; cartId: string | null }>(`/api/call-recordings/${encodeURIComponent(id)}/done`, {}),
  list: (filter: { orderId?: string; cartId?: string }) =>
    get<{ recordings: CallRecordingRow[]; canListen: boolean; leader?: boolean }>(`/api/call-recordings?${new URLSearchParams(filter as Record<string, string>).toString()}`),
  play: (id: string) => get<{ url: string }>(`/api/call-recordings/${encodeURIComponent(id)}/play`),
  pauses: () => get<{ paused: Array<{ userId: string; changedBy: string; changedAt: string }> }>("/api/call-recordings/pauses"),
  hub: (from: string, to: string) => get<{ calls: ListeningCall[]; capped: boolean }>(`/api/call-recordings/hub?${new URLSearchParams({ from, to }).toString()}`),
  listened: (id: string) => post<{ ok: true }>(`/api/call-recordings/${encodeURIComponent(id)}/listened`, {}),
  review: (id: string, body: { stars: number; outcome: string; notes?: string }) => put<{ ok: true }>(`/api/call-recordings/${encodeURIComponent(id)}/review`, body),
  checkin: (body: {
    device: string; androidVersion: string; appVersion: string; recorderOn: boolean; switchedOn: boolean; micOk: boolean; phoneOk: boolean;
    callLogOk: boolean; batteryOk: boolean | null; autostartDone: boolean; waiting: number; failed: number; lastError?: string; lastRecordingAt: string | null;
  }) => post<{ ok: true }>("/api/call-recordings/checkin", body),
  phones: () => get<{
    phones: RecorderPhone[]; notSetUp: Array<{ userId: string; name: string; role: string; hasPage: boolean }>; canGrant: boolean;
    /** Everyone with Call Recording; on = recording, setup lock and fines apply (off = paused). */
    recordingReps?: Array<{ userId: string; name: string; role: string; on: boolean }>;
  }>("/api/call-recordings/phones"),
  enableReps: (userIds: string[]) => post<{ ok: true; added: number; told: number }>("/api/call-recordings/reps/enable", { userIds }),
  coverage: (day: string) => get<{ day: string; reps: CallCoverageRep[] }>(`/api/call-recordings/coverage?${new URLSearchParams({ day }).toString()}`),
  mine: () => get<{ calls: MyCall[] }>("/api/call-recordings/mine"),
  marks: (id: string) => get<{ marks: CallMark[] }>(`/api/call-recordings/${encodeURIComponent(id)}/marks`),
  addMark: (id: string, body: { atSeconds: number; note: string }) => post<{ mark: CallMark }>(`/api/call-recordings/${encodeURIComponent(id)}/marks`, body),
  removeMark: (markId: string) => del<{ ok: true }>(`/api/call-recordings/marks/${encodeURIComponent(markId)}`),
  setPaused: (userId: string, paused: boolean) => put<{ ok: true; paused: boolean }>(`/api/call-recordings/reps/${encodeURIComponent(userId)}/pause`, { paused })
};

// ── Products & Stock media gallery (migration 304) ─────────
export type ProductMediaStatus = "uploading" | "pending" | "approved" | "rejected" | "changes_requested";
export type ProductMediaLabel = "product_in_use" | "customer_review" | "unboxing" | "size" | "packaging" | "other";
export type ProductMediaUsage = "product_page" | "sales_workspace" | "whatsapp" | "ads";
export type ProductMediaScan = { passed?: boolean; fileType?: string; fileSize?: string; contentCheck?: string; suspiciousCode?: string; checkedAt?: string };
export type ProductMedia = {
  id: string; productId: string; kind: "image" | "video"; status: ProductMediaStatus;
  label: ProductMediaLabel; labelText: string; caption: string; tags: string[]; usage: ProductMediaUsage[];
  batchId: string | null; scan: ProductMediaScan;
  name: string; mime: string; sizeBytes: number;
  width: number | null; height: number | null; durationSeconds: number | null;
  url: string | null; thumbUrl: string | null; isCover: boolean; displayOrder: number;
  uploadedBy: string | null; uploadedByName: string; uploadedByRole: string;
  reviewedBy: string | null; reviewedByName: string | null; reviewedAt: string | null; rejectReason: string | null; createdAt: string;
  /** Set when the file belongs to a customer review (decided in the Customer Reviews tab). */
  reviewId?: string | null;
};
export type ProductCategory = { id: string; name: string; color: string; icon: string; description: string; active: boolean; displayOrder: number; createdAt: string };
export type CatalogSettings = {
  repUploadsEnabled: boolean; requireApproval: boolean; maxImageMb: number; maxVideoMb: number;
  allowedImageTypes: string[]; allowedVideoTypes: string[];
  showSku: boolean; showStockToReps: boolean; showLowStockWarning: boolean; hideUnavailableFromReps: boolean;
  defaultView: "grid" | "list"; priceFormat: "full" | "short"; unitsWord: "units" | "pcs" | "pieces"; preferredCurrency: string;
  notifyApprovers: boolean; notifySenders: boolean;
  defaultMainImageUrl: string | null; defaultVideoThumbUrl: string | null; defaultLifestyleImageUrl: string | null; updatedAt: string | null;
};
export type MediaEvent = { id: string; action: string; detail: string; actorName: string; productId: string | null; mediaId: string | null; createdAt: string };
export type StockMovementRow = { id: string; productId: string; productName: string; type: string; qty: number; byName: string; note: string; from: string | null; to: string | null; createdAt: string };
// ── Customer Reviews (Bright, 7 Nov 2026) ─────────────────
export type ReviewType = "written" | "photo" | "video";
export type ReviewLevel = "written" | "photo" | "video" | "premium";
export type ReviewChannel = "whatsapp" | "call" | "sms" | "in_person" | "other";
export type ReviewStatus = "pending" | "approved" | "rejected" | "changes_requested";
export type ReviewMediaShows = "product_in_use" | "unboxing" | "size" | "packaging" | "other";
export type ReviewAmounts = { written: number; photo: number; video: number; premium: number };
export type ReviewFile = {
  /** content = the customer's photo or video; consent = proof of marketing OK; proof = WhatsApp screenshot with their number. */
  id: string; kind: "image" | "video"; part: "content" | "consent" | "proof"; status: string; name: string;
  width: number | null; height: number | null; durationSeconds: number | null; url: string | null; thumbUrl: string | null; isPublic: boolean;
};
export type CustomerReview = {
  id: string; orderId: string; productId: string | null; productName: string; customer: string; phone: string; deliveredOn: string | null; orderStatus: string | null;
  repId: string | null; repName: string; submittedById: string | null; submittedByName: string;
  status: ReviewStatus; type: ReviewType; approvedLevel: ReviewLevel | null; levelAmount: number;
  text: string; rating: number | null; channel: ReviewChannel; channelText: string; receivedOn: string | null; complaint: string;
  /** "What does the photo show?" for a photo or video review. */
  mediaShows: ReviewMediaShows | null; mediaShowsText: string | null;
  genuine: boolean | null; marketingOk: boolean; marketingWithdrawnAt: string | null;
  reviewedByName: string | null; reviewedAt: string | null; decisionReason: string | null; decisionReasonText: string | null; decisionNote: string | null;
  legacy: boolean; submittedAt: string | null; createdAt: string;
  /** rep = sent from Upload media; customer = sent through their own review link (Reviews & UGC). */
  source?: "rep" | "customer"; featured?: boolean;
  files: ReviewFile[];
  bonus: { paidForReview: number; paidForOrder: number };
};
export type ReviewOrderChoice = {
  id: string; customer: string; phone: string; productName: string; productId: string | null; deliveredOn: string | null;
  repId: string | null; repName: string; waiting: boolean; approvedLevel: ReviewLevel | null; paid: number;
};
export type ReviewDetail = {
  review: CustomerReview;
  others: CustomerReview[];
  ledger: Array<{ id: string; reviewId: string | null; level: ReviewLevel; levelText: string; amount: number; levelTotal: number; payWeekStart: string; repName: string; approvedByName: string; createdAt: string }>;
  duplicates: Array<{ fileName: string; reviewId: string | null; orderId: string | null; status: string }>;
  options: Array<{ level: ReviewLevel; label: string; amount: number; adds: number }>;
  events: Array<{ action: string; from: string | null; to: string | null; amount: number; note: string; actorName: string; at: string }>;
  canApprove: boolean;
  reasons: Record<string, string>;
  credited?: number;
  warning?: string | null;
};
export type ReviewList = {
  reviews: CustomerReview[]; canApprove: boolean; amounts: ReviewAmounts;
  summary: { waiting: number; approvedThisWeek: number; bonusThisWeek: number; bonusTotal: number; forMarketing: number; thisWeek: string };
};
export const customerReviewsApi = {
  list: () => get<ReviewList>("/api/customer-reviews"),
  count: () => get<{ waiting: number }>("/api/customer-reviews/count"),
  detail: (id: string) => get<ReviewDetail>(`/api/customer-reviews/${id}`),
  orders: (q: string) => get<{ orders: ReviewOrderChoice[] }>(`/api/customer-reviews/orders?q=${encodeURIComponent(q)}`),
  start: (body: { orderId: string; type: ReviewType; text: string; rating: number | null; channel: ReviewChannel; receivedOn: string; complaint: string; genuine: boolean; marketing: boolean;
    mediaShows?: ReviewMediaShows | null }) =>
    post<{ review: { id: string; productId: string | null; status: string } }>("/api/customer-reviews", body),
  submit: (id: string) => post<{ review: { id: string; status: string }; bonusIfApproved: number }>(`/api/customer-reviews/${id}/submit`, {}),
  discard: (id: string) => del<{ ok: boolean }>(`/api/customer-reviews/${id}`),
  approve: (id: string, level: ReviewLevel, note: string) => post<ReviewDetail>(`/api/customer-reviews/${id}/approve`, { level, note }),
  premium: (id: string) => post<ReviewDetail>(`/api/customer-reviews/${id}/premium`, {}),
  reject: (id: string, reason: string, note: string) => post<ReviewDetail>(`/api/customer-reviews/${id}/reject`, { reason, note }),
  requestChanges: (id: string, note: string) => post<ReviewDetail>(`/api/customer-reviews/${id}/request-changes`, { note }),
  setMarketing: (id: string, ok: boolean) => post<ReviewDetail>(`/api/customer-reviews/${id}/marketing`, { ok }),
  settings: () => get<{ amounts: ReviewAmounts; canEdit: boolean; reasons: Record<string, string> }>("/api/customer-reviews/settings"),
  saveSettings: (amounts: ReviewAmounts) => put<{ amounts: ReviewAmounts }>("/api/customer-reviews/settings", { amounts }),
  // Reviews & UGC page (Bright's design 56, 8 Nov 2026).
  dashboard: (range: { from: string; to: string }) => get<ReviewDashboard>(`/api/customer-reviews/dashboard?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
  feature: (id: string, featured: boolean) => post<{ ok: boolean; featured: boolean }>(`/api/customer-reviews/${id}/feature`, { featured }),
  link: (orderId: string) => post<{ url: string }>("/api/customer-reviews/links", { orderId }),
  requests: () => get<{ orders: ReviewRequestRow[] }>("/api/customer-reviews/requests"),
  emailRequests: (orderIds: string[]) => post<{ sent: number; noEmail: number; unsubscribed: number; failed: number }>("/api/customer-reviews/requests/email", { orderIds })
};
type Change = { value: number; change: number | null };
export type ReviewDashboard = {
  kpis: { total: Change; photo: Change; video: Change; rating: { value: number | null; rated: number }; reviewers: Change; fromLink: number };
  counts: { all: number; pending: number; approved: number; rejected: number };
  monthly: Array<{ month: string; reviews: number }>;
  products: Array<{ id: string; name: string }>;
  links: { made: number; opened: number; emailed: number };
};
export type ReviewRequestRow = {
  id: string; customer: string; phone: string; hasEmail: boolean; productName: string; deliveredOn: string | null; emailedAt: string | null; openedAt: string | null; copiedAt: string | null;
};
// A customer's personal review link (no login).
export type PublicReviewPage = { brand: string; productName: string; productImage: string | null; firstName: string; delivered: boolean; alreadySent: boolean; maxImageMb: number; maxVideoMb: number; maxFiles: number };
async function publicReviewCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetchWithApiFailover(`/api/public/reviews/${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || "Something went wrong. Try again.");
  return json as T;
}
export const publicReviewsApi = {
  page: (token: string) => publicReviewCall<PublicReviewPage>(encodeURIComponent(token)),
  start: (token: string, body: { rating: number; text: string; genuine: true; marketing: boolean }) => publicReviewCall<{ reviewId: string }>(`${encodeURIComponent(token)}/start`, { method: "POST", body: JSON.stringify(body) }),
  file: (token: string, body: { reviewId: string; mime: string; size: number; name: string }) => publicReviewCall<{ id: string; signedUrl: string }>(`${encodeURIComponent(token)}/files`, { method: "POST", body: JSON.stringify(body) }),
  fileDone: (token: string, id: string, body: { posterDataUrl?: string; durationSeconds?: number }) => publicReviewCall<{ ok: boolean; kind: string }>(`${encodeURIComponent(token)}/files/${id}/complete`, { method: "POST", body: JSON.stringify(body) }),
  removeFile: (token: string, id: string) => publicReviewCall<{ ok: boolean }>(`${encodeURIComponent(token)}/files/${id}`, { method: "DELETE" }),
  submit: (token: string, reviewId: string) => publicReviewCall<{ ok: boolean }>(`${encodeURIComponent(token)}/submit`, { method: "POST", body: JSON.stringify({ reviewId }) })
};

export const productMediaApi = {
  list: () => get<{ media: ProductMedia[]; canApprove: boolean; canSend: boolean; repUploadsEnabled: boolean; settings: CatalogSettings }>("/api/product-media"),
  startUpload: (body: { productId: string; mime: string; size: number; name: string; label: ProductMediaLabel; caption: string; tags?: string[]; batchId?: string;
    reviewId?: string; reviewPart?: "content" | "consent" | "proof" }) =>
    post<{ id: string; signedUrl: string }>("/api/product-media/uploads", body),
  complete: (id: string, body: { posterDataUrl?: string; durationSeconds?: number }) => post<{ media: ProductMedia }>(`/api/product-media/${id}/complete`, body),
  importUrl: (body: { productId: string; url: string; label: ProductMediaLabel; caption: string; batchId?: string; notifyNow?: boolean }) =>
    post<{ media: ProductMedia }>("/api/product-media/import-url", body),
  approve: (id: string) => post<{ media: ProductMedia }>(`/api/product-media/${id}/approve`, {}),
  reject: (id: string, reason: string) => post<{ media: ProductMedia }>(`/api/product-media/${id}/reject`, { reason }),
  requestChanges: (id: string, note: string) => post<{ media: ProductMedia }>(`/api/product-media/${id}/request-changes`, { note }),
  rescan: (id: string) => post<{ media: ProductMedia }>(`/api/product-media/${id}/rescan`, {}),
  bulk: (ids: string[], action: "approve" | "reject" | "delete" | "tag", extra: { reason?: string; tag?: string } = {}) =>
    post<{ done: Array<ProductMedia | { id: string; deleted: true }>; skipped: string[] }>("/api/product-media/bulk", { ids, action, ...extra }),
  update: (id: string, body: { label?: ProductMediaLabel; caption?: string; tags?: string[]; usage?: ProductMediaUsage[]; isCover?: boolean; displayOrder?: number }) =>
    patch<{ media: ProductMedia }>(`/api/product-media/${id}`, body),
  remove: (id: string) => del<{ ok: boolean }>(`/api/product-media/${id}`),
  /** Replace a video's thumbnail with a chosen frame or an uploaded picture. */
  setThumbnail: (id: string, imageDataUrl: string) => post<{ media: ProductMedia }>(`/api/product-media/${id}/thumbnail`, { imageDataUrl }),
  settings: () => get<CatalogSettings>("/api/product-media/settings"),
  saveSettings: (body: Partial<CatalogSettings>) => put<CatalogSettings>("/api/product-media/settings", body),
  saveDefaultImage: (slot: "main" | "video" | "lifestyle", dataUrl: string | null) => post<CatalogSettings>("/api/product-media/settings/default-image", { slot, dataUrl }),
  events: (action?: string) => get<{ events: MediaEvent[] }>(`/api/product-media/events${action ? `?action=${encodeURIComponent(action)}` : ""}`),
  stockMovements: (from: string, to: string, limit = 50) => get<{ movements: StockMovementRow[] }>(`/api/product-media/stock-movements?from=${from}&to=${to}&limit=${limit}`),
  categories: () => get<{ categories: ProductCategory[] }>("/api/product-media/categories"),
  addCategory: (body: { name: string; description?: string; icon?: string; color?: string; active?: boolean }) => post<{ category: ProductCategory }>("/api/product-media/categories", body),
  updateCategory: (id: string, body: { name?: string; color?: string; icon?: string; description?: string; active?: boolean }) => patch<{ category: ProductCategory }>(`/api/product-media/categories/${id}`, body),
  removeCategory: (id: string) => del<{ ok: boolean }>(`/api/product-media/categories/${id}`),
  assignCategory: (productIds: string[], categoryId: string | null) => post<{ updated: number }>("/api/product-media/categories/assign", { productIds, categoryId }),
  stockTrend: () => get<{ days: Array<{ day: string; totalUnits: number }> }>("/api/product-media/stock-trend"),
  orderCounts: () => get<{ days: number; counts: Record<string, number> }>("/api/product-media/order-counts"),
  offerPerformance: (packageId: string) => get<{ days: number; orders: number; delivered: number; deliveryRate: number | null; revenue: number | null;
    previous: { orders: number; delivered: number; revenue: number | null } }>(`/api/product-media/offer-performance?packageId=${encodeURIComponent(packageId)}`),
  saveStockTotal: (totalUnits: number) => post<{ ok: boolean }>("/api/product-media/stock-trend", { totalUnits })
};

// ── Order receipts (Bright's design, migration 308) ─────────────────────────
export type ReceiptBranding = { name: string; logoUrl: string | null; tagline: string; helpPhone: string; canEdit: boolean };
export type ReceiptPriceVerification = {
  originalAmount: number; currentAmount: number; capturedAt: string;
  source: "checkout" | "cart" | "staff"; sourceLabel: string;
  status: "original" | "changed" | "no_record"; statusLabel: string;
  shownAtCheckout: { packageName: string; price: number; compareAt: number | null } | null;
  edits: Array<{ field: string; from: string; to: string; by: string; at: string }>;
};
export const orderReceiptsApi = {
  branding: () => get<ReceiptBranding>("/api/order-receipts/branding"),
  saveBranding: (body: { tagline: string; helpPhone: string }) => put<{ ok: boolean; tagline: string; helpPhone: string }>("/api/order-receipts/branding", body),
  verification: (orderId: string) => get<ReceiptPriceVerification>(`/api/order-receipts/${encodeURIComponent(orderId)}/verification`),
  // Android app: the picture goes up and the customer gets a short link to it.
  uploadImage: (orderId: string, png: string) => post<{ url: string; pageUrl: string; imageUrl: string }>(`/api/order-receipts/${encodeURIComponent(orderId)}/image`, { png })
};

// ── Alert routing (Settings, migration 309) ─────────────────────────────────
export type AlertRoute = { roles: string[]; rep: boolean; push: boolean; stay: boolean };
export type AlertRoutingItem = { key: string; label: string; group: string; hint: string; repApplies: boolean; defaults: AlertRoute; route: AlertRoute };
export type AlertRoutingSettings = { roles: string[]; canEdit: boolean; alerts: AlertRoutingItem[] };
export const notificationRoutingApi = {
  get: () => get<AlertRoutingSettings>("/api/notification-routing"),
  save: (routes: Record<string, AlertRoute>) => put<AlertRoutingSettings>("/api/notification-routing", { routes })
};

// ── Stock allocation decisions (Product Trend, migration 307) ───────────────
export type StockAllocationLine = {
  state: string; units: number; recommended?: number; need?: number; priority?: string; stock?: number; waiting?: number; forecast?: number; rate?: number;
  agentId?: string | null; agentLocationId?: string | null;
};
export type StockAllocationEvent = { id: string; action: string; actor_name: string | null; actor_role: string | null; detail: Record<string, unknown>; created_at: string };
export type StockAllocationDecision = {
  id: string; product_id: string; status: "proposed" | "approved" | "rejected" | "cancelled" | "completed";
  recommended: StockAllocationLine[]; final_lines: StockAllocationLine[]; warehouse_available: number; horizon_days: number; confidence: string | null;
  period_from: string | null; period_to: string | null; expected: Record<string, number>; reason: string | null;
  proposed_by: string | null; proposed_by_name: string | null; proposed_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  closed_at: string | null; events: StockAllocationEvent[];
};
export type StockAllocationWaybill = {
  id: string; product_id: string | null; product_name: string | null; quantity: number | null; items: Array<{ productId?: string; product_id?: string; quantity?: number }> | null;
  to_agent_id: string | null; to_agent_location_id: string | null; to_location: string | null; status: string | null; created_at: string; received_date: string | null;
};
// ⚠️ The client camelCases every key (snakeToCamel), so read both spellings
// and hand the page one fixed shape.
const pick = (row: any, snake: string) => row?.[snake] ?? row?.[snake.replace(/_([a-z])/g, (_m: string, c: string) => c.toUpperCase())];
const normalizeDecision = (row: any): StockAllocationDecision => ({
  id: row.id, product_id: pick(row, "product_id"), status: row.status,
  recommended: Array.isArray(row.recommended) ? row.recommended : [], final_lines: pick(row, "final_lines") ?? [],
  warehouse_available: Number(pick(row, "warehouse_available") ?? 0), horizon_days: Number(pick(row, "horizon_days") ?? 30), confidence: row.confidence ?? null,
  period_from: pick(row, "period_from") ?? null, period_to: pick(row, "period_to") ?? null, expected: row.expected ?? {}, reason: row.reason ?? null,
  proposed_by: pick(row, "proposed_by") ?? null, proposed_by_name: pick(row, "proposed_by_name") ?? null, proposed_at: pick(row, "proposed_at"),
  decided_by_name: pick(row, "decided_by_name") ?? null, decided_at: pick(row, "decided_at") ?? null, decision_note: pick(row, "decision_note") ?? null,
  closed_at: pick(row, "closed_at") ?? null,
  events: (row.events ?? []).map((e: any) => ({ id: e.id, action: e.action, actor_name: pick(e, "actor_name") ?? null, actor_role: pick(e, "actor_role") ?? null, detail: e.detail ?? {}, created_at: pick(e, "created_at") }))
});
const normalizeWaybill = (row: any): StockAllocationWaybill => ({
  id: row.id, product_id: pick(row, "product_id") ?? null, product_name: pick(row, "product_name") ?? null, quantity: row.quantity ?? null, items: row.items ?? null,
  to_agent_id: pick(row, "to_agent_id") ?? null, to_agent_location_id: pick(row, "to_agent_location_id") ?? null, to_location: pick(row, "to_location") ?? null,
  status: row.status ?? null, created_at: pick(row, "created_at"), received_date: pick(row, "received_date") ?? null
});
export type MonthlyVerdict = "scale" | "keep" | "fix" | "stop" | "new";
export type ProductMonthStat = {
  month: string; orders: number; delivered: number; rate: number | null; revenue: number; productCost: number; deliveryFees: number;
  adSpend: number; profit: number; otherCosts: number; net: number; costPerOrder: number | null; breakEven: number | null; breakEvenSource: "worked_out" | "set_by_you" | null;
  verdict: MonthlyVerdict | null; reason: string | null;
};
export type ProductMonthly = { month: string; months: string[]; thisMonth: string; today: string; products: Array<{ id: string; name: string; active: boolean; months: ProductMonthStat[] }>; unassignedAdSpend: number[]; net: number[] };

export type RepVerdict = "star" | "solid" | "coach" | "watch" | "review" | "new";
export type RepMonthStat = {
  month: string; orders: number; delivered: number; rate: number | null; revenue: number; aov: number | null;
  productCost: number; deliveryFees: number; bonus: number; salary: number; pay: number; money: number;
  upsells: number; upsellValue: number; crossSells: number; crossSellValue: number; extraRate: number | null;
  lateSends: number; missedFollowUps: number; fines: number; carts: { handed: number; called: number; interested: number; converted: number };
  verdict: RepVerdict | null; reason: string | null; rank: number | null;
};
export type RepMonthly = {
  month: string; months: string[]; thisMonth: string; today: string; bonusRulesUnavailable: boolean; lateSendsFrom: string;
  reps: Array<{
    id: string; name: string; active: boolean; since: string | null; months: RepMonthStat[];
    products: Array<{ productId: string | null; name: string; orders: number; delivered: number; rate: number; revenue: number; aov: number | null; upsells: number; crossSells: number; moneyBeforeSalary: number }>;
    bestUpsell: { name: string; count: number } | null; topCrossSell: { name: string; count: number } | null;
  }>;
};

export type PageVisitRow = { userId: string; pageKey: string; pageLabel: string; visits: number; days: number; lastAt: string; today: number };
export type PageVisitDayRow = { userId: string; pageKey: string; pageLabel: string; day: string; visits: number; firstAt: string; lastAt: string };
/** Page visits (Bright, 3 Nov 2026): which pages each person opens. */
// ── Telegram Automation Center (Bright, 6 Nov 2026) ─────────────────────────
export type TelegramBotInfo = {
  connected: boolean; name: string | null; username: string | null; connectedAt: string; lastError: string | null;
  lastHealthAt: string | null; lastUpdateAt: string | null; webhookActive: boolean; uptime: number | null; tokenHint: string;
};
export type TelegramRecipients = { roles: string[]; assignedRep: boolean; userIds: string[] };
export type TelegramAutomationSettings = { minutesBefore?: number; threshold?: number; hour?: number; weekday?: number };
export type TelegramAutomation = {
  id: string; trigger: string; name: string; enabled: boolean; builtIn: boolean; recipients: TelegramRecipients; settings: TelegramAutomationSettings;
  triggerLabel: string; recipientLabel: string; group: string; description: string; updatedAt: string;
};
// ── Logistics weekly bonus (Bright, 2 Dec 2026) ─────────────────────────────
export type LbSettings = { weeklyAmount: number; perPiece: number; deadlineHour: number; chargeHour: number; workingDays: number[]; daysOff: string[]; chargesFrom: string; responsibleUserId: string | null;
  stockCheckHour: number; stockCheckFixMinutes: number; stockCheckAmount: number; stockCheckFrom: string;
  reviewDeduction?: number; reviewFrom?: string; waybillCheckAmount?: number; waybillChecksFrom?: string };
export type LbReviewStatus = "waiting" | "scored" | "returned" | "locked" | "not_needed";
export type LbWeek = { weekStart: string; weekEnd: string; bonus: number; broughtForward: number; lateLogCharges: number; waybillFines: number; stockCheckCharges: number;
  waybillCheckFines?: number; reviewDeduction?: number; needsReview?: boolean; reviewStatus?: LbReviewStatus; reviewAccuracy?: number | null; reviewSpeed?: number | null;
  net: number; payout: number; carriedForward: number };
/** Waybill checks (11 Dec 2026): received too fast, saved late, stock sent with no waybill. */
export type LbWaybillCheck = {
  id: string; kind: "too_fast" | "late_entry" | "no_waybill"; waybillId: string | null; label: string; date: string; amount: number;
  detail: { from?: string; to?: string; savedAt?: string; receivedAt?: string; tookMinutes?: number; minMinutes?: number; km?: number | null; sentDate?: string; daysLate?: number; lines?: number; pieces?: number; products?: Array<{ name: string; qty: number }> };
  state: "charged" | "not_charged" | "cancelled"; decidedByName: string | null; note: string | null;
};
export type LbReview = {
  weekStart: string; userName: string; accuracy: number; accuracyNote: string | null; speed: number; speedNote: string | null; deduction: number;
  status: "scored" | "locked" | "returned"; scoredByName: string | null; scoredAt: string | null; lockedByName: string | null; lockedAt: string | null; ownerNote: string | null;
  history: Array<{ at: string; by: string; role?: string; action: string; accuracy?: number; speed?: number; deduction?: number; note?: string }>;
};
type LbCount = { count: number; amount: number };
export type LbReviewPage = {
  nowMs: number; today: string; weekStart: string; weekEnd: string; person: { id: string; name: string } | null;
  settings: { reviewDeduction: number; reviewFrom: string; waybillCheckAmount: number; weeklyAmount: number };
  weekProblem: string; review: LbReview | null; statement: LbWeek | null;
  facts: { lateLogs: LbCount; stockMissed: LbCount; stockNotFixed: LbCount; stockCopied: LbCount; waybillFollowUp: LbCount; tooFast: LbCount; lateEntry: LbCount; noWaybill: LbCount; returnsNoWaybill: { lines: number; pieces: number; hubs: number } };
  waybillChecks: LbWaybillCheck[];
  canScore: boolean; canDecide: boolean; isOwner: boolean;
};
export type LbToLog = {
  lineId: string; orderId: string; product: string; pieces: number; state: string; agent: string; deliveredAt: string;
  deadlineMs: number; late: boolean; daysCharged: number; chargedSoFar: number; nextChargeMs: number; nextChargeAmount: number;
};
export type LbCharge = { id: string; orderId: string; product: string; pieces: number; date: string; deliveredAt: string; amount: number; state: "charged" | "not_charged" | "cancelled"; decidedByName: string | null; note: string | null };
export type LbWaybillFine = { id: string; waybillId: string; date: string; session: string; amount: number; weekStart: string };
export type LbPage = {
  nowMs: number; today: string; settings: LbSettings; person: { id: string; name: string } | null; started: boolean; startsOn: string;
  week: LbWeek; weeks: LbWeek[]; owedNow: number; toLog: LbToLog[];
  range?: { from: string; to: string }; weekCount?: number;
  flagged: Array<{ lineId: string; orderId: string; product: string; pieces: number; note: string; flaggedAt: string | null }>;
  charges: LbCharge[]; waybillFines: LbWaybillFine[]; canManage: boolean;
  waybillChecks?: LbWaybillCheck[]; review?: LbReview | null; reviewNeeded?: boolean;
  stockCheckCharges: Array<{ id: string; hub: string; date: string; kind: "missed" | "mismatch" | "copied_count"; amount: number; state: "charged" | "not_charged" | "cancelled"; decidedByName: string | null; note: string | null }>;
};
export const logisticsBonusApi = {
  page: (week?: string, range?: { from: string; to: string }) => get<LbPage>(`/api/logistics-bonus${range ? `?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : week ? `?week=${encodeURIComponent(week)}` : ""}`),
  saveSettings: (body: Partial<Pick<LbSettings, "weeklyAmount" | "perPiece" | "deadlineHour" | "chargeHour" | "daysOff" | "stockCheckAmount" | "stockCheckHour" | "stockCheckFixMinutes" | "reviewDeduction" | "waybillCheckAmount">>) => put<{ settings: LbSettings; person: { id: string; name: string } | null }>("/api/logistics-bonus/settings", body),
  cancelCharge: (id: string, note: string, kind?: "stock_check" | "waybill_check") => post<{ ok: boolean }>(`/api/logistics-bonus/charges/${encodeURIComponent(id)}/cancel${kind ? `?kind=${kind}` : ""}`, { note }),
  review: (week?: string) => get<LbReviewPage>(`/api/logistics-bonus/review${week ? `?week=${encodeURIComponent(week)}` : ""}`),
  saveReview: (body: { week: string; accuracy: number; accuracyNote?: string | null; speed: number; speedNote?: string | null }) => post<{ review: LbReview }>("/api/logistics-bonus/review", body),
  decideReview: (body: { week: string; action: "lock" | "return" | "reopen"; note?: string }) => post<{ review: LbReview }>("/api/logistics-bonus/review/decide", body)
};

// ── Daily Stock Check (Bright, 2 Dec 2026) ─────────────────────────────────
export type ScStatus = "rest" | "todo" | "missed" | "matched" | "fixing" | "not_fixed" | "not_due";
export type ScHubRow = {
  hubId: string; agentName: string; state: string; place: string; phone: string | null; productCount: number;
  status: ScStatus; deadlineMs: number; fixByMs: number | null; late: boolean; pastes: number; lastPastedAt: string | null; wrongLines: number; charged: number;
  products?: string[];
};
export type ScBoard = {
  nowMs: number; today: string; date: string; settings: { hour: number; fixMinutes: number; amount: number; from: string };
  workingDay: boolean; practice: boolean; isToday: boolean;
  hubs: ScHubRow[];
  summary: { total: number; matched: number; fixing: number; notFixed: number; missed: number; todo: number; chargedToday: number };
};
export type ScReadLine = {
  raw: string; quantity: number | null; status: "sure" | "unsure" | "skipped" | "no_number"; productId: string | null; productName: string | null;
  options: Array<{ productId: string; name: string }>; via: "alias" | "name" | null; phrase: string;
};
export type ScRead = { lines: ScReadLine[]; notMentioned: Array<{ productId: string; productName: string }>; catalog: Array<{ productId: string; name: string }> };
export type ScDifference = { productId: string; productName: string; counted: number; system: number };
export type ScSubmitResult = { id: string; matched: boolean; differences: ScDifference[]; status: ScStatus; fixByMs: number | null; late: boolean };
export type ScHistory = {
  hub: { hubId: string; agentName: string; state: string; place: string; phone: string | null; productCount: number };
  status: ScStatus; deadlineMs: number; fixByMs: number | null; late: boolean; nowMs: number;
  pastes: Array<{ id: string; pastedAt: string; matched: boolean; counted: Array<{ productId: string; productName: string; quantity: number }>; differences: ScDifference[]; note: string | null; byName: string; raw: string }>;
};
export type ScRangeDay = { date: string; pastes: number; matched: boolean; late: boolean; missed: boolean; notFixed: boolean; charged: number };
export type ScRangeHub = {
  hubId: string; agentName: string; state: string; place: string; productCount: number;
  daysPasted: number; daysMatched: number; daysLate: number; missed: number; notFixed: number; charged: number; days: ScRangeDay[];
};
export type ScRange = {
  nowMs: number; today: string; from: string; to: string; workingDays: number; practiceUntil: string;
  settings: { hour: number; fixMinutes: number; amount: number; from: string };
  hubs: ScRangeHub[];
  summary: { agents: number; pastes: number; matched: number; late: number; missed: number; notFixed: number; charged: number };
};
/** Items still off after an agent hub's last stock check (Owner, Admin, Manager). */
export type ScOpenIssue = { locationId: string; agentId: string; agentName: string; checkedAt: string; checkedBy: string; items: ScDifference[] };
/** A re-paste that changed counts to exactly the system's numbers (Owner, Admin, Manager). */
export type ScCopied = {
  hubId: string; date: string; agentName: string; state: string; firstAt: string; laterAt: string; byName: string; note: string | null; practice: boolean;
  pastes: Array<{ pastedAt: string; matched: boolean; raw: string; note: string | null; byName: string;
    counted: Array<{ productId: string; productName: string; quantity: number }>; system: Array<{ productId: string; productName: string; quantity: number }> }>;
  items: Array<{ productId: string; productName: string; first: number; later: number; system: number }>;
  decision: { id: string; fined: boolean; amount: number; byName: string; note: string; at: string | null } | null;
};
export const stockCheckApi = {
  copied: () => get<{ flags: ScCopied[]; fine: number; from: string }>("/api/stock-checks/copied"),
  decideCopied: (body: { hubId: string; date: string; fine: boolean; note: string }) => post<{ ok: boolean }>("/api/stock-checks/copied/decide", body),
  openIssues: () => get<{ issues: ScOpenIssue[] }>("/api/stock-checks/open-issues"),
  board: (date?: string) => get<ScBoard>(`/api/stock-checks${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  range: (from: string, to: string) => get<ScRange>(`/api/stock-checks/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  hub: (hubId: string, date?: string) => get<ScHistory>(`/api/stock-checks/hubs/${encodeURIComponent(hubId)}${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  read: (hubId: string, text: string) => post<ScRead>("/api/stock-checks/read", { hubId, text }),
  submit: (body: { hubId: string; text: string; note?: string; lines: Array<{ productId: string; quantity: number; raw?: string; phrase?: string; picked?: boolean }> }) =>
    post<ScSubmitResult>("/api/stock-checks/submit", body)
};

// ── Waybill Follow-Up Center (Bright, 7 Nov 2026) ─────────────────────────
export type WfSessionKey = "m1" | "m2" | "a1" | "a2" | "ev";
export type WfSessionStatus = "off" | "upcoming" | "open" | "completed" | "missed" | "nothing_due";
export type WfWaybillStatus = "verify" | "overdue" | "in_transit" | "pending";
export type WfResponseOption = { key: string; label: string; short: string; tone: "green" | "amber" | "blue" | "red" | "slate"; useful: boolean };
export type WfActiveRow = {
  id: string; productName: string; quantity: number; carrier: string | null; createdAt: string; ageDays: number;
  dispatchedDate: string | null;
  todayLogs: Array<{ sessionKey: WfSessionKey; at: string }>;
  agentName: string; agentPhone: string | null; state: string; city: string;
  lastLog: { at: string; channels: string[]; response: string; note: string } | null;
  status: WfWaybillStatus; noNewsStreak: number; followUpsToday: number;
  /** "I've informed the agent's group" within the hour (null: made before that rule, 7 Nov 2026). */
  notice: WfNotice | null;
};
export type WfNoticeState = "waiting" | "late" | "done" | "done_late" | "closed";
export type WfNotice = { state: WfNoticeState; startAt: string; dueAt: string; informedAt: string | null; informedByName: string | null };
export type WfLog = {
  id: string; waybillId: string; at: string; sessionKey: WfSessionKey | null; sessionLabel: string | null; channels: string[];
  response: string; responseNote: string; nextAction: string; loggedByName: string; hasEvidence: boolean; batchId: string | null;
  agentName: string; state: string;
};
export type WfSession = {
  key: WfSessionKey; label: string; timeLabel: string; openAt: string; dueAt: string; closeAt: string;
  status: WfSessionStatus; owed: number; logged: number; missing: number; completedAt: string | null;
};
export type WfSettings = {
  responsibleUserId: string | null; amount: number; graceMinutes: number; workingDays: number[]; chargesFrom: string; overdueAfterDays: number;
  /** Minutes to tell the agent's group about a new waybill, and what a late notice costs. */
  noticeMinutes: number; noticeAmount: number;
};
export type WfDashboard = {
  date: string; today: string; nowMs: number; workingDay: boolean;
  settings: WfSettings & { responsibleName: string | null };
  cards: { activeWaybills: number; dueNow: number; completedToday: number; compliance: number | null; missed: number; missedAmount: number; pendingResponses: number; receivedToday: number };
  sessions: WfSession[];
  next: { key: WfSessionKey; label: string; timeLabel: string; dueAt: string; closeAt: string; open: boolean } | null;
  waybills: WfActiveRow[];
  recentLogs: WfLog[];
  accountability: { missed: number; amountEach: number; total: number };
  week: { complianceRate: number | null; totalSessions: number; missedSessions: number };
  options: { responses: WfResponseOption[]; channels: Array<{ key: string; label: string }>; nextActions: string[] };
};
export type WfMiss = {
  id: string; waybillId: string; sessionDate: string; sessionKey: WfSessionKey | "notice"; sessionLabel: string | null; timeLabel: string; amount: number;
  state: "charged" | "disputed" | "cancelled" | "not_charged"; responsibleUserId: string | null; responsibleName: string;
  disputeReason: string | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; agentName: string; placeState: string;
};
export type WfReport = {
  weekStart: string; weekEnd: string;
  days: Array<{ date: string; workingDay: boolean; sessions: number; missedSessions: number; owed: number; logged: number; compliance: number | null; missed: number; charged: number }>;
  kpis: { compliance: number | null; missedFollowUps: number; missedSessions: number; charged: number; withoutUpdates: number; responseRate: number | null; overdue: number; received: number; averageDaysToReceive: number | null; logs: number };
};

export const waybillFollowUpApi = {
  dashboard: (date?: string) => get<WfDashboard>(`/api/waybill-follow-ups/dashboard${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  waybills: () => get<{ waybills: WfActiveRow[]; currentSession: { key: WfSessionKey; label: string } | null }>("/api/waybill-follow-ups/waybills"),
  history: (params: { from?: string; to?: string; waybill?: string }) =>
    get<{ logs: WfLog[] }>(`/api/waybill-follow-ups/history?${new URLSearchParams(Object.entries(params).filter(([, value]) => value) as Array<[string, string]>).toString()}`),
  log: (body: { waybillIds: string[]; channels: string[]; response: string; responseNote?: string; nextAction?: string; evidence?: { dataUrl: string } | null }) =>
    post<{ logged: number; sessionKey: WfSessionKey | null; sessionLabel: string | null }>("/api/waybill-follow-ups/logs", body),
  waybillLogs: (waybillId: string) => get<{ logs: WfLog[] }>(`/api/waybill-follow-ups/waybills/${encodeURIComponent(waybillId)}/logs`),
  evidence: (logId: string) => get<{ url: string }>(`/api/waybill-follow-ups/logs/${encodeURIComponent(logId)}/evidence`),
  inform: (waybillIds: string[]) => post<{ informed: number; already: number; late: string[] }>("/api/waybill-follow-ups/notices", { waybillIds }),
  misses: (params: { from?: string; to?: string } = {}) =>
    get<{ misses: WfMiss[]; viewerId: string }>(`/api/waybill-follow-ups/misses?${new URLSearchParams(Object.entries(params).filter(([, value]) => value) as Array<[string, string]>).toString()}`),
  dispute: (id: string, reason: string) => post<{ ok: boolean }>(`/api/waybill-follow-ups/misses/${encodeURIComponent(id)}/dispute`, { reason }),
  decide: (id: string, decision: "keep" | "cancel", note = "") => post<{ ok: boolean }>(`/api/waybill-follow-ups/misses/${encodeURIComponent(id)}/decide`, { decision, note }),
  report: (weekStart?: string) => get<WfReport>(`/api/waybill-follow-ups/report${weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : ""}`),
  settings: () => get<{ settings: WfSettings; responsible: { id: string; name: string } | null; people: Array<{ id: string; name: string; role: string }> }>("/api/waybill-follow-ups/settings"),
  saveSettings: (body: Partial<WfSettings>) => patch<{ settings: WfSettings }>("/api/waybill-follow-ups/settings", body)
};

export type TelegramTrigger = { key: string; label: string; description: string; settings: Array<"minutesBefore" | "threshold" | "hour" | "weekday">; repApplies: boolean; group: string; roles?: string[] };
export type TelegramQuiet = { on: boolean; from: number; to: number };
export type TelegramStaff = { id: string; name: string; role: string; linked: boolean; telegramUsername: string | null; telegramName: string | null; linkedAt: string | null };
export type TelegramOverview = {
  bot: TelegramBotInfo | null; period: string;
  kpis: { connectedStaff: number; connectedStaffNew: number; messagesToday: number; messagesYesterday: number; successRate: number | null; successRateBefore: number | null; activeAutomations: number; totalAutomations: number; failed: number; failedBefore: number };
  performance: Array<{ key: string; label: string; sent: number; failed: number; rate: number | null }>;
  recent: Array<{ id: string; trigger: string; status: string; title: string | null; createdAt: string; orderId: string | null; recipient: string | null }>;
  staff: TelegramStaff[];
  automations: TelegramAutomation[];
};
export type TelegramLogRow = { id: string; trigger: string; status: string; title: string | null; preview: string | null; error: string | null; orderId: string | null; createdAt: string; recipient: string | null; role: string | null };

export const telegramApi = {
  me: () => get<{ bot: { connected: boolean; username: string | null; name: string | null } | null; link: { linked: boolean; telegramUsername?: string | null; telegramName?: string | null; linkedAt?: string } }>("/api/telegram/me"),
  linkMe: () => post<{ url: string; expiresAt: string }>("/api/telegram/me/link", {}),
  unlinkMe: () => del<{ ok: boolean }>("/api/telegram/me/link"),
  overview: (period: string) => get<TelegramOverview>(`/api/telegram/overview?period=${encodeURIComponent(period)}`),
  bot: () => get<{ bot: TelegramBotInfo | null; webhookUrl: string | null; webhook: { url: string; pending: number; lastErrorAt: string | null; lastErrorMessage: string | null } | null; appUrl: string | null; quiet: TelegramQuiet }>("/api/telegram/bot"),
  saveQuiet: (quiet: TelegramQuiet) => patch<{ ok: boolean; quiet: TelegramQuiet }>("/api/telegram/bot/settings", { quiet }),
  connect: (token: string) => post<{ bot: TelegramBotInfo }>("/api/telegram/bot", { token }),
  disconnect: () => del<{ ok: boolean }>("/api/telegram/bot"),
  check: () => post<{ ok: boolean; bot: TelegramBotInfo | null }>("/api/telegram/bot/check", {}),
  test: () => post<{ sent: number; failed: number; notLinked: number }>("/api/telegram/bot/test", {}),
  automations: () => get<{ automations: TelegramAutomation[]; triggers: TelegramTrigger[]; roles: string[] }>("/api/telegram/automations"),
  createAutomation: (body: { trigger: string; name: string; enabled?: boolean; recipients: TelegramRecipients; settings: TelegramAutomationSettings }) => post<{ automation: TelegramAutomation }>("/api/telegram/automations", body),
  updateAutomation: (id: string, body: Partial<{ name: string; enabled: boolean; recipients: TelegramRecipients; settings: TelegramAutomationSettings }>) => patch<{ automation: TelegramAutomation }>(`/api/telegram/automations/${id}`, body),
  deleteAutomation: (id: string) => del<{ ok: boolean }>(`/api/telegram/automations/${id}`),
  testAutomation: (id: string) => post<{ sent: number }>(`/api/telegram/automations/${id}/test`, {}),
  staff: () => get<{ bot: { username: string | null } | null; staff: Array<TelegramStaff & { week: { sent: number; failed: number; last: string | null } }> }>("/api/telegram/staff"),
  linkStaff: (userId: string) => post<{ url: string; expiresAt: string }>(`/api/telegram/staff/${userId}/link`, {}),
  unlinkStaff: (userId: string) => del<{ ok: boolean }>(`/api/telegram/staff/${userId}/link`),
  alerts: () => get<{ groups: Array<{ key: string; label: string; hint: string; enabled: boolean }> }>("/api/telegram/alerts"),
  saveAlerts: (groups: string[]) => patch<{ ok: boolean; forward: string[] }>("/api/telegram/alerts", { groups }),
  commands: () => get<{ username: string | null; repliesThisWeek: number; commands: Array<{ key: string; description: string; who: string; enabled: boolean; locked: boolean; roles?: string[] }> }>("/api/telegram/commands"),
  saveCommands: (commands: Record<string, boolean>) => patch<{ ok: boolean; commands: Record<string, boolean> }>("/api/telegram/commands", { commands }),
  announce: (body: { text: string; everyone?: boolean; roles?: string[]; userIds?: string[] }) => post<{ sent: number; failed: number; notLinked: number; batchId: string }>("/api/telegram/announce", body),
  announcements: () => get<{ announcements: Array<{ batchId: string; preview: string; createdAt: string; sent: number; failed: number }> }>("/api/telegram/announcements"),
  logs: (period: string, trigger = "all", status = "all") => get<{ totals: { sent: number; failed: number; rate: number | null; people: number }; byDay: Array<{ day: string; sent: number; failed: number }>; byTrigger: Array<{ trigger: string; sent: number; failed: number }>; rows: TelegramLogRow[]; total: number }>(`/api/telegram/logs?period=${period}&trigger=${trigger}&status=${status}`)
};

export type StoreEventKind = "open" | "heartbeat" | "page" | "full_store" | "home" | "product" | "search" | "cart" | "checkout" | "order";
export type StoreActivitySummary = {
  days: number; since: string; today: string; storeConnected: boolean;
  kpis: { people: number; staff: number; visits: number; seconds: number; pages: number; fullStore: number; products: number; searches: number; carts: number; checkouts: number; orders: number };
  roles: Array<{ role: string; people: number; visits: number; seconds: number; pages: number; carts: number; orders: number }>;
  people: Array<{ userId: string; name: string; role: string; visits: number; seconds: number; pages: number; activeDays: number; fullStore: number; products: number; searches: number; carts: number; checkouts: number; orders: number; lastAt: string | null }>;
  notOpened: Array<{ userId: string; name: string; role: string }>;
  daily: Array<{ day: string; visits: number; people: number }>;
  topPages: Array<{ title: string; url: string; views: number; kind: string }>;
  recent: Array<{ at: string; sessionId: string; userId: string; name: string; role: string; event: StoreEventKind; title: string | null; url: string | null; detail: Record<string, unknown> }>;
};
/** Our Store activity (Bright, 9 Nov 2026): every role records, the Owner reads. */
export const storeActivityApi = {
  record: (body: { sessionId: string; event: StoreEventKind; url?: string; title?: string; detail?: Record<string, string | number | boolean>; device?: string }) =>
    post<{ ok: boolean }>("/api/store-activity/event", body),
  summary: (days = 30) => get<StoreActivitySummary>(`/api/store-activity/summary?days=${days}`)
};

export const pageVisitsApi = {
  record: (key: string, label: string) => post<{ ok: boolean }>("/api/page-visits", { key, label }),
  list: (days = 30) => get<{ since: string; today: string; days: number; users: Array<{ id: string; name: string; role: string }>; visits: PageVisitRow[]; daily?: PageVisitDayRow[] }>(`/api/page-visits?days=${days}`)
};

/** Product Trend › Monthly Performance (Owner / Admin). */
export const productPerformanceApi = {
  monthly: (month: string) => get<ProductMonthly>(`/api/product-performance/monthly?month=${encodeURIComponent(month)}`),
  reps: (month: string) => get<RepMonthly>(`/api/product-performance/reps?month=${encodeURIComponent(month)}`),
  weekly: (week: string) => get<ProductWeekly>(`/api/product-performance/weekly?week=${encodeURIComponent(week)}`)
};

/** Product Trend › Weekly Check-up (backend lib/product-weekly.ts). */
export type WeeklyVerdict = "strong" | "steady" | "weak" | "new" | "small";
export type WeekFigures = {
  week: string; orders: number; delivered: number; rate: number | null; revenue: number; productCost: number; deliveryFees: number;
  adSpend: number; profit: number; carts: number; formRate: number | null; costPerOrder: number | null; cpc: number | null;
  linkClicks: number | null; ctr: number | null; clicksPerOrder: number | null; aov: number | null; marginPerDelivered: number | null;
  upsellRate: number | null; failed: number; open: number;
};
export type WeeklyDriver = { key: "orders" | "rate" | "margin" | "adcost"; label: string; impact: number; headline: string; details: string[]; fix: string | null; praise: string | null };
export type ProductWeek = {
  id: string; name: string; image: string | null; active: boolean; targetCpa: number | null;
  week: WeekFigures; usual: WeekFigures | null; baselineWeeks: number; verdict: WeeklyVerdict; summary: string;
  drivers: WeeklyDriver[]; fixes: string[]; wins: string[];
  stockOuts: Array<{ state: string; daysOut: number; ordersWhileOut: number; noHub?: boolean }>;
  failReasons: Array<{ reason: string; count: number }>;
  history: Array<{ week: string; profit: number; orders: number; rate: number | null }>;
};
export type ProductWeekly = { week: string; weekEnd: string; today: string; thisWeek: string; ageDays: number; recentWeeks: string[]; clicksSince: string; products: ProductWeek[] };

export const stockAllocationsApi = {
  list: async () => {
    const result = await get<any>("/api/stock-allocations");
    return { decisions: (result?.decisions ?? []).map(normalizeDecision), waybills: (result?.waybills ?? []).map(normalizeWaybill), canApprove: Boolean(result?.canApprove) };
  },
  propose: (body: { productId: string; lines: StockAllocationLine[]; recommended: StockAllocationLine[]; horizonDays: number; confidence?: string; periodFrom?: string; periodTo?: string; expected: Record<string, number>; reason?: string; approveNow?: boolean }) =>
    post<{ decision: StockAllocationDecision }>("/api/stock-allocations", body),
  approve: (id: string, body: { note?: string; lines?: StockAllocationLine[] }) => post<{ decision: StockAllocationDecision }>(`/api/stock-allocations/${id}/approve`, body),
  reject: (id: string, note: string) => post<{ decision: StockAllocationDecision }>(`/api/stock-allocations/${id}/reject`, { note }),
  cancel: (id: string, note?: string) => post<{ decision: StockAllocationDecision }>(`/api/stock-allocations/${id}/cancel`, { note }),
  complete: (id: string, body: { note?: string; transferredUnits?: number }) => post<{ decision: StockAllocationDecision }>(`/api/stock-allocations/${id}/complete`, body)
};

// ── Email Marketing (Bright, 8 Nov 2026), part 1 ─────────────────────────
import type { EmailBlock, EmailDesign } from "./email-render";

export type EmCondition = { field: string; op: string; value: string | number };
export type EmAudience = {
  source: "all" | "segment" | "custom" | "journey" | "list";
  segmentId?: string;
  custom?: { name?: string; match: "all" | "any"; conditions: EmCondition[] };
  journeyStage?: string;
  listId?: string;
  exclude?: { on: boolean; segmentId?: string; boughtWithinDays?: number; emailedWithinDays?: number };
};
export type EmDelivery = {
  type: "one_time" | "recurring" | "automation";
  sendAt?: string | null;
  repeat?: { every: "day" | "week" | "month"; until?: string | null };
  automation?: { preset?: string | null; trigger: "delivered" | "ordered" | "cart" | "inactive"; delayHours: number; inactiveDays?: number; exit: "none" | "purchased" };
};
export type EmOptions = { abTest: boolean; plainText: boolean; utm: boolean; resendNonOpeners: boolean; resendHours: number; fromNameB?: string; noteB?: boolean };
export type EmStats = {
  queued: number; sent: number; failed: number; skipped: number; opened: number; clicked: number; orders: number; deliveredOrders: number; revenue: number; repOrders?: number; repDeliveredOrders?: number; repRevenue?: number;
  unsubscribed: number; a: { sent: number; opened: number; clicked: number }; b: { sent: number; opened: number; clicked: number }; lastSentAt: string | null;
};
export type EmCampaignStatus = "draft" | "scheduled" | "sending" | "active" | "paused" | "completed" | "cancelled" | "archived";
export type EmCampaign = {
  id: string; name: string; goal: string; subject: string; subjectB: string; preheader: string; offerType: string; productId: string | null;
  offer: { on?: boolean; title?: string; benefit?: string }; audience: EmAudience; delivery: EmDelivery; options: Partial<EmOptions>;
  status: EmCampaignStatus; slug: string; sendAt: string | null; nextRunAt: string | null; runCount: number; audienceCount: number;
  thumbnailUrl: string | null; createdByName: string; createdAt: string; updatedAt: string; launchedAt: string | null; completedAt: string | null;
  archivedFrom: string | null; design?: EmailDesign | null; stats: EmStats; audienceLabel?: string;
  /** Coupons & Offers: the offer this email carries. */
  offerId?: string | null;
};
export type EmKpi = { value: number; change: number | null };
export type EmOverview = {
  nowMs: number;
  sender: { ready: boolean; reason?: string; fromName: string; fromEmail: string };
  formEmailOn: boolean;
  health: { grade: "good" | "fair" | "poor"; percent: number; sent: number; failed: number } | null;
  kpis: {
    subscribers: EmKpi; activeCustomers: EmKpi; repeatCustomers: EmKpi;
    frequency: { value: number; before: number }; ltv: EmKpi; retention: { value: number; changePp: number | null };
  };
  trend: Array<{ key: string; label: string; ltv: number; retention: number }>;
  ltv: { value: number; change: number | null; aov: number; frequency: number; ageMonths: number };
  funnel: { total: number; engaged: number; repeat: number; highValue: number };
  segments: Array<{ key: string; name: string; icon: string; count: number; customers: number }>;
  automations: Array<{ key: string; name: string; hint: string; state: "active" | "paused" | "off" | "unavailable" }>;
  topAutomations: Array<{ id: string; name: string; status: string; customers: number; trigger: string | null }>;
  recent: EmCampaign[];
  scheduledToday: Array<{ id: string; name: string; at: string; audienceLabel: string }>;
};
export type EmEngagement = "high" | "medium" | "low" | "none";
export type EmSegment = {
  id: string; name: string; description: string; icon: string; kind: "auto" | "fixed"; match: "all" | "any"; conditions: EmCondition[];
  excludeOn: boolean; exclude: EmCondition[];
  contactIds: string[]; status: "active" | "paused" | "archived"; builtIn: string | null; createdAt: string; updatedAt: string; createdByName: string;
  size: number; customers: number; contacts: number; subscribed: number; unsubscribed: number; percent: number; growth: number | null;
  engagement: EmEngagement; isList: boolean;
};
export type EmTag = {
  id: string; name: string; kind: "system" | "custom"; color: string; icon: string; description: string; match: "all" | "any"; conditions: EmCondition[];
  status: "active" | "archived"; builtIn: string | null; createdAt: string; updatedAt: string; contacts: number; percent: number;
};
export type EmField = {
  id: string; key: string; name: string; type: "text" | "number" | "date" | "dropdown" | "multi"; options: string[]; description: string; required: boolean; useInForms: boolean;
  status: "active" | "inactive"; systemKey: string | null; icon: string; createdAt: string; updatedAt: string; filled: number; filledPercent: number;
};
export type EmAudiencePage = {
  kpis: {
    total: EmKpi; subscribed: EmKpi & { percent: number }; unsubscribed: { value: number; percent: number };
    engaged: { value: number; percent: number }; vip: { value: number; percent: number };
  };
  counts: { all: number; subscribed: number; unsubscribed: number; bounced: number };
  segments: EmSegment[];
  lists: EmSegment[];
  tags: EmTag[];
  fields: EmField[];
  donut: { total: number; slices: Array<{ label: string; count: number; percent: number }> };
  insights: {
    topSegment: { name: string; size: number } | null; fastestGrowing: { name: string; growth: number | null } | null;
    engagementRate: number | null; nextBest: { name: string; size: number; customers: number } | null;
  };
  customersWithoutEmail: number;
};
export type EmContact = {
  id: string; email: string; name: string; phone: string | null; source: string; status: string; joinedAt: string;
  orders: number; spent: number; lastPurchaseAt: string | null; lastOpenedAt: string | null; lastActivityAt: string | null; state: string;
  engagement: EmEngagement; segments: string[]; lists: string[]; tags: string[]; fields: Array<{ key: string; value: unknown }>; system: Array<{ key: string; value: string }>;
};
export type EmConditionField = { field: string; group: string; label: string; ops: Array<{ op: string; label: string }>; value: "product" | "number" | "days" | "money" | "percent" | "state" | "source" | "none" | "status" | "tag" | "channel" | "quiet"; unit?: string };
export type EmDesignerProduct = { id: string; name: string; image: string; priceMin: number | null; priceMax: number | null; links: Array<{ label: string; url: string }> };
export type EmDesigner = {
  products: EmDesignerProduct[];
  reviews: Array<{ id: string; quote: string; name: string; productName: string; rating: number | null }>;
  saved: Array<{ id: string; kind: "block" | "template"; name: string; content: EmailBlock | EmailDesign; createdByName: string; createdAt: string }>;
  sender: { ready: boolean; reason?: string; fromName: string; fromEmail: string };
  /** The logo every email shows. */
  brand?: { name: string; logoUrl: string | null };
  settings: { dailyLimit: number; footerNote: string; whatsapp?: string };
  segments: Array<{ id: string; name: string; kind: "auto" | "fixed"; status: string; icon: string; list: boolean; builtIn?: string | null }>;
  tags: Array<{ id: string; name: string; kind: "system" | "custom"; color: string; icon: string }>;
  fields: Array<{ id: string; key: string; name: string; type: string; options: string[]; system: boolean }>;
  states: string[];
  conditionFields: EmConditionField[];
  quickSegments: Array<{ key: string; name: string; hint: string; icon: string; rule: { match: "all" | "any"; conditions: EmCondition[] } }>;
  journeyStages: Array<{ key: string; name: string; hint: string }>;
  presets: Array<{ key: string; name: string; hint: string; trigger: "delivered" | "ordered" | "cart" | "inactive"; delayHours: number; inactiveDays?: number; exit: "none" | "purchased"; goal: string }>;
  userEmail: string;
  /** Coupons & Offers an email can carry (running or about to start). */
  offers: Array<{ id: string; name: string; code: string; benefitText: string; state: "live" | "scheduled"; endsAt: string | null }>;
};
export type EmImports = {
  imports: Array<{ id: string; source: "csv" | "paste" | "device" | "manual"; details: string; contacts: number; added: number; updated: number; duplicates: number; invalid: number; status: string; listId: string | null; createdAt: string; createdByName: string }>;
  settings: { autoSync: boolean; defaultListId: string | null; updateExisting: boolean };
  orderForm: { on: boolean; lastSyncAt: string | null; lastContactAt: string | null; contacts: number };
};
export type EmSegmentPreview = {
  size: number; contacts: number; customers: number; withoutEmail: number; totalAudience: number; percentOfAudience: number;
  avgOrders: number; avgOrderValue: number; totalValue: number;
};
export type EmPreview = {
  recipients: number; matched: number; optedOut: number; withoutEmail: number;
  insights: { total: number; percentOfAll: number; avgOrderValue: number; avgFrequency: number; avgDaysSinceLast: number | null };
  breakdown: Array<{ label: string; percent: number }>;
};
export type EmPlanning = {
  estimate: { open: { low: number; high: number }; click: { low: number; high: number }; conversion: { low: number; high: number }; revenue: { low: number; high: number } } | null;
  pastCampaigns: number;
  sendWindow: { startHour: number; endHour: number; share: number } | null;
};
export type EmCampaignInput = {
  name: string; goal: string; subject: string; subjectB: string; preheader: string; offerType: string; productId: string | null;
  offer: { on: boolean; title: string; benefit: string }; audience: EmAudience; design: EmailDesign; delivery: EmDelivery; options: EmOptions; thumbnailUrl: string | null;
  offerId: string | null;
  /** The template it started from ("starter:<key>" or "saved:<id>"). */
  templateKey?: string | null;
};
export type EmReport = {
  campaign: EmCampaign;
  links: Array<{ label: string; url: string; clicks: number }>;
  sends: Array<{ email: string; name: string; kind: string; runNo: number; variant: string; status: string; error: string | null; sentAt: string | null; openedAt: string | null; clickedAt: string | null; opens: number; clicks: number; orderId: string | null; unsubscribedAt: string | null }>;
  orders: Array<{ id: string; customer: string; amount: number; status: string; createdAt: string }>;
};

const EM = "/api/email-marketing";
// Email Marketing › Audience Health (Bright's 7 designs, 8 Nov 2026).
export type EmHealthChange = { value: number | null; change: number | null };
export type EmHealthSegment = {
  id: string; name: string; icon: string; kind: "auto" | "fixed"; audience: number; contacts: number; growth: number | null; sent: number;
  openRate: number | null; clickRate: number | null; engagement: "high" | "good" | "low" | "none"; health: "healthy" | "at_risk" | "unhealthy"; usedByCampaign: boolean;
};
export type EmHealthCampaign = {
  id: string; name: string; thumbnailUrl: string | null; goal: string; status: string; audienceLabel: string; sent: number; openRate: number | null; clickRate: number | null;
  conversions: number; delivered: number; deliveredRate: number | null; spamRate: number | null; bounceRate: number | null;
};
export type EmHealthIssue = { id: string; key: string; title: string; area: "quality" | "engagement" | "deliverability" | "growth" | "segments"; severity: "critical" | "high" | "medium" | "low"; action: string; detectedAt: string };
export type EmHealthGrade = "Excellent" | "Good" | "Fair" | "Poor" | null;
export type EmHealth = {
  nowMs: number;
  range: { from: string; to: string };
  sender: { ready: boolean; reason: string | null; fromEmail: string };
  bounceReports: { on: boolean; since: string | null };
  auth: { domain: string; spf: "verified" | "missing" | "other"; dkim: "verified" | "missing"; dmarc: "enforced" | "monitoring" | "missing"; checkedAt: string } | null;
  overview: {
    kpis: { total: { value: number; change: number | null }; quality: EmHealthChange; deliverability: EmHealthChange; engagement: EmHealthChange; atRisk: { value: number; percent: number | null } };
    score: number | null; grade: EmHealthGrade;
    checks: Array<{ label: string; value: number | null; good: boolean; lowIsGood?: boolean }>;
    trend: Array<{ day: string; value: number | null }>;
    breakdown: { total: number; valid: number; bounced: number; unsubscribed: number; duplicate: number; other: number; qualityPercent: number | null };
    engagement: { openRate: number | null; openChange: number | null; clickRate: number | null; clickChange: number | null; repeatPurchaseRate: number | null; active: number; activePercent: number | null };
    atRisk: { total: number; percent: number | null; quiet: number; bounced: number; unsubscribedRecently: number };
  };
  quality: {
    kpis: { total: number; valid: number; bounced: number; duplicate: number; unsubscribed: number; other: number; percent: number | null };
    trend: Array<{ day: string; value: number | null }>;
    sources: Array<{ label: string; kind: string; total: number; valid: number; bounced: number; duplicate: number; unsubscribed: number; qualityRate: number | null; status: string }>;
  };
  engagement: {
    kpis: {
      sent: number; people: number; opened: number; clicked: number; openRate: number | null; clickRate: number | null; repeatEngagement: number | null; reengaged: number;
      active: number; activePercent: number | null; inactive: number; inactivePercent: number | null; openChange: number | null; clickChange: number | null; repeatChange: number | null;
    };
    trend: Array<{ day: string; sent: number; openRate: number | null; clickRate: number | null }>;
    segments: EmHealthSegment[];
    campaigns: EmHealthCampaign[];
  };
  deliverability: {
    kpis: {
      tried: number; accepted: number; delivered: number; failed: number; bounced: number; hard: number; spam: number;
      deliveredRate: number | null; failedRate: number | null; bounceRate: number | null; spamRate: number | null;
      deliveredChange: number | null; bounceChange: number | null; spamChange: number | null; failedChange: number | null;
    };
    score: number | null; grade: EmHealthGrade;
    trend: Array<{ day: string; sent: number; value: number | null }>;
    listReputation: "Excellent" | "Good" | "Fair" | "Poor" | null;
    campaigns: EmHealthCampaign[];
  };
  growth: {
    kpis: {
      total: number; added: number; addedChange: number | null; net: number; netChange: number | null; churned: number; churnRate: number | null; churnChange: number | null;
      retentionRate: number | null; retentionChange: number | null; ltv: number | null; ltvChange: number | null;
    };
    series: Array<{ day: string; total: number; added: number; churned: number; churnRate: number | null }>;
    summary: Array<{ key: string; label: string; now: number | null; before: number | null; goodWhenUp: boolean; percent?: boolean }>;
    cohorts: Array<{ month: string; label: string; size: number; cells: Array<number | null> }>;
    value: {
      aov: number | null; aovBefore: number | null; frequency: number | null; frequencyBefore: number | null; ltv: number | null; ltvBefore: number | null;
      repeatRate: number | null; repeatRateBefore: number | null; orders: number;
    };
  };
  segments: {
    kpis: { total: number; healthy: number; atRisk: number; unhealthy: number; inSegments: number };
    healthPercent: number | null; grade: EmHealthGrade;
    trend: Array<{ day: string; healthy: number | null; atRisk: number | null; unhealthy: number | null }>;
    rows: EmHealthSegment[];
    checks: { valid: number; duplicate: number; bounced: number; unsubscribed: number; total: number; hygiene: number | null };
  };
  issues: {
    open: EmHealthIssue[];
    counts: { open: number; openBefore: number; critical: number; high: number; medium: number; low: number; resolved30: number; total: number; resolutionRate: number | null; avgHoursToFix: number | null };
    trend: Array<{ day: string; open: number }>;
    byArea: Array<{ area: EmHealthIssue["area"]; count: number }>;
  };
};
export type EmCleaningPlan = { neverOpened: number; duplicates: number; bounced: number };

// Email Marketing › Automations (Bright's designs 50, 51 and steps 2-4, 8 Nov 2026).
export type EmTriggerKind = "order_delivered" | "order_placed" | "cart_abandoned" | "new_subscriber" | "inactive" | "date_field" | "vip" | "reorder" | "went_quiet" | "in_segment";
export type EmQuietReason = "unreachable" | "not_ready" | "let_down" | "said_no" | "other";
export type EmTrigger = { kind: EmTriggerKind; productId?: string | null; cartMinutes?: number; inactiveDays?: number; fieldKey?: string; vipOrders?: number; reorderDays?: number; quietDays?: number; quietReasons?: EmQuietReason[]; segmentId?: string; rank?: number };
export type EmCheckKind = "placed_order" | "delivered_order" | "opened_last" | "clicked_last" | "left_review" | "in_segment" | "has_tag";
export type EmCheck = { kind: EmCheckKind; segmentId?: string; tagId?: string };
export type EmFlowEmail = { subject: string; preheader: string; design: EmailDesign | null; productId: string | null; thumbnailUrl: string | null; offerId?: string | null };
export type EmFlowNode =
  | { id: string; type: "wait"; amount: number; unit: "hours" | "days" }
  | { id: string; type: "email"; name: string; email: EmFlowEmail; campaignId?: string | null }
  | { id: string; type: "condition"; name: string; check: EmCheck; yes: EmFlowNode[]; no: EmFlowNode[] }
  | { id: string; type: "tag"; action: "add" | "remove"; tagId: string; tagName: string }
  | { id: string; type: "list"; listId: string; listName: string }
  | { id: string; type: "exit" };
export type EmWorkflow = { nodes: EmFlowNode[] };
export type EmAutomationSettings = {
  reentry: boolean; reentryDays: number; frequency: "per_event" | "max_2" | "max_3" | "unlimited"; priority: "low" | "normal" | "high";
  exit: { onUnsubscribe: boolean; onPurchase: boolean; afterDays: number | null };
  sendWindow: { on: boolean; from: number; to: number; days: number[] };
  utm: boolean; track: boolean; replyTo: string; payday?: boolean;
};
export type EmAutomation = {
  id: string; name: string; description: string; template: string | null; goal: string; trigger: EmTrigger; audience: EmAudience;
  enrollment: { on: boolean; match: "all" | "any"; conditions: EmCondition[] }; settings: EmAutomationSettings; workflow: EmWorkflow;
  status: "draft" | "active" | "paused" | "archived"; launchedAt: string | null; pausedAt: string | null; createdAt: string; updatedAt: string; createdByName: string;
  /** Customer Journey's grouping (design 53). */
  stage: EmStage;
};
export type EmStage = "acquisition" | "nurture" | "conversion" | "retention" | "winback" | "post_purchase";
export type EmAutomationRow = EmAutomation & {
  emails: number; durationDays: number; audienceLabel: string; audienceCount: number; reached: number; activeRuns: number; sent: number;
  conversion: number | null; revenue: number; conversionChangePp: number | null;
};
export type EmAutomationsPage = {
  kpis: {
    active: number; sent: { value: number; change: number | null }; reached: { value: number; change: number | null };
    conversion: { value: number | null; changePp: number | null }; revenue: { value: number; change: number | null };
  };
  automations: EmAutomationRow[];
  /** Customer Journey (design 53): who is in a flow, engagement and orders over the last 30 days. */
  journey: {
    inFlow: { value: number; change: number | null };
    engaged: { value: number; percent: number | null };
    conversions: { value: number; percent: number | null };
    daily: Array<{ day: string; sent: number; conversions: number; revenue: number }>;
  };
};
export type EmAutomationInput = Pick<EmAutomation, "name" | "description" | "template" | "goal" | "trigger" | "audience" | "enrollment" | "settings" | "workflow" | "stage"> & { launch: boolean };
export type EmPlainSide = { sent: number; opened: number; clicked: number };
export type EmPlainTest = { designed: EmPlainSide; plain: EmPlainSide; verdict: { kind: "too_early" | "plain" | "designed" | "tie"; measure: "clicks" | "opens"; text: string } };
export type EmAutomationReport = {
  automation: EmAutomation;
  runs: { total: number; active: number; completed: number; exited: number };
  exitReasons: Array<{ reason: string; count: number }>;
  emails: Array<{ stepId: string; name: string; subject: string; sent: number; waiting: number; openRate: number | null; clickRate: number | null; orders: number; revenue: number; repOrders?: number; repRevenue?: number; unsubscribed: number; plainTest?: EmPlainTest }>;
  /** Designed vs plain one-link note, the whole flow (21 Nov 2026). */
  plainTest?: EmPlainTest;
  recent: Array<{ email: string; name: string; status: string; exitReason: string | null; enteredAt: string; finishedAt: string | null; nextAt: string | null; step: string | null; stepName: string | null }>;
};

// Email Marketing › Coupons & Offers (Bright's design 54, 8 Nov 2026).
export type EmOfferType = "discount" | "fixed" | "flash" | "loyalty";
export type EmOffer = {
  id: string; name: string; description: string; type: EmOfferType; benefit: "percent" | "fixed"; value: number; code: string; minOrder: number;
  productIds: string[]; minDelivered: number; startsAt: string | null; endsAt: string | null; usageLimit: number | null; perCustomerLimit: number;
  status: "draft" | "active" | "paused" | "archived"; createdAt: string; updatedAt: string; createdByName: string;
};
export type EmOfferRow = EmOffer & {
  state: "draft" | "live" | "scheduled" | "expired" | "paused" | "archived"; benefitText: string; redemptions: number; revenue: number; allTime: number;
  imageUrl: string | null; productNames: string[];
};
export type EmOffersPage = {
  kpis: {
    active: { value: number; change: number | null }; redemptions: { value: number; change: number | null }; customers: { value: number; change: number | null };
    revenue: { value: number; change: number | null }; lift: { value: number | null; changePp: number | null };
  };
  byType: Array<{ type: EmOfferType; revenue: number }>;
  expired: number;
  offers: EmOfferRow[];
};
export type EmOfferInput = Pick<EmOffer, "name" | "description" | "type" | "benefit" | "value" | "code" | "minOrder" | "productIds" | "minDelivered" | "startsAt" | "endsAt" | "usageLimit" | "perCustomerLimit"> & { status: "draft" | "active" };
export type EmOfferUsageRow = { at: string; offer: string; code: string; orderId: string; customer: string; phone: string; status: string; before: number; discount: number; paid: number };

// Email Marketing › Templates (Bright's design, 8 Nov 2026).
export type EmTemplateType = "promotional" | "retention" | "transactional" | "announcement";
export type EmTemplate = {
  id: string; name: string; design: EmailDesign; category: string; description: string; templateType: EmTemplateType; visibility: "team" | "private";
  subject: string; preheader: string; status: "draft" | "ready"; createdBy: string | null; createdByName: string; createdAt: string; updatedAt: string;
};
export type EmTemplateInput = Pick<EmTemplate, "name" | "category" | "description" | "templateType" | "visibility" | "subject" | "preheader" | "status" | "design">;

// Email Marketing › Loyalty & Rewards (Bright's design 55, 8 Nov 2026).
export type EmLoyaltyLevel = { key: string; name: string; minSpend: number; multiplier: number; welcomeVoucher: number; monthlyVoucher: number; perks: string[] };
export type EmLoyaltyProgram = {
  id: string; type: "points" | "tier"; name: string; description: string; status: "draft" | "active" | "paused" | "archived"; state: "draft" | "live" | "paused" | "archived" | "ended";
  startsAt: string | null; endsAt: string | null; rate: number; productIds: string[]; levels: EmLoyaltyLevel[];
  members: number; redemptions: number; revenue: number; revenueChange: number | null; used: boolean;
};
export type EmLoyaltyVoucher = { kind: "reward" | "welcome" | "monthly"; value: number; points: number; label: string };
export type EmLoyaltyMember = {
  key: string; name: string; phone: string; levelKey: string; levelName: string; delivered: number; spend: number; balance: number; earned: number; spent: number; adjusted: number;
  voucher: EmLoyaltyVoucher | null; vouchers: number; firstAt: string; lastAt: string;
};
export type EmLoyaltyReward = { id: string; name: string; points: number; value: number; status: "active" | "paused" | "archived"; used: number; allTime: number; canAfford: number };
type Kpi = { value: number; change: number | null };
export type EmLoyaltyPage = {
  live: { points: boolean; tier: boolean };
  kpis: { members: Kpi; active: Kpi & { percent: number | null }; pointsIssued: Kpi; redeemed: Kpi; repeatRate: { value: number | null; changePp: number | null } };
  programs: EmLoyaltyProgram[];
  levels: Array<EmLoyaltyLevel & { members: number; spendText: string; lines: string[] }>;
  impact: { revenue: Kpi; repeatRate: { value: number | null; changePp: number | null }; monthly: Array<{ month: string; revenue: number }> };
  rewards: EmLoyaltyReward[];
  settings: { minOrder: number };
  analytics: {
    months: Array<{ month: string; issued: number; used: number; repeatRate: number | null; voucherNaira: number }>;
    top: EmLoyaltyMember[]; outstanding: number; withVoucher: number;
  };
};
export type EmLoyaltyLedgerRow = {
  id: string; at: string; kind: "earned" | "used" | "added" | "removed"; key: string; name: string; phone: string; points: number; discount: number; orderId: string | null; note: string; counted: boolean;
};
export type EmLoyaltyProgramInput = {
  type: "points" | "tier"; name: string; description: string; rate: number; productIds: string[]; levels: EmLoyaltyLevel[]; endsAt: string | null; status: "draft" | "active";
};
export type EmLoyaltyRewardInput = { name: string; points: number; value: number; status: "active" | "paused" };
const qs = (params: Record<string, string | number | boolean | undefined>) =>
  Object.entries(params).filter(([, value]) => value !== undefined && value !== "" && value !== false).map(([key, value]) => `${key}=${encodeURIComponent(value === true ? "1" : String(value))}`).join("&");

export const emailMarketingApi = {
  overview: () => get<EmOverview>(`${EM}/overview`),
  audience: () => get<EmAudiencePage>(`${EM}/audience`),
  contacts: () => get<{ contacts: EmContact[] }>(`${EM}/contacts`),
  addContact: (body: { email: string; name?: string; phone?: string; consent: true }) => post<{ added: number }>(`${EM}/contacts`, body),
  imports: () => get<EmImports>(`${EM}/imports`),
  importContacts: (body: { rows: Array<{ email: string; name?: string; phone?: string; fields?: Record<string, string> }>; consent: true; listName?: string; source?: "csv" | "paste" | "device"; details?: string }) =>
    post<{ added: number; updated: number; alreadyOnList: number; invalid: number; listId: string | null }>(`${EM}/contacts/import`, body),
  unsubscribe: (id: string) => post<{ ok: boolean }>(`${EM}/contacts/${encodeURIComponent(id)}/unsubscribe`, {}),
  removeContact: (id: string) => del<{ ok: boolean }>(`${EM}/contacts/${encodeURIComponent(id)}`),
  updateContact: (id: string, body: { name?: string; phone?: string; fields?: Record<string, unknown>; tags?: string[] }) => patch<{ ok: boolean }>(`${EM}/contacts/${encodeURIComponent(id)}`, body),
  segmentPreview: (body: { match: "all" | "any"; conditions: EmCondition[]; excludeOn?: boolean; exclude?: EmCondition[] }) => post<EmSegmentPreview>(`${EM}/segments/preview`, body),
  createSegment: (body: { name: string; description?: string; icon?: string; kind?: "auto" | "fixed"; match: "all" | "any"; conditions: EmCondition[]; excludeOn?: boolean; exclude?: EmCondition[] }) => post<{ id: string }>(`${EM}/segments`, body),
  updateSegment: (id: string, body: Partial<{ name: string; description: string; icon: string; match: "all" | "any"; conditions: EmCondition[]; excludeOn: boolean; exclude: EmCondition[]; status: "active" | "paused" | "archived" }>) =>
    patch<{ ok: boolean }>(`${EM}/segments/${encodeURIComponent(id)}`, body),
  createTag: (body: { name: string; color?: string; icon?: string; description?: string }) => post<{ id: string }>(`${EM}/tags`, body),
  updateTag: (id: string, body: Partial<{ name: string; color: string; icon: string; description: string; status: "active" | "archived" }>) => patch<{ ok: boolean }>(`${EM}/tags/${encodeURIComponent(id)}`, body),
  deleteTag: (id: string) => del<{ ok: boolean }>(`${EM}/tags/${encodeURIComponent(id)}`),
  tagContacts: (id: string, contactIds: string[], add: boolean) => post<{ ok: boolean }>(`${EM}/tags/${encodeURIComponent(id)}/contacts`, { contactIds, add }),
  createField: (body: { name: string; type: string; options?: string[]; description?: string; required?: boolean; useInForms?: boolean; icon?: string }) => post<{ id: string }>(`${EM}/fields`, body),
  updateField: (id: string, body: Partial<{ name: string; options: string[]; description: string; required: boolean; useInForms: boolean; status: "active" | "inactive"; icon: string }>) => patch<{ ok: boolean }>(`${EM}/fields/${encodeURIComponent(id)}`, body),
  deleteField: (id: string) => del<{ ok: boolean }>(`${EM}/fields/${encodeURIComponent(id)}`),
  deleteSegment: (id: string) => del<{ ok: boolean }>(`${EM}/segments/${encodeURIComponent(id)}`),
  storePicks: (mode: string, count: number, product?: string) => get<{ items: Array<{ name: string; price: number; wasPrice: number | null; image: string; url: string }> }>(`${EM}/store-picks?mode=${encodeURIComponent(mode)}&count=${count}&product=${encodeURIComponent(product ?? "")}`),
  designer: async () => {
    const designer = await get<EmDesigner>(`${EM}/designer`);
    if (designer.brand) setEmailBrand(designer.brand);
    return designer;
  },
  audiencePreview: (audience: EmAudience) => post<EmPreview>(`${EM}/audience-preview`, { audience }),
  planning: (audience: number) => get<EmPlanning>(`${EM}/planning?audience=${audience}`),
  uploadPicture: (dataUrl: string) => post<{ url: string }>(`${EM}/pictures`, { dataUrl }),
  saveItem: (body: { kind: "block" | "template"; name: string; content: unknown }) => post<{ id: string }>(`${EM}/saved`, body),
  deleteItem: (id: string) => del<{ ok: boolean }>(`${EM}/saved/${encodeURIComponent(id)}`),
  checkLinks: (urls: string[]) => post<{ results: Array<{ url: string; ok: boolean; status: number | null; reason: string }> }>(`${EM}/check-links`, { urls }),
  campaigns: () => get<{ campaigns: EmCampaign[] }>(`${EM}/campaigns`),
  campaign: (id: string) => get<{ campaign: EmCampaign }>(`${EM}/campaigns/${encodeURIComponent(id)}`),
  createCampaign: (body: EmCampaignInput) => post<{ id: string }>(`${EM}/campaigns`, body),
  updateCampaign: (id: string, body: EmCampaignInput) => patch<{ ok: boolean }>(`${EM}/campaigns/${encodeURIComponent(id)}`, body),
  duplicateCampaign: (id: string) => post<{ id: string }>(`${EM}/campaigns/${encodeURIComponent(id)}/duplicate`, {}),
  deleteCampaign: (id: string) => del<{ ok: boolean }>(`${EM}/campaigns/${encodeURIComponent(id)}`),
  launch: (id: string, sendNow: boolean) => post<{ ok: boolean; status: string }>(`${EM}/campaigns/${encodeURIComponent(id)}/launch`, { sendNow }),
  act: (id: string, action: "pause" | "resume" | "cancel" | "archive" | "unarchive") => post<{ ok: boolean; status: string }>(`${EM}/campaigns/${encodeURIComponent(id)}/${action}`, {}),
  sendTest: (id: string, emails: string[]) => post<{ results: Array<{ email: string; ok: boolean; error?: string }> }>(`${EM}/campaigns/${encodeURIComponent(id)}/test`, { emails }),
  report: (id: string) => get<EmReport>(`${EM}/campaigns/${encodeURIComponent(id)}/report`),
  settings: () => get<{ dailyLimit: number; footerNote: string; fromName?: string; replyTo?: string; whatsapp?: string; sender: { ready: boolean; reason?: string; fromName: string; fromEmail: string } }>(`${EM}/settings`),
  saveSettings: (body: { dailyLimit?: number; footerNote?: string; fromName?: string; replyTo?: string; whatsapp?: string; autoSync?: boolean; defaultListId?: string | null; updateExisting?: boolean }) => patch<{ ok: boolean }>(`${EM}/settings`, body),
  health: (range: { from: string; to: string }) => get<EmHealth>(`${EM}/health?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
  cleaningPlan: () => get<EmCleaningPlan>(`${EM}/health/cleaning`),
  cleanList: (body: { neverOpened: boolean; duplicates: boolean; bounced: boolean }) => post<EmCleaningPlan>(`${EM}/health/clean`, body),
  enableBounceReports: () => post<{ on: boolean; skipped: string[] }>(`${EM}/health/bounce-reports`, {}),
  automations: () => get<EmAutomationsPage>(`${EM}/automations`),
  autopilotSales: () => get<{ sales: Array<{ productId: string; orders: number }> }>(`${EM}/autopilot/sales`),
  automation: (id: string) => get<{ automation: EmAutomation }>(`${EM}/automations/${encodeURIComponent(id)}`),
  automationReport: (id: string) => get<EmAutomationReport>(`${EM}/automations/${encodeURIComponent(id)}/report`),
  createAutomation: (body: EmAutomationInput) => post<{ id: string }>(`${EM}/automations`, body),
  updateAutomation: (id: string, body: EmAutomationInput) => patch<{ id: string }>(`${EM}/automations/${encodeURIComponent(id)}`, body),
  automationAction: (id: string, action: "launch" | "pause" | "resume" | "archive" | "unarchive") => post<{ ok: boolean }>(`${EM}/automations/${encodeURIComponent(id)}/${action}`, {}),
  duplicateAutomation: (id: string) => post<{ id: string }>(`${EM}/automations/${encodeURIComponent(id)}/duplicate`, {}),
  deleteAutomation: (id: string) => del<{ ok: boolean }>(`${EM}/automations/${encodeURIComponent(id)}`),
  testAutomationEmails: (body: { emails: string[]; workflow: EmWorkflow }) => post<{ results: Array<{ step: string; email: string; ok: boolean; error?: string }> }>(`${EM}/automations/test-emails`, body),
  offers: (range: { from: string; to: string }) => get<EmOffersPage>(`${EM}/offers?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
  offerUsage: (range: { from: string; to: string }) => get<{ rows: EmOfferUsageRow[] }>(`${EM}/offers/usage?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
  createOffer: (body: EmOfferInput) => post<{ id: string }>(`${EM}/offers`, body),
  updateOffer: (id: string, body: EmOfferInput) => patch<{ id: string }>(`${EM}/offers/${encodeURIComponent(id)}`, body),
  offerAction: (id: string, action: "launch" | "pause" | "resume" | "archive" | "unarchive") => post<{ ok: boolean }>(`${EM}/offers/${encodeURIComponent(id)}/${action}`, {}),
  deleteOffer: (id: string) => del<{ ok: boolean }>(`${EM}/offers/${encodeURIComponent(id)}`),
  loyalty: (range: { from: string; to: string }) => get<EmLoyaltyPage>(`${EM}/loyalty?${qs({ from: range.from, to: range.to })}`),
  loyaltyMembers: (q: { query?: string; level?: string; voucher?: boolean; sort?: string; page?: number; all?: boolean }) =>
    get<{ total: number; page: number; pages: number; rows: EmLoyaltyMember[]; levels: Array<{ key: string; name: string; members: number }> }>(`${EM}/loyalty/members?${qs(q)}`),
  loyaltyMember: (key: string) =>
    get<{ member: EmLoyaltyMember & { next: { name: string; gap: number } | null; options: EmLoyaltyVoucher[] }; orders: Array<{ id: string; amount: number; deliveredAt: string }>; ledger: EmLoyaltyLedgerRow[] }>(`${EM}/loyalty/members/${encodeURIComponent(key)}`),
  loyaltyTransactions: (q: { from: string; to: string; kind?: string; query?: string; page?: number; all?: boolean }) =>
    get<{ summary: { earned: number; used: number; givenBack: number; adjusted: number }; total: number; page: number; pages: number; rows: EmLoyaltyLedgerRow[] }>(`${EM}/loyalty/transactions?${qs(q)}`),
  createLoyaltyProgram: (body: EmLoyaltyProgramInput) => post<{ id: string }>(`${EM}/loyalty/programs`, body),
  updateLoyaltyProgram: (id: string, body: EmLoyaltyProgramInput) => patch<{ id: string }>(`${EM}/loyalty/programs/${encodeURIComponent(id)}`, body),
  loyaltyProgramAction: (id: string, action: "launch" | "pause" | "resume" | "archive" | "unarchive") => post<{ ok: boolean }>(`${EM}/loyalty/programs/${encodeURIComponent(id)}/${action}`, {}),
  deleteLoyaltyProgram: (id: string) => del<{ ok: boolean }>(`${EM}/loyalty/programs/${encodeURIComponent(id)}`),
  createLoyaltyReward: (body: EmLoyaltyRewardInput) => post<{ id: string }>(`${EM}/loyalty/rewards`, body),
  updateLoyaltyReward: (id: string, body: EmLoyaltyRewardInput) => patch<{ id: string }>(`${EM}/loyalty/rewards/${encodeURIComponent(id)}`, body),
  loyaltyRewardAction: (id: string, action: "pause" | "resume" | "archive" | "unarchive") => post<{ ok: boolean }>(`${EM}/loyalty/rewards/${encodeURIComponent(id)}/${action}`, {}),
  deleteLoyaltyReward: (id: string) => del<{ ok: boolean }>(`${EM}/loyalty/rewards/${encodeURIComponent(id)}`),
  saveLoyaltySettings: (body: { minOrder: number }) => patch<{ ok: boolean }>(`${EM}/loyalty/settings`, body),
  adjustLoyaltyPoints: (body: { key: string; points: number; reason: string }) => post<{ ok: boolean }>(`${EM}/loyalty/adjust`, body),
  templates: () => get<{ saved: EmTemplate[]; usage: Array<{ key: string; count: number }> }>(`${EM}/templates`),
  createTemplate: (body: EmTemplateInput) => post<{ id: string }>(`${EM}/templates`, body),
  updateTemplate: (id: string, body: EmTemplateInput) => patch<{ id: string }>(`${EM}/templates/${encodeURIComponent(id)}`, body),
  deleteTemplate: (id: string) => del<{ ok: boolean }>(`${EM}/templates/${encodeURIComponent(id)}`)
};

// ── Social Leads Inbox (Bright, 12 Nov 2026) ─────────────────────────────
export type SlPlatform = "facebook" | "instagram" | "messenger";
export type SlChange = { value: number | null; change: number | null; unit: "%" | "pp" };
export type SlLeadRow = {
  id: string; ref: string; name: string; profilePic: string | null; platform: SlPlatform; status: string; chip: string; hot: boolean; score: number;
  productId: string | null; product: string | null; productImage?: string | null; preview: string | null; lastMessageAt: string | null; unread: number;
  awaitingSince: string | null; slaStage: string | null; followUpAt: string | null; followUpNote: string | null; orderId: string | null;
  assignedTo: string | null; assignedName: string | null; assignedAvatar: string | null; createdAt: string; campaign: string | null; source: string | null;
  phone: string | null; state: string | null; lostReason: string | null; convertedAt: string | null; manual: boolean;
};
export type SlMessage = { id: string; direction: "in" | "out" | "bot" | "note" | "system"; kind: "text" | "image" | "product" | "comment" | "event"; body: string; payload: any; senderName: string | null; status: "ok" | "sending" | "failed"; error: string | null; createdAt: string };
export type SlTemplate = { id: string; title: string; body: string; category: string; kind: "template" | "quick"; updatedAt: string | null };
export type SlHeader = {
  connection: { manychat: boolean; pageName: string | null; facebook: boolean; instagram: boolean; lastEventAt: string | null };
  counts: { inbox: number; followUpsDue: number };
  prefs: { inboxName: string; templates: SlTemplate[]; allowRepResumeBot: boolean };
  me: { id: string; role: string; leadership: boolean };
};
export type SlRep = {
  id: string; name: string; avatar: string | null; assigned: number; engaged: number; qualified: number; orders: number; delivered: number; conversion: number | null; deliveryRate: number | null;
  aov: number | null; upsells: number; upsellRate: number | null; revenue: number; avgResponseSeconds: number | null; open: number; lost: number; overdue: number;
  sources: Record<SlPlatform, number>; followUps: { done: number; scheduled: number; overdue: number }; products: Array<{ name: string; count: number }>; responseBuckets: number[];
};
export type SlStats = {
  filters: { range: string; from: string | null; to: string; days: number; source: string; product: string; rep: string };
  cards: Record<"total" | "captured" | "engaged" | "assigned" | "qualified" | "orders" | "delivered" | "revenue" | "aov" | "conversion" | "deliveryRate" | "upsellRate" | "avgResponseSeconds" | "resolved" | "active" | "avgResolutionSeconds", SlChange>;
  funnel: { captured: number; engaged: number; qualified: number; orders: number; delivered: number; assigned: number };
  days: Array<{ day: string; leads: number; engaged: number; orders: number; delivered: number }>;
  sources: Array<{ key: SlPlatform; count: number }>;
  products: Array<{ id: string | null; name: string; image: string | null; leads: number; engaged: number; orders: number; delivered: number; revenue: number; conversion: number | null; pct: number | null }>;
  convertedByProduct: Array<{ name: string; image: string | null; count: number; pct: number | null }>;
  responseTimes: Array<{ label: string; count: number }>;
  reps: SlRep[]; unassigned: number; activeReps: number;
  statusBreakdown: Array<{ key: string; label: string; count: number; pct: number | null }>;
  states: Array<{ state: string; count: number; pct: number | null }>;
  campaigns: Array<{ name: string; image: string | null; leads: number; engaged: number; orders: number; delivered: number; revenue: number; conversion: number | null }>;
  insights: string[];
  nextActions: { unread: number; pendingFollowUps: number; hotLeads: number };
};
export type SlLeadDetail = {
  lead: SlLeadRow & { instagramUsername: string | null; whatsapp: string | null; email: string | null; address: string | null; packageId: string | null; offerText: string | null; adName: string | null; originalComment: string | null; botPaused: boolean; firstSeenAt: string; lastCustomerMessageAt: string | null; firstResponseSeconds: number | null; manychatUrl: string | null; contactId: string };
  messages: SlMessage[];
  window: { state: "open" | "human_only" | "closed" | "none"; leftMs: number };
  clock: { waitingSeconds: number | null; sla: { yellow: number; red: number; renotify: number; escalate: number; reassign: number }; stage: string | null };
  history: Array<{ id: string; status: string; amount: number; currency: string; createdAt: string; product: string; packageName: string | null }>;
  followUps: Array<{ id: string; dueAt: string; note: string | null; status: string; doneAt: string | null; createdByName: string | null; auto: boolean; createdAt: string }>;
  product: { id: string; name: string; image: string | null; description: string | null } | null;
  packages: Array<{ id: string; name: string; price: number; currency: string; quantity: number }>;
  connected: boolean; privateReply?: boolean; channel?: "meta" | "manychat" | null;
};
export type SlFollowUps = {
  kpis: Record<"total" | "dueToday" | "overdue" | "scheduled" | "completed" | "conversion", { value: number | null; change: number | null }>;
  today: { completed: number; dueToday: number; overdue: number; total: number };
  upcoming: Array<{ day: string; count: number }>; calendar: Array<{ day: string; count: number }>;
  page: number; size: number; total: number;
  followUps: Array<{ id: string; dueAt: string; note: string | null; state: "overdue" | "due_today" | "scheduled" | "completed"; auto: boolean; doneAt: string | null; lead: SlLeadRow }>;
};
export type SlConverted = {
  counts: { all: number; delivered: number; pending: number }; page: number; size: number; total: number;
  leads: Array<SlLeadRow & { order: { id: string; status: string; amount: number; currency: string; product: string; packageName: string | null } }>;
};
export type SlAutomation = { id: string; key: string; name: string; description: string | null; trigger: string; status: "active" | "paused" | "draft"; template: string | null; manychatNs: string | null; triggered: number; engaged: number; converted: number; conversion: number | null; kind: "manychat" | "protohub"; config: any; nextRunAt: string | null };
export type SlAutomations = {
  kpis: Record<"active" | "messagesSent" | "engaged" | "orders" | "conversion", { value: number | null; change: number | null }>;
  flows: SlAutomation[];
  activity: Array<{ kind: string; ok: boolean; at: string; lead: string | null; name: string | null; flow: string | null; error: string | null; skipped: string | null }>;
};
export type SlPrefs = {
  inboxName: string; description: string; businessName: string; timezone: string; workingDays: number[];
  captureFacebookComments: boolean; captureInstagramComments: boolean; captureMessenger: boolean; autoCreate: boolean; preventDuplicates: boolean;
  eligibleRepIds: string[]; sticky: boolean; pauseBotOnAssign: boolean; assignInHoursOnly: boolean; allowRepResumeBot: boolean;
  autoCloseDays: number; hotKeywords: string[]; autoFollowUpHours: number; templates: SlTemplate[];
  notifyInApp: boolean; notifyPush: boolean; notifyTelegram: boolean; roles: string[];
  distributeByWorkload: boolean; skipInactive: boolean; reassignEnabled: boolean; maxOpenEnabled: boolean;
  slaRules: Array<{ key: "new" | "follow_up" | "hot" | "returning"; label: string; first: number; next: number; escalateTo: string; enabled: boolean }>;
  escalateOnBreach: boolean; notifyRepeatBreaches: boolean; dailySlaSummary: boolean;
  hoursEnabled: boolean; startMinute: number; endMinute: number; offHoursReply: boolean; offHoursMessage: string; pendingOffHours: boolean;
  teamSchedules: Array<{ id: string; team: string; days: number[]; start: number; end: number; enabled: boolean }>;
  exceptions: Array<{ id: string; date: string; type: "holiday" | "custom"; description: string; closed: boolean; start: number; end: number; enabled: boolean }>;
  tagOptions: string[]; customFields: Array<{ key: string; label: string; type: "select" | "text" | "money"; options: string[] }>;
  notifyEvents: Record<"newLeads" | "orderAssigned" | "slaBreaches" | "deliveryUpdates" | "followUpReminders" | "teamPerformance" | "stockAlerts" | "announcements", boolean>;
  templateCategories: string[]; templateUsage: Record<string, { count: number; lastUsedAt: string | null }>;
  dedupeBy: "contact" | "phone"; mergeDuplicates: boolean; liveAutomations: boolean; pauseAllAutomations: boolean;
};
export type SlSettings = {
  connected: boolean; keyHint: string | null; pageName: string | null; connectedAt: string | null; connectionError: string | null; facebook: boolean; instagram: boolean; lastEventAt: string | null;
  webhookUrl: string; autoAssign: boolean; telegramAlerts: boolean; sla: { yellow: number; red: number; renotify: number; escalate: number; reassign: number }; maxOpenPerRep: number;
  prefs: SlPrefs; hours: { start: number; end: number };
};
export type SlProduct = { id: string; name: string; image: string | null; packages: Array<{ id: string; name: string; price: number; currency: string; quantity: number }> };

const SL = "/api/social-leads";
const slQs = (params: Record<string, string | number | undefined | null>) => {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "") as Array<[string, string | number]>;
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}` : "";
};
export const socialLeadsApi = {
  header: () => get<SlHeader>(`${SL}/header`),
  badge: () => get<{ count: number }>(`${SL}/badge`),
  stats: (params: Record<string, string | undefined>) => get<SlStats>(`${SL}/stats${slQs(params)}`),
  conversations: (filter: string, q: string) => get<{ filter: string; counts: Record<string, number>; conversations: SlLeadRow[] }>(`${SL}/conversations${slQs({ filter, q })}`),
  lead: (id: string) => get<SlLeadDetail>(`${SL}/leads/${encodeURIComponent(id)}`),
  messagesSince: (id: string, since: string | null) => get<{ messages: SlMessage[]; unread: number; status: string; awaitingSince: string | null }>(`${SL}/leads/${encodeURIComponent(id)}/messages${slQs({ since })}`),
  send: (id: string, body: { kind: "text" | "note" | "product" | "image"; body?: string; productId?: string; packageId?: string; imageUrl?: string }) => post<{ message: SlMessage }>(`${SL}/leads/${encodeURIComponent(id)}/messages`, body),
  markRead: (id: string) => post<{ ok: boolean }>(`${SL}/leads/${encodeURIComponent(id)}/read`, {}),
  update: (id: string, body: Record<string, unknown>) => patch<{ lead: any }>(`${SL}/leads/${encodeURIComponent(id)}`, body),
  transfer: (id: string, repId: string) => post<{ lead: any }>(`${SL}/leads/${encodeURIComponent(id)}/transfer`, { repId }),
  followUpDone: (id: string, outcome?: string) => post<{ lead: any }>(`${SL}/leads/${encodeURIComponent(id)}/follow-up/done`, { outcome }),
  bulkFollowUp: (leadIds: string[], dueAt: string, note?: string) => post<{ scheduled: number }>(`${SL}/follow-ups/bulk`, { leadIds, dueAt, note }),
  bulkLeads: (leadIds: string[], body: { repId?: string; status?: string; lostReason?: string }) => post<{ changed: number }>(`${SL}/leads/bulk`, { leadIds, ...body }),
  leads: (params: Record<string, string | number | undefined>) => get<{ page: number; size: number; total: number; leads: SlLeadRow[] }>(`${SL}/leads${slQs(params)}`),
  exportLeads: (params: Record<string, string | number | undefined>) => get<{ rows: SlLeadRow[] }>(`${SL}/leads/export${slQs(params)}`),
  addLead: (body: Record<string, unknown>) => post<{ lead: any }>(`${SL}/leads`, body),
  importLeads: (rows: Array<Record<string, string>>) => post<{ added: number; problems: string[] }>(`${SL}/leads/import`, { rows }),
  followUps: (params: Record<string, string | number | undefined>) => get<SlFollowUps>(`${SL}/follow-ups${slQs(params)}`),
  converted: (params: Record<string, string | number | undefined>) => get<SlConverted>(`${SL}/converted${slQs(params)}`),
  automations: () => get<SlAutomations>(`${SL}/automations`),
  saveAutomation: (body: { name: string; description?: string; trigger?: string; status?: string; template?: string; kind?: "manychat" | "protohub"; config?: Record<string, unknown> }) => post<{ automation: any }>(`${SL}/automations`, body),
  updateAutomation: (id: string, body: Record<string, unknown>) => patch<{ automation: any }>(`${SL}/automations/${encodeURIComponent(id)}`, body),
  deleteAutomation: (id: string) => del<{ ok: boolean }>(`${SL}/automations/${encodeURIComponent(id)}`),
  syncAutomations: () => post<{ synced: number }>(`${SL}/automations/sync`, {}),
  reps: () => get<{ reps: Array<{ id: string; name: string; role: string; avatar: string | null; inRotation: boolean }> }>(`${SL}/reps`),
  products: () => get<{ products: SlProduct[] }>(`${SL}/products`),
  settings: () => get<SlSettings>(`${SL}/settings`),
  saveSettings: (body: Record<string, unknown>) => put<SlSettings>(`${SL}/settings`, body),
  newAddress: () => post<SlSettings>(`${SL}/settings/new-address`, {}),
  testConnection: () => post<{ ok: boolean; pageName: string }>(`${SL}/settings/test`, {}),
  events: () => get<{ events: Array<{ id: string; kind: string; ok: boolean; detail: any; createdAt: string }> }>(`${SL}/events`),
  section: <T = any>(name: string, params: Record<string, string> = {}) => get<T>(`${SL}/settings/section/${name}${slQs(params)}`),
  markNotificationsRead: (ids: string[] | "all") => post<{ ok: boolean }>(`${SL}/settings/notifications/read`, { ids: ids === "all" ? undefined : ids }),
  templateUsed: (id: string) => post<{ ok: boolean }>(`${SL}/templates/${encodeURIComponent(id)}/used`, {}),
  testWebhook: () => post<{ ok: boolean; ms: number }>(`${SL}/settings/test-webhook`, {}),
  announce: (body: { title: string; message: string; roles: string[] }) => post<{ sent: number }>(`${SL}/announcements`, body),
  metaDirect: () => get<SlMetaDirect>(`${SL}/meta`),
  saveMetaDirect: (body: { appId?: string; appSecret?: string; active?: boolean; commentReply?: Partial<SlCommentReply> }) => put<SlMetaDirect>(`${SL}/meta`, body),
  metaConnectUrl: () => post<{ url: string }>(`${SL}/meta/connect-url`, {}),
  metaToken: (token: string) => post<SlMetaDirect>(`${SL}/meta/token`, { token }),
  metaResubscribe: (id: string) => post<SlMetaDirect>(`${SL}/meta/pages/${encodeURIComponent(id)}/resubscribe`, {}),
  metaRemovePage: (id: string) => del<SlMetaDirect>(`${SL}/meta/pages/${encodeURIComponent(id)}`)
};

export type SlCommentReply = { enabled: boolean; keywords: string[]; message: string; publicReply: boolean; publicMessages: string[]; skipThreadReplies: boolean };
export type SlMetaDirect = {
  active: boolean; appId: string | null; hasSecret: boolean; webhookUrl: string; verifyToken: string; redirectUri: string;
  lastEventAt: string | null; lastError: string | null; commentReply: SlCommentReply; manychatConnected: boolean; scopes: string[];
  pages: Array<{ id: string; pageId: string; name: string; igId: string | null; igUsername: string | null; subscribed: boolean; error: string | null; connectedAt: string; lastEventAt: string | null }>;
};

/**
 * The branch this tab works in. Each tab keeps its own (sessionStorage), so
 * switching branch in one tab never changes where another tab saves; the
 * last choice (localStorage) is only where a NEW tab starts.
 */
export function readActiveBranch(): string {
  try {
    return window.sessionStorage.getItem(TAB_BRANCH_KEY) ?? window.localStorage.getItem(LAST_BRANCH_KEY) ?? "";
  } catch { return ""; }
}
export function writeActiveBranch(branchId: string) {
  try { window.sessionStorage.setItem(TAB_BRANCH_KEY, branchId); } catch { /* private mode */ }
  try { window.localStorage.setItem(LAST_BRANCH_KEY, branchId); } catch { /* private mode */ }
}
const TAB_BRANCH_KEY = "protohub.tabBranch";
const LAST_BRANCH_KEY = "protohub.activeBranch";

// Expense & Cost Intelligence (Bright, 16 Nov 2026): what the page saves.
export type EiRequest = {
  id: string; code: string; category: string; productId: string | null; amount: number; purpose: string; department: string; paymentSource: string;
  expenseDate: string; hasReceipt: boolean; requestedBy: string; requestedByName: string; requestedByRole: string;
  status: "pending" | "approved" | "rejected"; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; expenseId: string | null; createdAt: string;
};
export type EiApprovalRule = { upTo: number | null; role: "Owner" | "Admin" | "Manager" };
export type EiPlan = {
  id: string; title: string; target: string; expectedSavings: number; realizedSavings: number; ownerDepartment: string; ownerUser: string | null; ownerName: string | null;
  dueDate: string | null; status: "not_started" | "pending" | "in_progress" | "approved" | "done"; sourceKey: string | null; createdByName: string; createdAt: string; updatedAt: string;
};
export type EiState = {
  me: { id: string; role: string; full: boolean; approver: boolean };
  settings: { approvalRules: EiApprovalRule[]; budgetAlertSteps: number[]; departments: Record<string, string> };
  departmentsList: string[]; paymentSources: string[];
  requests: EiRequest[];
  budgets: Array<{ id: string; month: string; category: string; amount: number; recurring: boolean; updatedByName: string | null; updatedAt: string }>;
  alertActions: Array<{ key: string; action: "resolved" | "dismissed" | "assigned"; assignedToName: string | null; note: string | null; byName: string; at: string }>;
  plans: EiPlan[];
  schedules: Array<{ id: string; report: string; frequency: "weekly" | "monthly"; emails: string[]; active: boolean; lastSentAt: string | null; createdByName: string }>;
  people: Array<{ id: string; name: string; role: string }>;
};
export const expenseIntelApi = {
  state: () => get<EiState>("/api/expense-intel/state"),
  uploadReceipt: (dataUrl: string) => post<{ path: string }>("/api/expense-intel/receipts", { dataUrl }),
  receiptLink: (path: string) => get<{ url: string }>(`/api/expense-intel/receipts/link?path=${encodeURIComponent(path)}`),
  requestReceipt: (id: string) => get<{ url: string }>(`/api/expense-intel/requests/${id}/receipt`),
  createRequest: (body: { category: string; productId?: string | null; amount: number; purpose: string; department: string; paymentSource: string; expenseDate: string; receiptPath?: string | null }) =>
    post<EiRequest>("/api/expense-intel/requests", body),
  decide: (id: string, decision: "approved" | "rejected", note?: string) => post<EiRequest>(`/api/expense-intel/requests/${id}/decide`, { decision, note }),
  withdraw: (id: string) => del<{ ok: true }>(`/api/expense-intel/requests/${id}`),
  saveSettings: (body: Partial<EiState["settings"]>) => put<EiState["settings"]>("/api/expense-intel/settings", body),
  saveBudgets: (month: string, items: Array<{ category: string; amount: number; recurring: boolean }>, remove?: string[]) => put<{ ok: true }>("/api/expense-intel/budgets", { month, items, remove }),
  alertAction: (key: string, action: "resolved" | "dismissed" | "assigned" | "reopen", assignedTo?: string, note?: string) => post<{ ok: true }>("/api/expense-intel/alerts/action", { key, action, assignedTo, note }),
  createPlan: (body: Partial<EiPlan>) => post<{ id: string }>("/api/expense-intel/plans", body),
  updatePlan: (id: string, body: Partial<EiPlan>) => patch<{ ok: true }>(`/api/expense-intel/plans/${id}`, body),
  deletePlan: (id: string) => del<{ ok: true }>(`/api/expense-intel/plans/${id}`),
  createSchedule: (body: { report: string; frequency: "weekly" | "monthly"; emails: string[] }) => post<{ ok: true }>("/api/expense-intel/schedules", body),
  deleteSchedule: (id: string) => del<{ ok: true }>(`/api/expense-intel/schedules/${id}`),
  checkExpenses: (ids: string[]) => post<{ checked: number }>("/api/expense-intel/expenses/check", { ids }),
  attachReceipt: (id: string, path: string) => post<{ ok: true }>(`/api/expense-intel/expenses/${encodeURIComponent(id)}/receipt`, { path }),
  importCsv: (csv: string) => post<{ imported: number; total: number }>("/api/expense-intel/expenses/import", { csv }),
  saveExpense: (body: { id: string; date: string; category: string; description?: string; amount: number; currency?: string; paidBy?: string; productId?: string }) => post<unknown>("/api/expenses", body),
  deleteExpense: (id: string) => del<unknown>(`/api/expenses/${encodeURIComponent(id)}`)
};

// ── Stock Intelligence (Product Trend › Stock Intelligence, 23 Nov 2026) ────
// Worked out on the server (backend/src/lib/stock-intel-model.ts) so the tab
// and the stock alerts read the same figures. Keys are camelCase already.
export type StockIntelStatus = "Critical" | "Restock Soon" | "Watch" | "Healthy";
export type StockIntelSource = { kind: "warehouse" | "hub"; label: string; state: string | null; locationId?: string; agentId?: string; spare: number; units: number; priority: number; sameState?: boolean };
export type StockIntelRow = {
  key: string; locationId: string; agentId: string; agentName: string; hubName: string; state: string; productId: string;
  onShelf: number; defective: number; missing: number; reserved: number; usable: number; inTransit: number;
  delivered: number; deliveredPrev: number; deliveredOrders: number; daily: number[]; speed: number; streak: number; streakBefore: number; daysLeft: number | null;
  leadDays: number; leadSource: "set" | "measured" | "default"; safetyDays: number; safetyUnits: number;
  status: StockIntelStatus; restock: number; atRiskUnits: number; atRiskOrders: number; sources: StockIntelSource[]; primarySource: string;
};
export type StockIntelHubRisk = {
  sourceState: string; productId: string; hubLabel: string; available: number; ownDemand: number; networkDemand: number; required: number; shortage: number;
  dependents: Array<{ state: string; agentName: string; locationId: string; units: number }>; dependentStates: string[];
};
export type StockIntelFallback = { locationId: string; agentName: string; state: string; productId: string; need: number; from: StockIntelSource };
export type StockIntelRoute = { id?: string; destState: string; productId: string | null; sourceState: string | null; priority: number };
export type StockIntelSetting = { id: string; locationId: string | null; productId: string | null; leadTimeDays: number | null; safetyDays: number | null };
export type StockIntelWaybill = {
  id: string; status: string; toLocationId: string | null; toAgentId: string | null; fromLocationId: string | null; toLabel: string; fromLabel: string;
  dispatched: string | null; received: string | null; createdAt: string; items: Array<{ productId: string; productName: string; quantity: number }>;
};
export type StockIntelData = {
  today: string; windowDays: number; canEdit: boolean;
  result: { rows: StockIntelRow[]; hubRisks: StockIntelHubRisk[]; fallbacks: StockIntelFallback[]; days: string[] };
  products: Array<{ id: string; name: string; warehouse: number }>;
  hubs: Array<{ locationId: string; agentId: string; agentName: string; hubName: string; state: string }>;
  routes: StockIntelRoute[]; settings: StockIntelSetting[]; waybills: StockIntelWaybill[];
  decisions: Array<{ id: string; productId: string; status: string; units: number; proposedAt: string; decidedAt: string | null; proposedBy: string | null }>;
  received: Array<{ locationId: string; productId: string; units: number }>;
  outcomes: Array<{ state: string; orders: number; delivered: number }>;
};
/** Overview › Pieces Sold: delivered pieces per day x product x state x agent. */
export type StockSoldData = {
  today: string; start: string; end: string; from: string; to: string;
  lines: Array<{ day: string; productId: string; state: string; agentId: string; pieces: number; orders: number }>;
  /** Gifts / cross-sells / extras / package parts, each tied to the main product it shipped with. */
  extras: Array<{ day: string; productId: string; itemId: string; kind: "gift" | "cross_sell" | "extra" | "package"; state: string; agentId: string; pieces: number }>;
  orderCells: Array<{ day: string; state: string; agentId: string; orders: number }>;
  days: Array<{ day: string; pieces: number; orders: number }>;
  agents: Array<{ id: string; name: string }>;
  /** Stock RIGHT NOW per state x agent x product (not tied to the dates): left = shelf - defective - missing; onTheWay = in-transit waybills to it. */
  stock?: Array<{ state: string; agentId: string; productId: string; left: number; onTheWay: number }>;
  /** Pieces sent FROM the warehouse (restock), by dispatch day and where they went. arrived = waybill received. */
  restock?: Array<{ day: string; productId: string; state: string; agentId: string; pieces: number; arrived: boolean }>;
};
// ── Stock Buying (Owner) ─────────────────────────────────
export type BuyStatus = "buy" | "enough" | "overstocked" | "not_selling";
export type BuyPlanRow = {
  productId: string; name: string; imageUrl: string | null; unitCost: number;
  warehouse: number; inHubs: number; onTheWay: number; onTheWayFromSupplier: number; monthlyPieces: number[];
  soldPerMonth: number; need: number; alreadyHave: number; safeToBuy: number; cost: number; monthsHeld: number | null; status: BuyStatus;
};
export type BuySettings = { monthsToAverage: number; monthsToCover: number; overstockMonths: number };
export type BuyPlanData = {
  today: string; months: string[]; settings: BuySettings & { saved: boolean; ready: boolean }; ready: boolean; missingCost: string[];
  rows: BuyPlanRow[];
  totals: { safeToBuyCost: number; piecesHeld: number; heldAtCost: number; productsToBuy: number; products: number; overstocked: number };
};
export type ExtraReason = "bulk_discount" | "launch_push" | "supplier_running_out" | "other";
export type StockBuy = {
  id: string; productId: string; productName: string; supplier: string; pieces: number; costPerPiece: number; totalCost: number;
  boughtOn: string; status: "on_the_way" | "received"; receivedOn: string | null; safeToBuy: number; extraPieces: number;
  extraReason: ExtraReason | null; extraNote: string | null; fundPaid: number; profitPaid: number; createdByName: string; createdAt: string;
};
export type FundHistoryRow = { date: string; kind: "opening" | "move" | "buy" | "profit"; label: string; moneyIn: number; moneyOut: number; balance: number; fromProfit: number };
export type StockFundData = {
  today: string; ready: boolean;
  setup: { bankAccountId: string | null; bankAccountLabel: string; openingAmount: number; startedOn: string; updatedByName: string | null } | null;
  balance: number; history: FundHistoryRow[];
  week: {
    weekStart: string; weekEnd: string; finished: boolean; cashIn: number; stockMoney: number; runningCosts: number; deliveryFeesKept?: number; profit: number;
    payments: number; paymentsMissingCost: number; safeToTake: number; locked: boolean;
    move: { weekStart: string; amount: number; expectedAmount: number; movedOn: string; createdByName: string } | null;
  };
  weeks: Array<{ weekStart: string; moved: boolean; current: boolean }>;
  accounts: Array<{ id: string; label: string }>;
};
export type HealthStatus = "overstocked" | "buy_soon" | "healthy" | "not_selling";
export type StockHealthData = {
  today: string; ready: boolean; month: string; months: string[];
  settings: BuySettings;
  profit: { profit: number; inExtraStock: number; inCash: number; cashIn: number; stockMoney: number; runningCosts: number; deliveryFeesKept?: number; extraBought: number; extraStockNow: number; monthFinished: boolean };
  capital: {
    weekStart: string; stockValue: number; fund: number; fundStarted: boolean; fundAuto?: { start: string; totalIn: number; totalOut: number }; withAgents: number; total: number; change: number | null;
    weeks: Array<{ weekStart: string; stockValue: number; fund: number; withAgents: number; total: number }>;
  };
  products: Array<{
    productId: string; name: string; imageUrl: string | null; held: number; soldPerMonth: number; monthsHeld: number | null;
    status: HealthStatus; moneyTiedUp: number; extraPieces: number; extraValue: number; missingCost: boolean; onOrderForm?: boolean; withAgents?: number; onTheWay?: number;
  }>;
};
export type StockAutoFund = {
  start: string; today: string; balance: number; totalIn: number; totalOut: number; waybillsMissingCost: number;
  weeks: Array<{ weekStart: string; weekEnd: string; stockIn: number; stockOut: number; waybills: number; pieces: number; balance: number }>;
};
export type StockDetailPeriod = "this_week" | "last_week" | "this_month" | "last_month";
export type StockProductDetail = {
  today: string; month: string; period: StockDetailPeriod | null; periodFrom: string; periodTo: string; settings: BuySettings;
  product: { productId: string; name: string; imageUrl: string | null; unitCost: number; onOrderForm: boolean };
  stock: { withAgents: number; onTheWay: number; held: number; warehouse: number; moneyTiedUp: number; extraPieces: number; extraValue: number; monthsHeld: number | null; status: HealthStatus; soldPerMonth: number };
  plan: { need: number; alreadyHave: number; safeToBuy: number };
  weekly: Array<{ weekStart: string; weekEnd: string; soFar: boolean; main: number; addOn: number; gift: number; total: number; orders: number }>;
  monthly: Array<{ month: string; soFar: boolean; main: number; addOn: number; gift: number; total: number; orders: number }>;
  hubs: Array<{
    locationId: string; agentName: string; hubName: string; state: string; left: number; onTheWay: number; soldPerMonth: number; monthsHeld: number | null; status: HealthStatus; value: number; extraPieces: number; extraValue: number;
    advice: { verdict: "send" | "enough" | "too_much" | "not_selling"; send: number; weekly: number; daysLeft: number | null; deliveredInWindow: number; urgency: "Critical" | "Restock Soon" | "Watch" | "Healthy" | null; reasons: string[] };
  }>;
  restock: { windowDays: number; sendTotal: number; sendHubs: number; enoughHubs: number; tooMuchHubs: number; tooMuchPieces: number };
  monthMoney: { ordersPlaced: number; byStatus: Array<{ status: string; count: number; value: number }>; cashIn: number; stockMoney: number; payments: number };
};
// ── Finance & Accounting › financial intelligence ─────────────────────────
// Stock log by Lagos day from 1 Sep 2026 (proven exact from then), stock in the
// network now, supplier buys on the way, and cash remitted by agents per day.
export type FinanceIntelMove = { date: string; productId: string; received: number; delivered: number; toAgents: number; toWarehouse: number; adjust: number };
export type FinanceIntelStock = {
  start: string;
  today: string;
  now: Array<{ productId: string; name: string; warehouse: number; hubs: number; inTransit: number }>;
  hubs: Array<{ locationId: string; agentId: string; state: string; productId: string; quantity: number; inTransit: number }>;
  moves: FinanceIntelMove[];
  agentMoves: Array<{ date: string; agentId: string; productId: string; received: number; delivered: number; returned: number; sentOut: number; adjust: number }>;
  openBuys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string }>;
  buys: Array<{ productId: string; pieces: number; cost: number; boughtOn: string; status: string; receivedOn: string | null; supplier: string }>;
  remitted: Array<{ date: string; agentId: string | null; amount: number }>;
  remittedByProduct: Array<{ date: string; productId: string | null; amount: number }>;
  recentRemits: Array<{ at: string; agentId: string | null; orderId: string; amount: number; by: string; expected: number }>;
};
export type FinanceDecisionStatus = "new" | "under_review" | "approved" | "in_progress" | "completed" | "dismissed";
export type FinanceDecisionPriority = "critical" | "high" | "medium" | "low";
export type FinanceDecision = {
  key: string; title: string; subject: string; priority: FinanceDecisionPriority; status: FinanceDecisionStatus; reason: string;
  expectedOutcome: string; actualOutcome: string; evidence: string; decidedByName: string; decidedAt: string;
};
export const financeIntelApi = {
  stock: () => get<FinanceIntelStock>("/api/finance-intel/stock"),
  decisions: () => get<{ decisions: FinanceDecision[] }>("/api/finance-intel/decisions"),
  saveDecision: (body: Omit<FinanceDecision, "decidedByName" | "decidedAt">) => put<{ decision: FinanceDecision }>("/api/finance-intel/decisions", body)
};

export const stockBuyingApi = {
  plan: () => get<BuyPlanData>("/api/stock-buying/plan"),
  buys: () => get<{ buys: StockBuy[]; ready: boolean }>("/api/stock-buying/buys"),
  record: (body: { productId: string; supplier: string; pieces: number; costPerPiece: number; boughtOn: string; arrived?: boolean; extraReason?: ExtraReason | null; extraNote?: string | null }) =>
    post<{ buy: StockBuy }>("/api/stock-buying/buys", body),
  setArrived: (id: string, arrived: boolean) => patch<{ buy: StockBuy }>(`/api/stock-buying/buys/${encodeURIComponent(id)}`, { arrived }),
  remove: (id: string) => del<{ ok: boolean }>(`/api/stock-buying/buys/${encodeURIComponent(id)}`),
  saveSettings: (body: BuySettings) => put<{ ok: boolean }>("/api/stock-buying/settings", body),
  fund: (week?: string | null) => get<StockFundData>(`/api/stock-buying/fund${week ? `?week=${week}` : ""}`),
  fundAuto: () => get<StockAutoFund>("/api/stock-buying/fund/auto"),
  setupFund: (body: { bankAccountId: string | null; openingAmount: number; startedOn: string }) => put<{ ok: boolean }>("/api/stock-buying/fund/setup", body),
  markMoved: (body: { weekStart: string; amount: number; note?: string | null }) => post<{ ok: boolean }>("/api/stock-buying/fund/moves", body),
  undoMove: (weekStart: string) => del<{ ok: boolean }>(`/api/stock-buying/fund/moves/${weekStart}`),
  health: (month?: string | null) => get<StockHealthData>(`/api/stock-buying/health${month ? `?month=${month}` : ""}`),
  healthProduct: (productId: string, opts: { month?: string | null; period?: StockDetailPeriod | null; windowDays?: number } = {}) =>
    get<StockProductDetail>(`/api/stock-buying/health/product?productId=${encodeURIComponent(productId)}${opts.month ? `&month=${opts.month}` : ""}${opts.period ? `&period=${opts.period}` : ""}${opts.windowDays ? `&window=${opts.windowDays}` : ""}`)
};

// ── Loan Turnover (Owner, migration 389) ─────────────────────────────────────
export type LoanInterestMode = "amount" | "percent" | "percent_month";
export type LoanHealth = "paid_off" | "safe" | "tight" | "at_risk" | "overdue" | "not_started";
export type LoanInstallmentState = "paid" | "part_paid" | "overdue" | "due_soon" | "upcoming";
export type LoanInstallment = { position: number; dueOn: string; amount: number; paid: number; left: number; daysAway: number; state: LoanInstallmentState };
/** A round's waybill fees, waybill by waybill (16 Dec 2026). */
export type LoanFeeLine = {
  waybillId: string; leg: "first" | "onward"; from: string; to: string; sentOn: string | null; receivedOn: string | null;
  /** The whole waybill's fee, and the part this loan's pieces carry. */
  waybillFee: number; loanFee: number; loanPieces: number; onBoardPieces: number;
  products: Array<{ productName: string; pieces: number; main: boolean }>;
  parts: Array<{ kind: string; amount: number; note: string | null; paidBy: string | null; loggedBy: string | null }>;
};
/** One order that sold loan stock, with where each naira went (16 Dec 2026). */
export type LoanSaleLine = {
  productName: string; main: boolean; pieces: number; round: number; waybillId: string;
  earned: number; stock: number; fee: number; ads: number; ops?: number; profit: number; paidIn: number; withAgent: number; sellDays: number | null; via: string[];
};
export type LoanSale = {
  orderId: string; day: string; hub: string; state: string; customer: string; packageName: string;
  gross: number; agentFee: number; net: number; notLoan: number; mainPieces: number;
  earned: number; stock: number; fee: number; ads: number; ops?: number; profit: number; paidIn: number; withAgent: number; paid: boolean;
  rounds: number[]; sellDays: number | null; via: string[]; lines: LoanSaleLine[];
  /** The day the order was placed, and that day's ads (ad-cohort). */
  adDay?: { day: string; spend: number; placed: number; delivered: number; open: number; final: boolean } | null;
};
export type LoanFeeRound = { round: number; total: number; lines: LoanFeeLine[] };

export type LoanRound = {
  round: number; pieces: number; arrived: number; sold: number; left: number; stockCost: number; fees: number; earned: number; paidIn: number;
  withAgent: number; costOfSold: number; waybills: number; firstArrived: string | null; lastSale: string | null; soldPct: number;
  status: "on_the_way" | "selling" | "sold_out"; daysToSell: number | null;
  /** How the round was paid for (16 Dec 2026): own money set by the owner, the rest loan money. */
  cost?: number; ownMoney?: number; loanMoney?: number; ownShare?: number; adCost?: number;
  profit?: number; ownProfit?: number; loanProfit?: number; loanCostOfSold?: number;
  ownNote?: string | null; ownBy?: string | null; ownAt?: string | null;
};
export type LoanAdviceVerdict = "restock" | "not_yet" | "hold" | "short" | "no_sales" | "paid_off" | "empty_pot";
export type LoanAdvice = {
  verdict: LoanAdviceVerdict; pot: number; restock: number; keep: number; restockFromDay: number; laterRestock: number; coverDays: number; keepPct: number; backPerNaira: number | null;
  restockBack: number; restockProfit: number; restockSellDays: number | null; restockStartsSelling: number; leadDays: number; daysCurrentStock: number;
  shortBy: number; shortAt: { position: number; dueOn: string } | null; tightest: { position: number; dueOn: string; spare: number } | null;
  series: Array<{ day: number; withRestock: number; keepAll: number; due: number }>;
};
export type LoanTurnForecast = {
  status: "reached" | "on_track" | "behind" | "no_sales" | "no_end"; target: number; now: number; byEnd: number | null;
  endOn: string | null; daysLeft: number | null; costPerDay: number; piecesPerDay: number | null;
  needCostPerDay: number | null; needPiecesPerDay: number | null; speedUpPct: number | null; targetDate: string | null; reachable: number;
  levels: Array<{ turns: number; date: string | null; inTime: boolean; done: boolean }>;
};
export type LoanSummary = {
  interest: number; toPay: number; repaid: number; owedLeft: number; paidPct: number;
  installments: LoanInstallment[]; next: (LoanInstallment & { daysToNext: number }) | null;
  rounds: LoanRound[]; roundsDone: number; turnovers: number; targetTurnovers: number;
  pieces: number; sold: number; piecesLeft: number; piecesOnTheWay: number; piecesReturned: number; forwardFees: number; stockCost: number; fees: number; spent: number;
  earned: number; paidIn: number; withAgent: number; costOfSold: number; costLeft: number;
  pot: number; unusedLoan: number; loanLeft: number; ownMoneyAdded: number; firstRoundCost: number; firstRoundFees: number;
  ownMoneyIn?: number; ownProfitSoFar?: number; loanProfitSoFar?: number; loanCostOfSold?: number;
  /** Ads charged to loan pieces sold (16 Dec 2026). */
  adCost?: number; adPerPieceSold?: number;
  /** Running costs (salaries, bonuses, data…) shared over delivered orders, and the cash recovery order. */
  opsCost?: number; opsPerPiece?: number; restockFromSales?: number;
  recovery?: { cashIn: number; withAgent: number; leftOver: number; steps: Array<{ key: "loan" | "restock" | "own" | "ads" | "ops"; need: number; covered: number; left: number }> };
  paceDays: number; earnedPerDay: number; piecesPerDay: number; netPerPiece: number | null; daysToSellLeft: number | null;
  needPerDay: number; needPerWeek: number; keepPercent: number | null; wholeKeepPercent: number | null;
  stockLeftValue: number | null; stillComing: number; coverage: number | null;
  health: LoanHealth; advice: LoanAdvice; turnForecast: LoanTurnForecast; profitSoFar: number; expectedProfit: number | null; marginBeforeInterest: number | null; returnOnLoan: number | null;
  weeks: Array<{ week: string; pieces: number; earned: number }>;
};
export type LoanHub = {
  key: string; agentId: string; locationId: string | null; hubLabel: string; state: string; pieces: number; sold: number; left: number; onTheWay: number;
  earned: number; paidIn: number; withAgent: number; stockCost: number; soldPct: number; lastSale: string | null; waybills: number;
  /** main = counted in the hub's pieces; false = add-on / gift riding along (its money still counts). */
  products: Array<{ productId: string; productName: string; pieces: number; sold: number; main?: boolean }>;
  forwarded: number; returned: number; landedPerPiece: number | null; netPerPiece: number | null; profit: number;
  avgSellDays: number | null; relayDays: number | null; relay: boolean;
  routes: Array<{ via: string; pieces: number }>; sentTo: Array<{ to: string; pieces: number }>;
};
export type LoanWaybill = {
  waybillId: string; round: number; found: boolean; status: string; dispatchedOn: string | null; receivedOn: string | null; hubLabel: string; state: string;
  pieces: number; sold: number; stockCost: number; fee: number; products: Array<{ productName: string; pieces: number; sold: number }>; addedByName: string;
};
export type LoanRecord = {
  id: string; lender: string; amount: number; receivedOn: string; interestMode: LoanInterestMode; interestValue: number; interestTotal: number;
  targetTurnovers: number; note: string | null; status: "active" | "closed"; createdByName: string; createdAt: string;
};
export type LoanProductCost = { round: number; productId: string; productName: string; pieces: number; systemCost: number; tickedCost: number; loanCost: number | null; usedCost: number; total: number };
export type LoanScenario = "slow" | "usual" | "good";
type PerScenario<T> = Record<LoanScenario, T>;
/** Loan prediction from the last 8 weeks of real sales (backend loan-predict.ts). */
export type LoanPrediction = {
  from: string; to: string; weeksUsed: number; endOn: string | null; noHistory: number;
  rows: Array<{
    hubLabel: string; state: string; productId: string; productName: string; left: number; onTheWay: number; readyOn: string;
    perWeek: PerScenario<number>; sellOutOn: PerScenario<string | null>; netEach: number; costEach: number;
    moneyIn: PerScenario<number>; profit: PerScenario<number>;
    basis: "hub" | "agent" | "product" | "none"; soldBefore: number; weeksSeen: number; relayShare: number; confidence: "good" | "fair" | "low";
  }>;
  totals: PerScenario<{ moneyIn: number; profitLeft: number; profitEnd: number; sellOutOn: string | null; byEnd: { moneyIn: number; turns: number | null; turnsIfRestocked: number | null } | null }>;
  weekly: Array<{ week: string } & PerScenario<number>>;
  installments: Array<{ position: number; dueOn: string; left: number; dueSoFar: number; have: PerScenario<number>; covered: PerScenario<boolean> }>;
  accuracy: { weeks: number; from: string; expected: number; actual: number; offPct: number; rows: number } | null;
};
export type LoanOnTrack = {
  daysSince: number; normalPerDay: number; normalDays: number; expectedByNow: number | null; sold: number; pieces: number;
  verdict: "too_early" | "no_history" | "ahead" | "on_track" | "behind" | "far_behind" | "sold_out"; pacePct: number | null;
  netPerPiece: number | null; piecesToRepay: number | null; repayCoveredByStock: boolean | null; stillToSellForRepay: number | null;
  needPerDayToRepay: number | null; daysLeft: number | null; owed: number; normalDaysToSellAll: number | null; normalSellOutOn: string | null;
  waitingOrders: number; waitingPieces: number; waitingByStatus: Array<{ status: string; count: number }>;
  newOrders: { total: number; delivered: number; lost: number; open: number }; targetNeedPiecesPerDay: number | null;
};
export type LoanSentOn = {
  waybillId: string; sentOn: string; receivedOn: string | null; from: string; to: string; toState: string;
  mainPieces: number; loanPieces: number; choice: "loan" | "old" | null; choiceBy: string | null; choiceAt: string | null;
};
export type LoanEntry = {
  loan: LoanRecord; summary: LoanSummary; prediction?: LoanPrediction | null; products: LoanProductCost[]; hubs: LoanHub[]; waybills: LoanWaybill[];
  track?: LoanOnTrack; sentOn?: LoanSentOn[]; feeRounds?: LoanFeeRound[];
  ops?: { perOrder: number; perPiece: number; spend: number; orders: number; days: number; byCategory: Array<{ category: string; amount: number }> };
  ads?: Array<{
    productId: string; productName: string; perPiece: number; perOrder: number; spend: number; rate: number; days: number; from: string; to: string;
    recent: Array<{ day: string; spend: number; placed: number; delivered: number; lost: number; open: number; perDelivered: number; final: boolean }>;
  }>;
  sales?: LoanSale[];
  repayments: Array<{ id: string; paidOn: string; amount: number; note: string | null; byName: string }>;
};
export type LoanBook = { ready: boolean; today: string; loans: LoanEntry[] };
export type LoanWaybillOption = {
  id: string; status: string; dispatchedOn: string; receivedOn: string | null; agentId: string; agentName: string; hubName: string; state: string;
  from: string; fromAgent: boolean; pieces: number; stockCost: number; fee: number; products: Array<{ productId: string; productName: string; pieces: number; unitCost: number }>;
  tickedTo: { loanId: string; round: number; lender: string } | null;
};
export type LoanTermsInput = {
  lender: string; amount: number; receivedOn: string; interestMode: LoanInterestMode; interestValue: number; targetTurnovers: number;
  note?: string | null; installments: Array<{ dueOn: string; amount: number }>;
};

export const loansApi = {
  book: () => get<LoanBook>("/api/loans"),
  waybillOptions: (days = 90) => get<{ waybills: LoanWaybillOption[] }>(`/api/loans/waybill-options?days=${days}`),
  create: (body: LoanTermsInput) => post<{ id: string }>("/api/loans", body),
  update: (id: string, body: LoanTermsInput) => put<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}`, body),
  remove: (id: string) => del<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}`),
  setStatus: (id: string, status: "active" | "closed") => post<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/status`, { status }),
  tick: (id: string, waybillIds: string[], round: number) => post<{ ok: boolean; added: number }>(`/api/loans/${encodeURIComponent(id)}/waybills`, { waybillIds, round }),
  setRound: (id: string, waybillId: string, round: number) => patch<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/waybills/${encodeURIComponent(waybillId)}`, { round }),
  untick: (id: string, waybillId: string) => del<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/waybills/${encodeURIComponent(waybillId)}`),
  setCosts: (id: string, costs: Record<string, number | null>) => put<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/costs`, { costs }),
  repay: (id: string, body: { paidOn: string; amount: number; note?: string | null }) => post<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/repayments`, body),
  setOwnMoney: (loanId: string, round: number, amount: number, note: string | null) =>
    put<{ ok: boolean }>(`/api/loans/${encodeURIComponent(loanId)}/rounds/${round}/own-money`, { amount, note }),
  markTransfer: (waybillId: string, choice: "loan" | "old" | null) => put<{ ok: boolean }>(`/api/loans/transfers/${encodeURIComponent(waybillId)}/choice`, { choice }),
  removeRepayment: (id: string, repaymentId: string) => del<{ ok: boolean }>(`/api/loans/${encodeURIComponent(id)}/repayments/${encodeURIComponent(repaymentId)}`)
};

export const stockIntelApi = {
  sold: (args: { start: string; end: string; productId?: string | null }) =>
    get<StockSoldData>(`/api/stock-intel/sold?start=${args.start}&end=${args.end}${args.productId ? `&productId=${encodeURIComponent(args.productId)}` : ""}`),
  load: (args: { windowDays: number; productId?: string | null }) =>
    get<StockIntelData>(`/api/stock-intel?windowDays=${args.windowDays}${args.productId ? `&productId=${encodeURIComponent(args.productId)}` : ""}`),
  saveRoute: (body: { destState: string; productId: string | null; sources: Array<string | null> }) => put<{ ok: boolean }>("/api/stock-intel/routes", body),
  saveSetting: (body: { locationId: string | null; productId: string | null; leadTimeDays: number | null; safetyDays: number | null }) => put<{ ok: boolean }>("/api/stock-intel/settings", body)
};

// ── Waybill costs (migration 391, 13 Dec 2026) ───────────────────────────────
export type WaybillCostKind = "delivery" | "storekeeper" | "pickup" | "other";
export type WaybillCostPayer = "manager_wallet" | "agent" | "office" | "company";
export const WAYBILL_PAYER_LABEL: Record<WaybillCostPayer, string> = {
  manager_wallet: "Manager expense wallet", agent: "Agent paid", office: "Owerri office", company: "Company account / Owner"
};
export type WaybillCostRow = { kind: WaybillCostKind; amount: number; note: string | null; paidBy: WaybillCostPayer | null; paidByAgentId: string | null; paidByAgentName?: string | null; loggedByName: string; updatedAt: string };
export type WaybillCostDetail = {
  waybill: {
    id: string; status: string; sentOn: string | null; receivedOn: string | null; route: string;
    fromAgent: { id: string; name: string } | null; toAgent: { id: string; name: string } | null;
    products: Array<{ productId: string; productName: string; quantity: number; main: boolean; share?: number }>; usesCosts: boolean; carryOver?: boolean; locked: boolean;
  };
  costs: WaybillCostRow[]; wallet: WaybillCostWallet[];
};
export type WaybillCostWallet = { txnId: string; amount: number; description: string; byName: string; sharedWith?: number };
export type WaybillCostFlag = "no_delivery_fee" | "no_payer" | "wallet_no_cost" | "wallet_over_cost" | "wallet_missing" | "zero_fee";
export type WaybillCostWeekRow = {
  id: string; status: string; sentOn: string; receivedOn: string | null; route: string; toHub: string; pieces: number;
  fromAgent: { id: string; name: string } | null; toAgent: { id: string; name: string } | null;
  products: Array<{ productId: string; productName: string; quantity: number; main: boolean; share: number }>;
  costs: WaybillCostRow[]; total: number; walletExpected: number; walletPaid: number; wallet: WaybillCostWallet[]; flags: WaybillCostFlag[]; carryOver?: boolean;
};
export type WaybillCostWeek = {
  weekStart: string; weekEnd: string; startsFrom: string; applies: boolean; ended: boolean;
  waybills: WaybillCostWeekRow[]; onTheRoad: Array<{ id: string; sentOn: string; route: string }>;
  byPayer: Record<WaybillCostPayer | "unknown", number>; agentPaid: Array<{ agentId: string; agentName: string; amount: number; waybills: string[] }>;
  unlinkedWallet: Array<{ txnId: string; amount: number; occurredAt: string; description: string; byName: string }>;
  byProduct: Array<{ productId: string; productName: string; amount: number; pieces: number }>; byKind: Record<WaybillCostKind, number>;
  total: number; walletPaid: number; missing: number; blocking: number;
  status: "open" | "checked" | "locked" | "returned"; checkNote: string | null; checkedByName: string | null; checkedAt: string | null;
  lockedByName: string | null; lockedAt: string | null; ownerNote: string | null; history: Array<{ at: string; by: string; action: string }>;
  canCheck: boolean; canDecide: boolean; canLog: boolean;
};
export const WAYBILL_COSTS_FROM = "2026-12-13";
type WaybillDatesLike = { dateSent?: string | null; receivingState?: string | null; toLocation?: string | null; createdAt?: string | null; status?: string | null; dateReceived?: string | null };
/**
 * Sent before 13 Dec 2026 but not received by then: arrival costs go on the
 * waybill like a new one; no delivery fee needed (paid and booked when sent).
 * Mirrors backend waybill-cost-rules.ts.
 */
export const isCarryOverWaybill = (w: WaybillDatesLike) =>
  !String(w.toLocation ?? w.receivingState ?? "").startsWith("Customer:") && String(w.dateSent || w.createdAt || "").slice(0, 10) < WAYBILL_COSTS_FROM
  && w.status !== "Cancelled" && (w.dateReceived ? String(w.dateReceived).slice(0, 10) >= WAYBILL_COSTS_FROM : w.status === "In Transit");
/** Stock waybills sent from 13 Dec 2026, or still on the road then, carry their own costs (not customer waybills). */
export const usesWaybillCosts = (w: WaybillDatesLike) =>
  !String(w.toLocation ?? w.receivingState ?? "").startsWith("Customer:")
  && (String(w.dateSent || w.createdAt || "").slice(0, 10) >= WAYBILL_COSTS_FROM || isCarryOverWaybill(w));

export const waybillCostsApi = {
  get: (waybillId: string) => get<WaybillCostDetail>(`/api/waybill-costs/${encodeURIComponent(waybillId)}`),
  save: (waybillId: string, entries: Array<{ kind: WaybillCostKind; amount: number | null; note?: string | null; paidBy?: WaybillCostPayer | null; paidByAgentId?: string | null }>) =>
    put<{ ok: boolean; total: number }>(`/api/waybill-costs/${encodeURIComponent(waybillId)}`, { entries }),
  week: (start?: string) => get<WaybillCostWeek>(`/api/waybill-costs/week${start ? `?start=${start}` : ""}`),
  check: (weekStart: string, note?: string | null) => post<{ ok: boolean }>("/api/waybill-costs/week/check", { weekStart, note }),
  decide: (weekStart: string, action: "lock" | "return" | "reopen", note?: string | null) => post<{ ok: boolean }>("/api/waybill-costs/week/decide", { weekStart, action, note }),
  forWallet: () => get<{ waybills: Array<{ id: string; sentOn: string; route: string; products: string; total: number; fromWallet: number; received: boolean }> }>("/api/waybill-costs/for-wallet")
};
