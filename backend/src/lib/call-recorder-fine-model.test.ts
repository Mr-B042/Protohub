import test from "node:test";
import assert from "node:assert/strict";
import { judgeDay, slotState, workSlot } from "./call-recorder-fine-model.js";

// Lagos = UTC+1. Mon 7 Dec 2026.
const at = (hhmm: string, day = "2026-12-07") => Date.parse(`${day}T${hhmm}:00+01:00`);
const good = (checkedAt: number) => ({
  recorderOn: true, switchedOn: true, micOk: true, phoneOk: true, callLogOk: true, batteryOk: true, autostartDone: true, failed: 0,
  checkedAt: new Date(checkedAt).toISOString()
});

test("work slots: 9:00 is 0, 17:45 is 35, outside hours and Sunday are null", () => {
  assert.equal(workSlot(at("09:00")), 0);
  assert.equal(workSlot(at("09:14")), 0);
  assert.equal(workSlot(at("09:15")), 1);
  assert.equal(workSlot(at("17:59")), 35);
  assert.equal(workSlot(at("18:00")), null);
  assert.equal(workSlot(at("08:59")), null);
  assert.equal(workSlot(at("12:00", "2026-12-06")), null); // Sunday
});

test("slot state: off only when a needed step is off; quiet still ok; no check-in today is none", () => {
  assert.equal(slotState(null, at("10:00")), "none");
  assert.equal(slotState(good(at("09:00")), at("16:00")), "ok"); // app closed since 9: still recording
  assert.equal(slotState({ ...good(at("09:30")), recorderOn: false }, at("10:00")), "off");
  assert.equal(slotState({ ...good(at("09:30")), batteryOk: false }, at("10:00")), "ok"); // at risk, not off
  assert.equal(slotState(good(at("17:00", "2026-12-05")), at("10:00")), "none"); // last check-in Saturday
});

test("judge day: 4 off slots (1 hour) is a fine, 3 is not", () => {
  const day = (off: number) => [...Array(off).fill("off"), ...Array(36 - off).fill("ok")];
  assert.equal(judgeDay(day(3) as any, true).fine, false);
  const v = judgeDay(day(4) as any, true);
  assert.equal(v.fine, true);
  assert.equal(v.offMinutes, 60);
  assert.match(v.reason, /1 h in work hours/);
  assert.match(judgeDay(day(6) as any, false).reason, /1 h 30 min/);
});

test("judge day: never checked in is a fine only if the rep worked in Protohub", () => {
  const none = Array(36).fill("none");
  assert.equal(judgeDay(none, true).fine, true);
  assert.equal(judgeDay(none, true).noPhone, true);
  assert.equal(judgeDay(none, false).fine, false); // day off
  assert.equal(judgeDay([...Array(30).fill("none"), ...Array(6).fill("ok")] as any, true).fine, false); // opened at 4:30pm
});
