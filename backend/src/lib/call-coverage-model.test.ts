import test from "node:test";
import assert from "node:assert/strict";
import { needsAlert, talkedCall } from "./call-coverage-model.js";

test("cart logs: customer_reached decides; WhatsApp messages never count", () => {
  assert.equal(talkedCall({ channel: "Call", reached: true, outcome: "Not interested" }), true);
  assert.equal(talkedCall({ channel: "Call", reached: false, outcome: "Other" }), false);
  assert.equal(talkedCall({ channel: "WhatsApp", reached: true, outcome: "Interested" }), false);
});

test("order logs with no reached flag: the outcome words decide", () => {
  const order = (outcome: string) => talkedCall({ channel: "call", channels: null, reached: null, outcome });
  for (const o of ["Ready", "Rescheduled", "Not ready for delivery", "Not available for delivery", "Asked to cancel order", "Sent out"]) assert.equal(order(o), true, o);
  for (const o of ["Not answering calls and not responding to messages", "Not responding to calls", "Not Answering", "Number busy",
    "Number not reachable sms and text sent", "Not available", "Not Available", "Not picking message sent", "Customer is busying my calls",
    "Not picking or responding on WhatsApp", "Wrong number", ""]) assert.equal(order(o), false, o);
});

test("alert: 3+ unrecorded and at least a third of the talked calls", () => {
  assert.equal(needsAlert({ logged: 10, recorded: 8 }), false); // 2 missing
  assert.equal(needsAlert({ logged: 15, recorded: 12 }), false); // 3 of 15 = 20%
  assert.equal(needsAlert({ logged: 9, recorded: 6 }), true); // 3 of 9
  assert.equal(needsAlert({ logged: 12, recorded: 0 }), true);
});
