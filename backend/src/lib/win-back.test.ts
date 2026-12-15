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
