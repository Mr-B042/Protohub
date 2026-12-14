import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLogs, claimedSlot, timeFrame, workingDaysBetween, type CheckLog } from "./follow-up-check-model.js";

// Times are Lagos (+01:00).
const log = (over: Partial<CheckLog> & { t?: string }): CheckLog => {
  const at = over.at ?? `2026-12-14T${over.t ?? "17:42"}:00+01:00`;
  return { id: over.id ?? "a1", orderId: over.orderId ?? "O1", at: new Date(at).toISOString(), savedAt: new Date(over.savedAt ?? at).toISOString(), channels: over.channels ?? ["call", "whatsapp"], outcome: over.outcome ?? "Not responding to calls and text", reached: over.reached ?? null };
};
const codes = (r: ReturnType<typeof checkLogs>, i = 0) => r.timeline[i].flags.map((f) => `${f.level}:${f.code}`);

test("a normal log has no flags", () => {
  const r = checkLogs({ logs: [log({})], others: [], recordings: [], recorderOn: false });
  assert.deepEqual(codes(r), []);
  assert.equal(r.verdict, "clean");
});

test("a picked slot is spotted, and a Morning chase saved in the afternoon is red", () => {
  assert.equal(claimedSlot(log({ t: "09:30" })), "morning");
  assert.equal(claimedSlot(log({ t: "17:42" })), null);
  const r = checkLogs({ logs: [log({ at: "2026-12-14T09:30:00+01:00", savedAt: "2026-12-14T16:10:00+01:00" })], others: [], recordings: [], recorderOn: false });
  assert.deepEqual(codes(r), ["red:slot_late"]);
  assert.match(r.timeline[0].flags[0].text, /16:10/);
  assert.equal(r.verdict, "suspicious");
});

test("a burst of orders logged in two minutes: amber at 2-3 others, red at 4+", () => {
  const others = (n: number) => Array.from({ length: n }, (_, i) => log({ id: `x${i}`, orderId: `O${i + 2}`, t: `17:4${i % 3}` , outcome: `note ${i}` }));
  assert.deepEqual(codes(checkLogs({ logs: [log({})], others: others(2), recordings: [], recorderOn: false })), ["amber:burst"]);
  const r = checkLogs({ logs: [log({})], others: others(5), recordings: [], recorderOn: false });
  assert.deepEqual(codes(r), ["red:burst"]);
  assert.match(r.timeline[0].flags[0].text, /5 other orders logged within 2 minutes/);
  // 10 minutes away is not a burst
  assert.deepEqual(codes(checkLogs({ logs: [log({})], others: [log({ id: "y", orderId: "O9", t: "17:55" }), log({ id: "z", orderId: "O8", t: "18:05" })], recordings: [], recorderOn: false })), []);
});

test("the same words on 4+ other orders that day are amber (case and punctuation ignored)", () => {
  const others = ["09:00", "10:00", "11:00", "12:00"].map((t, i) => log({ id: `s${i}`, orderId: `O${i + 2}`, t, outcome: "not responding to calls AND text." }));
  assert.deepEqual(codes(checkLogs({ logs: [log({})], others, recordings: [], recorderOn: false })), ["amber:same_words"]);
  assert.deepEqual(codes(checkLogs({ logs: [log({})], others: others.slice(0, 3), recordings: [], recorderOn: false })), []);
});

test("a talked call with the recorder on needs a recording that day; unanswered calls are never flagged", () => {
  const talked = log({ outcome: "Customer said Friday", reached: true });
  assert.deepEqual(codes(checkLogs({ logs: [talked], others: [], recordings: [], recorderOn: true })), ["red:no_recording"]);
  assert.deepEqual(codes(checkLogs({ logs: [talked], others: [], recordings: [new Date("2026-12-14T15:00:00+01:00").toISOString()], recorderOn: true })), []);
  assert.deepEqual(codes(checkLogs({ logs: [talked], others: [], recordings: [], recorderOn: false })), []);
  assert.deepEqual(codes(checkLogs({ logs: [log({})], others: [], recordings: [], recorderOn: true })), []);
});

test("late at night is amber; Morning and later chase saved minutes apart is amber", () => {
  assert.deepEqual(codes(checkLogs({ logs: [log({ t: "22:15" })], others: [], recordings: [], recorderOn: false })), ["amber:late_hour"]);
  const r = checkLogs({
    logs: [log({ id: "m", at: "2026-12-14T09:30:00+01:00", savedAt: "2026-12-14T11:58:00+01:00" }), log({ id: "l", at: "2026-12-14T13:30:00+01:00", savedAt: "2026-12-14T12:03:00+01:00" })],
    others: [], recordings: [], recorderOn: false
  });
  assert.deepEqual(codes(r, 1), ["amber:pair"]);
  assert.match(r.timeline[1].flags[0].text, /5 minutes apart/);
});

test("time frame: hours to first log, working-day gaps (Sundays skipped)", () => {
  assert.equal(workingDaysBetween("2026-12-12", "2026-12-14"), 2); // Sat, (Sun), Mon
  const f = timeFrame({
    assignedAt: new Date("2026-12-08T10:00:00+01:00").toISOString(),
    logs: [log({ at: "2026-12-08T14:00:00+01:00" }), log({ at: "2026-12-12T11:00:00+01:00" })],
    missedDays: 2, today: "2026-12-14"
  });
  assert.equal(f.hoursToFirst, 4);
  assert.equal(f.daysLogged, 2);
  assert.equal(f.longestGapDays, 3); // Wed, Thu, Fri with no log
  assert.equal(f.workingDays, 6);
});

test("burst and same-words flags carry the logs behind them, in save order, with this log marked", () => {
  const others = ["17:41", "17:43", "17:40"].map((t, i) => log({ id: `b${i}`, orderId: `O${i + 2}`, t, outcome: "Not responding to calls and text" }));
  const extra = ["09:00"].map((t) => log({ id: "e", orderId: "O9", t, outcome: "Not responding to calls and text" }));
  const r = checkLogs({ logs: [log({})], others: [...others, ...extra], recordings: [], recorderOn: false });
  const burst = r.timeline[0].flags.find((f) => f.code === "burst")!;
  assert.deepEqual(burst.logs!.map((l) => [l.savedTime, l.orderId, l.self]), [["17:40", "O4", false], ["17:41", "O2", false], ["17:42", "O1", true], ["17:43", "O3", false]]);
  const same = r.timeline[0].flags.find((f) => f.code === "same_words")!;
  assert.equal(same.logs!.length, 5);
  assert.equal(same.logs![0].orderId, "O9");
});

test("rep summary: evening pairs (Morning + Afternoon saved together) and speed runs are counted", async () => {
  const { repFoulPlay } = await import("./follow-up-check-model.js");
  const at = (d: string, t: string) => new Date(`2026-12-14T${t}:00+01:00`).toISOString();
  const L = (id: string, orderId: string, shown: string, saved: string, outcome = "Not answering calls and not responding to messages") =>
    ({ ...log({ id, orderId, outcome }), at: at("", shown), savedAt: at("", saved), repId: "R" });
  // Six customers, each saved twice a minute apart in the evening (Morning slot + Afternoon slot).
  const logs = ["A", "B", "C", "D", "E", "F"].flatMap((o, i) => [L(`${o}m`, o, "09:30", `18:1${i}`), L(`${o}l`, o, "13:30", `18:1${i}`)]);
  const s = repFoulPlay(logs);
  assert.equal(s.logs, 12);
  assert.equal(s.morningLate, 6);
  assert.equal(s.pairs, 6);
  assert.ok(s.burstRed > 0);
  assert.equal(s.sameWords, 12);
  assert.equal(s.eveningPct, 100);
  assert.equal(s.busiestHour, 18);
  assert.equal(s.flaggedPct, 100);
  assert.ok(s.worstBurst && s.worstBurst.count >= 5);
  assert.equal(s.worst[0].level, "red");
});
