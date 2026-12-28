/**
 * Compact rows (Phase 3A speed work, 28 Dec 2026).
 *
 * An order list repeats the same 120 field names on every one of ~6,700 rows.
 * The compact form sends the names once and each row as a plain list of
 * values, and the browser rebuilds exactly the same objects before anything
 * else sees them. Nothing about the values changes.
 *
 * Exact round trip, by design:
 *  - a field missing from a row (or undefined, which JSON drops) is listed
 *    in `holes`, so it stays missing rather than turning into null;
 *  - a row whose fields are in a different order from `columns`, or that is
 *    not a plain object, is sent as it is, so the rebuilt row is identical.
 *
 * ⚠️ This file is copied, byte for byte, to backend/src/lib/compact-rows.ts.
 * tests/compact-rows.test.mjs fails if the two drift.
 */

export const COMPACT_ROWS_MARK = "__compactRows";

export interface CompactRows {
  __compactRows: 1;
  columns: string[];
  /** One list of values per row, or the original row when it can't be listed. */
  rows: unknown[];
  /** Flat pairs: row index, column index, for each field a row doesn't have. */
  holes: number[];
  /** Indexes of rows sent as they are (not a list of values). */
  raw: number[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function encodeCompactRows(list: unknown[]): CompactRows {
  const columns: string[] = [];
  const index = new Map<string, number>();
  for (const row of list) {
    if (!isPlainObject(row)) continue;
    for (const key of Object.keys(row)) {
      if (!index.has(key)) { index.set(key, columns.length); columns.push(key); }
    }
  }
  const rows: unknown[] = [];
  const holes: number[] = [];
  const raw: number[] = [];
  list.forEach((row, r) => {
    if (!isPlainObject(row)) { rows.push(row); raw.push(r); return; }
    const keys = Object.keys(row);
    // Same order as `columns` (skipping missing ones)? Otherwise send as is.
    let last = -1;
    let ordered = true;
    for (const key of keys) {
      const at = index.get(key)!;
      if (at < last) { ordered = false; break; }
      last = at;
    }
    if (!ordered) { rows.push(row); raw.push(r); return; }
    const values: unknown[] = new Array(columns.length);
    for (let c = 0; c < columns.length; c += 1) {
      const key = columns[c];
      // undefined is left out by JSON, exactly like a missing field.
      if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== undefined) values[c] = row[key];
      else { values[c] = null; holes.push(r, c); }
    }
    rows.push(values);
  });
  return { __compactRows: 1, columns, rows, holes, raw };
}

export function isCompactRows(value: unknown): value is CompactRows {
  return isPlainObject(value)
    && value[COMPACT_ROWS_MARK] === 1
    && Array.isArray(value.columns)
    && Array.isArray(value.rows)
    && Array.isArray(value.holes)
    && Array.isArray(value.raw);
}

export function decodeCompactRows(compact: CompactRows): unknown[] {
  const { columns, rows, holes } = compact;
  const asIs = new Set(compact.raw);
  const missing = new Map<number, Set<number>>();
  for (let i = 0; i + 1 < holes.length; i += 2) {
    const set = missing.get(holes[i]) ?? new Set<number>();
    set.add(holes[i + 1]);
    missing.set(holes[i], set);
  }
  return rows.map((row, r) => {
    if (asIs.has(r) || !Array.isArray(row)) return row;
    const skip = missing.get(r);
    const out: Record<string, unknown> = {};
    for (let c = 0; c < columns.length; c += 1) {
      if (skip?.has(c)) continue;
      out[columns[c]] = row[c];
    }
    return out;
  });
}

/** A whole response: a compact list on its own, or as `data` of a page reply. */
export function expandCompactResponse<T = unknown>(json: unknown): T {
  if (isCompactRows(json)) return decodeCompactRows(json) as T;
  if (isPlainObject(json) && isCompactRows(json.data)) return { ...json, data: decodeCompactRows(json.data) } as T;
  return json as T;
}
