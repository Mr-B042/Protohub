import { Router } from "express";
import { branchCountry } from "../lib/branch-country.js";
import rateLimit from "express-rate-limit";
import { supabase } from "../lib/supabase.js";
import {
  packageAllowsState,
  packageAvailabilityForState,
  packageHasAgentStateStock,
  type PackageAvailabilityPackage
} from "../lib/package-availability.js";
import { readSettings } from "./embed-settings.js";
import { cleanFieldOverrides } from "../lib/order-form-fields.js";

const router = Router();

// 120 req/min per IP — read-only, embed forms may legitimately call on load.
const readRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again shortly." }
});

// ── Sanitisation helpers ─────────────────────────────────
// Strip internal fields (cost, inventory, bonus config, org_id, …) before
// shipping a product to an unauthenticated visitor.
type DbPricing = { currency: string; selling_price: number; is_primary: boolean };
type DbCompanion = {
  companionId?: string;
  productId: string; packageId?: string; quantity: number; pricingMode: string;
  bundleComponents?: DbPackageComponent[] | null;
  hideSiblingSingleAddOns?: boolean;
  active?: boolean;
  fixedPrice?: number; stateFilterMode?: "all" | "allow" | "block"; stateRestrictions?: string[]; autoInclude?: boolean;
  requiresStateStock?: boolean;
  placement?: "inline" | "upsell";
  pitch?: string;
  badgeText?: string;
  headline?: string;
  summaryOverride?: string;
  ctaText?: string;
  declineText?: string;
  imageUrl?: string;
  videoUrl?: string;
  embedHtml?: string;
  priority?: number;
  displayMode?: "compact" | "card" | "showcase";
  proofMode?: "real" | "promo_copy" | "hidden";
  urgencyMode?: "standard" | "price_loss";
  promoAllTimeBuyerCount?: number;
  promoBuyersLast24HoursCount?: number;
  promoLastAddedRelative?: string;
  promoIsMostAdded?: boolean;
};
type CompanionSocialProof = {
  buyersTodayCount: number;
  buyersLast24HoursCount: number;
  recentBuyerCount: number;
  allTimeBuyerCount: number;
  lastOrderedAt: string | null;
  isMostAdded: boolean;
};
type DbPackageComponent = {
  componentId?: string;
  component_id?: string;
  productId: string;
  product_id?: string;
  quantity: number;
  isFreeGift?: boolean;
  is_free_gift?: boolean;
  hiddenFromCustomer?: boolean;
  hidden_from_customer?: boolean;
  note?: string;
};
type DbPackage = {
  id: string; name: string; description: string | null; quantity: number;
  package_set?: string | null;
  price: number; currency: string; display_order: number; active: boolean;
  state_filter_mode?: "all" | "allow" | "block" | null;
  state_restrictions?: string[] | null;
  requires_state_stock?: boolean | null;
  featured_combo_card?: boolean | null;
  image_url?: string | null;
  image_urls?: string[] | null;
  unit_singular?: string | null;
  unit_plural?: string | null;
  attribution_product_id?: string | null;
  companion_products: DbCompanion[] | null;
  package_components: DbPackageComponent[] | null;
};
type DbProduct = {
  id: string; org_id: string;
  name: string; description: string | null;
  package_description?: string | null;
  active: boolean; available_states: string[] | null;
  catalog_type?: "standard" | "combo_only" | null;
  can_be_cross_sell: boolean | null; can_be_free_gift: boolean | null;
  cross_sell_product_ids: string[] | null;
  cross_sell_state_restrictions: Record<string, string[]> | null;
  cross_sell_price_overrides: Record<string, number> | null;
  free_gift_product_ids: string[] | null;
  free_gift_state_restrictions: Record<string, string[]> | null;
  alternative_product_ids: string[] | null;
  form_custom_text: string | null;
  form_field_overrides?: unknown;
  form_language?: string | null;
  pricings: DbPricing[];
  packages: DbPackage[];
};

const sanitisePricing = (p: DbPricing) => ({
  currency:     p.currency,
  sellingPrice: p.selling_price,
  isPrimary:    p.is_primary
});

const companionIsActive = (companion: Pick<DbCompanion, "active"> | null | undefined) => companion?.active !== false;

const sanitisePackageComponents = (components: DbPackageComponent[] | null | undefined) =>
  (components ?? []).map((component) => {
    const productId = component.productId ?? component.product_id ?? "";
    return {
      componentId: component.componentId ?? component.component_id ?? "",
      productId,
      quantity: component.quantity,
      isFreeGift: component.isFreeGift ?? component.is_free_gift ?? false,
      hiddenFromCustomer: component.hiddenFromCustomer ?? component.hidden_from_customer ?? false,
      note: component.note ?? ""
    };
  });

const sanitisePackage = (p: DbPackage, companionSocialProofByProductId?: Record<string, CompanionSocialProof>) => ({
  id:           p.id,
  name:         p.name,
  packageSet:   p.package_set ?? "Default",
  description:  p.description ?? "",
  quantity:     p.quantity,
  price:        p.price,
  currency:     p.currency,
  displayOrder: p.display_order,
  active:       p.active,
  stateFilterMode: p.state_filter_mode ?? "all",
  stateRestrictions: p.state_restrictions ?? [],
  requiresStateStock: p.requires_state_stock === true,
  featuredComboCard: p.featured_combo_card === true,
  imageUrl: p.image_url ?? "",
  imageUrls: p.image_urls ?? [],
  unitSingular: p.unit_singular ?? null,
  unitPlural: p.unit_plural ?? null,
  attributionProductId: p.attribution_product_id ?? null,
  companionProducts: (p.companion_products ?? []).filter(companionIsActive).map((c) => {
    const restrictions = c.stateRestrictions ?? [];
    const stateFilterMode =
      c.stateFilterMode === "block"
        ? "block"
        : c.stateFilterMode === "allow"
          ? (restrictions.length > 0 ? "allow" : "all")
          : "all";
    return ({
      companionId:       c.companionId ?? "",
      productId:         c.productId,
      packageId:         c.packageId ?? null,
      bundleComponents:  sanitisePackageComponents(c.bundleComponents),
      hideSiblingSingleAddOns: c.hideSiblingSingleAddOns === true,
      active:            true,
      quantity:          c.quantity,
      pricingMode:       c.pricingMode,
      fixedPrice:        c.fixedPrice ?? null,
      stateFilterMode,
      stateRestrictions: restrictions,
      requiresStateStock: c.requiresStateStock === true,
      autoInclude:       c.autoInclude ?? false,
      placement:         c.placement ?? "inline",
      pitch:             c.pitch ?? "",
      badgeText:         c.badgeText ?? "",
      headline:          c.headline ?? "",
      summaryOverride:   c.summaryOverride ?? "",
      ctaText:           c.ctaText ?? "",
      declineText:       c.declineText ?? "",
      imageUrl:          c.imageUrl ?? "",
      videoUrl:          c.videoUrl ?? "",
      embedHtml:         c.embedHtml ?? "",
      priority:          c.priority ?? 0,
      displayMode:       c.displayMode ?? "compact",
      proofMode:         c.proofMode === "promo_copy" || c.proofMode === "hidden" ? c.proofMode : "real",
      urgencyMode:       c.urgencyMode === "price_loss" ? "price_loss" : "standard",
      promoAllTimeBuyerCount:
        typeof c.promoAllTimeBuyerCount === "number" && c.promoAllTimeBuyerCount > 0
          ? Math.floor(c.promoAllTimeBuyerCount)
          : null,
      promoBuyersLast24HoursCount:
        typeof c.promoBuyersLast24HoursCount === "number" && c.promoBuyersLast24HoursCount > 0
          ? Math.floor(c.promoBuyersLast24HoursCount)
          : null,
      promoLastAddedRelative:
        typeof c.promoLastAddedRelative === "string" && c.promoLastAddedRelative.trim()
          ? c.promoLastAddedRelative.trim()
          : null,
      promoIsMostAdded: c.promoIsMostAdded === true,
      socialProof: companionSocialProofByProductId?.[c.productId] ?? null
    })}),
  packageComponents: sanitisePackageComponents(p.package_components)
});

const sanitiseProduct = (p: DbProduct, companionSocialProofByProductId?: Record<string, CompanionSocialProof>) => ({
  id:                          p.id,
  orgId:                       p.org_id,
  name:                        p.name,
  description:                 p.description ?? "",
  packageDescription:          p.package_description ?? "",
  unitSingular:                (p as any).unit_singular ?? null,
  unitPlural:                  (p as any).unit_plural ?? null,
  active:                      p.active,
  catalogType:                 p.catalog_type ?? "standard",
  availableStates:             p.available_states ?? [],
  canBeCrossSell:              p.can_be_cross_sell ?? false,
  canBeFreeGift:               p.can_be_free_gift ?? false,
  crossSellProductIds:         p.cross_sell_product_ids ?? [],
  crossSellStateRestrictions:  p.cross_sell_state_restrictions ?? {},
  crossSellPriceOverrides:     p.cross_sell_price_overrides ?? {},
  freeGiftProductIds:          p.free_gift_product_ids ?? [],
  freeGiftStateRestrictions:   p.free_gift_state_restrictions ?? {},
  alternativeProductIds:       p.alternative_product_ids ?? [],
  formCustomText:              p.form_custom_text ?? "",
  formFieldOverrides:          cleanFieldOverrides(p.form_field_overrides),
  formLanguage:                p.form_language === "fr" ? "fr" : "en",
  pricings:                    (p.pricings ?? []).map(sanitisePricing),
  packages:                    (p.packages ?? []).filter((pkg) => pkg.active).map((pkg) => sanitisePackage(pkg, companionSocialProofByProductId))
});

type DbCrossSellLine = {
  productId?: string;
  selectionSource?: string;
};

const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const COMPANION_PROOF_CACHE_TTL_MS = 5 * 60 * 1000;
const COMPANION_PROOF_CACHE_MAX_ENTRIES = 500;
const companionProofCache = new Map<string, {
  expiresAt: number;
  value: Record<string, CompanionSocialProof>;
}>();

const lagosDayStartUtcIso = (date: Date) => {
  const lagosNow = new Date(date.getTime() + LAGOS_OFFSET_MS);
  const year = lagosNow.getUTCFullYear();
  const month = lagosNow.getUTCMonth();
  const day = lagosNow.getUTCDate();
  return new Date(Date.UTC(year, month, day) - LAGOS_OFFSET_MS).toISOString();
};

const currentLagosResetWindow = (date: Date, intervalMinutes: number) => {
  const safeIntervalMinutes = Math.min(10080, Math.max(10, Math.floor(intervalMinutes || 1440)));
  const intervalMs = safeIntervalMinutes * 60 * 1000;
  const dayStartMs = new Date(lagosDayStartUtcIso(date)).getTime();
  const elapsedMs = Math.max(0, date.getTime() - dayStartMs);
  const windowStartMs = dayStartMs + Math.floor(elapsedMs / intervalMs) * intervalMs;
  return {
    resetIntervalMinutes: safeIntervalMinutes,
    windowStartIso: new Date(windowStartMs).toISOString(),
    nextResetAtIso: new Date(windowStartMs + intervalMs).toISOString()
  };
};

const buildCompanionSocialProof = async (product: DbProduct) => {
  const companionProductIds = Array.from(
    new Set(
      (product.packages ?? [])
        .flatMap((pkg) => (pkg.active ? (pkg.companion_products ?? []) : []))
        .filter(companionIsActive)
        .filter((companion) => !companion.autoInclude)
        .filter((companion) => Boolean(companion.productId))
        .map((companion) => companion.productId)
    )
  );
  if (companionProductIds.length === 0) return {};

  const cacheKey = `${product.org_id}:${product.id}`;
  const cached = companionProofCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (cached) companionProofCache.delete(cacheKey);

  const todayStartIso = lagosDayStartUtcIso(new Date());
  const last24HoursStartIso = new Date(Date.now() - DAY_MS).toISOString();
  const recentWindowStartIso = new Date(new Date(todayStartIso).getTime() - (6 * DAY_MS)).toISOString();

  const { data: recentOrders, error } = await supabase
    // launch-safe: the public order form; no staff member sees this.
    .from("orders")
    .select("created_at, cross_sell_lines")
    .eq("org_id", product.org_id)
    .eq("product_id", product.id)
    .order("created_at", { ascending: false });
  if (error || !recentOrders) return {};

  const proofByProductId = Object.fromEntries(
    companionProductIds.map((productId) => [productId, {
      buyersTodayCount: 0,
      buyersLast24HoursCount: 0,
      recentBuyerCount: 0,
      allTimeBuyerCount: 0,
      lastOrderedAt: null,
      isMostAdded: false
    } satisfies CompanionSocialProof])
  ) as Record<string, CompanionSocialProof>;

  recentOrders.forEach((order) => {
    const createdAt = typeof order.created_at === "string" ? order.created_at : "";
    if (!createdAt) return;
    const lines = Array.isArray(order.cross_sell_lines)
      ? (order.cross_sell_lines as DbCrossSellLine[])
      : [];
    const seenCompanionProductIds = new Set<string>();
    lines.forEach((line) => {
      if (!line || typeof line.productId !== "string") return;
      if (line.selectionSource !== "public_form" && line.selectionSource !== "public_upsell") return;
      if (!proofByProductId[line.productId]) return;
      seenCompanionProductIds.add(line.productId);
    });
    seenCompanionProductIds.forEach((productId) => {
      const entry = proofByProductId[productId];
      entry.allTimeBuyerCount += 1;
      if (createdAt >= recentWindowStartIso) entry.recentBuyerCount += 1;
      if (createdAt >= todayStartIso) entry.buyersTodayCount += 1;
      if (createdAt >= last24HoursStartIso) entry.buyersLast24HoursCount += 1;
      if (!entry.lastOrderedAt || createdAt > entry.lastOrderedAt) {
        entry.lastOrderedAt = createdAt;
      }
    });
  });

  const mostAddedRecentCount = Math.max(...Object.values(proofByProductId).map((entry) => entry.recentBuyerCount), 0);
  if (mostAddedRecentCount > 0) {
    Object.values(proofByProductId).forEach((entry) => {
      entry.isMostAdded = entry.recentBuyerCount === mostAddedRecentCount;
    });
  }
  if (companionProofCache.size >= COMPANION_PROOF_CACHE_MAX_ENTRIES) {
    const oldestKey = companionProofCache.keys().next().value;
    if (oldestKey) companionProofCache.delete(oldestKey);
  }
  companionProofCache.set(cacheKey, {
    expiresAt: Date.now() + COMPANION_PROOF_CACHE_TTL_MS,
    value: proofByProductId
  });
  return proofByProductId;
};

type PublicMediaField = "imageUrl" | "videoUrl" | "embedHtml";
type PublicMediaPayload = Record<string, string>;

// Companion artwork is commonly reused across tiers. Data URLs can be tens of
// kilobytes, so repeating them inside every package made some product payloads
// exceed 1 MB. Send each unique value once and hydrate it in the API client.
const dedupePublicCompanionMedia = (products: Array<ReturnType<typeof sanitiseProduct>>) => {
  const media: PublicMediaPayload = {};
  const referenceByValue = new Map<string, string>();
  const fields: PublicMediaField[] = ["imageUrl", "videoUrl", "embedHtml"];

  products.forEach((product) => {
    product.packages.forEach((pkg) => {
      pkg.companionProducts.forEach((companion) => {
        const mediaRefs: Partial<Record<PublicMediaField, string>> = {};
        fields.forEach((field) => {
          const value = companion[field];
          if (typeof value !== "string" || value.length === 0) return;
          let reference = referenceByValue.get(value);
          if (!reference) {
            reference = `m${referenceByValue.size + 1}`;
            referenceByValue.set(value, reference);
            media[reference] = value;
          }
          mediaRefs[field] = reference;
          delete companion[field];
        });
        if (Object.keys(mediaRefs).length > 0) {
          (companion as typeof companion & { mediaRefs: typeof mediaRefs }).mediaRefs = mediaRefs;
        }
      });
    });
  });

  return media;
};

const PUBLIC_PRODUCT_SELECT = `
  id, org_id, branch_id, name, description, package_description, active, available_states, catalog_type,
  can_be_cross_sell, can_be_free_gift,
  cross_sell_product_ids, cross_sell_state_restrictions, cross_sell_price_overrides,
  free_gift_product_ids, free_gift_state_restrictions,
  alternative_product_ids,
  form_custom_text, unit_singular, unit_plural, form_field_overrides, form_language,
  pricings: product_pricings!product_pricings_product_id_fkey(currency, selling_price, is_primary),
  packages: product_packages!product_packages_product_id_fkey(id, name, package_set, description, quantity, price, currency, display_order, active, state_filter_mode, state_restrictions, requires_state_stock, featured_combo_card, image_url, image_urls, unit_singular, unit_plural, attribution_product_id, companion_products, package_components)
`;

const cleanPackageSetLabel = (value: unknown) =>
  String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 80);

const packageMatchesSet = (pkg: DbPackage, selectedSet: string) =>
  !selectedSet || ((pkg.package_set ?? "Default").trim().toLowerCase() === selectedSet.toLowerCase());

type CompanionAvailabilityTargetPackage = PackageAvailabilityPackage & {
  product_id?: string | null;
};

const companionAllowsState = (companion: DbCompanion, state: string | null | undefined) =>
  packageAllowsState({
    id: companion.companionId ?? `${companion.productId}:${companion.packageId ?? ""}`,
    active: companion.active,
    state_filter_mode: companion.stateFilterMode,
    state_restrictions: companion.stateRestrictions ?? []
  }, state);

const companionStockPackageFor = (
  companion: DbCompanion,
  targetPackage: CompanionAvailabilityTargetPackage | null | undefined
): PackageAvailabilityPackage => {
  const bundleComponents = Array.isArray(companion.bundleComponents) ? companion.bundleComponents : [];
  return {
    id: targetPackage?.id ?? companion.companionId ?? `${companion.productId}:${companion.packageId ?? "single"}`,
    product_id: targetPackage?.product_id ?? companion.productId,
    active: targetPackage?.active ?? companion.active ?? true,
    quantity: targetPackage?.quantity ?? companion.quantity,
    requires_state_stock: true,
    package_components: bundleComponents.length > 0 ? bundleComponents : targetPackage?.package_components ?? []
  };
};

const companionAvailabilityForPackages = async (
  orgId: string,
  packages: DbPackage[],
  state: string | null | undefined
) => {
  const entries = packages.flatMap((pkg) =>
    (pkg.companion_products ?? [])
      .filter(companionIsActive)
      .map((companion) => ({ packageId: pkg.id, companion }))
  );
  if (entries.length === 0) return [];

  const targetPackageIds = Array.from(new Set(
    entries
      .map((entry) => entry.companion.packageId)
      .filter(Boolean)
  )) as string[];
  const { data: targetPackages } = targetPackageIds.length
    ? await supabase
        .from("product_packages")
        .select("id, product_id, active, quantity, package_components")
        .in("id", targetPackageIds)
    : { data: [] as CompanionAvailabilityTargetPackage[] };
  const targetById = new Map(
    ((targetPackages ?? []) as CompanionAvailabilityTargetPackage[]).map((pkg) => [pkg.id, pkg])
  );

  const rows = [];
  for (const { packageId, companion } of entries) {
    const stateAllowed = companionAllowsState(companion, state);
    const targetPackage = companion.packageId ? targetById.get(companion.packageId) ?? null : null;
    let stockReady = true;

    if (!stateAllowed) {
      stockReady = false;
    } else if (companion.requiresStateStock === true) {
      if (targetPackage && (targetPackage.active === false || targetPackage.product_id !== companion.productId)) {
        stockReady = false;
      } else {
        stockReady = await packageHasAgentStateStock(
          orgId,
          companion.productId,
          companionStockPackageFor(companion, targetPackage),
          state,
          true
        );
      }
    }

    rows.push({
      packageId,
      companionId: companion.companionId ?? "",
      productId: companion.productId,
      targetPackageId: companion.packageId ?? null,
      stateAllowed,
      stockReady,
      visible: companion.active !== false && stateAllowed && (companion.requiresStateStock !== true || stockReady),
      requiresStateStock: companion.requiresStateStock === true
    });
  }
  return rows;
};

router.get("/:id/package-availability", readRateLimit, async (req, res) => {
  const { id } = req.params;
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const selectedPackageSet = cleanPackageSetLabel(
    typeof req.query.packageSet === "string"
      ? req.query.packageSet
      : typeof req.query.package_set === "string"
        ? req.query.package_set
        : ""
  );
  const forceStockCheck =
    req.query.forceStockCheck === "1" ||
    req.query.forceStockCheck === "true" ||
    req.query.stock === "all";
  const { data: rawProduct, error } = await supabase
    .from("products")
    .select(PUBLIC_PRODUCT_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!rawProduct || !rawProduct.active) {
    res.status(404).json({ error: "Product not found." });
    return;
  }

  try {
    const product = rawProduct as unknown as DbProduct;
    const packages = (product.packages ?? []).filter((pkg) => pkg.active && packageMatchesSet(pkg, selectedPackageSet));
    const availability = await packageAvailabilityForState(product.org_id, product.id, packages, state, { forceStockCheck });
    const companionAvailability = await companionAvailabilityForPackages(product.org_id, packages, state);
    res.json({ packages: availability, companions: companionAvailability });
  } catch (availabilityError: any) {
    res.status(500).json({ error: availabilityError?.message ?? "Could not check package availability." });
  }
});

router.get("/:id/free-delivery-slots", readRateLimit, async (req, res) => {
  const { id } = req.params;
  if (!id) { res.status(400).json({ error: "id required" }); return; }

  const { data: product, error } = await supabase
    .from("products")
    .select("id, org_id, active")
    .eq("id", id)
    .maybeSingle();

  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!product || !product.active) {
    res.status(404).json({ error: "Product not found." });
    return;
  }

  const settings = await readSettings(product.org_id);
  if (!settings.free_delivery_slots_enabled) {
    res.json({ enabled: false });
    return;
  }

  const limit = Math.min(500, Math.max(1, Math.floor(Number(settings.free_delivery_slot_limit ?? 15))));
  const manualClaimed = Math.min(limit, Math.max(0, Math.floor(Number(settings.free_delivery_slot_manual_claimed ?? 0))));
  const window = currentLagosResetWindow(new Date(), Number(settings.free_delivery_reset_interval_minutes ?? 1440));

  const { data: packageRows, error: packageError } = await supabase
    .from("product_packages")
    .select("id")
    .eq("product_id", product.id);
  if (packageError) { res.status(500).json({ error: packageError.message }); return; }

  const packageIds = (packageRows ?? []).map((row) => row.id).filter(Boolean);
  let query = supabase
    // launch-safe: the public order form; no staff member sees this.
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("org_id", product.org_id)
    .gte("created_at", window.windowStartIso)
    .not("status", "eq", "Cancelled");

  if (packageIds.length > 0) {
    query = query.in("package_id", packageIds);
  } else {
    query = query.eq("product_id", product.id);
  }

  const { count, error: countError } = await query;
  if (countError) { res.status(500).json({ error: countError.message }); return; }

  const liveClaimed = Math.max(0, count ?? 0);
  const claimed = Math.min(limit, manualClaimed + liveClaimed);
  const remaining = Math.max(0, limit - claimed);
  res.json({
    enabled: true,
    limit,
    claimed,
    manualClaimed,
    liveClaimed,
    remaining,
    full: remaining <= 0,
    windowStart: window.windowStartIso,
    nextResetAt: window.nextResetAtIso,
    resetIntervalMinutes: window.resetIntervalMinutes
  });
});

// ── GET /api/public/products/:id ──────────────────────────
// Storefront-safe view of a single product, plus eagerly-loaded cross-sell
// and free-gift products so the embed form can render add-ons without
// extra round trips. Inactive products 404. Internal fields (cost,
// inventory, bonus config, org_id) are stripped.
router.get("/:id", readRateLimit, async (req, res) => {
  const { id } = req.params;
  if (!id) { res.status(400).json({ error: "id required" }); return; }

  const { data: rawProduct, error } = await supabase
    .from("products")
    .select(PUBLIC_PRODUCT_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error) { res.status(500).json({ error: error.message }); return; }
  if (!rawProduct || !rawProduct.active) {
    res.status(404).json({ error: "Product not found." });
    return;
  }
  const product = rawProduct as unknown as DbProduct;
  const companionSocialProofByProductId = await buildCompanionSocialProof(product);

  // Resolve cross-sells + free gifts + alternative products in one batched
  // fetch so the form gets a complete payload in one round trip. Alternative
  // products' packages are surfaced on this product's package picker as
  // either/or choices (single tool vs combo bundle), not add-ons.
  const referenced = new Set<string>([
    ...(product.cross_sell_product_ids ?? []),
    ...(product.free_gift_product_ids ?? []),
    ...(product.alternative_product_ids ?? []),
    ...((product.packages ?? [])
      .map((pkg) => pkg.attribution_product_id)
      .filter((id): id is string => Boolean(id))),
    ...((product.packages ?? [])
      .flatMap((pkg) => (pkg.active ? (pkg.companion_products ?? []) : []))
      .filter(companionIsActive)
      .map((companion) => companion.productId)
      .filter(Boolean)),
    ...((product.packages ?? [])
      .flatMap((pkg) => (pkg.active ? (pkg.companion_products ?? []) : []))
      .filter(companionIsActive)
      .flatMap((companion) => Array.isArray(companion.bundleComponents) ? companion.bundleComponents : [])
      .map((component) => component.productId ?? component.product_id)
      .filter(Boolean)),
    ...((product.packages ?? [])
      .flatMap((pkg) => (pkg.active ? (pkg.package_components ?? []) : []))
      .map((component) => component.productId ?? component.product_id)
      .filter(Boolean))
  ]);
  let related: DbProduct[] = [];
  if (referenced.size > 0) {
    const { data: rawRelated } = await supabase
      .from("products")
      .select(PUBLIC_PRODUCT_SELECT)
      .in("id", Array.from(referenced))
      .eq("active", true);
    related = (rawRelated ?? []) as unknown as DbProduct[];
  }

  // ⚠️ stale-while-revalidate WAS 3600, AND THAT MEANT A PRICE CHANGE COULD
  // TAKE AN HOUR TO APPEAR. The old comment here said "product copy/pricing
  // changes are uncommon" - they are not. A price edited in admin still showed
  // the previous figure on the live form, so customers ordered at a price the
  // business had already moved away from, and there was no way to force it
  // through short of waiting.
  //
  // The cache still exists and still does its job: landing-page bursts are the
  // reason Railway egress is a standing cost, and this endpoint is the hottest
  // public read. But the window is now ~1-2 minutes rather than an hour, which
  // is the difference between "briefly behind" and "wrong".
  //
  // Live stock is deliberately NOT served from here - package-availability
  // handles it - and every submission is re-validated server-side, so a stale
  // read can never let an order through at a price that no longer exists.
  res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=120");
  const publicProduct = sanitiseProduct(product, companionSocialProofByProductId);
  const publicRelated = related.map((item) => sanitiseProduct(item));
  const media = dedupePublicCompanionMedia([publicProduct, ...publicRelated]);
  // The form's country (Zambia branch, 11 Nov 2026): phone code, provinces, Meta country.
  const country = (await branchCountry((product as any).branch_id ?? null)).toUpperCase();
  res.json({ product: { ...publicProduct, country }, related: publicRelated, media });
});

export default router;
