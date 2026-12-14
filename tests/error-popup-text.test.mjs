import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/error-text.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const { splitErrorText } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("problem and fix are split by sentence", () => {
  const p = splitErrorText("A set named \"Promo\" already exists. Pick a different name.", false);
  assert.deepEqual(p.problems, ["A set named \"Promo\" already exists."]);
  assert.deepEqual(p.fixes, ["Pick a different name."]);
  assert.equal(p.title, "One thing first");
});

test("server 'Not saved.' messages get the not-saved title and keep the fix", () => {
  const p = splitErrorText("Not saved. \"Delivery fee\" is empty. Fill it in, then save again.", true);
  assert.equal(p.title, "This wasn't saved");
  assert.deepEqual(p.problems, ["\"Delivery fee\" is empty."]);
  assert.deepEqual(p.fixes, ["Fill it in, then save again."]);
});

test("several lines are listed as several problems", () => {
  const p = splitErrorText("Phone number is required.\nState is required.", false);
  assert.equal(p.problems.length, 2);
  assert.equal(p.title, "Fix 2 things first");
  assert.ok(p.fixes[0].length > 0, "a fix is always given");
});

test("a message that is only an instruction shows as the fix", () => {
  const p = splitErrorText("Choose a product first.", false);
  assert.deepEqual(p.fixes, ["Choose a product first."]);
  assert.ok(p.problems[0].length > 0);
});

test("a failure with no fix gets the standard next step", () => {
  const p = splitErrorText("Failed to save expense: connection lost.", true);
  assert.equal(p.title, "This didn't go through");
  assert.match(p.fixes[0], /try again/i);
});

test("'You did nothing wrong' stays with the problem, Report a Bug with the fix", () => {
  const p = splitErrorText("Not saved. You did nothing wrong: Protohub took too long. Wait a minute and try again.", true);
  assert.match(p.problems[0], /You did nothing wrong/);
  assert.deepEqual(p.fixes, ["Wait a minute and try again."]);
});
