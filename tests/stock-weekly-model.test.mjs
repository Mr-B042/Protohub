import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/pages/product-trend/stock-intel/weekly-model.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const M = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const line = (day, pieces, productId = "shelf", orders = 1) => ({ day, productId, state: "Lagos", agentId: "a", pieces, orders });

test("weeks run Sunday to Saturday, oldest first, ending this week", () => {
  assert.deepEqual(M.weekStarts("2026-12-02", 3), ["2026-11-15", "2026-11-22", "2026-11-29"]);
});

test("weekly rows: pieces, orders, restock; this week is a part week", () => {
  const today = "2026-12-02"; // Wednesday
  const weeks = M.weekStarts(today, 2);
  const rows = M.weeklyRows({ today, weeks, ordersFromLines: true, cells: [],
    lines: [line("2026-11-23", 10, "shelf", 8), line("2026-11-28", 4, "shelf", 3), line("2026-11-30", 6, "shelf", 5), line("2026-12-03", 99)],
    restock: [{ day: "2026-11-24", productId: "shelf", state: "Lagos", agentId: "a", pieces: 20, arrived: true }] });
  assert.deepEqual(rows.map((r) => [r.weekStart, r.pieces, r.orders, r.restocked, r.days, r.partial]), [
    ["2026-11-22", 14, 11, 20, 7, false],
    ["2026-11-29", 6, 5, 0, 4, true] // tomorrow's line is not counted
  ]);
  // 6 in 4 days ≈ 10.5 a week vs 14 → −25%
  assert.equal(Math.round(rows[1].change * 100), -25);
});

test("forecast = average of the last 4 full weeks, with low and high", () => {
  const rows = [10, 20, 30, 40, 50, 60].map((pieces, i) => ({ weekStart: `w${i}`, weekEnd: "", pieces, orders: 0, restocked: 0, days: 7, partial: false, change: null }));
  rows.push({ weekStart: "now", weekEnd: "", pieces: 20, orders: 0, restocked: 0, days: 3, partial: true, change: null });
  const f = M.forecast(rows);
  assert.equal(f.basedOn, 4); assert.equal(f.perWeek, 45); assert.equal(f.low, 30); assert.equal(f.high, 60);
  assert.equal(f.daysLeft, 4); assert.equal(Math.round(f.thisWeekExpected), 20 + Math.round((45 / 7) * 4));
  assert.equal(M.forecast([]), null);
});

test("product needs: send enough for the rest of this week plus next week", () => {
  const today = "2026-12-02";
  const weeks = M.weekStarts(today, 5);
  const lines = [];
  for (const w of weeks.slice(0, 4)) lines.push(line(w, 14)); // 14 a week
  const rows = M.weeklyRows({ today, weeks, lines, cells: [], restock: [], ordersFromLines: true });
  const [need] = M.productNeeds({ rows, lines, stock: [{ state: "Lagos", agentId: "a", productId: "shelf", left: 5, onTheWay: 3 }] });
  // 3 days left this week + 7 next = 10 days × 2 a day = 20 − 8 in hand = 12
  assert.equal(need.perWeek, 14); assert.equal(need.toSend, 12);
  assert.equal(Math.round(need.weeksCover * 100) / 100, 0.57);
});
