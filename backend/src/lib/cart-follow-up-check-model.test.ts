import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTimeFrame, checkCartLogs, repCartFoulPlay, type CartLog } from "./cart-follow-up-check-model.js";

// Lagos is UTC+1: "18:10" Lagos = 17:10Z.
const at = (day: string, hhmm: string, sec = 0) => new Date(Date.parse(`${day}T${hhmm}:00Z`) - 3_600_000 + sec * 1000).toISOString();
const log = (id: string, cartId: string, savedAt: string, extra: Partial<CartLog> = {}): CartLog => ({
  id, cartId, savedAt, channel: "Call", outcome: "Unresponsive", words: "", reached: false, tappedAt: savedAt, tapChannel: "call", ...extra
});

test("'talked' saved seconds after tapping Call is red; a real call is not", () => {
  const quick = log("a", "c1", at("2026-12-14", "10:00", 20), { reached: true, outcome: "Interested", tappedAt: at("2026-12-14", "10:00") });
  const real = log("b", "c1", at("2026-12-15", "10:05"), { reached: true, outcome: "Interested", tappedAt: at("2026-12-15", "10:00") });
  const r = checkCartLogs({ logs: [quick, real], others: [] });
  assert.equal(r.timeline[0].flags[0].code, "quick_tap");
  assert.match(r.timeline[0].flags[0].text, /20 seconds after tapping Call/);
  assert.equal(r.timeline[1].flags.length, 0);
  assert.equal(r.verdict, "suspicious");
});

test("no tap is amber only from the day taps were stored", () => {
  const old = log("a", "c1", at("2026-11-20", "10:00"), { tappedAt: null, tapChannel: null });
  const now = log("b", "c1", at("2026-12-14", "10:00"), { tappedAt: null, tapChannel: null });
  const email = log("c", "c1", at("2026-12-15", "10:00"), { tappedAt: null, tapChannel: null, channel: "Email" });
  const r = checkCartLogs({ logs: [old, now, email], others: [] });
  assert.deepEqual(r.timeline.map((t) => t.flags.map((f) => f.code)), [[], ["no_tap"], []]);
});

test("many carts in 2 minutes, with the evidence listed in save order", () => {
  const mine = log("m", "c1", at("2026-12-14", "18:12", 30));
  const others = [0, 15, 45, 60, 90].map((s, i) => log(`o${i}`, `c${i + 2}`, at("2026-12-14", "18:12", s)));
  const r = checkCartLogs({ logs: [mine], others });
  const f = r.timeline[0].flags.find((x) => x.code === "burst")!;
  assert.equal(f.level, "red");
  assert.equal(f.logs!.length, 6);
  assert.equal(f.logs!.find((l) => l.self)!.cartId, "c1");
});

test("time frame counts days with no log", () => {
  const f = cartTimeFrame({ assignedAt: at("2026-12-07", "09:00"), logs: [{ savedAt: at("2026-12-07", "10:00") }, { savedAt: at("2026-12-10", "10:00") }], today: "2026-12-12" });
  assert.equal(f.daysLogged, 2);
  assert.equal(f.workingDays, 6); // Mon 7 – Sat 12
  assert.equal(f.longestGapDays, 2); // Tue + Wed
});

test("rep summary counts quick taps, missing taps and speed runs", () => {
  const logs = [
    ...[0, 10, 20, 30, 40].map((s, i) => ({ ...log(`b${i}`, `c${i}`, at("2026-12-14", "19:00", s)), repId: "r1" })),
    { ...log("q", "cq", at("2026-12-14", "11:00", 12), { reached: true, tappedAt: at("2026-12-14", "11:00") }), repId: "r1" },
    { ...log("n", "cn", at("2026-12-14", "12:00"), { tappedAt: null, tapChannel: null }), repId: "r1" }
  ];
  const s = repCartFoulPlay(logs);
  assert.equal(s.logs, 7);
  assert.equal(s.burstRed, 5);
  assert.equal(s.quickTap, 1);
  assert.equal(s.noTap, 1);
  assert.equal(s.red, 6);
  assert.equal(s.worstBurst!.count, 5);
  assert.equal(s.busiestHour, 19);
});
