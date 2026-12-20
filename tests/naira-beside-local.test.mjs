import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Non-Nigerian branches show naira beside local money (Bright, 20 Dec 2026).
test("GH₵430 · ₦50,121 in a Ghana branch; plain in Nigeria", async () => {
  const out = await build({ entryPoints: ["src/lib/money-privacy.ts"], bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent" });
  const url = "data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64");
  const m = await import(url);
  const plain = (s) => s.replace(/[    ⁠]/g, "");
  assert.equal(plain(m.money(430)), "₦430");
  m.setActiveCurrency({ code: "GHS", symbol: "GH₵", locale: "en-GH" });
  assert.equal(plain(m.money(430)), "GH₵430");           // no rate yet: local only
  m.setActiveNairaRate(116.56);
  assert.equal(plain(m.money(430)), "GH₵430 · ₦50,121");
  assert.equal(plain(m.signedMoney(-100)), "−GH₵100 · −₦11,656");
  assert.equal(plain(m.shortMoney(12400)), "GH₵12K · ₦1.4M");
  assert.equal(m.nairaSuffix(430, "KES"), "");            // another currency: no guess
  m.setActiveNairaRate(null);
  assert.equal(plain(m.money(430)), "GH₵430");
});
