import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { dateFormat } = await loadLib("date-format");

test("same text as a new formatter, for each timezone and set of options", () => {
  const day = { day: "numeric", month: "short", year: "numeric" };
  for (const timeZone of ["Africa/Lagos", "Africa/Lusaka", "America/New_York", "Africa/Lagos"]) {
    for (const options of [day, { ...day, hour: "numeric", minute: "2-digit", hour12: true }]) {
      for (const at of ["2026-12-21T23:30:00Z", "2024-02-29T00:00:00Z"]) {
        const o = { timeZone, ...options };
        assert.equal(dateFormat("en-GB", o).format(new Date(at)), new Intl.DateTimeFormat("en-GB", o).format(new Date(at)));
      }
    }
  }
});

test("an unknown timezone still throws every time", () => {
  assert.throws(() => dateFormat("en-GB", { timeZone: "Nowhere/Land" }));
  assert.throws(() => dateFormat("en-GB", { timeZone: "Nowhere/Land" }));
});
