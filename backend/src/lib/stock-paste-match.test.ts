import assert from "node:assert/strict";
import test from "node:test";
import { differences, phraseKey, pieces, readPaste } from "./stock-paste-match.js";

// The real catalogue (2 Dec 2026).
const names = [
  "2-in-1 Window Groove", "3-In-1 Toilet Cleaning Brush SET", "499 Toolbox Set", "5-in-1 Corner Racks", "5-Slot Toothbrush Holder",
  "8pc of kitchen knife Set", "Absorbent Hand Towel", "Adhesive Hook", "Ai Smart Camera", "Dusting brush", "Edge Brusher Max", "Frying Pan",
  "Helmet", "Home Cleaning Tools", "Knee pad", "Mini Mop", "Mini Screwdriver", "Multi Corner Storage Shelf", "Multiple Hanger",
  "Perfect knee cream", "Self Absorbent long Mob", "Shark Soap Holder", "Smart Add-On Soap Holder Combo", "SpinRack Storage",
  "Super Adhesive Oily Glue", "Thumps Up Hook", "Toothpaste Dispenser", "Triangle Corner Shelf", "Watch"
];
const catalog = names.map((name, i) => ({ id: `p${i}`, name }));
const id = (name: string) => catalog.find((p) => p.name === name)!.id;
const one = (text: string, extra: Parameters<typeof readPaste>[1] extends infer O ? Partial<O> : never = {}) => readPaste(text, { catalog, ...extra })[0];

test("full names with a number are sure", () => {
  const line = one("Multi Corner Storage Shelf - 12");
  assert.equal(line.status, "sure"); assert.equal(line.productId, id("Multi Corner Storage Shelf")); assert.equal(line.quantity, 12);
});

test("numbers inside a name are not the count", () => {
  const a = one("5-in-1 Corner Racks 7");
  assert.equal(a.productId, id("5-in-1 Corner Racks")); assert.equal(a.quantity, 7);
  const b = one("8pc of kitchen knife set: 3");
  assert.equal(b.productId, id("8pc of kitchen knife Set")); assert.equal(b.quantity, 3);
  const c = one("499 toolbox set x2");
  assert.equal(c.productId, id("499 Toolbox Set")); assert.equal(c.quantity, 2);
});

test("short and plural names", () => {
  assert.equal(one("racks 4").productId, id("5-in-1 Corner Racks"));
  assert.equal(one("Toothpaste dispensers = 10").productId, id("Toothpaste Dispenser"));
  assert.equal(one("edge brusher 6").productId, id("Edge Brusher Max"));
  assert.equal(one("knee pads 2").productId, id("Knee pad"));
});

test("small typos still match", () => {
  const line = one("Adhesve hook 30");
  assert.equal(line.productId, id("Adhesive Hook")); assert.equal(line.quantity, 30);
});

test("a vague word is NOT guessed", () => {
  // Two shelves and three soap holders exist: she must pick.
  const shelf = one("shelf 5");
  assert.equal(shelf.status, "unsure"); assert.equal(shelf.productId, null); assert.equal(shelf.quantity, 5);
  assert.ok(shelf.options.some((o) => o.productId === id("Multi Corner Storage Shelf")));
  assert.ok(shelf.options.some((o) => o.productId === id("Triangle Corner Shelf")));
  assert.ok(!shelf.options.some((o) => o.productId === id("Perfect knee cream")));
  assert.equal(one("soap holder 3").status, "unsure");
  assert.equal(one("hook 9").status, "unsure");
});

test("what the agent holds settles a vague word only when it is clear", () => {
  const held = new Set([id("Triangle Corner Shelf")]);
  const shelf = readPaste("shelf 5", { catalog, heldIds: held })[0];
  assert.equal(shelf.productId, id("Triangle Corner Shelf"));
});

test("a phrase she matched before is used again", () => {
  const aliases = new Map([[phraseKey("shelf"), id("Multi Corner Storage Shelf")]]);
  const line = readPaste("Shelves 8", { catalog, aliases })[0];
  assert.equal(line.status, "sure"); assert.equal(line.via, "alias"); assert.equal(line.productId, id("Multi Corner Storage Shelf")); assert.equal(line.quantity, 8);
});

test("WhatsApp style: several on one line", () => {
  assert.deepEqual(pieces("Swift Lagos: Multi corner shelf 12, racks 4, hooks 30"), ["Swift Lagos: Multi corner shelf 12", "racks 4", "hooks 30"]);
  assert.deepEqual(pieces("toothpaste dispenser 12 edge brusher 4"), ["toothpaste dispenser 12", "edge brusher 4"]);
  assert.deepEqual(pieces("5-in-1 corner racks 4"), ["5-in-1 corner racks 4"]);
});

test("greetings and dates are skipped, 'finished' means 0", () => {
  const lines = readPaste("Good morning ma\n2/12/2026\nMini mop finished\nWatch 3\n12", { catalog });
  assert.equal(lines[4].status, "skipped");
  assert.equal(lines[0].status, "skipped");
  assert.equal(lines[1].status, "skipped");
  assert.equal(lines[2].productId, id("Mini Mop")); assert.equal(lines[2].quantity, 0);
  assert.equal(lines[3].productId, id("Watch")); assert.equal(lines[3].quantity, 3);
});

test("a product with no number is flagged", () => {
  const line = one("Frying pan");
  assert.equal(line.status, "no_number");
});

test("spreadsheet rows (tabs) work", () => {
  const line = one("Swift Delivery\tLagos\tEdge Brusher Max\t14");
  assert.equal(line.productId, id("Edge Brusher Max")); assert.equal(line.quantity, 14);
});

test("differences: missing on one side counts as 0", () => {
  const diff = differences(
    [{ productId: "a", productName: "A", quantity: 5 }, { productId: "b", productName: "B", quantity: 2 }],
    [{ productId: "a", productName: "A", quantity: 5 }, { productId: "c", productName: "C", quantity: 1 }]
  );
  assert.deepEqual(diff.map((d) => [d.productId, d.counted, d.system]), [["b", 2, 0], ["c", 0, 1]]);
  assert.deepEqual(differences([{ productId: "a", productName: "A", quantity: 3 }], [{ productId: "a", productName: "A", quantity: 3 }]), []);
});
