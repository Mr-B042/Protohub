import assert from "node:assert/strict";
import test from "node:test";
import { SHORT_FORM_PRESET, cleanFieldOverrides, missingRequiredFields, resolveFormFields } from "./order-form-fields.js";

const org = { show_email: true, show_whatsapp: true, require_whatsapp: true, address_required: true, city_required: true };

test("no overrides = the org settings exactly", () => {
  assert.deepEqual(resolveFormFields(org, {}), {
    showEmail: true, emailRequired: true, showWhatsapp: true, whatsappRequired: true,
    showAddress: true, addressRequired: true, showCity: true, cityRequired: true
  });
  assert.equal(resolveFormFields({}, null).showEmail, false); // org default: email hidden
});

test("short form: name, phone, province, city, optional address", () => {
  const r = resolveFormFields(org, SHORT_FORM_PRESET);
  assert.equal(r.showEmail, false); assert.equal(r.emailRequired, false);
  assert.equal(r.showWhatsapp, false); assert.equal(r.whatsappRequired, false);
  assert.equal(r.addressRequired, false); assert.equal(r.cityRequired, true);
  assert.deepEqual(missingRequiredFields(r, { city: "Kinshasa" }), []);
  assert.deepEqual(missingRequiredFields(r, {}), ["city"]);
});

test("a hidden field is never required", () => {
  const r = resolveFormFields(org, { showWhatsapp: false, whatsappRequired: true });
  assert.equal(r.whatsappRequired, false);
});

test("missing required fields are listed for the server check", () => {
  const r = resolveFormFields(org, {});
  assert.deepEqual(missingRequiredFields(r, { whatsapp: "", emailRaw: " ", address: "", city: "" }), ["whatsapp", "email", "address", "city"]);
});

test("junk overrides are ignored", () => {
  assert.deepEqual(cleanFieldOverrides({ showEmail: "yes", cityRequired: false, other: true }), { cityRequired: false });
  assert.deepEqual(cleanFieldOverrides(["x"]), {});
});
