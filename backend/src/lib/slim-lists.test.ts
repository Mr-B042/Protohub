// Phase 3A: slim list fields, compact rows and the Owner switch (28 Dec 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { slimOrder, slimCart, liteOrder, ORDER_FIELDS_NOT_IN_LISTS, ORDER_FORM_KEYS_IN_LISTS, CART_FORM_KEYS_IN_LISTS } from "./lite-lists.js";
import { encodeCompactRows, decodeCompactRows } from "./compact-rows.js";

const order = () => ({
  id: "100001", customer: "Ada Test", phone: "05550000001", status: "Delivered",
  notes: JSON.stringify({ orderNotes: [{ id: "n1", text: "Call after 4pm" }] }),
  timeline_notes: [{ id: "t1", text: "Confirmed" }, { id: "t2", text: "Sent out" }],
  package_components_snapshot: [{ productId: "p1", quantity: 2 }],
  cogs_snapshot: 18000,
  ...Object.fromEntries(ORDER_FIELDS_NOT_IN_LISTS.map((key) => [key, `value-${key}`])),
  form_context: {
    landingUrl: "https://example.test/p?x=1", userAgent: "Mozilla", fbclid: "fb-1", secondsSinceOpen: 40,
    media_buyer: "ada", mediaBuyerId: "u-1", ad_id: "ad-1", creativeId: "cr-1", campaign_id: "c-1",
    placement: "feed", utm_content: "content", ttclid: "tt-1", autoSubmitted: "true", autoSubmitSource: "server"
  }
});

test("slim order: the 13 unread fields leave, everything else stays", () => {
  const before = order();
  const after: any = slimOrder(before);
  for (const key of ORDER_FIELDS_NOT_IN_LISTS) assert.equal(key in after, false, key);
  for (const key of Object.keys(before)) {
    if ((ORDER_FIELDS_NOT_IN_LISTS as readonly string[]).includes(key) || key === "form_context") continue;
    assert.deepEqual(after[key], (before as any)[key], key);
  }
  assert.equal(after.form_context_trimmed, true);
});

test("slim order: notes, timeline and package snapshot are never trimmed", () => {
  const before = order();
  const after: any = slimOrder(before);
  assert.equal(after.notes, before.notes);
  assert.deepEqual(after.timeline_notes, before.timeline_notes);
  assert.deepEqual(after.package_components_snapshot, before.package_components_snapshot);
  assert.equal(after.cogs_snapshot, 18000);
});

test("slim order: form details keep only the keys list screens read", () => {
  const after: any = slimOrder(order());
  assert.deepEqual(Object.keys(after.form_context).sort(), [
    "ad_id", "autoSubmitSource", "autoSubmitted", "campaign_id", "creativeId", "mediaBuyerId", "media_buyer", "placement", "ttclid", "utm_content"
  ]);
  for (const key of Object.keys(after.form_context)) assert.ok((ORDER_FORM_KEYS_IN_LISTS as readonly string[]).includes(key), key);
  // Kept values are untouched.
  assert.equal(after.form_context.media_buyer, "ada");
  assert.equal(after.form_context.autoSubmitted, "true");
});

test("slim order: never adds or changes a key that lite already handled", () => {
  const before = order();
  const lite: any = liteOrder(before);
  const slim: any = slimOrder(before);
  for (const key of Object.keys(slim)) assert.ok(key in lite, key);
  for (const key of Object.keys(slim.form_context)) assert.deepEqual(slim.form_context[key], lite.form_context[key], key);
});

test("slim order: rows without form details are left as they were", () => {
  const row = { id: "1", form_context: null, notes: "x" };
  assert.deepEqual(slimOrder(row), { id: "1", form_context: null, notes: "x" });
  assert.equal(slimOrder(null), null);
});

test("slim cart: top-level capture keys stay, form details keep only label keys", () => {
  const cart = {
    id: "cart-1", embed_label: null,
    capture_payload: {
      mediaBuyer: "ada", utm_campaign: "c-1", selectedCrossSellLines: [{ name: "Add-on" }], fields: { name: true },
      formContext: { landingUrl: "https://example.test", userAgent: "Mozilla", fbclid: "x", formLabel: "lp-2", embedLabel: "lp-1" }
    }
  };
  const after: any = slimCart(cart);
  assert.deepEqual({ ...after.capture_payload, formContext: undefined }, { ...cart.capture_payload, formContext: undefined });
  assert.deepEqual(after.capture_payload.formContext, { embedLabel: "lp-1", formLabel: "lp-2" });
  for (const key of Object.keys(after.capture_payload.formContext)) assert.ok((CART_FORM_KEYS_IN_LISTS as readonly string[]).includes(key));
  assert.equal(after.form_context_trimmed, true);
});

test("compact rows: slim orders survive the round trip through JSON exactly", () => {
  const rows = [slimOrder(order()), slimOrder({ ...order(), id: "100002", whatsapp: undefined }), { id: "x", only: 1 }];
  const sent = JSON.parse(JSON.stringify(encodeCompactRows(rows)));
  assert.equal(JSON.stringify(decodeCompactRows(sent)), JSON.stringify(rows));
});
