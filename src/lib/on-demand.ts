/**
 * A figure that is worked out only when something on screen reads it
 * (Bright, 21 Dec 2026: ProtoHub hangs on low-end phones and computers).
 *
 * App.tsx holds the maths for every page. Written as plain values, all of it
 * ran again on every redraw, for pages nobody had open: about 95% of the time
 * a redraw took. `onDemand(() => ...)` keeps the same formula beside the same
 * data, but runs it the first time it is read in that redraw and then reuses
 * the answer. A page that is not open never reads its figures, so they cost
 * nothing.
 *
 * ⚠️ Read it as a call: `periodOrders()`. The formula must only work something
 * out. It must not save, set state or use a React hook, because it may never run.
 */
export function onDemand<T>(work: () => T): () => T {
  let ready = false;
  let value: T;
  return () => {
    if (!ready) {
      value = work();
      ready = true;
    }
    return value;
  };
}
