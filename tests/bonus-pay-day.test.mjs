import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/pages/weekly-report-model.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const M = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

// Orders placed in the week of 29 Nov 2026, delivered Mon 7 / Tue 8 Dec.
test("placed last week, delivered by the report Tuesday: counts on last week's Saturday", () => {
  assert.equal(M.bonusPayDayFor("2026-12-04", "2026-12-07"), "2026-12-05");
  assert.equal(M.bonusPayDayFor("2026-12-05", "2026-12-08"), "2026-12-05");
});

test("delivered after the report Tuesday, or in its own week: counts on the delivery day", () => {
  assert.equal(M.bonusPayDayFor("2026-12-04", "2026-12-09"), "2026-12-09");
  assert.equal(M.bonusPayDayFor("2026-12-08", "2026-12-10"), "2026-12-10");
  assert.equal(M.bonusPayDayFor("2026-12-08", null), null);
});

test("weeks before the rule started keep the delivery day", () => {
  assert.equal(M.bonusPayDayFor("2026-10-17", "2026-10-19"), "2026-10-19");
});

test("pay day always lands in the week bonusWeekFor names", () => {
  for (const [p, d] of [["2026-12-04", "2026-12-07"], ["2026-12-01", "2026-12-12"], ["2026-11-29", "2026-12-08"]]) {
    const day = M.bonusPayDayFor(p, d);
    const sun = new Date(`${day}T12:00:00Z`); sun.setUTCDate(sun.getUTCDate() - sun.getUTCDay());
    assert.equal(sun.toISOString().slice(0, 10), M.bonusWeekFor(p, d));
  }
});

// Guard (Bright, 22 Dec 2026: "fix this once and for all"). Every screen that
// shows a rep's bonus must pick orders by the weekly pay rule, never by the
// plain delivery date, or it disagrees with the weekly report again.
const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
const block = (start) => { const i = app.indexOf(start); assert.ok(i >= 0, `missing: ${start}`); return app.slice(i, app.indexOf(";", app.indexOf("=>", i) + 400) + 1); };

test("Manager Dashboard bonus orders use the pay day", () => {
  assert.match(block("const managerDeliveredInPeriod = onDemand("), /bonusPayDayOf\(/);
});

test("the rep's own bonus week uses the pay day", () => {
  assert.match(block("const bonusCoachDeliveredKey = "), /bonusPayDayOf\(/);
});

test("the weekly report picks paid orders with bonusWeekFor", () => {
  assert.match(app, /const delivered = repOrders\.filter\(\(order\) => \(order\.status \?\? "New"\) === "Delivered"\s*&& \(bonusWeekFor\(/);
});

test("the bonus table is only ever fed pay-rule orders", () => {
  const calls = [...app.matchAll(/buildManagerBonusRepRows\(\s*([A-Za-z_]+(?:\(\))?)\s*,/g)].map((m) => m[1]);
  assert.ok(calls.length >= 4, "expected the bonus table calls");
  for (const arg of calls) assert.ok(["managerDeliveredInPeriod()", "delivered"].includes(arg), `bonus table fed "${arg}": pick orders with bonusPayDayFor / bonusWeekFor`);
});

// A report's paid-orders list must match its Bonus Summary (22 Dec 2026: the
// list dropped orders delivered Sun–Tue after the week, ₦900 short).
test("a report pays orders placed that week and delivered by the Tuesday after", () => {
  const row = (date, deliveredDate, extra = {}) => ({ status: "Delivered", date, deliveredDate, placedThisWeek: true, ...extra });
  assert.equal(M.paidInReportWeek(row("2026-12-06", "2026-12-15"), "2026-12-06"), true);  // Tuesday after: paid here
  assert.equal(M.paidInReportWeek(row("2026-12-10", "2026-12-14"), "2026-12-06"), true);
  assert.equal(M.paidInReportWeek(row("2026-12-06", "2026-12-16"), "2026-12-06"), false); // Wednesday: next week pays it
  assert.equal(M.paidInReportWeek(row("2026-12-06", null, { status: "Failed" }), "2026-12-06"), false);
  assert.equal(M.paidInReportWeek(row("2026-11-20", "2026-12-08", { placedThisWeek: false }), "2026-12-06"), true); // carried in
});

test("no report or bonus list picks paid orders by the bare delivery date", async () => {
  for (const file of ["../src/components/WeeklyRepReportModal.tsx", "../src/pages/my-bonuses/SalesRepBonuses.tsx", "../src/pages/weekly-report-model.ts"]) {
    const text = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /deliveredDate\s*>=\s*\w*\.?weekStart|inWeek\((order|named)\.delivered(Date|Key)\)/, `${file}: use paidInReportWeek()`);
  }
});

test("late-recorded orders: the server's moved week wins over the pay rule", () => {
  assert.equal(M.bonusPayDayFor("2026-12-07", "2026-12-09", "2026-12-13"), "2026-12-19");
  assert.equal(M.bonusPayDayFor("2026-12-07", "2026-12-09", null), "2026-12-09");
  // App applies the server's list everywhere it picks bonus orders.
  assert.match(app, /const bonusPayDayOf = [^\n]*\n\s*bonusPayDayFor\(orderCreatedKey\(o\), deliveredKey, bonusMovedWeeks\[String\(o\.id\)\]\)/);
});

test("Rep Expansion Revenue shows the add-on bonus the weekly report pays", () => {
  const line = app.split("\n").find((l) => l.includes('label: "Add-on bonus"')) ?? "";
  assert.match(line, /bonusPaidAddOns\?\.\[upsellBonusWeekStart\]/, "Add-on bonus must read the sent weekly report");
  assert.doesNotMatch(line, /row\.bonusEarned/, "no second sum of add-on bonus");
});

test("manager growth bonus: pay week + what the weekly report paid", () => {
  // Every growth-bonus week picks orders by the week that pays them.
  for (const call of ["paidInWeek(order, upsellBonusWeekStart, weekEnd)", "paidInWeek(order, weeklyReportWeekStart, weekEnd)", "paidInWeek(order, detailWeek, detailEnd)", "paidInWeek(order, weekStart, weekEndKey)"]) {
    assert.ok(app.includes(call), `growth bonus must use ${call}`);
  }
  // The rep bonus taken off each order is the sent report's amount when there is one.
  const fn = app.slice(app.indexOf("const expansionProfitBreakdownForOrder = ("), app.indexOf("const expansionProfitBreakdownForOrder = (") + 9000);
  assert.match(fn, /const paidOnReport = bonusPaidByOrder\[String\(order\.id\)\]/);
  assert.match(fn, /const commission = paidOnReport \? paidOnReport\.upsell :/);
  assert.match(fn, /const commission = paidOnReport \? paidOnReport\.cross :/);
});
