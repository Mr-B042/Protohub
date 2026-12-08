// ── Counts changed to the system's numbers (Bright, 8 Dec 2026) ───────────
// After a paste that does not match, the system's numbers are shown. A later
// paste that day which changes an item to EXACTLY that system number, while
// the system itself did not change, is a count copied from the screen rather
// than a real recount or a stock correction. Pure: no imports, for the test.

export type PasteLine = { productId: string; productName: string; quantity: number };
export type Paste = { pastedAt: string; matched: boolean; counted: PasteLine[]; system: PasteLine[]; note: string | null; byName: string };
export type CopiedItem = { productId: string; productName: string; first: number; later: number; system: number };
export type Copied = { firstAt: string; laterAt: string; byName: string; note: string | null; items: CopiedItem[] };

const qty = (lines: PasteLine[] | null | undefined) => {
  const m = new Map<string, number>();
  for (const l of lines ?? []) m.set(l.productId, (m.get(l.productId) ?? 0) + (Number(l.quantity) || 0));
  return m;
};

/** One hub's pastes on one day, oldest first. Null when nothing was copied. */
export function copiedCounts(pastes: Paste[]): Copied | null {
  const firstWrong = pastes.findIndex((p) => !p.matched);
  if (firstWrong < 0) return null;
  const first = pastes[firstWrong];
  const fc = qty(first.counted), fs = qty(first.system);
  const names = new Map<string, string>();
  for (const l of [...(first.counted ?? []), ...(first.system ?? [])]) names.set(l.productId, l.productName);
  const wrongIds = [...new Set([...fc.keys(), ...fs.keys()])].filter((id) => (fc.get(id) ?? 0) !== (fs.get(id) ?? 0));
  const items = new Map<string, CopiedItem>();
  let last: Paste | null = null;
  for (const later of pastes.slice(firstWrong + 1)) {
    const lc = qty(later.counted), ls = qty(later.system);
    for (const id of wrongIds) {
      const was = fc.get(id) ?? 0, sys = fs.get(id) ?? 0, now = lc.get(id) ?? 0;
      // Changed, landed exactly on the system number, and the system was not corrected.
      if (now !== was && now === sys && (ls.get(id) ?? 0) === sys && !items.has(id)) {
        items.set(id, { productId: id, productName: names.get(id) ?? "Product", first: was, later: now, system: sys });
        last = later;
      }
    }
  }
  if (!items.size || !last) return null;
  return { firstAt: first.pastedAt, laterAt: last.pastedAt, byName: last.byName, note: last.note, items: [...items.values()].sort((a, b) => a.productName.localeCompare(b.productName)) };
}
