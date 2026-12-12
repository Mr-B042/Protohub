import { test } from "node:test";
import assert from "node:assert/strict";
import { orderStatusLabel, scheduledLabel } from "./order-status-label.js";

test("confirmed orders read as the app shows them", () => {
  assert.equal(orderStatusLabel({ status: "Confirmed", call_outcome: null }), "Pending");
  assert.equal(orderStatusLabel({ status: "Confirmed", call_outcome: "Ready" }), "Ready");
  assert.equal(orderStatusLabel({ status: "Confirmed", call_outcome: "confirmed" }), "Ready"); // old outcome
  // a delivery date turns Pending into Scheduled, but not Ready
  assert.equal(orderStatusLabel({ status: "Confirmed", call_outcome: "Said he's not in his location today\nTill Monday", scheduled_date: "2026-12-14" }), "Scheduled");
  assert.equal(orderStatusLabel({ status: "Confirmed", call_outcome: "Ready", scheduled_date: "2026-12-14" }), "Ready");
});

test("postponed, ended and new orders", () => {
  assert.equal(orderStatusLabel({ status: "Postponed", call_outcome: "Rescheduled", scheduled_date: "2026-12-14" }), "Rescheduled");
  assert.equal(orderStatusLabel({ status: "Postponed", call_outcome: "not picking" }), "Not Answering");
  assert.equal(orderStatusLabel({ status: "Postponed", call_outcome: null }), "Follow Up");
  assert.equal(orderStatusLabel({ status: "Delivered", call_outcome: "Ready" }), "Delivered"); // stale outcome never wins
  assert.equal(orderStatusLabel({ status: "Failed", call_outcome: "refused" }), "Failed Delivery");
  assert.equal(orderStatusLabel({ status: "New" }), "New");
});

test("scheduled day reads short", () => {
  assert.equal(scheduledLabel({ scheduled_date: "2026-12-14" }), "Mon 14 Dec");
  assert.equal(scheduledLabel({ scheduled_at: "2026-12-14T09:30:00Z" }), "Mon 14 Dec");
  assert.equal(scheduledLabel({}), null);
});

test("Telegram heading uses the exact status and the delivery day", async () => {
  const { orderDraft } = await import("./telegram-rules.js");
  const order = { id: "7148", customer: "Evans", phone: null, productName: "5-in-1 Corner Racks", packageName: "Lite Pack", quantity: 1, amount: 39500, city: null, state: "Lagos", status: "Confirmed", callOutcome: null, repName: null, held: false } as any;
  const d = orderDraft("order_confirmed", order, "Owner", { label: "Scheduled", day: "Mon 14 Dec" });
  assert.match(d.text, /ORDER SCHEDULED/);
  assert.match(d.text, /Delivery day: Mon 14 Dec/);
  assert.equal(d.title, "Order scheduled #7148");
  assert.match(orderDraft("order_confirmed", order, "Owner").text, /ORDER CONFIRMED/); // no detail = as before
});
