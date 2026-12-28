import { memo, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DEFAULT_PAGE_SIZE, pageItems, type PageWindow } from "../lib/paging";

// Draws one page of an already-loaded list (Phase 2 speed work, 29 Dec 2026).
// See src/lib/paging.ts for why.
//
// The caller passes the FULL filtered list; counts and totals above the list
// should keep reading that full list. `resetKey` is anything that changes when
// search or filters change (for example the search text plus the filter
// values joined together): when it changes, the list goes back to page 1.
//
// Page state lives here, not in App.tsx, so turning a page redraws this list
// only.

type Props<T> = {
  items: readonly T[];
  /** Change it (search text, filters) to go back to page 1. */
  resetKey?: string;
  pageSize?: number;
  /** Plural word for the count line: "alerts", "records", "agents". */
  noun: string;
  /** Draws the rows of this page. `offset` is the first row's index in the full list. */
  children: (rows: T[], offset: number) => ReactNode;
  /** Shown under the pager, e.g. a note about values typed on other pages. */
  footnote?: ReactNode;
  className?: string;
};

export function PagedList<T>({ items, resetKey = "", pageSize = DEFAULT_PAGE_SIZE, noun, children, footnote, className }: Props<T>) {
  const [state, setState] = useState({ page: 1, key: resetKey });
  let requested = state.page;
  if (state.key !== resetKey) {
    // Search or a filter changed: back to page 1, in this same render.
    requested = 1;
    setState({ page: 1, key: resetKey });
  }
  const { rows, window } = pageItems(items, requested, pageSize);
  return (
    <>
      {children(rows, window.start)}
      {window.total > window.end - window.start && (
        <ListPager window={window} noun={noun} className={className} onPage={(page) => setState({ page, key: resetKey })} />
      )}
      {footnote}
    </>
  );
}

type PagerProps = { window: PageWindow; noun: string; className?: string; onPage: (page: number) => void };

function ListPagerInner({ window, noun, className = "", onPage }: PagerProps) {
  const { page, pages, start, end, total } = window;
  // Big tap targets, wraps on a phone, no sideways scroll to reach Next.
  const btn = "!min-h-0 inline-flex h-11 min-w-[44px] items-center justify-center gap-1 rounded-lg border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40";
  return (
    <nav aria-label={`${noun} pages`} className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${className}`}>
      <span className="text-xs font-medium text-gray-500">
        Showing {(start + 1).toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()} {noun}
      </span>
      <div className="flex items-center gap-2">
        <button type="button" className={btn} disabled={page <= 1} aria-label="Previous page" onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" /><span className="hidden sm:inline">Previous</span>
        </button>
        <span className="min-w-[72px] text-center text-xs font-semibold text-gray-600">Page {page} of {pages}</span>
        <button type="button" className={btn} disabled={page >= pages} aria-label="Next page" onClick={() => onPage(page + 1)}>
          <span className="hidden sm:inline">Next</span><ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}

export const ListPager = memo(ListPagerInner);
