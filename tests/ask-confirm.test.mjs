import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/ask-confirm.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const { splitQuestion, confirmLabelFor, isDangerQuestion } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("question first, the rest underneath", () => {
  assert.deepEqual(splitQuestion("Delete \"Promo\"? It can't be undone."), { question: "Delete \"Promo\"?", detail: "It can't be undone." });
});

test("question at the end moves to the top", () => {
  assert.deepEqual(splitQuestion("That is ₦5,000 more than you still owe. Save it anyway?"), { question: "Save it anyway?", detail: "That is ₦5,000 more than you still owe." });
});

test("button is named for the action", () => {
  assert.equal(confirmLabelFor("Delete this link?"), "Delete");
  assert.equal(confirmLabelFor("Disconnect ManyChat? Replies stop."), "Disconnect");
  assert.equal(confirmLabelFor("Sign Ada out of every device?"), "Sign out");
  assert.equal(confirmLabelFor("Close without saving? Your changes will be lost."), "Close without saving");
  assert.equal(confirmLabelFor("Is this right?"), "Yes, go ahead");
});

test("red only for things that remove or stop", () => {
  assert.equal(isDangerQuestion("Delete this file?"), true);
  assert.equal(isDangerQuestion("Assign 3 carts to Ada?"), false);
  assert.equal(isDangerQuestion("Send to 40 customers? This cannot be undone."), true);
});
