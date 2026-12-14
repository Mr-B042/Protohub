import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/clipboard.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } });
const { writeClipboard, subscribeCopyFallback } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

// A tiny stand-in for the browser: a clipboard that works or refuses, and a
// hidden-box copy (execCommand) that works or refuses.
function fakeBrowser({ clipboardOk, execOk }) {
  const box = { value: "", style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {}, remove() {} };
  globalThis.document = { createElement: () => box, body: { appendChild() {} }, execCommand: () => execOk };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async () => { if (!clipboardOk) throw new Error("NotAllowedError"); } } }
  });
}

test("copied: true, and no sheet", async () => {
  fakeBrowser({ clipboardOk: true, execOk: false });
  let sheet = null;
  const stop = subscribeCopyFallback((req) => { sheet = req; });
  assert.equal(await writeClipboard("ORD-1"), true);
  assert.equal(sheet, null);
  stop();
});

test("clipboard refused but the hidden box works: still true", async () => {
  fakeBrowser({ clipboardOk: false, execOk: true });
  let sheet = null;
  const stop = subscribeCopyFallback((req) => { sheet = req; });
  assert.equal(await writeClipboard("ORD-2"), true);
  assert.equal(sheet, null);
  stop();
});

test("both refused: false, and the Copy it yourself sheet opens with the text", async () => {
  fakeBrowser({ clipboardOk: false, execOk: false });
  let sheet = null;
  const stop = subscribeCopyFallback((req) => { sheet = req; });
  assert.equal(await writeClipboard("Hi Ada, here is your link", { label: "the review message" }), false);
  assert.equal(sheet.text, "Hi Ada, here is your link");
  assert.equal(sheet.label, "the review message");
  stop();
});

test("fallback: false keeps the sheet closed (e.g. WhatsApp is already opening)", async () => {
  fakeBrowser({ clipboardOk: false, execOk: false });
  let sheet = null;
  const stop = subscribeCopyFallback((req) => { sheet = req; });
  assert.equal(await writeClipboard("x", { fallback: false }), false);
  assert.equal(sheet, null);
  stop();
});
