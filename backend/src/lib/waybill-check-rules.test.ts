import assert from "node:assert/strict";
import test from "node:test";
import { daysEnteredLate, distanceKm, minTripMinutes, receivedTooFast, reviewDeduction, reviewProblem, stateOf } from "./waybill-check-rules.js";

const at = (iso: string) => Date.parse(iso);

test("a place is read as its state", () => {
  assert.equal(stateOf("FCT Abuja"), "fct");
  assert.equal(stateOf("Abuja"), "fct");
  assert.equal(stateOf("Asaba Delta Hub"), "delta");
  assert.equal(stateOf("Cross River Hub"), "cross river");
  assert.equal(stateOf("Rivers Hub"), "rivers");
  assert.equal(stateOf("Akwa Ibom"), "akwa ibom");
  assert.equal(stateOf("Nassarawa"), "nasarawa");
  assert.equal(stateOf("Lusaka"), null);
  assert.equal(stateOf(""), null);
  // "Nigeria" is not Niger State.
  assert.equal(stateOf("Nigeria"), null);
});

test("distance between state capitals", () => {
  assert.equal(distanceKm("lagos", "lagos"), 0);
  const lagosAbuja = distanceKm("lagos", "fct")!;
  assert.ok(lagosAbuja > 500 && lagosAbuja < 560, String(lagosAbuja));
  assert.equal(distanceKm("lagos", null), null);
});

test("every trip needs at least 1 hour; far trips longer", () => {
  assert.equal(minTripMinutes("Lagos", "Lagos").minutes, 60);
  assert.equal(minTripMinutes("Lusaka", "Ndola").minutes, 60);
  assert.ok(minTripMinutes("Plateau", "Borno").minutes > 6 * 60);
  assert.ok(minTripMinutes("Lagos", "FCT Abuja").minutes > 9 * 60);
});

test("real cases from Nov–Dec 2026", () => {
  // Plateau → Borno received 6 minutes after saving: flagged.
  assert.equal(receivedTooFast(at("2026-12-01T22:07:00+01:00"), at("2026-12-01T22:13:00+01:00"), "Plateau", "Borno").flag, true);
  // Lagos → Lagos in 5 minutes: flagged (under 1 hour).
  assert.equal(receivedTooFast(at("2026-12-03T21:36:00+01:00"), at("2026-12-03T21:41:00+01:00"), "Lagos", "Lagos").flag, true);
  // Lagos → Lagos in about 4 hours: fine.
  assert.equal(receivedTooFast(at("2026-12-08T14:22:00+01:00"), at("2026-12-08T18:30:00+01:00"), "Lagos", "Lagos").flag, false);
  // FCT → Plateau in 5.5 hours, same day: fine (near).
  assert.equal(receivedTooFast(at("2026-12-02T13:20:00+01:00"), at("2026-12-02T18:50:00+01:00"), "FCT Abuja", "Plateau").flag, false);
  // Ogun → Ondo in 4.6 hours: fine.
  assert.equal(receivedTooFast(at("2026-12-04T12:17:00+01:00"), at("2026-12-04T16:56:00+01:00"), "Ogun", "Ondo").flag, false);
  // Kano → Taraba in 47 minutes: flagged.
  assert.equal(receivedTooFast(at("2026-12-04T12:53:00+01:00"), at("2026-12-04T13:41:00+01:00"), "Kano", "Taraba").flag, true);
  // Lagos → Abuja 4 hours later: flagged (needs about 10 h).
  assert.equal(receivedTooFast(at("2026-12-04T08:00:00+01:00"), at("2026-12-04T12:00:00+01:00"), "Lagos", "FCT Abuja").flag, true);
});

test("entered late: saved on a later day than it was sent", () => {
  assert.equal(daysEnteredLate(at("2026-12-14T20:00:00+01:00"), "2026-12-14"), 0);
  assert.equal(daysEnteredLate(at("2026-12-15T09:00:00+01:00"), "2026-12-14"), 1);
  assert.equal(daysEnteredLate(at("2026-12-17T09:00:00+01:00"), "2026-12-14"), 3);
  // Form opened before midnight, saved just after (real case 10 Dec 00:00): not late.
  assert.equal(daysEnteredLate(at("2026-12-09T23:03:00Z"), "2026-12-09"), 0);
  assert.equal(daysEnteredLate(at("2026-12-15T02:59:00+01:00"), "2026-12-14"), 0);
  assert.equal(daysEnteredLate(at("2026-12-15T03:01:00+01:00"), "2026-12-14"), 1);
  assert.equal(daysEnteredLate(at("2026-12-15T09:00:00+01:00"), null), 0);
});

test("weekly review: each score below 100 takes the amount off", () => {
  assert.equal(reviewDeduction(100, 100, 1000), 0);
  assert.equal(reviewDeduction(99, 100, 1000), 1000);
  assert.equal(reviewDeduction(100, 50, 1000), 1000);
  assert.equal(reviewDeduction(80, 90, 1000), 2000);
});

test("weekly review: a score below 100 needs a reason", () => {
  assert.equal(reviewProblem({ accuracy: 100, speed: 100 }), "");
  assert.match(reviewProblem({ accuracy: 90, speed: 100 }), /Accuracy is below 100/);
  assert.equal(reviewProblem({ accuracy: 90, accuracyNote: "Imo count was off", speed: 100 }), "");
  assert.match(reviewProblem({ accuracy: 100, speed: 101 }), /Speed must be/);
  assert.match(reviewProblem({ accuracy: 99.5, speed: 100 }), /Accuracy must be/);
});
