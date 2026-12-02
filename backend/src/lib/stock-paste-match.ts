// ── Daily Stock Check: read a pasted count (Bright, 2 Dec 2026) ────────────
// Pure: no database. The Logistics person pastes an agent's count in any
// shape ("Shelf 12, racks 4", "5-in-1 Corner Racks - 7", a WhatsApp message,
// rows copied from a sheet). This finds the product and the number on each
// line. When it is not sure which product a line means, it says so and the
// person must pick: a wrong guess would move real stock numbers.

export type CatalogProduct = { id: string; name: string; sku?: string | null };

export type LineStatus = "sure" | "unsure" | "skipped" | "no_number";

export type ReadLine = {
  raw: string;
  quantity: number | null;
  status: LineStatus;
  productId: string | null;
  productName: string | null;
  /** Best guesses, best first (for the picker). */
  options: Array<{ productId: string; name: string }>;
  /** How it was matched: a word she used before, or by the name. */
  via: "alias" | "name" | null;
  /** The product words of the line (no number), saved when she picks by hand. */
  phrase: string;
};

const STOP = new Set([
  "of", "the", "and", "a", "an", "for", "with", "in", "pcs", "pc", "piece", "pieces", "unit", "units", "qty", "quantity",
  "no", "nos", "x", "remaining", "remain", "left", "stock", "balance", "is", "are", "we", "have", "has", "total", "available", "ma", "sir"
]);
const ZERO_WORDS = /\b(nil|none|finished|empty|zero|out of stock|sold out|nothing)\b/i;

function singular(word: string) {
  if (word.length <= 3 || /\d/.test(word)) return word;
  if (word.endsWith("ves")) return `${word.slice(0, -3)}f`;
  if (/(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** Lower-case words, digits split from letters ("8pc" → "8", "pc"), plurals made single. */
export function words(text: string): string[] {
  return text.toLowerCase()
    .replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2")
    .split(/[^a-z0-9]+/).filter(Boolean).map(singular);
}
const keyWords = (text: string) => words(text).filter((word) => !STOP.has(word));
/** The saved form of a phrase she used ("Shelf" and "shelves" are the same). */
export const phraseKey = (text: string) => keyWords(text).join(" ");

function editDistanceAtMostOne(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i += 1; else if (b.length > a.length) j += 1; else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** 1 = same word, 0.8 = small typo or start of the word, 0.5 = inside a joined word ("rack" in "spinrack"). */
function wordMatch(q: string, p: string) {
  if (q === p) return 1;
  if (/\d/.test(q) || /\d/.test(p)) return 0;
  if (q.length >= 4 && p.length >= 4 && (p.startsWith(q) || q.startsWith(p))) return 0.8;
  if (q.length >= 5 && editDistanceAtMostOne(q, p)) return 0.8;
  if (q.length >= 4 && p.length > q.length && p.includes(q)) return 0.5;
  return 0;
}

const weightOf = (word: string) => (/^\d+$/.test(word) ? 0.3 : 1);

/** How well a pasted name fits a product name, 0..1. */
export function nameScore(pasted: string, productName: string) {
  return nameFit(pasted, productName).score;
}

/** score 0..1, and whether every pasted word is found in the product name ("covers"). */
export function nameFit(pasted: string, productName: string) {
  const q = keyWords(pasted);
  const p = keyWords(productName);
  if (q.length === 0 || p.length === 0) return { score: 0, covers: false };
  // Numbers alone ("2", "12") never make a product: at least one real word must match.
  if (!q.some((qw) => !/^\d+$/.test(qw) && p.some((pw) => wordMatch(qw, pw) > 0))) return { score: 0, covers: false };
  const covers = q.every((qw) => p.some((pw) => wordMatch(qw, pw) >= 0.8));
  let gotP = 0;
  for (const pw of p) gotP += weightOf(pw) * Math.max(0, ...q.map((qw) => wordMatch(qw, pw)));
  let gotQ = 0;
  for (const qw of q) gotQ += weightOf(qw) * Math.max(0, ...p.map((pw) => wordMatch(qw, pw)));
  const recall = gotP / p.reduce((sum, word) => sum + weightOf(word), 0);
  const precision = gotQ / q.reduce((sum, word) => sum + weightOf(word), 0);
  return { score: 0.6 * recall + 0.4 * precision, covers };
}

/**
 * Split a paste into one piece per product. New lines always split; a line
 * with several numbers is also split at commas, and after a standalone number
 * ("shelf 12 racks 4"), never inside a name like "5-in-1".
 */
export function pieces(text: string): string[] {
  const out: string[] = [];
  for (const rawLine of text.replace(/\r/g, "").split("\n")) {
    const line = rawLine.replace(/\t+/g, "  ").trim();
    if (!line) continue;
    const numbers = line.match(/(?:^|[\s:=x×-])\d+(?=\s|$|[,;|.)])/gi) ?? [];
    if (numbers.length < 2) { out.push(line); continue; }
    for (const part of line.split(/[,;|]/)) {
      const bits = part.split(/(?<=[\s:=x×]\d+)\s+(?=[a-z])/i);
      for (const bit of bits) if (bit.trim()) out.push(bit.trim());
    }
  }
  return out;
}

type Candidate = { quantity: number | null; name: string };

/** Each way the line could be "name + number": try every standalone number as the count. */
function candidates(piece: string): Candidate[] {
  const out: Candidate[] = [];
  const re = /\d+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(piece))) {
    const before = piece.slice(0, m.index);
    const after = piece.slice(m.index + m[0].length);
    // Part of a name like "5-in-1" or a date like 2/12/2026: not a count.
    if (/-in-?$/i.test(before) || /^-?in-/i.test(after) || /[/]$/.test(before) || /^[/]/.test(after)) continue;
    out.push({ quantity: Number(m[0]), name: `${before} ${after.replace(/^\s*(pcs?|pieces?|units?|x)\b/i, "")}` });
  }
  if (ZERO_WORDS.test(piece)) out.push({ quantity: 0, name: piece.replace(ZERO_WORDS, " ") });
  out.push({ quantity: null, name: piece });
  return out;
}

export type ReadOptions = {
  catalog: CatalogProduct[];
  /** Products this agent holds in the system: a small push towards them. */
  heldIds?: Set<string>;
  /** Phrases she matched by hand before: phraseKey → productId. */
  aliases?: Map<string, string>;
};

const SURE_AT = 0.55;
const MARGIN = 0.12;
const SKIP_BELOW = 0.3;

export function readPiece(piece: string, opts: ReadOptions): ReadLine {
  const held = opts.heldIds ?? new Set<string>();
  let best: { cand: Candidate; ranked: Array<{ product: CatalogProduct; score: number; covers: boolean }>; top: number } | null = null;
  for (const cand of candidates(piece)) {
    const alias = opts.aliases?.get(phraseKey(cand.name));
    const aliasProduct = alias ? opts.catalog.find((product) => product.id === alias) : null;
    if (aliasProduct && cand.quantity !== null) {
      return { raw: piece, quantity: cand.quantity, status: "sure", productId: aliasProduct.id, productName: aliasProduct.name, options: [{ productId: aliasProduct.id, name: aliasProduct.name }], via: "alias", phrase: phraseKey(cand.name) };
    }
    const ranked = opts.catalog
      .map((product) => { const fit = nameFit(cand.name, product.name); return { product, covers: fit.covers, score: Math.min(1, fit.score + (held.has(product.id) ? 0.1 : 0)) }; })
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);
    const top = ranked[0]?.score ?? 0;
    // Prefer a reading with a number; among those, the best name fit (later number wins ties).
    const better = !best
      || (best.cand.quantity === null && cand.quantity !== null && top >= SKIP_BELOW)
      || ((best.cand.quantity === null) === (cand.quantity === null) && top >= best.top);
    if (better) best = { cand, ranked, top };
  }
  const ranked = best?.ranked ?? [];
  // Guesses worth showing: close to the best one (the full list is in the picker too).
  const options = ranked.filter((row) => row.score >= Math.max(SKIP_BELOW, (ranked[0]?.score ?? 0) - 0.25)).slice(0, 4).map((row) => ({ productId: row.product.id, name: row.product.name }));
  const top = ranked[0]; const second = ranked[1];
  if (!top || top.score < SKIP_BELOW) {
    return { raw: piece, quantity: best?.cand.quantity ?? null, status: "skipped", productId: null, productName: null, options, via: null, phrase: phraseKey(best?.cand.name ?? piece) };
  }
  // Her words fit two or more products completely ("shelf", "soap holder",
  // "hook"): never guess, unless exactly one of them is at this agent.
  const covering = ranked.filter((row) => row.covers);
  let pick: CatalogProduct | null = null;
  if (covering.length >= 2) {
    const atAgent = covering.filter((row) => held.has(row.product.id));
    if (atAgent.length === 1) pick = atAgent[0].product;
  } else if (top.score >= SURE_AT && (!second || top.score - second.score >= MARGIN)) {
    pick = top.product;
  }
  const quantity = best!.cand.quantity;
  return {
    raw: piece, quantity, status: quantity === null ? "no_number" : pick ? "sure" : "unsure",
    productId: pick?.id ?? null, productName: pick?.name ?? null, options, via: pick ? "name" : null, phrase: phraseKey(best!.cand.name)
  };
}

export function readPaste(text: string, opts: ReadOptions): ReadLine[] {
  return pieces(text).map((piece) => readPiece(piece, opts));
}

// ── Compare with the system ─────────────────────────────────────────────────

export type CountLine = { productId: string; productName: string; quantity: number };
export type Difference = { productId: string; productName: string; counted: number; system: number };

/** Every product either side has: the ones that differ. Anything missing on one side counts as 0. */
export function differences(counted: CountLine[], system: CountLine[]): Difference[] {
  const names = new Map<string, string>();
  const mine = new Map<string, number>();
  const theirs = new Map<string, number>();
  for (const row of counted) { mine.set(row.productId, (mine.get(row.productId) ?? 0) + row.quantity); names.set(row.productId, row.productName); }
  for (const row of system) { theirs.set(row.productId, (theirs.get(row.productId) ?? 0) + row.quantity); if (!names.has(row.productId)) names.set(row.productId, row.productName); }
  const ids = new Set([...mine.keys(), ...theirs.keys()]);
  return [...ids].map((id) => ({ productId: id, productName: names.get(id) ?? "", counted: mine.get(id) ?? 0, system: theirs.get(id) ?? 0 }))
    .filter((row) => row.counted !== row.system)
    .sort((a, b) => a.productName.localeCompare(b.productName));
}
