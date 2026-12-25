import assert from "node:assert/strict";
import test from "node:test";
import { FINE_PAUSES, finePauseOn, finesPausedBetween, finesPausedOn } from "./fine-pause.js";
import { dayPenaltyAmount } from "./cart-log-penalty.js";

test("festive pause starts 24 Dec 2026 and stays on until ended", () => {
  assert.equal(FINE_PAUSES[0].from, "2026-12-24");
  assert.equal(finesPausedOn("2026-12-23"), false);
  assert.equal(finesPausedOn("2026-12-24"), true);
  assert.equal(finesPausedOn("2027-02-01"), true);
  assert.equal(finesPausedOn("2026-12-24T09:30:00Z"), true);
  assert.equal(finesPausedOn(""), false);
});

test("an ended pause stops on its last day", () => {
  const pauses = [{ from: "2026-12-24", to: "2027-01-04", why: "x" }];
  assert.equal(finesPausedOn("2027-01-04", pauses), true);
  assert.equal(finesPausedOn("2027-01-05", pauses), false);
  assert.equal(finePauseOn("2026-12-30", pauses)?.why, "x");
});

test("a week touching the pause counts as paused", () => {
  assert.equal(finesPausedBetween("2026-12-20", "2026-12-26"), true);
  assert.equal(finesPausedBetween("2026-12-13", "2026-12-19"), false);
});

test("missed cart logs on a paused day cost nothing", () => {
  const day = { repId: "r", repName: "R", cartsDue: 4, logsMade: 0, cartsLogged: 0 };
  assert.equal(dayPenaltyAmount({ ...day, dateKey: "2026-12-22" }), 2000);
  assert.equal(dayPenaltyAmount({ ...day, dateKey: "2026-12-24" }), 0);
});
