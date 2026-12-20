import { test } from "node:test";
import assert from "node:assert/strict";
import { internationalDigits, phoneForSave } from "./country-phones.js";

test("phones saved the local way in every country (20 Dec 2026)", () => {
  assert.equal(phoneForSave("zm", "+260 97 123 4567"), "0971234567");
  assert.equal(phoneForSave("ke", "+254 712 345 678"), "0712345678");
  assert.equal(phoneForSave("ke", "712345678"), "0712345678");
  assert.equal(phoneForSave("gh", "024 123 4567"), "0241234567");
  assert.equal(phoneForSave("tz", "255 754 123 456"), "0754123456");
  assert.equal(phoneForSave("cd", "+243 81 234 5678"), "0812345678");
  assert.equal(phoneForSave("ci", "+225 07 07 12 34 56"), "0707123456");
  assert.equal(phoneForSave("cm", "+237 677 12 34 56"), "677123456");
  assert.equal(phoneForSave("cm", "0677123456"), "677123456");
  assert.equal(phoneForSave("ke", "12345"), "12345");
});

test("Meta gets full international digits", () => {
  assert.equal(internationalDigits("ke", "0712345678"), "254712345678");
  assert.equal(internationalDigits("ci", "0707123456"), "2250707123456");
  assert.equal(internationalDigits("cm", "677123456"), "237677123456");
  assert.equal(internationalDigits("ng", "08031234567"), "2348031234567");
  assert.equal(internationalDigits("zm", "0971234567"), "260971234567");
});
