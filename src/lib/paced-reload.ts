/**
 * Reload a whole list because somebody changed a row in it, but not over and
 * over (Bright, 21 Dec 2026).
 *
 * One delivery writes a stock movement, an agent's stock and an expense, and
 * each of those downloaded that whole list again (3.5 MB for expenses) on every
 * open screen, a third of a second later. Now the first change still reloads
 * straight away. More changes to the same list wait until `gapMs` has passed,
 * then one reload brings them all. A hidden tab waits until it is opened.
 *
 * Nothing is missed: a change that arrives while a reload is running asks for
 * another one after it.
 */
export function createPacedReload(
  load: () => Promise<unknown>,
  gapMs: number,
  isHidden: () => boolean = () => document.visibilityState === "hidden"
) {
  /** Rows saved together (an item and its parent) become one reload. */
  const SETTLE_MS = 300;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let wanted = false;
  let stopped = false;
  let lastStartedAt = Number.NEGATIVE_INFINITY;

  const plan = () => {
    if (stopped || !wanted || running || timer !== null || isHidden()) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped || isHidden()) return;
      wanted = false;
      running = true;
      lastStartedAt = Date.now();
      void load().catch(() => undefined).finally(() => {
        running = false;
        plan();
      });
    }, Math.max(SETTLE_MS, Math.min(gapMs, lastStartedAt + gapMs - Date.now())));
  };

  return {
    /** Something in the list changed. */
    changed: () => { wanted = true; plan(); },
    /** The tab was opened: bring anything that changed while it was hidden. */
    opened: plan,
    stop: () => { stopped = true; if (timer !== null) clearTimeout(timer); timer = null; }
  };
}
