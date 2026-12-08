import assert from "node:assert/strict";
import { copiedCounts, type Paste } from "./stock-check-copied.js";
const L = (id: string, q: number) => ({ productId: id, productName: id.toUpperCase(), quantity: q });
const P = (at: string, matched: boolean, counted: Array<[string, number]>, system: Array<[string, number]>, note: string | null = null): Paste =>
  ({ pastedAt: at, matched, counted: counted.map(([i, q]) => L(i, q)), system: system.map(([i, q]) => L(i, q)), note, byName: "Ihuoma" });
// 1. Hook 7 -> 70 = system 70, system unchanged: copied.
let r = copiedCounts([P("10:00", false, [["hook", 7], ["glue", 3]], [["hook", 70], ["glue", 3]]), P("10:05", true, [["hook", 70], ["glue", 3]], [["hook", 70], ["glue", 3]], "Made the necessary correction")]);
assert.equal(r?.items.length, 1); assert.deepEqual([r!.items[0].first, r!.items[0].later, r!.items[0].system], [7, 70, 70]); assert.equal(r!.note, "Made the necessary correction");
// 2. System corrected to the count (owner fixed stock): not copied.
r = copiedCounts([P("10:00", false, [["hook", 7]], [["hook", 70]]), P("10:30", true, [["hook", 7]], [["hook", 7]])]);
assert.equal(r, null);
// 3. Recount lands on a different number: not copied.
r = copiedCounts([P("10:00", false, [["hook", 7]], [["hook", 70]]), P("10:10", false, [["hook", 65]], [["hook", 70]])]);
assert.equal(r, null);
// 4. First paste matched: nothing to copy.
r = copiedCounts([P("10:00", true, [["hook", 70]], [["hook", 70]]), P("11:00", true, [["hook", 70]], [["hook", 70]])]);
assert.equal(r, null);
// 5. Item missing from the first count (0) then typed as the system number: copied.
r = copiedCounts([P("10:00", false, [["hook", 70]], [["hook", 70], ["shelf", 5]]), P("10:02", true, [["hook", 70], ["shelf", 5]], [["hook", 70], ["shelf", 5]])]);
assert.equal(r?.items[0].productId, "shelf");
// 6. Stock moved in between (system changed) and she matches the NEW system: not copied (system differs from first).
r = copiedCounts([P("10:00", false, [["hook", 7]], [["hook", 70]]), P("12:00", true, [["hook", 60]], [["hook", 60]])]);
assert.equal(r, null);
console.log("stock-check-copied: 6 checks pass");
