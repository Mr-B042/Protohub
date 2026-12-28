/**
 * Live changes land on screen together (Bright, 21 Dec 2026).
 *
 * Each live row (an order, a cart, an alert) used to redraw the whole app on
 * its own. Now the first one shows at once and any that follow within a second
 * are shown together, as one redraw. With the tab hidden nobody is looking, so
 * they wait longer and are shown the moment the tab is opened again.
 *
 * Nothing is dropped and the order never changes: every change is kept and
 * applied in the order it arrived.
 *
 * While someone is typing (`isBusy`, 28 Dec 2026), changes wait too: on a
 * low-end phone one redraw of the whole app stops letters appearing. They are
 * shown together once typing pauses (lib/typing-guard).
 */
/** How often a batch held for typing looks again. */
export const LIVE_BUSY_RECHECK_MS = 500;
export const LIVE_GAP_VISIBLE_MS = 1_000;
export const LIVE_GAP_HIDDEN_MS = 10_000;

export function createLiveUpdateBatch(
  isHidden: () => boolean = () => document.visibilityState === "hidden",
  isBusy: () => boolean = () => false
) {
  let waiting: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastShownAt = Number.NEGATIVE_INFINITY;

  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (waiting.length === 0) return;
    const ready = waiting;
    waiting = [];
    lastShownAt = Date.now();
    for (const apply of ready) {
      try {
        apply();
      } catch (error) {
        // One bad row must not take the changes behind it down with it.
        console.error("A live change could not be applied", error);
      }
    }
  };

  // Timer-driven showing: waits while the person is typing.
  const flushWhenFree = () => {
    timer = null;
    if (isBusy()) { timer = setTimeout(flushWhenFree, LIVE_BUSY_RECHECK_MS); return; }
    flush();
  };

  const add = (apply: () => void) => {
    waiting.push(apply);
    if (timer !== null) return;
    if (isBusy()) { timer = setTimeout(flushWhenFree, LIVE_BUSY_RECHECK_MS); return; }
    const gap = isHidden() ? LIVE_GAP_HIDDEN_MS : LIVE_GAP_VISIBLE_MS;
    const wait = lastShownAt + gap - Date.now();
    if (wait <= 0) flush();
    else timer = setTimeout(flushWhenFree, Math.min(wait, gap));
  };

  return { add, flush };
}
