// Per-product order form fields (Bright, 25 Dec 2026). The org-wide "Form
// fields & validation" settings apply to every product unless a product sets
// its own value. Missing key = inherit. Phone (and name and state) are always
// required. The public form (src/lib/order-form-fields.ts, same rules) and the
// order endpoint both use this, so the server never trusts the browser.

export const FIELD_OVERRIDE_KEYS = ["showEmail", "emailRequired", "showWhatsapp", "whatsappRequired", "addressRequired", "cityRequired"] as const;
export type FieldOverrideKey = (typeof FIELD_OVERRIDE_KEYS)[number];
export type FieldOverrides = Partial<Record<FieldOverrideKey, boolean>>;

export type OrgFieldSettings = {
  show_email?: boolean | null;
  show_whatsapp?: boolean | null;
  require_whatsapp?: boolean | null;
  address_required?: boolean | null;
  city_required?: boolean | null;
};

export type FormFieldRules = {
  showEmail: boolean; emailRequired: boolean;
  showWhatsapp: boolean; whatsappRequired: boolean;
  showAddress: true; addressRequired: boolean;
  showCity: true; cityRequired: boolean;
};

/** Only known keys with true/false; anything else is dropped (= inherit). */
export function cleanFieldOverrides(raw: unknown): FieldOverrides {
  const out: FieldOverrides = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of FIELD_OVERRIDE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

// Org defaults match routes/embed-settings.ts DEFAULTS.
export function resolveFormFields(org: OrgFieldSettings | null | undefined, overridesRaw?: unknown): FormFieldRules {
  const o = cleanFieldOverrides(overridesRaw);
  const orgShowEmail = org?.show_email ?? false;
  const orgShowWhatsapp = org?.show_whatsapp ?? true;
  const showEmail = o.showEmail ?? orgShowEmail;
  const showWhatsapp = o.showWhatsapp ?? orgShowWhatsapp;
  return {
    showEmail,
    // Org rule (9 Nov 2026): email is required whenever the form shows it.
    emailRequired: showEmail && (o.emailRequired ?? true),
    showWhatsapp,
    whatsappRequired: showWhatsapp && (o.whatsappRequired ?? (org?.require_whatsapp ?? true)),
    showAddress: true,
    addressRequired: o.addressRequired ?? (org?.address_required ?? true),
    showCity: true,
    cityRequired: o.cityRequired ?? (org?.city_required ?? true)
  };
}

/** The "Short form" preset: name, phone, province, city/area, optional address. */
export const SHORT_FORM_PRESET: FieldOverrides = { showEmail: false, emailRequired: false, showWhatsapp: false, whatsappRequired: false, addressRequired: false, cityRequired: true };

/** Required fields the order left empty (server check). Empty list = fine. */
export function missingRequiredFields(rules: FormFieldRules, order: { whatsapp?: string | null; emailRaw?: string | null; address?: string | null; city?: string | null }): string[] {
  const blank = (value: string | null | undefined) => !String(value ?? "").trim();
  const missing: string[] = [];
  if (rules.whatsappRequired && blank(order.whatsapp)) missing.push("whatsapp");
  if (rules.emailRequired && blank(order.emailRaw)) missing.push("email");
  if (rules.addressRequired && blank(order.address)) missing.push("address");
  if (rules.cityRequired && blank(order.city)) missing.push("city");
  return missing;
}
