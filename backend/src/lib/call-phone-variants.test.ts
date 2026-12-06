import assert from "node:assert/strict";
import test from "node:test";
import { phoneVariants } from "./call-phone-variants.js";

test("covers every way a Nigerian number was saved", () => {
  const v = phoneVariants("+234 816 858 0493");
  for (const want of ["08168580493", "8168580493", "2348168580493", "+2348168580493"]) assert.ok(v.includes(want), want);
});
test("finds the same number typed with a 0", () => {
  assert.ok(phoneVariants("08168580493").includes("8168580493"));
});
test("keeps only safe characters for the database filter", () => {
  for (const x of phoneVariants("0816,858)0493")) assert.match(x, /^[+\d]+$/);
});
test("handles a Zambian number by its last 9 digits", () => {
  const v = phoneVariants("+260 977 123456");
  assert.ok(v.includes("977123456"));
  assert.ok(v.includes("0977123456"));
});
test("gives nothing for a hidden number", () => {
  assert.deepEqual(phoneVariants(""), []);
});
