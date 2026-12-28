// Answers a `(min-width: Npx)` media query from a width, for browsers that
// have no matchMedia (Phase 2 review follow-up). Kept free of React so the
// tests can load it.

export function minWidthFromQuery(query: string): number | null {
  const match = /^\s*\(\s*min-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)\s*$/i.exec(query);
  return match ? Number(match[1]) : null;
}

/** Answer for a browser without matchMedia, from its width when the query allows. */
export function matchWithoutMatchMedia(query: string, width: number | undefined, fallback: boolean): boolean {
  const min = minWidthFromQuery(query);
  if (min === null || typeof width !== "number" || !Number.isFinite(width) || width <= 0) return fallback;
  return width >= min;
}
