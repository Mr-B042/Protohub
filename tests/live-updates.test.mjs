import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { createLiveUpdateBatch } = await loadLib("live-update-batch");
const { onlyLastSeenChanged, applyOnlineSignals } = await loadLib("online-signal");

test("the first change shows at once; the rest of that second show together, in order", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const live = createLiveUpdateBatch(() => false);
  const shown = [];
  live.add(() => shown.push("a"));
  assert.deepEqual(shown, ["a"]);
  live.add(() => shown.push("b"));
  t.mock.timers.tick(400);
  live.add(() => shown.push("c"));
  assert.deepEqual(shown, ["a"]);
  t.mock.timers.tick(600);
  assert.deepEqual(shown, ["a", "b", "c"]);
});

test("a hidden tab waits longer, and shows everything the moment it is opened", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const live = createLiveUpdateBatch(() => true);
  const shown = [];
  live.add(() => shown.push(1));
  live.add(() => shown.push(2));
  t.mock.timers.tick(5_000);
  live.add(() => shown.push(3));
  assert.deepEqual(shown, [1]);
  live.flush();
  assert.deepEqual(shown, [1, 2, 3]);
  t.mock.timers.tick(20_000);
  assert.deepEqual(shown, [1, 2, 3]);
});

test("one bad change does not lose the ones behind it", (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const live = createLiveUpdateBatch(() => false);
  const shown = [];
  live.add(() => {});
  live.add(() => { throw new Error("bad row"); });
  live.add(() => shown.push("after"));
  t.mock.timers.tick(1_000);
  assert.deepEqual(shown, ["after"]);
});

const person = { id: "1", name: "A", role: "Sales Rep", active: true, permissions: ["x"], lastSeenAt: "2026-12-21T09:00:00Z", online: true };

test("only a newer last-seen time counts as an online signal", () => {
  const row = { id: "1", name: "A", role: "Sales Rep", active: true, permissions: [], lastSeenAt: "2026-12-21T09:01:00Z" };
  assert.equal(onlyLastSeenChanged(person, row), true);
  assert.equal(onlyLastSeenChanged(person, { ...row, active: false }), false);
  assert.equal(onlyLastSeenChanged(person, { ...row, role: "Manager" }), false);
  assert.equal(onlyLastSeenChanged(person, { ...row, phone: "0800" }), false);
});

test("held signals go on the list, and never put an older time over a newer one", () => {
  const list = [person, { id: "2" }];
  const next = applyOnlineSignals(list, new Map([["1", { lastSeenAt: "2026-12-21T09:05:00+00:00" }]]));
  assert.equal(next[0].lastSeenAt, "2026-12-21T09:05:00+00:00");
  assert.equal(next[0].online, true);
  assert.equal(next[1], list[1]);
  assert.equal(applyOnlineSignals(list, new Map([["1", { lastSeenAt: "2026-12-21T08:00:00Z" }]])), list);
  assert.equal(applyOnlineSignals(list, new Map([["1", { online: false }]]))[0].online, false);
});

test("while someone types, changes wait and then show together, in order", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let typing = true;
  const live = createLiveUpdateBatch(() => false, () => typing);
  const shown = [];
  live.add(() => shown.push("a"));
  live.add(() => shown.push("b"));
  t.mock.timers.tick(5_000);
  assert.deepEqual(shown, [], "nothing shown mid-typing");
  typing = false;
  t.mock.timers.tick(500);
  assert.deepEqual(shown, ["a", "b"], "shown together once typing stops, in order");
  live.add(() => shown.push("c"));
  t.mock.timers.tick(1_000);
  assert.deepEqual(shown, ["a", "b", "c"]);
});
