import { ListChecks } from "lucide-react";
import { FIELD_OVERRIDE_KEYS, SHORT_FORM_PRESET, cleanFieldOverrides, inheritedValue, type FieldOverrideKey, type FieldOverrides, type OrgFieldFlags } from "../lib/order-form-fields";

/**
 * Form fields for this product (Bright, 25 Dec 2026): one product's order form
 * can be shorter than the org-wide "Form fields & validation" without touching
 * any other product. Inherit = the org setting. Also the form's language.
 * Saves straight away, like the other per-product settings here.
 */

const LABELS: Record<FieldOverrideKey, string> = {
  showEmail: "Show email field",
  emailRequired: "Email required",
  showWhatsapp: "Show WhatsApp field",
  whatsappRequired: "WhatsApp required",
  addressRequired: "Address required",
  cityRequired: "City required"
};

type Choice = "inherit" | "on" | "off";
const choiceOf = (o: FieldOverrides, key: FieldOverrideKey): Choice => (o[key] === undefined ? "inherit" : o[key] ? "on" : "off");

export default function ProductFormFieldsCard({ overrides, language, org, onSave }: {
  overrides: unknown;
  language: "en" | "fr" | undefined;
  org: OrgFieldFlags;
  onSave: (next: { overrides?: FieldOverrides; language?: "en" | "fr" }) => void;
}) {
  const current = cleanFieldOverrides(overrides);
  const set = (key: FieldOverrideKey, choice: Choice) => {
    const next = { ...current };
    if (choice === "inherit") delete next[key]; else next[key] = choice === "on";
    onSave({ overrides: next });
  };
  const isShort = FIELD_OVERRIDE_KEYS.every((key) => current[key] === SHORT_FORM_PRESET[key]);
  const anySet = Object.keys(current).length > 0;
  const select = "!w-auto shrink-0 border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-blue-200";

  return (
    <div className="admin-tone-panel border border-violet-200 bg-violet-50/30 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="admin-tone-title text-sm font-semibold text-gray-800 flex items-center gap-1.5"><ListChecks className="w-4 h-4 text-violet-600" /> Form fields for this product</p>
          <p className="admin-tone-body text-xs text-gray-500 mt-0.5">Only this product's form. "Inherit" uses Form fields &amp; validation below. Phone is always required.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={isShort} onClick={() => onSave({ overrides: { ...SHORT_FORM_PRESET } })}
            className="!min-h-0 rounded-lg border border-violet-300 bg-white px-3 py-1.5 text-xs font-bold text-violet-700 hover:bg-violet-50 disabled:opacity-50">
            {isShort ? "Short form is on" : "Short form"}
          </button>
          {anySet && (
            <button type="button" onClick={() => onSave({ overrides: {} })}
              className="!min-h-0 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-bold text-gray-600 hover:bg-gray-50">
              Back to inherit all
            </button>
          )}
        </div>
      </div>
      {isShort && <p className="m-0 text-xs text-violet-800">Short form: name, phone, {`province / state`}, city / area, and an optional address or landmark.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {FIELD_OVERRIDE_KEYS.map((key) => (
          <label key={key} className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2">
            <span className="text-sm text-gray-800">{LABELS[key]}</span>
            <select className={select} value={choiceOf(current, key)} onChange={(e) => set(key, e.target.value as Choice)} aria-label={LABELS[key]}>
              <option value="inherit">Inherit (currently: {inheritedValue(org, key) ? "On" : "Off"})</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2">
        <span className="text-sm text-gray-800">Form language</span>
        <select className={select} value={language === "fr" ? "fr" : "en"} onChange={(e) => onSave({ language: e.target.value === "fr" ? "fr" : "en" })} aria-label="Form language">
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
        <span className="text-xs text-gray-500">For customers only. Adding <code>lang=fr</code> or <code>lang=en</code> to a link wins over this.</span>
      </label>
    </div>
  );
}
