import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneVariants } from "./call-phone-variants.js";

// findCustomer builds `phone.in.(...),whatsapp.in.(...)` from these, so every
// variant must be safe inside a PostgREST .or() list.
test("variants of a WhatsApp number are all plain digits or +digits", () => {
  for (const raw of ["0802 223 3362", "+2348022233362", "2348022233362", "8022233362"]) {
    const v = phoneVariants(raw);
    assert.ok(v.includes("08022233362"), raw);
    assert.ok(v.includes("+2348022233362"), raw);
    assert.ok(v.every((x) => /^[+\d]+$/.test(x)), raw);
  }
});
