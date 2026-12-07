import { test } from "node:test";
import assert from "node:assert/strict";
import { alertFor, phoneHealth, workingHoursNow, type PhoneCheck } from "./call-recorder-health-model.js";

// Tuesday 8 Dec 2026, 11:00 Lagos = 10:00 UTC.
const NOW = Date.parse("2026-12-08T10:00:00Z");
const good: PhoneCheck = {
  recorderOn: true, switchedOn: true, micOk: true, phoneOk: true, callLogOk: true,
  batteryOk: true, autostartDone: true, failed: 0, checkedAt: new Date(NOW - 5 * 60_000).toISOString()
};

test("a working phone is ok and gets no alert", () => {
  assert.equal(phoneHealth(good, false, NOW).health, "ok");
  assert.equal(alertFor(good, false, NOW), null);
});

test("Accessibility off is 'off' and alerts", () => {
  const p = { ...good, recorderOn: false };
  assert.equal(phoneHealth(p, false, NOW).health, "off");
  assert.deepEqual(alertFor(p, false, NOW), { kind: "off" });
});

test("a paused rep is never chased", () => {
  const p = { ...good, recorderOn: false };
  assert.equal(phoneHealth(p, true, NOW).health, "paused");
  assert.equal(alertFor(p, true, NOW), null);
});

test("quiet since this morning alerts; quiet since yesterday does not", () => {
  const morning = { ...good, checkedAt: "2026-12-08T06:30:00Z" }; // 7:30 Lagos today
  assert.equal(phoneHealth(morning, false, NOW).health, "quiet");
  assert.deepEqual(alertFor(morning, false, NOW), { kind: "quiet" });
  const yesterday = { ...good, checkedAt: "2026-12-07T16:00:00Z" };
  assert.equal(alertFor(yesterday, false, NOW), null);
});

test("battery saver or auto-start not done is 'at risk', no alert", () => {
  const p = { ...good, batteryOk: false };
  assert.equal(phoneHealth(p, false, NOW).health, "at_risk");
  assert.equal(alertFor(p, false, NOW), null);
  assert.equal(phoneHealth({ ...good, batteryOk: null }, false, NOW).health, "ok");
});

test("no alerts outside working hours or on Sunday", () => {
  const p = { ...good, recorderOn: false };
  assert.equal(alertFor(p, false, Date.parse("2026-12-08T19:30:00Z")), null); // 20:30 Lagos
  assert.equal(workingHoursNow(Date.parse("2026-12-06T10:00:00Z")), false); // Sunday
});

test("a phone not seen for over a week is forgotten", () => {
  const p = { ...good, recorderOn: false, checkedAt: "2026-11-25T10:00:00Z" };
  assert.equal(alertFor(p, false, NOW), null);
});
