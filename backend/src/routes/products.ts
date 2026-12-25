import { CURRENCIES } from "../lib/currencies.js";
import { randomUUID } from "node:crypto";
import { shareRepeatedPictures } from "../lib/shared-pictures.js";
import { humanFieldErrors } from "../lib/validation-message.js";
import { Router } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase.js";
import { requireAuth, requireRole, scopeOf } from "../middleware/auth.js";
import { logger } from "../lib/logger.js";
import { REPORT_ROW_CEILING } from "../lib/query-limits.js";
import { orderInventoryLinesFromRow } from "../lib/order-inventory.js";
import { costChangeImpact, needsFreezing } from "../lib/order-cogs.js";
import { frameBlockReason, landingPagesFromLinks } from "../lib/landing-pages.js";
import { silentFilterFor } from "../lib/product-launch.js";
import { cleanFieldOverrides } from "../lib/order-form-fields.js";

const router = Router();
router.use(requireAuth);
router.use((req, _res, next) => {
  const logBody = req.method === "POST" && !req.path.includes("/package-images/upload");
  logger.info("products route hit", { method: req.method, path: req.path, body: logBody ? req.body : undefined });
  next();
});

const IMAGE_DATA_URL_MAX_LENGTH = 14_200_000;
const mediaImageSchema = z.union([
  z.string().url().max(2048),
  // A 10 MB uploaded file expands when encoded as a data URL.
  z.string().regex(/^data:image\//).max(IMAGE_DATA_URL_MAX_LENGTH),
  z.literal("")
]).optional();
const packageMediaImageSchema = z.union([
  z.string().url().max(2048),
  // A 10 MB uploaded file expands when encoded as a data URL.
  z.string().regex(/^data:image\//).max(IMAGE_DATA_URL_MAX_LENGTH),
  z.literal("")
]).optional();

// Roles that never see prices still need to know a product HAS one: the app
// treats "no price, no stock, packages made of other products" as an old
// combo wrapper and hides it, so a new priced product with no stock yet
// vanished from the waybill list for the inventory role (BUG-1001).
const hasPricing = (product: any) => Array.isArray(product.pricings) && product.pricings.length > 0;

const productForMarketer = (product: any) => ({
  id: product.id,
  name: product.name,
  description: product.description ?? "",
  sku: "",
  active: product.active !== false,
  reorder_point: 0,
  warehouse_stock: 0,
  agent_stock: 0,
  units_sold: 0,
  package_description: product.package_description ?? "",
  available_states: product.available_states ?? [],
  catalog_type: product.catalog_type ?? "standard",
  form_custom_text: product.form_custom_text ?? "",
  form_field_overrides: cleanFieldOverrides(product.form_field_overrides),
  form_language: product.form_language === "fr" ? "fr" : "en",
  created_at: product.created_at,
  pricings: [],
  has_pricing: hasPricing(product),
  packages: (Array.isArray(product.packages) ? product.packages : [])
    .filter((pkg: any) => pkg?.active !== false)
    .map((pkg: any) => ({
      id: pkg.id,
      name: pkg.name,
      package_set: pkg.package_set ?? "Default",
      description: pkg.description ?? "",
      quantity: Number(pkg.quantity ?? 1),
      price: Number(pkg.price ?? 0),
      currency: pkg.currency ?? "NGN",
      display_order: Number(pkg.display_order ?? 0),
      active: pkg.active !== false,
      state_filter_mode: pkg.state_filter_mode ?? "all",
      state_restrictions: Array.isArray(pkg.state_restrictions) ? pkg.state_restrictions : [],
      requires_state_stock: pkg.requires_state_stock === true,
      featured_combo_card: pkg.featured_combo_card === true,
      unit_singular: pkg.unit_singular ?? "",
      unit_plural: pkg.unit_plural ?? "",
      attribution_product_id: pkg.attribution_product_id ?? null
    }))
});

// Inventory/logistics staff need quantities, SKUs and package composition to
// move stock, but not costs, selling prices or sales-routing assignments.
const productForInventoryOperations = (product: any) => {
  const { pricings: _pricings, dedicated_handlers: _handlers, ...operational } = product;
  return {
    ...operational,
    has_pricing: hasPricing(product),
    packages: (Array.isArray(product.packages) ? product.packages : []).map((pkg: any) => {
      const { price: _price, ...packageOperational } = pkg;
      return packageOperational;
    })
  };
};

// ── GET /api/products ─────────────────────────────────────
router.get("/", async (req, res) => {
  const { data, error } = await supabase
    .from("products")
    .select(`
      *,
      pricings: product_pricings!product_pricings_product_id_fkey(*),
      packages: product_packages!product_packages_product_id_fkey(*),
      dedicated_handlers: product_dedicated_handlers!product_dedicated_handlers_product_id_fkey(*)
    `)
    .eq("org_id", req.user!.orgId)
    .order("created_at", { ascending: false });

  if (error) { res.status(500).json({ error: error.message }); return; }
  const rows = req.query.shared_pictures === "1" ? shareRepeatedPictures(data ?? []) : data ?? [];
  res.json(
    req.user!.role === "Marketer"
      ? rows.map(productForMarketer)
      : req.user!.role === "Inventory Manager & Logistics Operations"
        ? rows.map(productForInventoryOperations)
        : rows
  );
});

// ── GET /api/products/landing-pages ───────────────────────
// Products & Stock "View landing page": every product's pages, read from its
// Tracking Hub links. Open to everyone who can see the product list - only
// the page address and the link's name leave, never Pixel ids or tokens.
const loadLandingPages = async (orgId: string) => {
  const { data, error } = await supabase
    .from("meta_capi_configs")
    .select("product_id, landing_page_url, label, active")
    .eq("org_id", orgId)
    .not("product_id", "is", null)
    .not("landing_page_url", "is", null);
  if (error) throw error;
  return landingPagesFromLinks(data ?? []);
};

router.get("/landing-pages", async (req, res) => {
  try {
    res.json({ pages: await loadLandingPages(req.user!.orgId) });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load landing pages." });
  }
});

// ── GET /api/products/landing-pages/frame-check?url= ──────
// Whether the site lets Protohub show the page inside its window. Only pages
// on the list above are fetched, so this cannot be pointed anywhere else.
router.get("/landing-pages/frame-check", async (req, res) => {
  const wanted = String(req.query.url ?? "");
  let pages;
  try {
    pages = await loadLandingPages(req.user!.orgId);
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load landing pages." }); return;
  }
  if (!pages.some((page) => page.url === wanted)) { res.status(404).json({ error: "That page is not on any product's tracking link." }); return; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(wanted, { redirect: "follow", signal: controller.signal, headers: { "User-Agent": "Protohub landing page preview" } });
    void response.body?.cancel().catch(() => undefined);
    res.json({ blocked: frameBlockReason(response.headers, req.get("origin") ?? null) });
  } catch {
    // Could not reach it from here: let the browser try, it may still load.
    res.json({ blocked: null });
  } finally {
    clearTimeout(timer);
  }
});

// ── POST /api/products ────────────────────────────────────
const ProductSchema = z.object({
  name:         z.string().min(1),
  sku:          z.string().min(1),
  description:  z.string().optional(),
  reorderPoint: z.number().int().min(0).default(10),
  active:       z.boolean().default(true),
  catalogType:  z.enum(["standard", "combo_only"]).default("standard")
});

router.post("/",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const parsed = ProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const { name, sku, description, reorderPoint, active, catalogType } = parsed.data;

    const { data, error } = await supabase
      .from("products")
      .insert({ org_id: req.user!.orgId, name, sku, description, reorder_point: reorderPoint, active, catalog_type: catalogType })
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        res.status(409).json({ error: `SKU "${sku}" already exists.` });
      } else {
        res.status(500).json({ error: error.message });
      }
      return;
    }
    res.status(201).json(data);
  }
);

// Dedicated handler weights (migration 148) — a rep's relative share of a
// product's dedicated-handler rotation. Not required to sum to 100; the
// backend just tracks each rep's ratio against the others.
const DedicatedHandlerWeightSchema = z.object({
  userId: z.string().uuid(),
  weight: z.number().int().min(0).max(100000)
});

// ── PATCH /api/products/:id ───────────────────────────────
router.patch("/:id",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const { id } = req.params;

    // Dedicated handler weights live in their own table (product_dedicated_handlers),
    // not a products column, so they're handled separately from the allow-list
    // update below. dedicated_handlers (new, weighted) and dedicated_handler_user_ids
    // (legacy, plain array) are two different write paths into that same table —
    // accepting both in one request would leave an ambiguous precedence rule to
    // remember, so reject that instead.
    const rawWeighted = req.body.dedicated_handlers;
    const rawLegacyIds = req.body.dedicated_handler_user_ids;
    if (rawWeighted !== undefined && rawLegacyIds !== undefined) {
      res.status(400).json({ error: "Send either dedicated_handler_user_ids or dedicated_handlers, not both." });
      return;
    }

    if (rawWeighted !== undefined || rawLegacyIds !== undefined) {
      // product_dedicated_handlers has no org_id column of its own — the shared
      // supabase client is service-role and bypasses RLS, so this ownership
      // check has to happen here, before touching that table, the same way the
      // final products update below is scoped by .eq("org_id", ...).
      const { data: owned } = await supabase.from("products").select("id").eq("id", id).eq("org_id", req.user!.orgId).maybeSingle();
      if (!owned) { res.status(404).json({ error: "Product not found." }); return; }
    }

    if (rawWeighted !== undefined) {
      const parsed = z.array(DedicatedHandlerWeightSchema).max(200).safeParse(rawWeighted);
      if (!parsed.success) { res.status(400).json({ error: "Invalid dedicated_handlers payload." }); return; }
      const entries = parsed.data;
      const ids = entries.map((e) => e.userId);
      if (new Set(ids).size !== ids.length) { res.status(400).json({ error: "Duplicate userId in dedicated_handlers." }); return; }
      if (ids.length > 0) {
        const { data: validUsers } = await supabase.from("users").select("id").eq("org_id", req.user!.orgId).in("id", ids);
        const validIds = new Set((validUsers ?? []).map((u) => u.id));
        const unknown = ids.filter((uid) => !validIds.has(uid));
        if (unknown.length > 0) { res.status(400).json({ error: `Unknown user id(s): ${unknown.join(", ")}` }); return; }
      }
      const { data: currentRows } = await supabase.from("product_dedicated_handlers").select("user_id").eq("product_id", id);
      const currentIds = new Set((currentRows ?? []).map((r) => r.user_id));
      const toRemove = [...currentIds].filter((uid) => !ids.includes(uid));
      if (toRemove.length > 0) {
        await supabase.from("product_dedicated_handlers").delete().eq("product_id", id).in("user_id", toRemove);
      }
      if (entries.length > 0) {
        const { error: upsertErr } = await supabase
          .from("product_dedicated_handlers")
          .upsert(entries.map((e) => ({ product_id: id, user_id: e.userId, weight: e.weight })), { onConflict: "product_id,user_id" });
        if (upsertErr) { res.status(500).json({ error: upsertErr.message }); return; }
      }
      req.body.dedicated_handler_user_ids = ids; // mirror — picked up by the allow-list loop below
    } else if (rawLegacyIds !== undefined) {
      // Diff-based, not replace-all: adding one rep via the plain-array path
      // (the existing toggle UI / "All sales reps" / "Clear" pills) defaults
      // only that new rep to weight 100 and leaves everyone else's custom
      // weight untouched, instead of resetting the whole set back to equal.
      const parsed = z.array(z.string().uuid()).max(200).safeParse(rawLegacyIds);
      if (!parsed.success) { res.status(400).json({ error: "Invalid dedicated_handler_user_ids payload." }); return; }
      const ids = [...new Set(parsed.data)];
      const { data: currentRows } = await supabase.from("product_dedicated_handlers").select("user_id").eq("product_id", id);
      const currentIds = new Set((currentRows ?? []).map((r) => r.user_id));
      const toRemove = [...currentIds].filter((uid) => !ids.includes(uid));
      const toAdd = ids.filter((uid) => !currentIds.has(uid));
      if (toRemove.length > 0) {
        await supabase.from("product_dedicated_handlers").delete().eq("product_id", id).in("user_id", toRemove);
      }
      if (toAdd.length > 0) {
        const { error: insertErr } = await supabase.from("product_dedicated_handlers").insert(toAdd.map((uid) => ({ product_id: id, user_id: uid, weight: 100 })));
        if (insertErr) { res.status(500).json({ error: insertErr.message }); return; }
      }
    }

    // Stock fields (warehouse_stock / agent_stock) are intentionally excluded.
    // All stock changes must go through /api/stock/* or /api/agents/:id/stock so
    // they generate stock_movements rows for the audit trail.
    const allowed = ["name", "sku", "description", "reorder_point", "active",
                     "units_sold",
                     "bonus_config", "available_states", "role",
                     "catalog_type",
                     "public_order_assignment_mode",
                     "dedicated_handler_user_id",
                     "dedicated_handler_user_ids",
                     "whatsapp_footage_image_url",
                     "image_url",
                     "can_be_cross_sell", "can_be_free_gift",
                     "cross_sell_product_ids", "cross_sell_price_overrides",
                     "cross_sell_state_restrictions",
                     "free_gift_product_ids", "free_gift_state_restrictions",
                     "alternative_product_ids",
                     "form_custom_text", "package_description",
                     // Per-product order form fields + language (migration 400, lib/order-form-fields.ts)
                     "form_field_overrides", "form_language",
                     // How one of this product is counted ("set"/"sets"); see lib/item-count-label.ts
                     "unit_singular", "unit_plural"];
    const updates: Record<string, unknown> = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if (updates.form_field_overrides !== undefined) updates.form_field_overrides = cleanFieldOverrides(updates.form_field_overrides);
    if (updates.form_language !== undefined && !["en", "fr"].includes(String(updates.form_language))) {
      res.status(400).json({ error: "The form language must be English or French." });
      return;
    }
    if (
      updates.public_order_assignment_mode !== undefined
      && !["inherit", "auto_assign", "manual_review"].includes(String(updates.public_order_assignment_mode))
    ) {
      res.status(400).json({ error: "Invalid public order assignment mode." });
      return;
    }

    const { data, error } = await supabase
      .from("products")
      .update(updates)
      .eq("id", id)
      .eq("org_id", req.user!.orgId)
      .select()
      .single();

    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data)  { res.status(404).json({ error: "Product not found." }); return; }
    res.json(data);
  }
);

// ── POST /api/products/:id/dedicated-handlers/reset-counts ─
// Manually zero a product's dedicated-handler assigned_count/last_assigned_at
// after a big weight edit. The weighted picker is self-correcting forever
// (no automatic reset needed for normal operation), but a large weight cut
// can leave the ratio metric "remembering" a rep's old, larger share for a
// long stretch — this lets an owner force an immediate step-change right
// after editing weights, rather than resetting on every minor tweak (which
// would be a surprising side effect of a routine edit).
router.post("/:id/dedicated-handlers/reset-counts",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const { id } = req.params;
    const { data: owned } = await supabase.from("products").select("id").eq("id", id).eq("org_id", req.user!.orgId).maybeSingle();
    if (!owned) { res.status(404).json({ error: "Product not found." }); return; }

    const { error } = await supabase
      .from("product_dedicated_handlers")
      .update({ assigned_count: 0, last_assigned_at: null })
      .eq("product_id", id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  }
);

// ── DELETE /api/products/:id ──────────────────────────────
router.delete("/:id",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    // ⚠️ REFUSE BEFORE THE DATABASE DOES. Migration 248 guards products against
    // any write that changes a stock figure outside the atomic writers, and a
    // DELETE of a product still holding stock is exactly that. Without this
    // check the guard fires and the officer gets a 500 carrying
    // "Use the inventory action API so the balance and ledger are committed
    // together" - true of a deduction, meaningless as an answer to "delete this
    // product". 23 of the 25 products currently hold stock, so this is the
    // normal case, not an edge one.
    const { data: existing } = await supabase
      .from("products")
      .select("name, warehouse_stock, agent_stock")
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId)
      .maybeSingle();
    if (!existing) { res.status(404).json({ error: "Product not found." }); return; }
    const held = Math.max(0, Number(existing.warehouse_stock ?? 0)) + Math.max(0, Number(existing.agent_stock ?? 0));
    if (held > 0) {
      res.status(409).json({
        error: `${existing.name} still holds ${held.toLocaleString()} unit${held === 1 ? "" : "s"} of stock. Move or write off the stock first - deleting it here would leave the balance and the ledger disagreeing.`
      });
      return;
    }

    const { error } = await supabase
      .from("products")
      .delete()
      .eq("id", req.params.id)
      .eq("org_id", req.user!.orgId);

    if (error) { res.status(500).json({ error: error.message }); return; }
    res.status(204).send();
  }
);

/** Verify a product ID belongs to the caller's org. Returns false and sends 404 if not. */
async function checkProductOrg(productId: string | string[], orgId: string, res: import("express").Response): Promise<boolean> {
  const id = Array.isArray(productId) ? productId[0]! : productId;
  const { data } = await supabase.from("products").select("id").eq("id", id).eq("org_id", orgId).single();
  if (!data) { res.status(404).json({ error: "Product not found." }); return false; }
  return true;
}

const isMissingPackageOfferSyncColumnError = (
  error: { message?: string; details?: string; hint?: string } | null | undefined
) => /offer_sync_/i.test(`${error?.message ?? ""} ${error?.details ?? ""} ${error?.hint ?? ""}`);

const withoutPackageOfferSyncColumns = (payload: Record<string, unknown>) => {
  const {
    offer_sync_enabled,
    offer_sync_source_product_id,
    offer_sync_source_package_id,
    ...fallback
  } = payload;
  return fallback;
};

const cleanPackageSetLabel = (value: unknown) =>
  String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 80) || "Default";

// ── GET /api/products/:id/pricings ────────────────────────
router.get("/:id/pricings", requireRole("Owner", "Admin", "Manager", "Sales Rep", "Viewer", "Recovery Rep", "Sales Closer"), async (req, res) => {
  if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
  if (req.user!.role === "Marketer") {
    res.json([]);
    return;
  }
  const { data, error } = await supabase
    .from("product_pricings")
    .select("*")
    .eq("product_id", req.params.id);
  if (error) { res.status(500).json({ error: error.message }); return; }
  res.json(data);
});

// ── POST /api/products/:id/pricings ──────────────────────
const PricingSchema = z.object({
  currency:     z.enum(CURRENCIES),
  sellingPrice: z.number().min(0),
  unitCost:     z.number().min(0),
  isPrimary:    z.boolean().default(false)
});

router.post("/:id/pricings",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
    const parsed = PricingSchema.safeParse(req.body);
    if (!parsed.success) {
      logger.error("createPricing validation failed", { body: req.body, errors: humanFieldErrors(parsed.error) });
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const { currency, sellingPrice, unitCost, isPrimary } = parsed.data;
    logger.info("createPricing", { productId: req.params.id, currency, sellingPrice, unitCost, isPrimary });

    // If setting as primary, clear other primaries first
    if (isPrimary) {
      await supabase
        .from("product_pricings")
        .update({ is_primary: false })
        .eq("product_id", req.params.id);
    }

    const { data, error } = await supabase
      .from("product_pricings")
      .upsert({
        product_id: req.params.id,
        currency,
        selling_price: sellingPrice,
        unit_cost: unitCost,
        is_primary: isPrimary
      }, { onConflict: "product_id,currency" })
      .select()
      .single();

    if (error) {
      logger.error("createPricing db error", { error: error.message });
      res.status(500).json({ error: error.message });
      return;
    }
    logger.info("createPricing saved", { id: data?.id });
    res.status(201).json(data);
  }
);

// ── GET /api/products/:id/packages ───────────────────────
router.get("/:id/packages", async (req, res) => {
  if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
  const { data, error } = await supabase
    .from("product_packages")
    .select("*")
    .eq("product_id", req.params.id)
    .order("display_order");
  if (error) { res.status(500).json({ error: error.message }); return; }
  if (req.user!.role === "Marketer") {
    res.json((data ?? []).filter((pkg: any) => pkg?.active !== false).map((pkg: any) => productForMarketer({ packages: [pkg] }).packages[0]));
    return;
  }
  if (req.user!.role === "Inventory Manager & Logistics Operations") {
    res.json((data ?? []).map((pkg: any) => {
      const { price: _price, ...operational } = pkg;
      return operational;
    }));
    return;
  }
  res.json(data);
});

// ── POST /api/products/package-images/upload ─────────────
// Accepts a base64 data URL from the inventory editor and uploads it to the
// `package-images` Supabase Storage bucket. Returns the public CDN URL so the
// frontend can store just the URL on the package row (instead of inline base64).
const PackageImageUploadSchema = z.object({
  dataUrl: z.string().regex(/^data:image\/(png|jpe?g|webp|svg\+xml);base64,/i),
  filename: z.string().max(200).optional()
});
const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg"
};
router.post("/package-images/upload",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const parsed = PackageImageUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const match = parsed.data.dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
    if (!match) {
      res.status(400).json({ error: "Invalid image data URL." });
      return;
    }
    const mime = match[1].toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext) {
      res.status(400).json({ error: `Unsupported image type: ${mime}.` });
      return;
    }
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length > 10 * 1024 * 1024) {
      res.status(413).json({ error: "Image exceeds 10 MB limit." });
      return;
    }
    const orgId = req.user!.orgId;
    const objectName = `${orgId}/${randomUUID()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("package-images")
      .upload(objectName, buffer, { contentType: mime, upsert: false });
    if (uploadError) {
      logger.error("package image upload failed", { orgId, objectName, error: uploadError.message });
      res.status(500).json({ error: uploadError.message });
      return;
    }
    const { data: publicData } = supabase.storage.from("package-images").getPublicUrl(objectName);
    res.status(201).json({ url: publicData.publicUrl, path: objectName });
  }
);

// ── POST /api/products/product-videos/upload ──────────────
// Short product/usage videos (e.g. WhatsApp upsell). Uploaded to the public
// `product-videos` bucket; returns the CDN URL to store on the offer.
const VIDEO_MIME_EXT: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };
router.post("/product-videos/upload",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
    const match = dataUrl.match(/^data:(video\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
    if (!match) { res.status(400).json({ error: "Invalid video data URL (mp4 / webm / mov)." }); return; }
    const mime = match[1].toLowerCase();
    const ext = VIDEO_MIME_EXT[mime];
    if (!ext) { res.status(400).json({ error: `Unsupported video type: ${mime}. Use MP4, WebM or MOV.` }); return; }
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length > 50 * 1024 * 1024) { res.status(413).json({ error: "Video exceeds 50 MB. Keep it a short clip, or paste a YouTube link instead." }); return; }
    const orgId = req.user!.orgId;
    const objectName = `${orgId}/${randomUUID()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("product-videos")
      .upload(objectName, buffer, { contentType: mime, upsert: false });
    if (uploadError) {
      logger.error("product video upload failed", { orgId, objectName, error: uploadError.message });
      res.status(500).json({ error: uploadError.message });
      return;
    }
    const { data: publicData } = supabase.storage.from("product-videos").getPublicUrl(objectName);
    res.status(201).json({ url: publicData.publicUrl, path: objectName });
  }
);

// ── POST /api/products/:id/packages ──────────────────────
const PackageComponentSchema = z.object({
  componentId: z.string().min(1).max(120).optional(),
  productId: z.string().uuid(),
  quantity: z.number().int().min(1).default(1),
  isFreeGift: z.boolean().default(false),
  // When true, this component still deducts stock on delivery but is hidden
  // from the customer-facing breakdown on the order form (e.g. a part already
  // implied by the combo name, so listing it would just confuse the buyer).
  hiddenFromCustomer: z.boolean().optional(),
  note: z.string().max(160).optional()
});

const CompanionSchema = z.object({
  companionId:        z.string().min(1).max(120).optional(),
  productId:         z.string().uuid(),
  packageId:         z.string().uuid().optional(),
  bundleComponents:  z.array(PackageComponentSchema).default([]),
  hideSiblingSingleAddOns: z.boolean().optional(),
  active:            z.boolean().default(true),
  quantity:          z.number().int().min(1).default(1),
  pricingMode:       z.enum(["free", "fixed", "use_product_price"]).default("free"),
  fixedPrice:        z.number().min(0).optional(),
  stateFilterMode:   z.enum(["all", "allow", "block"]).default("all"),
  stateRestrictions: z.array(z.string()).default([]),
  requiresStateStock: z.boolean().default(false),
  autoInclude:       z.boolean().default(false),
  placement:         z.enum(["inline", "upsell"]).default("inline"),
  // Cross-sell display extras (optional — for big card-mode bumps before submit)
  pitch:             z.string().max(160).optional(),
  badgeText:         z.string().max(60).optional(),
  headline:          z.string().max(120).optional(),
  summaryOverride:   z.string().max(220).optional(),
  ctaText:           z.string().max(50).optional(),
  declineText:       z.string().max(80).optional(),
  imageUrl:          mediaImageSchema,
  videoUrl:          z.string().url().max(2048).optional().or(z.literal("")),
  embedHtml:         z.string().max(20000).optional().or(z.literal("")),
  priority:          z.number().int().optional(),
  displayMode:       z.enum(["compact", "card", "showcase"]).optional(),
  proofMode:         z.enum(["real", "promo_copy", "hidden"]).optional(),
  urgencyMode:       z.enum(["standard", "price_loss"]).optional(),
  promoAllTimeBuyerCount:       z.number().int().min(0).max(10_000_000).optional(),
  promoBuyersLast24HoursCount:  z.number().int().min(0).max(10_000).optional(),
  promoLastAddedRelative:       z.string().max(60).optional(),
  promoIsMostAdded:             z.boolean().optional()
});
const PackageSchema = z.object({
  name:         z.string().min(1),
  packageSet:   z.string().trim().max(80).optional(),
  description:  z.string().optional(),
  quantity:     z.number().int().min(1),
  price:        z.number().min(0),
  currency:     z.enum(CURRENCIES).default("NGN"),
  displayOrder: z.number().int().default(0),
  active:       z.boolean().default(false),
  stateFilterMode:   z.enum(["all", "allow", "block"]).default("all"),
  stateRestrictions: z.array(z.string()).default([]),
  requiresStateStock: z.boolean().default(false),
  featuredComboCard: z.boolean().default(false),
  imageUrl:          packageMediaImageSchema,
  imageUrls:         z.array(packageMediaImageSchema.unwrap()).max(15).default([]),
  videoUrl:          z.string().url().max(2048).nullable().optional().or(z.literal("")),
  unitSingular:     z.string().trim().max(20).nullable().optional(),
  unitPlural:       z.string().trim().max(20).nullable().optional(),
  attributionProductId: z.string().uuid().nullable().optional(),
  companionProducts: z.array(CompanionSchema).default([]),
  packageComponents: z.array(PackageComponentSchema).default([]),
  offerSyncEnabled: z.boolean().default(false),
  offerSyncSourceProductId: z.string().uuid().nullable().optional(),
  offerSyncSourcePackageId: z.string().uuid().nullable().optional()
});

router.post("/:id/packages",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
    const parsed = PackageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const {
      name,
      packageSet,
      description,
      quantity,
      price,
      currency,
      displayOrder,
      active,
      stateFilterMode,
      stateRestrictions,
      requiresStateStock,
      featuredComboCard,
      imageUrl,
      imageUrls,
      videoUrl,
      unitSingular,
      unitPlural,
      attributionProductId,
      companionProducts,
      packageComponents,
      offerSyncEnabled,
      offerSyncSourceProductId,
      offerSyncSourcePackageId
    } = parsed.data;
    const insertPayload = {
      product_id: req.params.id,
      name,
      package_set: cleanPackageSetLabel(packageSet),
      description,
      quantity,
      price,
      currency,
      display_order: displayOrder,
      active,
      state_filter_mode: stateFilterMode,
      state_restrictions: stateFilterMode === "all" ? [] : stateRestrictions,
      requires_state_stock: requiresStateStock,
      featured_combo_card: featuredComboCard,
      image_url: imageUrl ?? null,
      image_urls: imageUrls.filter((url) => url && url.trim()),
      video_url: videoUrl?.trim() || null,
      unit_singular: unitSingular?.trim() || null,
      unit_plural: unitPlural?.trim() || null,
      attribution_product_id: attributionProductId ?? null,
      companion_products: companionProducts,
      package_components: packageComponents,
      offer_sync_enabled: offerSyncEnabled,
      offer_sync_source_product_id: offerSyncEnabled ? offerSyncSourceProductId ?? null : null,
      offer_sync_source_package_id: offerSyncEnabled ? offerSyncSourcePackageId ?? null : null
    };
    let { data, error } = await supabase
      .from("product_packages")
      .insert(insertPayload)
      .select()
      .single();
    if (error && isMissingPackageOfferSyncColumnError(error)) {
      ({ data, error } = await supabase
        .from("product_packages")
        .insert(withoutPackageOfferSyncColumns(insertPayload))
        .select()
        .single());
    }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.status(201).json(data);
  }
);

// ── PATCH /api/products/:id/packages/:pkgId ─────────────
const PackageUpdateSchema = z.object({
  name:         z.string().min(1).optional(),
  packageSet:   z.string().trim().max(80).optional(),
  description:  z.string().optional(),
  quantity:     z.number().int().min(1).optional(),
  price:        z.number().min(0).optional(),
  currency:     z.enum(CURRENCIES).optional(),
  displayOrder: z.number().int().optional(),
  active:       z.boolean().optional(),
  stateFilterMode:   z.enum(["all", "allow", "block"]).optional(),
  stateRestrictions: z.array(z.string()).optional(),
  requiresStateStock: z.boolean().optional(),
  featuredComboCard: z.boolean().optional(),
  imageUrl:          packageMediaImageSchema,
  imageUrls:         z.array(packageMediaImageSchema.unwrap()).max(15).optional(),
  videoUrl:          z.string().url().max(2048).nullable().optional().or(z.literal("")),
  unitSingular:     z.string().trim().max(20).nullable().optional(),
  unitPlural:       z.string().trim().max(20).nullable().optional(),
  attributionProductId: z.string().uuid().nullable().optional(),
  companionProducts: z.array(CompanionSchema).optional(),
  packageComponents: z.array(PackageComponentSchema).optional(),
  offerSyncEnabled: z.boolean().optional(),
  offerSyncSourceProductId: z.string().uuid().nullable().optional(),
  offerSyncSourcePackageId: z.string().uuid().nullable().optional()
});

router.patch("/:id/packages/:pkgId",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
    const parsed = PackageUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: humanFieldErrors(parsed.error) });
      return;
    }
    const updates: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.packageSet !== undefined) updates.package_set = cleanPackageSetLabel(parsed.data.packageSet);
    if (parsed.data.description !== undefined) updates.description = parsed.data.description;
    if (parsed.data.quantity !== undefined) updates.quantity = parsed.data.quantity;
    if (parsed.data.price !== undefined) updates.price = parsed.data.price;
    if (parsed.data.currency !== undefined) updates.currency = parsed.data.currency;
    if (parsed.data.displayOrder !== undefined) updates.display_order = parsed.data.displayOrder;
    if (parsed.data.active !== undefined) updates.active = parsed.data.active;
    if (parsed.data.stateFilterMode !== undefined) updates.state_filter_mode = parsed.data.stateFilterMode;
    if (parsed.data.stateRestrictions !== undefined) updates.state_restrictions = parsed.data.stateFilterMode === "all" ? [] : parsed.data.stateRestrictions;
    if (parsed.data.requiresStateStock !== undefined) updates.requires_state_stock = parsed.data.requiresStateStock;
    if (parsed.data.featuredComboCard !== undefined) updates.featured_combo_card = parsed.data.featuredComboCard;
    if (parsed.data.imageUrl !== undefined) updates.image_url = parsed.data.imageUrl || null;
    if (parsed.data.imageUrls !== undefined) updates.image_urls = parsed.data.imageUrls.filter((url) => url && url.trim());
    if (parsed.data.videoUrl !== undefined) updates.video_url = parsed.data.videoUrl?.trim() || null;
    if (parsed.data.unitSingular !== undefined) updates.unit_singular = parsed.data.unitSingular ? parsed.data.unitSingular.trim() : null;
    if (parsed.data.unitPlural !== undefined) updates.unit_plural = parsed.data.unitPlural ? parsed.data.unitPlural.trim() : null;
    if (parsed.data.attributionProductId !== undefined) updates.attribution_product_id = parsed.data.attributionProductId ?? null;
    if (parsed.data.companionProducts !== undefined) updates.companion_products = parsed.data.companionProducts;
    if (parsed.data.packageComponents !== undefined) updates.package_components = parsed.data.packageComponents;
    if (parsed.data.offerSyncEnabled !== undefined) updates.offer_sync_enabled = parsed.data.offerSyncEnabled;
    if (parsed.data.offerSyncSourceProductId !== undefined) updates.offer_sync_source_product_id = parsed.data.offerSyncEnabled === false ? null : parsed.data.offerSyncSourceProductId;
    if (parsed.data.offerSyncSourcePackageId !== undefined) updates.offer_sync_source_package_id = parsed.data.offerSyncEnabled === false ? null : parsed.data.offerSyncSourcePackageId;

    let { data, error } = await supabase
      .from("product_packages")
      .update(updates)
      .eq("id", req.params.pkgId)
      .eq("product_id", req.params.id)
      .select()
      .single();
    if (error && isMissingPackageOfferSyncColumnError(error)) {
      const fallbackUpdates = withoutPackageOfferSyncColumns(updates);
      if (Object.keys(fallbackUpdates).length > 0) {
        ({ data, error } = await supabase
          .from("product_packages")
          .update(fallbackUpdates)
          .eq("id", req.params.pkgId)
          .eq("product_id", req.params.id)
          .select()
          .single());
      }
    }
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data) { res.status(404).json({ error: "Package not found." }); return; }

    if (parsed.data.companionProducts !== undefined) {
      const { error: linkedUpdateError } = await supabase
        .from("product_packages")
        .update({ companion_products: parsed.data.companionProducts })
        .eq("product_id", req.params.id)
        .eq("offer_sync_enabled", true)
        .eq("offer_sync_source_product_id", req.params.id)
        .eq("offer_sync_source_package_id", req.params.pkgId)
        .neq("id", req.params.pkgId);
      if (linkedUpdateError && !isMissingPackageOfferSyncColumnError(linkedUpdateError)) {
        logger.error("package offer sync propagation failed", {
          productId: req.params.id,
          packageId: req.params.pkgId,
          error: linkedUpdateError.message
        });
      }
    }

    res.json(data);
  }
);

// ── DELETE /api/products/:id/packages/:pkgId ────────────
router.delete("/:id/packages/:pkgId",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
    const { error } = await supabase
      .from("product_packages")
      .delete()
      .eq("id", req.params.pkgId)
      .eq("product_id", req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.status(204).send();
  }
);

// ── DELETE /api/products/:id/pricings/:currency ─────────
router.delete("/:id/pricings/:currency",
  requireRole("Owner", "Admin"),
  async (req, res) => {
    if (!await checkProductOrg(req.params.id, req.user!.orgId, res)) return;
    const { error } = await supabase
      .from("product_pricings")
      .delete()
      .eq("product_id", req.params.id)
      .eq("currency", (req.params.currency as string).toUpperCase());
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.status(204).send();
  }
);

// ══ Freezing what an order cost us ════════════════════════
//
// ⚠️ Nothing used to store the cost that applied when an order was sold, so
// every report recomputed COGS from TODAY'S unit_cost. Editing one product's
// cost therefore restated every order ever sold containing it - raising the
// Multi Corner Storage Shelf by ₦500 would have erased ₦48,500 of reported
// profit going back to July, from weeks already reported on.
//
// A delivered order's cost is now settled, like a closed week.

type CostMap = Map<string, { byCurrency: Map<string, number>; primary: number; hasPrimary: boolean }>;

async function loadCostMap(): Promise<CostMap> {
  const map: CostMap = new Map();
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

const unitCostFrom = (map: CostMap, productId?: string | null, currency?: string | null) => {
  if (!productId) return 0;
  const entry = map.get(productId);
  if (!entry) return 0;
  if (currency && entry.byCurrency.has(currency)) return entry.byCurrency.get(currency) ?? 0;
  if (entry.hasPrimary) return entry.primary;
  const first = entry.byCurrency.values().next();
  return first.done ? 0 : first.value;
};

const ORDER_COGS_COLUMNS =
  "id, status, currency, quantity, product_id, product_name, package_components_snapshot, "
  + "cross_sell_lines, additional_lines, free_gift_lines, cogs_snapshot";

/** Freeze every delivered order that has no snapshot yet. Idempotent. */
async function freezeDeliveredCogs(orgId: string, onlyProductId?: string) {
  const { data } = await supabase.from("orders")
    .select(ORDER_COGS_COLUMNS).neq("launch_stage", "silent")
    .eq("org_id", orgId).eq("status", "Delivered")
    .is("cogs_snapshot", null)
    .limit(REPORT_ROW_CEILING);
  const rows = ((data ?? []) as any[]).filter((row) => needsFreezing(row));
  if (rows.length === 0) return { frozen: 0, units: 0 };

  const costs = await loadCostMap();
  const now = new Date().toISOString();
  let frozen = 0;
  let units = 0;

  for (const row of rows) {
    const lines = orderInventoryLinesFromRow(row);
    // Freezing only orders containing one product still freezes the WHOLE
    // order's cost - a partial snapshot would be worse than none, because the
    // rest of the order would keep drifting with future price edits.
    if (onlyProductId && !lines.some((line) => line.productId === onlyProductId)) continue;
    const cogs = lines.reduce(
      (sum, line) => sum + line.quantity * unitCostFrom(costs, line.productId, row.currency), 0);
    const { error } = await supabase.from("orders")
      .update({ cogs_snapshot: cogs, cogs_snapshot_at: now, cogs_snapshot_source: "freeze" })
      .eq("id", row.id).eq("org_id", orgId).is("cogs_snapshot", null);
    if (!error) {
      frozen += 1;
      units += lines
        .filter((line) => !onlyProductId || line.productId === onlyProductId)
        .reduce((sum, line) => sum + line.quantity, 0);
    }
  }
  return { frozen, units };
}

// ── POST /api/products/freeze-cogs ────────────────────────
router.post("/freeze-cogs", requireRole("Owner"), async (req, res) => {
  try {
    const result = await freezeDeliveredCogs(req.user!.orgId);
    res.json({
      ...result,
      message: result.frozen === 0
        ? "Every delivered order was already frozen."
        : `Froze ${result.frozen} delivered order${result.frozen === 1 ? "" : "s"} at today's costs. Future cost changes will not move them.`
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not freeze order costs." });
  }
});

// ── GET /api/products/cost-changes ────────────────────────
// The audit log doubles as a cost HISTORY: given a date, the cost that applied
// then is recoverable by stepping back through changes made after it. Needed
// because orders.cogs_snapshot freezes an order's TOTAL, which cannot answer
// "what did this one line cost" in a per-line profit breakdown.
router.get("/cost-changes", async (req, res) => {
  try {
    const { data, error } = await supabase.from("product_cost_changes")
      .select("product_id, product_name, currency, previous_unit_cost, new_unit_cost, created_at")
      .eq("org_id", req.user!.orgId)
      .order("created_at", { ascending: false })
      .limit(REPORT_ROW_CEILING);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({
      changes: ((data ?? []) as any[]).map((row) => ({
        productId: row.product_id,
        productName: row.product_name ?? "",
        currency: row.currency ?? "NGN",
        previousUnitCost: Number(row.previous_unit_cost ?? 0),
        newUnitCost: Number(row.new_unit_cost ?? 0),
        createdAt: row.created_at
      }))
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load cost changes." });
  }
});

// ── GET /api/products/:id/cost-change-preview?newUnitCost= ──
router.get("/:id/cost-change-preview", requireRole("Owner", "Admin"), async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const newUnitCost = Number(req.query.newUnitCost);
    const { data: product } = await supabase.from("products")
      .select("id, name").eq("id", req.params.id).eq("org_id", orgId).maybeSingle();
    if (!product) { res.status(404).json({ error: "That product no longer exists." }); return; }

    const { data: pricing } = await supabase.from("product_pricings")
      .select("currency, unit_cost, is_primary").eq("product_id", product.id);
    const primary = ((pricing ?? []) as any[]).find((row) => row.is_primary) ?? (pricing ?? [])[0];

    const { data: orders } = await supabase.from("orders")
      .select(ORDER_COGS_COLUMNS).neq("launch_stage", silentFilterFor(scopeOf(req).role))
      .eq("org_id", orgId).eq("status", "Delivered").limit(REPORT_ROW_CEILING);

    const delivered = ((orders ?? []) as any[])
      .map((row) => ({ row, lines: orderInventoryLinesFromRow(row) }))
      .filter((entry) => entry.lines.some((line) => line.productId === product.id))
      .map((entry) => ({
        units: entry.lines.filter((line) => line.productId === product.id)
          .reduce((sum, line) => sum + line.quantity, 0),
        frozen: entry.row.cogs_snapshot !== null && entry.row.cogs_snapshot !== undefined
      }));

    res.json({
      productId: product.id,
      productName: product.name,
      currency: primary?.currency ?? "NGN",
      impact: costChangeImpact({
        previousUnitCost: Number(primary?.unit_cost ?? 0),
        newUnitCost: Number.isFinite(newUnitCost) ? newUnitCost : Number(primary?.unit_cost ?? 0),
        deliveredOrders: delivered
      })
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not work out the impact." });
  }
});

const CostChangeSchema = z.object({
  newUnitCost: z.coerce.number().min(0).max(1_000_000_000),
  reason: z.string().trim().max(250).default(""),
  /** Freeze history first. Off is allowed but has to be chosen deliberately. */
  freezeHistory: z.boolean().default(true)
}).strict();

// ── POST /api/products/:id/change-cost ────────────────────
router.post("/:id/change-cost", requireRole("Owner"), async (req, res) => {
  try {
    const parsed = CostChangeSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
    const orgId = req.user!.orgId;
    const body = parsed.data;

    const { data: product } = await supabase.from("products")
      .select("id, name").eq("id", req.params.id).eq("org_id", orgId).maybeSingle();
    if (!product) { res.status(404).json({ error: "That product no longer exists." }); return; }

    const { data: pricingRows } = await supabase.from("product_pricings")
      .select("id, currency, unit_cost, is_primary").eq("product_id", product.id);
    const primary = ((pricingRows ?? []) as any[]).find((row) => row.is_primary) ?? (pricingRows ?? [])[0];
    if (!primary) { res.status(400).json({ error: "This product has no pricing to change." }); return; }
    const previousUnitCost = Number(primary.unit_cost ?? 0);

    // ⚠️ Freeze BEFORE the price moves. Doing it after would snapshot every
    // historical order at the NEW cost, permanently baking in the restatement
    // this whole mechanism exists to prevent. Order matters absolutely.
    const frozen = body.freezeHistory
      ? await freezeDeliveredCogs(orgId, product.id)
      : { frozen: 0, units: 0 };

    const { error: priceError } = await supabase.from("product_pricings")
      .update({ unit_cost: body.newUnitCost }).eq("id", primary.id);
    if (priceError) { res.status(500).json({ error: priceError.message }); return; }

    const { data: actor } = await supabase.from("users").select("name").eq("id", req.user!.id).maybeSingle();
    await supabase.from("product_cost_changes").insert({
      org_id: orgId,
      product_id: product.id,
      product_name: product.name,
      currency: primary.currency ?? "NGN",
      previous_unit_cost: previousUnitCost,
      new_unit_cost: body.newUnitCost,
      orders_frozen: frozen.frozen,
      units_frozen: frozen.units,
      reason: body.reason,
      changed_by: req.user!.id,
      changed_by_name: String(actor?.name ?? "").trim() || "Unknown"
    });

    res.json({
      productId: product.id,
      previousUnitCost,
      newUnitCost: body.newUnitCost,
      ordersFrozen: frozen.frozen,
      unitsFrozen: frozen.units
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not change that cost." });
  }
});

export default router;
