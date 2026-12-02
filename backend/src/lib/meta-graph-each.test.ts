import assert from "node:assert/strict";
import test from "node:test";
import { adLinks, campaignsByIds, graphEach } from "./meta-graph.js";

// Fake Meta: one GET per object id, never the old `?ids=a,b` lookup (dropped in Graph v26).
function fakeMeta(objects: Record<string, unknown>, opts: { down?: Set<string> } = {}) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.searchParams.has("ids")) return new Response(JSON.stringify({ error: { message: "The ids query parameter is deprecated in v26.0+." } }), { status: 400 });
    const id = url.pathname.split("/").pop()!;
    if (opts.down?.has(id)) throw new Error("fetch failed");
    if (!(id in objects)) return new Response(JSON.stringify({ error: { message: `Object with ID '${id}' does not exist` } }), { status: 400 });
    return new Response(JSON.stringify(objects[id]), { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("graphEach asks for each id once, never with ?ids=", async () => {
  const meta = fakeMeta({ a: { id: "a" }, b: { id: "b" } });
  try {
    const result = await graphEach<{ id: string }>(["a", "b", "a", ""], "t", "id");
    assert.equal(result.ok, true);
    assert.equal(meta.calls.length, 2);
    assert.ok(meta.calls.every((call) => !call.includes("ids=")));
  } finally { meta.restore(); }
});

test("graphEach fails only when every lookup failed", async () => {
  const meta = fakeMeta({});
  try {
    const result = await graphEach(["x", "y"], "t", "id");
    assert.equal(result.ok, false);
  } finally { meta.restore(); }
});

test("campaignsByIds skips a deleted campaign and keeps the rest", async () => {
  const meta = fakeMeta({ c1: { id: "c1", name: "Shelf", effective_status: "ACTIVE", start_time: "2026-11-01T00:00:00+0100" } });
  try {
    const result = await campaignsByIds(["c1", "gone"], "t");
    assert.ok(result.ok);
    assert.deepEqual(result.rows.map((row) => row.id), ["c1"]);
  } finally { meta.restore(); }
});

test("adLinks: real link kept, missing ad gets null, network failure left out to retry", async () => {
  const meta = fakeMeta({
    ad1: { creative: { object_story_spec: { link_data: { link: "https://shop.example.com/shelf", picture: "https://scontent.fbcdn.net/x.jpg" } } } }
  }, { down: new Set(["ad3"]) });
  try {
    const result = await adLinks(["ad1", "ad2", "ad3"], "t");
    assert.ok(result.ok);
    assert.equal(result.links.get("ad1"), "https://shop.example.com/shelf");
    assert.equal(result.links.has("ad2"), true);
    assert.equal(result.links.get("ad2"), null);
    assert.equal(result.links.has("ad3"), false);
  } finally { meta.restore(); }
});
