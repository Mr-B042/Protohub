// Background ticks wait while someone types, then run exactly once.
import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { deferWhileTyping, noteTyping, isTypingNow, TYPING_QUIET_MS, __typingGuardForTests: g } = await loadLib("typing-guard");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("runs at once when nobody is typing", () => {
  g.reset();
  let runs = 0;
  const tick = deferWhileTyping(() => runs++);
  tick(); tick();
  assert.equal(runs, 2);
  assert.equal(g.heldCount(), 0);
});

test("held while typing, runs once after the pause", async () => {
  g.reset();
  let clock = 1_000_000;
  g.setNow(() => clock);
  let runs = 0;
  const tick = deferWhileTyping(() => runs++);
  noteTyping();
  assert.equal(isTypingNow(), true);
  tick(); tick(); tick();
  assert.equal(runs, 0, "nothing runs mid-typing");
  assert.equal(g.heldCount(), 1, "held once, not three times");
  await sleep(600);
  assert.equal(runs, 0, "still typing (clock not moved)");
  clock += TYPING_QUIET_MS + 1;
  await sleep(600);
  assert.equal(runs, 1, "runs exactly once after typing stops");
  g.reset();
});

test("several held ticks run together after the pause", async () => {
  g.reset();
  let clock = 5_000_000;
  g.setNow(() => clock);
  const order = [];
  const a = deferWhileTyping(() => order.push("a"));
  const b = deferWhileTyping(() => order.push("b"));
  noteTyping();
  a(); b();
  clock += TYPING_QUIET_MS + 1;
  await sleep(600);
  assert.deepEqual(order, ["a", "b"]);
  g.reset();
});

test("cancel stops a held tick from running after cleanup", async () => {
  g.reset();
  let clock = 9_000_000;
  g.setNow(() => clock);
  let runs = 0;
  const tick = deferWhileTyping(() => runs++);
  noteTyping();
  tick();
  tick.cancel();
  clock += TYPING_QUIET_MS + 1;
  await sleep(600);
  assert.equal(runs, 0);
  g.reset();
});

test("a failing tick does not stop the others", async () => {
  g.reset();
  let clock = 12_000_000;
  g.setNow(() => clock);
  let ran = false;
  const bad = deferWhileTyping(() => { throw new Error("boom"); });
  const good = deferWhileTyping(() => { ran = true; });
  noteTyping();
  bad(); good();
  clock += TYPING_QUIET_MS + 1;
  const original = console.error; console.error = () => {};
  await sleep(600);
  console.error = original;
  assert.equal(ran, true);
  g.reset();
});
