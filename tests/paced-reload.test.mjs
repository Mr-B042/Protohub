import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { createPacedReload } = await loadLib("paced-reload");
const settled = () => new Promise((resolve) => setImmediate(resolve));
const start = (t) => t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

test("first change reloads quickly; a burst after it becomes one reload", async (t) => {
  start(t);
  let loads = 0;
  const list = createPacedReload(async () => { loads += 1; }, 20_000, () => false);
  list.changed(); list.changed();
  t.mock.timers.tick(300); await settled();
  assert.equal(loads, 1);
  for (let i = 0; i < 10; i += 1) { list.changed(); t.mock.timers.tick(1_000); await settled(); }
  assert.equal(loads, 1);
  t.mock.timers.tick(10_000); await settled();
  assert.equal(loads, 2);
  t.mock.timers.tick(60_000); await settled();
  assert.equal(loads, 2);
});

test("a hidden tab waits and reloads when it is opened", async (t) => {
  start(t);
  let loads = 0, hidden = true;
  const list = createPacedReload(async () => { loads += 1; }, 20_000, () => hidden);
  list.changed();
  t.mock.timers.tick(60_000); await settled();
  assert.equal(loads, 0);
  hidden = false; list.opened();
  t.mock.timers.tick(300); await settled();
  assert.equal(loads, 1);
});

test("a change during a reload is not missed, even if that reload fails", async (t) => {
  start(t);
  let loads = 0, fail;
  const list = createPacedReload(() => { loads += 1; return new Promise((_, reject) => { fail = reject; }); }, 5_000, () => false);
  list.changed();
  t.mock.timers.tick(300);
  list.changed();
  fail(new Error("offline")); await settled();
  t.mock.timers.tick(5_000);
  assert.equal(loads, 2);
});

test("nothing reloads after it is stopped", async (t) => {
  start(t);
  let loads = 0;
  const list = createPacedReload(async () => { loads += 1; }, 5_000, () => false);
  list.changed(); list.stop();
  t.mock.timers.tick(10_000); await settled();
  assert.equal(loads, 0);
});

test("waits while someone is typing, then reloads once", async (t) => {
  start(t);
  let loads = 0; let typing = true;
  const list = createPacedReload(async () => { loads += 1; }, 5_000, () => false, () => typing);
  list.changed(); list.changed();
  t.mock.timers.tick(10_000); await settled();
  assert.equal(loads, 0, "no reload mid-typing");
  typing = false;
  t.mock.timers.tick(500); await settled();
  assert.equal(loads, 1, "one reload once typing stops");
  t.mock.timers.tick(10_000); await settled();
  assert.equal(loads, 1);
});
