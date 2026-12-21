import test from "node:test";
import assert from "node:assert/strict";
import { loadLib } from "./load-lib.mjs";

const { onDemand } = await loadLib("on-demand");

test("not worked out until read, then only once", () => {
  let runs = 0;
  const total = onDemand(() => { runs += 1; return [1, 2]; });
  assert.equal(runs, 0);
  const first = total();
  assert.equal(total(), first);
  assert.equal(runs, 1);
});

test("an empty answer is remembered too", () => {
  let runs = 0;
  const nothing = onDemand(() => { runs += 1; return undefined; });
  nothing(); nothing();
  assert.equal(runs, 1);
});
