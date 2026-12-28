// Phase 3A: compact rows must rebuild EXACTLY what the old JSON reply gave the
// browser: same keys, same order, same values, nulls kept, missing kept missing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadLib } from "./load-lib.mjs";

const { encodeCompactRows, decodeCompactRows, expandCompactResponse, isCompactRows } = await loadLib("compact-rows");

// What the browser received before: the rows through JSON.
const viaJson = (value) => JSON.parse(JSON.stringify(value));
// What it receives now: the compact form through JSON, then rebuilt.
const roundTrip = (rows) => decodeCompactRows(viaJson(encodeCompactRows(rows)));
const same = (rows) => assert.equal(JSON.stringify(roundTrip(rows)), JSON.stringify(viaJson(rows)));

test("compact rows: the browser and server copies are identical", async () => {
  const web = await readFile(new URL("../src/lib/compact-rows.ts", import.meta.url), "utf8");
  const server = await readFile(new URL("../backend/src/lib/compact-rows.ts", import.meta.url), "utf8");
  assert.equal(server, web);
});

test("compact rows: ordinary order rows, nested form details and arrays", () => {
  same([
    { id: "1", customer: "Ada", amount: 39500, form_context: { media_buyer: "ada", n: 1 }, timeline_notes: [{ id: "t", text: "ok" }], whatsapp: null },
    { id: "2", customer: "Bola", amount: 0, form_context: null, timeline_notes: [], whatsapp: "0555" }
  ]);
});

test("compact rows: a missing field stays missing, null stays null, undefined is dropped like JSON", () => {
  const rows = [{ a: 1, b: null, c: 3 }, { a: 2, c: undefined }, { a: 3 }];
  same(rows);
  const back = roundTrip(rows);
  assert.equal("b" in back[1], false);
  assert.equal("c" in back[1], false);
  assert.equal(back[0].b, null);
});

test("compact rows: rows with fields in a different order come back in their own order", () => {
  same([{ a: 1, b: 2 }, { b: 3, a: 4 }, { c: 1, a: 2 }]);
});

test("compact rows: odd rows (null, numbers, arrays, strings) pass through", () => {
  same([null, 5, "x", [1, 2], { a: 1 }, {}]);
  same([]);
});

test("compact rows: tricky values (zero, false, empty text, big numbers, unicode)", () => {
  same([{ a: 0, b: false, c: "", d: 1e21, e: "₦39,500 · Lagos", f: -0.5, g: { "": 1 } }]);
});

test("compact rows: 3,000 random rows match the old JSON exactly", () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const keys = ["id", "status", "notes", "form_context", "amount", "x_y", "flag", "list"];
  const value = (depth = 0) => {
    const r = rnd();
    if (r < 0.15) return null;
    if (r < 0.25) return undefined;
    if (r < 0.4) return Math.floor(rnd() * 100000);
    if (r < 0.55) return rnd() < 0.5;
    if (r < 0.7) return "s" + Math.floor(rnd() * 999);
    if (r < 0.85 && depth < 2) return Object.fromEntries(keys.slice(0, 3).filter(() => rnd() < 0.6).map((k) => [k, value(depth + 1)]));
    if (depth < 2) return [value(depth + 1), value(depth + 1)];
    return "deep";
  };
  const rows = Array.from({ length: 3000 }, () => {
    const order = rnd() < 0.1 ? [...keys].reverse() : keys;
    return Object.fromEntries(order.filter(() => rnd() < 0.85).map((k) => [k, value()]));
  });
  same(rows);
});

test("compact rows: whole replies are expanded, anything else is untouched", () => {
  const rows = [{ id: "1", a: 1 }, { id: "2" }];
  const page = viaJson({ data: encodeCompactRows(rows), total: 2, page: 1, pageSize: 50000 });
  assert.deepEqual(expandCompactResponse(page), { data: viaJson(rows), total: 2, page: 1, pageSize: 50000 });
  assert.deepEqual(expandCompactResponse(viaJson(encodeCompactRows(rows))), viaJson(rows));
  // Old format replies come through unchanged (switch off).
  const old = { data: rows, total: 2, page: 1, pageSize: 50000 };
  assert.equal(expandCompactResponse(old), old);
  assert.equal(expandCompactResponse(rows), rows);
  assert.equal(isCompactRows({ __compactRows: 1, columns: [], rows: [], holes: [] }), false);
  assert.equal(expandCompactResponse(null), null);
});
