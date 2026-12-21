import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { fetchAllChanged } = await loadLib("changed-orders");
const rows = (from, count) => Array.from({ length: count }, (_, i) => ({ id: String(from + i) }));

test("reads past the first 100 and keeps the newest first", async () => {
  const all = rows(1, 250);
  const got = await fetchAllChanged(async (page) => ({ data: all.slice((page - 1) * 100, page * 100) }), 100);
  assert.equal(got.length, 250);
  assert.equal(got[0].id, "1");
});

test("one small page means one request", async () => {
  let asked = 0;
  await fetchAllChanged(async () => { asked += 1; return { data: rows(1, 3) }; }, 100);
  assert.equal(asked, 1);
});

test("a row seen on two pages is kept once; a failed page fails the look", async () => {
  const got = await fetchAllChanged(async (page) => ({ data: page === 1 ? rows(1, 2) : [{ id: "2" }] }), 2);
  assert.deepEqual(got.map((row) => row.id), ["1", "2"]);
  await assert.rejects(fetchAllChanged(async (page) => { if (page === 2) throw new Error("offline"); return { data: rows(1, 2) }; }, 2));
});
