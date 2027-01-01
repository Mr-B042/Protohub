// ProtoHub Service Worker — Push Notifications + WebAPK install criteria
const CACHE_NAME = "protohub-v12-realtime-bounded-notifications";
const PUSH_BRANDING_CACHE = "protohub-push-branding-v1";
const PUSH_BRANDING_KEY = "/__protohub_push_branding__";
// The page writes the API origin and VAPID key here so the worker can renew a
// rotated subscription ON ITS OWN. Without it the worker wakes with no way to
// reach the server, which is why a dead subscription only ever came back when
// somebody opened the app.
const PUSH_CONFIG_CACHE = "protohub-push-config-v1";
const PUSH_CONFIG_KEY = "/__protohub_push_config__";
// Android caps an app at roughly 50 live notifications and silently drops new
// ones past it - which is why nothing arrived until the tray was cleared. Keep
// under it, newest first. The in-app list remains the full record.
// 40 since 30 Sept (was 16): Bright wants alerts kept like WhatsApp keeps them,
// not replaced after a handful. Matches TRAY_PLACES on the server.
const MAX_LIVE_NOTIFICATIONS = 40;
const DEFAULT_BRAND_NAME = "Protohub";

// ── The Protohub chime (Chrome) ──────────────────────────
// A web notification cannot pick its own sound - Chrome always plays the
// phone's standard ding. So while a Protohub tab is ON SCREEN and able to play
// audio, the banner is shown silently and that tab plays the Protohub chime
// instead (src/lib/notification-sound.ts). With no such tab, nothing changes:
// the phone's own sound plays.
//
// ⚠️ DECIDED WITHOUT WAITING. Nothing asynchronous may run before
// showNotification (see the push handler), so the tabs keep this map current
// themselves and the push handler only reads it. A report older than a minute
// is ignored, so a closed or frozen tab can never leave alerts silent. Chrome
// and Edge only: other browsers may ignore "silent" and ding twice.
const IS_CHROMIUM = /Chrome\/|Edg\//.test(self.navigator.userAgent || "");
const CHIME_REPORT_MAX_AGE_MS = 60 * 1000;
const chimeReadyTabs = new Map();

function aTabWillChime() {
  if (!IS_CHROMIUM) return false;
  const now = Date.now();
  for (const [id, report] of chimeReadyTabs) {
    if (now - report.at > CHIME_REPORT_MAX_AGE_MS) { chimeReadyTabs.delete(id); continue; }
    if (report.canChime) return true;
  }
  return false;
}

function askTabsToChime(kind, title, key) {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((tabs) => tabs.forEach((tab) => tab.postMessage({ type: "PROTOHUB_CHIME", kind, title, key })))
    .catch(() => undefined);
}
const DEFAULT_BADGE = "/icons/icon-72.png";
const DYNAMIC_MANIFEST_PATH = "/org-manifest.webmanifest";
const DYNAMIC_ICON_192_PATH = "/org-icons/app-192";
const DYNAMIC_ICON_512_PATH = "/org-icons/app-512";

const PUSH_PRESENTATION = {
  order_new:               { icon: "/icons/notifications/order-new.png",            color: "#1F8FE0", requireInteraction: false, vibrate: [120, 50, 120],  defaultTitle: "New Order" },
  order_confirmed:         { icon: "/icons/notifications/order-confirmed.png",      color: "#0F9F6E", requireInteraction: false, vibrate: [100, 40, 100],  defaultTitle: "Order Confirmed" },
  order_delivered:         { icon: "/icons/notifications/order-delivered.png",      color: "#11935A", requireInteraction: false, vibrate: [160, 60, 140],  defaultTitle: "Order Delivered" },
  order_cancelled:         { icon: "/icons/notifications/order-cancelled.png",      color: "#D14343", requireInteraction: true,  vibrate: [200, 70, 200],  defaultTitle: "Order Cancelled" },
  order_failed:            { icon: "/icons/notifications/order-failed.png",         color: "#C43C4E", requireInteraction: true,  vibrate: [220, 80, 220],  defaultTitle: "Order Failed" },
  order_rescheduled:       { icon: "/icons/notifications/order-rescheduled.png",    color: "#7A4FE0", requireInteraction: false, vibrate: [120, 50, 180],  defaultTitle: "Order Rescheduled" },
  order_assigned:          { icon: "/icons/notifications/order-assigned.png",       color: "#0C7B93", requireInteraction: false, vibrate: [90, 40, 90],    defaultTitle: "Order Assigned" },
  low_stock:               { icon: "/icons/notifications/low-stock.png",            color: "#D97706", requireInteraction: true,  vibrate: [240, 90, 180],  defaultTitle: "Low Stock Alert" },
  remittance_overdue:      { icon: "/icons/notifications/remittance-overdue.png",   color: "#C2410C", requireInteraction: true,  vibrate: [260, 100, 200], defaultTitle: "Remittance Overdue" },
  stale_carts:             { icon: "/icons/notifications/stale-carts.png",          color: "#C26B14", requireInteraction: true,  vibrate: [200, 80, 160],  defaultTitle: "Stale Abandoned Carts" },
  abandoned_cart_new:      { icon: "/icons/notifications/stale-carts.png",          color: "#F59E0B", requireInteraction: false, vibrate: [120, 50, 120],  defaultTitle: "Abandoned Cart" },
  // Cart call alerts (24 Nov 2026): LOUD - stay on screen, long strong buzz.
  cart_call_now:           { icon: "/icons/notifications/stale-carts.png",          color: "#DC2626", requireInteraction: true,  vibrate: [500, 200, 500, 200, 900], defaultTitle: "Call now" },
  cart_call_late:          { icon: "/icons/notifications/stale-carts.png",          color: "#DC2626", requireInteraction: true,  vibrate: [500, 200, 500, 200, 900], defaultTitle: "Cart not called" },
  cart_chase:              { icon: "/icons/notifications/stale-carts.png",          color: "#EA580C", requireInteraction: true,  vibrate: [500, 200, 500, 200, 900], defaultTitle: "Cart chase" },
  hos_cart_not_called:     { icon: "/icons/notifications/stale-carts.png",          color: "#DC2626", requireInteraction: true,  vibrate: [500, 200, 500, 200, 900], defaultTitle: "Carts not called" },
  hos_cart_chase:          { icon: "/icons/notifications/stale-carts.png",          color: "#EA580C", requireInteraction: true,  vibrate: [500, 200, 500, 200, 900], defaultTitle: "Cart chase" },
  waybill_dispatched:      { icon: "/icons/notifications/waybill.png",              color: "#3F5CE8", requireInteraction: false, vibrate: [110, 40, 110],  defaultTitle: "Waybill Dispatched" },
  waybill_updated:         { icon: "/icons/notifications/waybill.png",              color: "#3F5CE8", requireInteraction: false, vibrate: [110, 40, 110],  defaultTitle: "Waybill Updated" },
  waybill_status_changed:  { icon: "/icons/notifications/waybill.png",              color: "#3F5CE8", requireInteraction: false, vibrate: [110, 40, 110],  defaultTitle: "Waybill Update" },
  test_push:               { icon: "/icons/notifications/test-push.png",            color: "#1F8FE0", requireInteraction: false, vibrate: [80, 40, 80],    defaultTitle: "Test Push" },
  info:                    { icon: "/icons/notifications/info.png",                 color: "#1F8FE0", requireInteraction: false, vibrate: [90, 40, 90],    defaultTitle: "Notification" }
};

function sanitizeBrandLogo(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:image/") || /^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
    return trimmed;
  }
  return "";
}

function presentationForKind(kind) {
  return PUSH_PRESENTATION[kind] || PUSH_PRESENTATION.info;
}

// ⚠️ EVERY ALERT KEEPS ITS OWN PLACE (30 Sept). The server hands each phone
// its next tray place in turn ("protohub-slot-N", N < 40), so a new alert only
// replaces the one 40 alerts older. Until 30 Sept each kind shared 4 places and
// a new alert pushed out a recent one - Bright: "i cant get to see the oldens".
// With no place from the server (a test push, or a server not yet updated) the
// alert gets a place of its own, and pruneOldNotifications keeps the tray at
// the newest MAX_LIVE_NOTIFICATIONS.
function boundedNotificationTag(payload, kind) {
  const supplied = typeof payload.tag === "string" ? payload.tag : "";
  if (/^protohub-slot-\d{1,2}$/.test(supplied)) return supplied;
  const stamp = typeof payload.timestamp === "number" ? payload.timestamp : Date.now();
  return `protohub-${kind}-${stamp}-${Math.random().toString(36).slice(2, 8)}`;
}

function withBrandTitle(title, brandName) {
  if (!brandName) return title;
  if (title.startsWith(`${brandName} · `)) return title;
  return `${brandName} · ${title}`;
}

async function readPushBranding() {
  const cache = await caches.open(PUSH_BRANDING_CACHE);
  const response = await cache.match(PUSH_BRANDING_KEY);
  if (!response) return { brandName: DEFAULT_BRAND_NAME, logoUrl: "" };
  try {
    const data = await response.json();
    return {
      brandName: typeof data?.brandName === "string" && data.brandName.trim() ? data.brandName.trim() : DEFAULT_BRAND_NAME,
      logoUrl: sanitizeBrandLogo(data?.logoUrl)
    };
  } catch {
    return { brandName: DEFAULT_BRAND_NAME, logoUrl: "" };
  }
}

async function writePushBranding(branding) {
  const cache = await caches.open(PUSH_BRANDING_CACHE);
  await cache.put(
    PUSH_BRANDING_KEY,
    new Response(JSON.stringify({
      brandName: typeof branding?.brandName === "string" && branding.brandName.trim() ? branding.brandName.trim() : DEFAULT_BRAND_NAME,
      logoUrl: sanitizeBrandLogo(branding?.logoUrl)
    }), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    })
  );
}

function pwaManifestName(brandName) {
  return brandName ? `${brandName} — Order & Inventory Management` : "Protohub — Order & Inventory Management";
}

function pwaShortName(brandName) {
  return (brandName || DEFAULT_BRAND_NAME).slice(0, 32);
}

function brandingVersionToken(branding) {
  return `${(branding?.brandName || DEFAULT_BRAND_NAME).length}-${(branding?.logoUrl || "").length}`;
}

function parseDataUrlImage(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { contentType: match[1], bytes };
  } catch {
    return null;
  }
}

async function brandImageResponse(logoUrl, fallbackPath) {
  const normalized = sanitizeBrandLogo(logoUrl);
  if (!normalized) {
    return fetch(fallbackPath);
  }

  const dataUrl = parseDataUrlImage(normalized);
  if (dataUrl) {
    return new Response(dataUrl.bytes, {
      headers: {
        "Content-Type": dataUrl.contentType,
        "Cache-Control": "no-store"
      }
    });
  }

  try {
    const response = await fetch(normalized, { mode: normalized.startsWith("/") ? "same-origin" : "cors" });
    if (response.ok) return response;
  } catch {
    // fall through to static fallback
  }
  return fetch(fallbackPath);
}

async function dynamicManifestResponse() {
  const branding = await readPushBranding();
  const brandName = branding.brandName || DEFAULT_BRAND_NAME;
  const version = encodeURIComponent(brandingVersionToken(branding));
  const hasDynamicLogo = Boolean(sanitizeBrandLogo(branding.logoUrl));
  const manifest = {
    name: pwaManifestName(brandName),
    short_name: pwaShortName(brandName),
    description: "Nigerian POD CRM for managing orders, agents, inventory, and deliveries",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#1F8FE0",
    orientation: "portrait-primary",
    categories: ["business", "productivity"],
    prefer_related_applications: false,
    icons: hasDynamicLogo
      ? [
          { src: `${DYNAMIC_ICON_192_PATH}.png?v=${version}`, sizes: "192x192", purpose: "any" },
          { src: `${DYNAMIC_ICON_192_PATH}.png?v=${version}`, sizes: "192x192", purpose: "maskable" },
          { src: `${DYNAMIC_ICON_512_PATH}.png?v=${version}`, sizes: "512x512", purpose: "any" },
          { src: `${DYNAMIC_ICON_512_PATH}.png?v=${version}`, sizes: "512x512", purpose: "maskable" }
        ]
      : [
          { src: "/icons/icon-72.png", sizes: "72x72", type: "image/png" },
          { src: "/icons/icon-96.png", sizes: "96x96", type: "image/png" },
          { src: "/icons/icon-128.png", sizes: "128x128", type: "image/png" },
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
  };
  return new Response(JSON.stringify(manifest), {
    headers: {
      "Content-Type": "application/manifest+json",
      "Cache-Control": "no-store"
    }
  });
}

// ── Install ──────────────────────────────────────────────
self.addEventListener("install", (event) => {
  // Activate immediately without waiting for existing tabs to close
  self.skipWaiting();
});

// ── Activate ─────────────────────────────────────────────
self.addEventListener("activate", (event) => {
  // Claim all clients and clean any old unbounded tray backlog as soon as this
  // worker activates. No new push has to arrive first.
  event.waitUntil(Promise.all([self.clients.claim(), pruneOldNotifications()]));
});

// ── Fetch ────────────────────────────────────────────────
// REQUIRED for Chrome WebAPK install criteria. Without this listener
// Chrome won't offer "Install app" — it falls back to the inferior
// "Add to Home Screen" shortcut. Network-first pass-through; we don't
// cache anything to keep API responses fresh.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (event.request.method === "GET" && url.origin === self.location.origin && url.pathname === DYNAMIC_MANIFEST_PATH) {
    event.respondWith(dynamicManifestResponse());
    return;
  }

  if (event.request.method === "GET" && url.origin === self.location.origin && url.pathname === `${DYNAMIC_ICON_192_PATH}.png`) {
    event.respondWith(readPushBranding().then((branding) => brandImageResponse(branding.logoUrl, "/icons/icon-192.png")));
    return;
  }

  if (event.request.method === "GET" && url.origin === self.location.origin && url.pathname === `${DYNAMIC_ICON_512_PATH}.png`) {
    event.respondWith(readPushBranding().then((branding) => brandImageResponse(branding.logoUrl, "/icons/icon-512.png")));
    return;
  }

  // Everything else: don't touch it, so the browser loads it itself.
  // (1 Jan 2027) This used to re-fetch every request here and answer a failed
  // one with Response.error(). A page load that hit one weak-signal moment
  // then showed the Android app's bare "Web page not available /
  // net::ERR_FAILED" screen with no way back, instead of the browser's own
  // retry. A fetch listener that doesn't answer still counts for install.
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "PROTOHUB_VISIBILITY") {
    const id = event.source && event.source.id ? event.source.id : "unknown";
    if (event.data.visible) chimeReadyTabs.set(id, { canChime: Boolean(event.data.canChime), at: Date.now() });
    else chimeReadyTabs.delete(id);
    return;
  }
  if (event.data?.type !== "SET_PUSH_BRANDING") return;
  const branding = {
    brandName: event.data.brandName,
    logoUrl: event.data.logoUrl
  };
  if (typeof event.waitUntil === "function") {
    event.waitUntil(writePushBranding(branding));
    return;
  }
  void writePushBranding(branding);
});

// ── Push ─────────────────────────────────────────────────
self.addEventListener("push", (event) => {
  // Android Chrome is STRICT: the showNotification promise must be the
  // direct argument to event.waitUntil(). Wrapping in async/await or
  // deferring via .catch() makes Chrome treat the push as "no
  // notification shown" and silently drops the OS banner (only the
  // in-app notification fires when the page is open). Keep this dead
  // simple — one waitUntil(showNotification(...)). No cache reads, no
  // branding enrichment, nothing async before the show call.

  let payload = { title: DEFAULT_BRAND_NAME, body: "" };
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { title: DEFAULT_BRAND_NAME, body: event.data.text() };
      } catch {
        // keep empty payload defaults
      }
    }
  }

  const kind = typeof payload.kind === "string" && payload.kind ? payload.kind : "info";
  const presentation = presentationForKind(kind);
  const brandName = typeof payload.brandName === "string" && payload.brandName.trim()
    ? payload.brandName.trim()
    : DEFAULT_BRAND_NAME;
  const brandLogo = sanitizeBrandLogo(payload.brandLogo);
  // Per-event glyph is the MAIN icon (so a delivery looks different from a failure
  // at a glance); the brand logo rides along as the expanded image (see options.image
  // below) + the brand name in the title, so identity is kept without hiding the glyph.
  const iconCandidate = payload.icon || presentation.icon || brandLogo || "/icons/icon-192.png";
  const title = withBrandTitle(payload.title || presentation.defaultTitle || DEFAULT_BRAND_NAME, brandName);
  // A phone shows roughly one line of body collapsed, and 90% of these run past
  // it - average 86 characters, longest 534. Truncating here at least breaks on
  // a word rather than mid-syllable, and the full text is on the row the
  // notification opens. The real fix is shorter bodies at the source; this
  // stops the ones already in flight reading as a broken sentence.
  const rawBody = String(payload.body || "");
  const body = rawBody.length > 120
    ? `${rawBody.slice(0, 117).replace(/[\s,;:·-]+\S*$/, "")}…`
    : rawBody;

  const options = {
    body,
    icon: iconCandidate,
    // Only a DELIBERATE content image, never the brand logo as a fallback.
    // Android renders a notification with an image as big-picture style, and in
    // that style the body is capped at one line even when expanded - so
    // attaching the logo to everything was spending the expanded view on a
    // picture and making the message unreadable. With no image it uses big-text
    // style instead, where expanding shows the WHOLE body. The brand is already
    // in the title and the glyph is already the icon; the logo was buying
    // nothing and costing the text.
    //
    // This is also the honest answer to "can it be smarter on phones that
    // truncate": nothing exposes a device's font or display size to us, so we
    // cannot adapt to it. What we can do is stop competing with our own text.
    image: payload.image || undefined,
    badge: payload.badge || DEFAULT_BADGE,
    tag: boundedNotificationTag(payload, kind),
    renotify: true,
    requireInteraction: typeof payload.requireInteraction === "boolean" ? payload.requireInteraction : !!presentation.requireInteraction,
    vibrate: Array.isArray(payload.vibrate) ? payload.vibrate : presentation.vibrate,
    timestamp: typeof payload.timestamp === "number" ? payload.timestamp : Date.now(),
    data: {
      url: payload.url || "/",
      kind,
      brandName
    }
  };

  // A tab on screen will play the Protohub chime, so the banner stays quiet.
  // Chrome rejects a silent notification that also asks to vibrate.
  const chimeInTab = aTabWillChime();
  if (chimeInTab) {
    options.silent = true;
    delete options.vibrate;
  }
  const chimeKey = `${options.tag}:${options.timestamp}`;

  // Single waitUntil wrapping showNotification directly. Match Ordello's
  // pattern exactly — this is the form Android Chrome reliably honors.
  // The chime request and pruning are chained AFTER the show so nothing async
  // precedes it.
  event.waitUntil(
    self.registration.showNotification(title, options)
      .then(() => (chimeInTab ? askTabsToChime(kind, title, chimeKey) : undefined))
      .then(pruneOldNotifications)
      // App icon badge (installed app only): a mark until the page opens and sets the exact unread count.
      .then(() => (self.navigator && typeof self.navigator.setAppBadge === "function" ? self.navigator.setAppBadge() : undefined))
      .catch(() => undefined)
  );
});

// Android drops new notifications once an app has ~50 live ones, so a busy day
// silently stopped delivering until somebody cleared the tray. Closing the
// oldest keeps the newest arriving. Nothing is lost - the in-app list is the
// record; the tray is a prompt.
async function pruneOldNotifications() {
  try {
    const live = await self.registration.getNotifications();
    if (live.length <= MAX_LIVE_NOTIFICATIONS) return;
    live
      .slice()
      .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
      .slice(0, live.length - MAX_LIVE_NOTIFICATIONS)
      .forEach((n) => n.close());
  } catch {
    // Pruning is housekeeping - never let it fail a delivered notification.
  }
}

// ── Subscription renewal ─────────────────────────────────
// Browsers rotate push subscriptions periodically. Without this handler the old
// endpoint simply dies: the server keeps sending to it, every send 410s, and
// the device receives nothing until the user opens the app and the page
// re-subscribes. That is the "it only works once I open the browser" symptom.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(renewPushSubscription(event));
});

async function renewPushSubscription(event) {
  try {
    const cache = await caches.open(PUSH_CONFIG_CACHE);
    const stored = await cache.match(PUSH_CONFIG_KEY);
    if (!stored) return;
    const config = await stored.json();
    const apiBase = String(config?.apiBase || "").replace(/\/$/, "");
    const vapidKey = String(config?.vapidPublicKey || "");
    if (!apiBase || !vapidKey) return;

    const oldEndpoint = event.oldSubscription?.endpoint || config.endpoint || null;
    const fresh = await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToUint8Array(vapidKey)
    });

    // Rotation is authenticated by possession of the OLD endpoint - the worker
    // has no session token. It can only move a subscription that already
    // exists, never create one, so knowing an endpoint grants nothing new.
    await fetch(`${apiBase}/api/push/rotate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ oldEndpoint, subscription: fresh.toJSON() })
    });

    await cache.put(PUSH_CONFIG_KEY, new Response(JSON.stringify({
      ...config, endpoint: fresh.endpoint
    }), { headers: { "Content-Type": "application/json" } }));
  } catch {
    // Nothing useful to do here - the page re-subscribes on next open, which is
    // the behaviour we had before this handler existed.
  }
}

function base64UrlToUint8Array(base64Url) {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = self.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

// ── Notification Click ───────────────────────────────────
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  if (event.action === "dismiss") return;

  const targetUrl = event.notification.data?.url || "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      // If an existing window is open, focus it and navigate
      for (const client of clients) {
        if (client.url.includes(self.location.origin)) {
          client.focus();
          client.postMessage({ type: "NAVIGATE", url: targetUrl });
          return;
        }
      }
      // Otherwise open a new window
      return self.clients.openWindow(targetUrl);
    })
  );
});

// ── Background Sync (future) ─────────────────────────────
self.addEventListener("sync", (event) => {
  // Placeholder for offline sync support
});
