import { useMemo } from "react";
import { onDemand } from "./on-demand";

/**
 * onDemand, but kept between redraws until one of `madeFrom` changes. For
 * figures read on every page. List EVERYTHING the formula reads that can
 * change: a missing one leaves an old figure on screen.
 */
export function useOnDemand<T>(work: () => T, madeFrom: readonly unknown[]): () => T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => onDemand(work), madeFrom);
}
