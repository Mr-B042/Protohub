import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Every region in every non-Nigerian country has tap-to-pick towns (Bright, 20 Dec 2026).
test("each region in the six new countries (and Zambia) has towns", async () => {
  const out = await build({ entryPoints: ["src/lib/country-form.ts"], bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent" });
  const url = "data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64");
  const { regionsFor, townsFor } = await import(url);
  for (const country of ["ZM", "KE", "GH", "TZ", "CI", "CD", "CM"]) {
    const towns = townsFor(country);
    const missing = regionsFor(country).filter((region) => !(towns[region] ?? []).length);
    assert.deepEqual(missing, [], `${country} regions with no towns`);
  }
});
