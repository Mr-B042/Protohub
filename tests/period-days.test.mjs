import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { periodDays } = await loadLib("period-days");

// The dates exactly as App.tsx worked them out for each row before.
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const before = (now) => {
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - now.getDay());
  const y = new Date(now); y.setDate(now.getDate() - 1);
  const lws = new Date(weekStart); lws.setDate(weekStart.getDate() - 7);
  const lwe = new Date(weekStart); lwe.setDate(weekStart.getDate() - 1);
  const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return { today: key(now), yesterday: key(y), weekStart: key(weekStart), lastWeekStart: key(lws), lastWeekEnd: key(lwe),
    lastMonth: `${lm.getFullYear()}-${String(lm.getMonth() + 1).padStart(2, "0")}` };
};

test("same dates as before for every day of three years, at three times of day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  for (let d = 0; d < 1100; d += 1) {
    for (const [h, m] of [[0, 0], [12, 30], [23, 59]]) {
      const now = new Date(2025, 0, 1 + d, h, m);
      t.mock.timers.setTime(now.getTime());
      assert.deepEqual(periodDays(), before(now));
    }
  }
});

test("the day changes at midnight, not a second later", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 31, 23, 59, 59, 900).getTime() });
  assert.equal(periodDays().today, "2026-12-31");
  t.mock.timers.setTime(new Date(2027, 0, 1).getTime());
  assert.equal(periodDays().today, "2027-01-01");
  assert.equal(periodDays().lastMonth, "2026-12");
});
