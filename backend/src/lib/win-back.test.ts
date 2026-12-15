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
  assert.equal(suggestWinBack(["Not Answering"])?.reason, "Phone was off or not reachable then");
  assert.equal(suggestWinBack(["Not Ready"])?.reason, "Money wasn't ready");
  assert.equal(suggestWinBack(["Out of Stock"])?.decision, "can_win");
  assert.equal(suggestWinBack(["Out of coverage"])?.reason, "Lives where we can't deliver");
  assert.equal(suggestWinBack(["Refused"])?.decision, "cannot_win");
});
