import { test } from "node:test";
import assert from "node:assert/strict";
import { winBackProblem } from "./win-back.js";

test("a listed reason on a failed order is fine", () => {
  assert.equal(winBackProblem({ decision: "can_win", reason: "Money wasn't ready", note: "", status: "Failed" }), null);
  assert.equal(winBackProblem({ decision: "cannot_win", reason: "Wrong or fake number", note: null, status: "Cancelled" }), null);
});

test("a reason from the other list is refused", () => {
  assert.match(winBackProblem({ decision: "can_win", reason: "Wrong or fake number", note: "", status: "Failed" }) ?? "", /reason/);
});

test("Other reason needs a note", () => {
  assert.match(winBackProblem({ decision: "cannot_win", reason: "Other reason", note: "no", status: "Failed" }) ?? "", /note/);
  assert.equal(winBackProblem({ decision: "cannot_win", reason: "Other reason", note: "Moved abroad", status: "Failed" }), null);
});

test("only failed or cancelled orders", () => {
  assert.match(winBackProblem({ decision: "can_win", reason: "Money wasn't ready", note: "", status: "Delivered" }) ?? "", /failed or cancelled/);
});

test("clearing is always allowed", () => {
  assert.equal(winBackProblem({ decision: null, reason: null, note: null, status: "Delivered" }), null);
});

import { suggestWinBack } from "./win-back.js";

test("notes sort an order: newest line decides", () => {
  assert.equal(suggestWinBack(["Not Answering\nCustomer said she travelled, back Monday"])?.decision, "can_win");
  assert.equal(suggestWinBack(["Not Answering\nCustomer said she travelled, back Monday"])?.reason, "Not at home or travelled");
  assert.equal(suggestWinBack(["Switched Off\nWrong number"])?.reason, "Wrong or fake number");
  assert.equal(suggestWinBack(["Rejected"])?.decision, "cannot_win");
  assert.equal(suggestWinBack(["Waiting for salary / payday"])?.reason, "Money wasn't ready");
  assert.equal(suggestWinBack(["Phone switched off"])?.reason, "Phone was off or not reachable then");
});

test("a clear no beats softer words on the same line", () => {
  assert.equal(suggestWinBack(["Called back, not interested any more"])?.decision, "cannot_win");
});

test("unclear notes stay unsorted", () => {
  assert.equal(suggestWinBack(["Delivery failed"]), null);
  assert.equal(suggestWinBack([null, ""]), null);
});

test("the call outcomes reps pick are understood", () => {
  assert.equal(suggestWinBack(["Not Answering"])?.reason, "Stopped answering calls and messages");
  assert.equal(suggestWinBack(["Not Ready"])?.reason, "Money wasn't ready");
  assert.equal(suggestWinBack(["Out of Stock"])?.decision, "can_win");
  assert.equal(suggestWinBack(["Out of coverage"])?.reason, "Lives where we can't deliver");
  assert.equal(suggestWinBack(["Refused"])?.decision, "cannot_win");
});

test("real rep wording from the 15 Dec audit sorts the right way", () => {
  const can = (t: string, reason: string) => { const s = suggestWinBack([t]); assert.equal(s?.decision, "can_win", t); assert.equal(s?.reason, reason, t); };
  const no = (t: string, reason: string) => { const s = suggestWinBack([t]); assert.equal(s?.decision, "cannot_win", t); assert.equal(s?.reason, reason, t); };
  can("Doesn't pick up calls or respond to both sms and WhatsApp text", "Stopped answering calls and messages");
  can("he has refused picking up his calls", "Stopped answering calls and messages");
  can("Customer stopped picking on several occasion after telling Rider to come", "Stopped answering calls and messages");
  can("Customer said she doesn’t have money yet", "Money wasn't ready");
  can("Customer always says she isn't yet back, any time she scheduled for delivery.", "Not at home or travelled");
  can("She said she's gonna reach out whenever she's ready to buy", "Still wants it, just busy");
  can("This order was spoilt by cross river dash go group", "Our delivery went wrong (late, wrong place, rider)");
  can("NO STOCK", "We had no stock then");
  can("Ready", "Was ready when we last spoke");
  no("Not serious", "Not serious about buying");
  no("Customer denied placing order", "Says they never ordered");
  no("Customer said he has gotten from another place that is cheaper", "Already bought it somewhere else");
  no("Customer is pricing for 20k said that’s what she can afford", "Price too high, won't pay");
  no("Customer's location is far, and he can't make", "Lives where we can't deliver");
  no("This customer’s number is not connecting", "Wrong or fake number");
  no("Customer rejected the item", "Said no, doesn't want it any more");
  assert.equal(suggestWinBack(["Scheduled for 9 Jun 2026, 12:25 pm", "Assigned to delivery agent"]), null);
});
