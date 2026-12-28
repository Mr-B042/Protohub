// Browser-side paging for lists whose rows are already loaded (Phase 2 speed
// work, 29 Dec 2026).
//
// ⚠️ Why this exists. Several daily pages drew every row at once (495 hub
// alerts, 500 upsell records, 55 agent cards). On a slow phone the browser
// spent its time laying out thousands of hidden-below-the-fold elements, and
// typing in the search box above froze while it did. Search, filters, counts
// and totals still run on the FULL list; only the drawing is limited to one
// page.

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 50;

export type PageWindow = {
  /** The page actually shown, 1-based, after clamping. */
  page: number;
  pages: number;
  /** Index of the first row on this page in the full list. */
  start: number;
  /** One past the last row on this page. */
  end: number;
  total: number;
};

/**
 * Which slice of `total` rows to draw for the requested page.
 *
 * A requested page past the end shows the LAST page, never an empty one: when
 * the final row on a page is completed or deleted, the list steps back a page
 * instead of going blank.
 */
export function pageWindow(total: number, requestedPage: number, pageSize: number = DEFAULT_PAGE_SIZE): PageWindow {
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(pageSize) || DEFAULT_PAGE_SIZE));
  const safeTotal = Math.max(0, Math.floor(total) || 0);
  const pages = Math.max(1, Math.ceil(safeTotal / size));
  const page = Math.min(pages, Math.max(1, Math.floor(requestedPage) || 1));
  const start = (page - 1) * size;
  const end = Math.min(safeTotal, start + size);
  return { page, pages, start, end, total: safeTotal };
}

export function pageItems<T>(items: readonly T[], requestedPage: number, pageSize: number = DEFAULT_PAGE_SIZE): { rows: T[]; window: PageWindow } {
  const window = pageWindow(items.length, requestedPage, pageSize);
  return { rows: items.slice(window.start, window.end), window };
}
