// Per-product order form fields (Bright, 25 Dec 2026). Same rules as
// backend/src/lib/order-form-fields.ts, which the order endpoint enforces.
// Missing key = inherit the org-wide "Form fields & validation" setting.

export const FIELD_OVERRIDE_KEYS = ["showEmail", "emailRequired", "showWhatsapp", "whatsappRequired", "addressRequired", "cityRequired"] as const;
export type FieldOverrideKey = (typeof FIELD_OVERRIDE_KEYS)[number];
export type FieldOverrides = Partial<Record<FieldOverrideKey, boolean>>;

export type OrgFieldFlags = { showEmail?: boolean; showWhatsapp?: boolean; requireWhatsapp?: boolean; addressRequired?: boolean; cityRequired?: boolean };
export type FormFieldRules = { showEmail: boolean; emailRequired: boolean; showWhatsapp: boolean; requireWhatsapp: boolean; addressRequired: boolean; cityRequired: boolean };

export function cleanFieldOverrides(raw: unknown): FieldOverrides {
  const out: FieldOverrides = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of FIELD_OVERRIDE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

/** The org flags (camelCase, as the form and admin load them) with a product's overrides on top. */
export function resolveFormFields(org: OrgFieldFlags, overridesRaw?: unknown): FormFieldRules {
  const o = cleanFieldOverrides(overridesRaw);
  const showEmail = o.showEmail ?? (org.showEmail ?? false);
  const showWhatsapp = o.showWhatsapp ?? (org.showWhatsapp ?? true);
  return {
    showEmail,
    emailRequired: showEmail && (o.emailRequired ?? true), // org rule: email required whenever shown
    showWhatsapp,
    requireWhatsapp: showWhatsapp && (o.whatsappRequired ?? (org.requireWhatsapp ?? true)),
    addressRequired: o.addressRequired ?? (org.addressRequired ?? true),
    cityRequired: o.cityRequired ?? (org.cityRequired ?? true)
  };
}

/** What the org setting alone gives, for "Inherit (currently: On)". */
export function inheritedValue(org: OrgFieldFlags, key: FieldOverrideKey): boolean {
  const r = resolveFormFields(org, {});
  return key === "whatsappRequired" ? r.requireWhatsapp : r[key];
}

/** "Short form": name, phone, province, city/area and an optional address or landmark. */
export const SHORT_FORM_PRESET: FieldOverrides = { showEmail: false, emailRequired: false, showWhatsapp: false, whatsappRequired: false, addressRequired: false, cityRequired: true };
