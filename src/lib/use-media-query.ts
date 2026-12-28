import { useCallback, useSyncExternalStore } from "react";

/**
 * True while the screen matches a CSS media query, kept in step with resizes
 * and rotation. Used to mount ONE layout (phone or desktop) instead of both
 * with one hidden by CSS: a hidden layout still costs every box and figure in
 * it on each redraw (Phase 1 speed work, 28 Dec 2026).
 *
 * The listener is removed when the component that reads this goes away.
 * Where matchMedia is missing, `fallback` is used.
 */
export function useMediaQuery(query: string, fallback = true): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
    const list = window.matchMedia(query);
    if (typeof list.addEventListener === "function") {
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    }
    list.addListener(onChange);
    return () => list.removeListener(onChange);
  }, [query]);
  const read = () => (typeof window === "undefined" || typeof window.matchMedia !== "function" ? fallback : window.matchMedia(query).matches);
  return useSyncExternalStore(subscribe, read, () => fallback);
}

/** Tailwind's `sm` breakpoint: 640px and wider. */
export const SM_UP = "(min-width: 640px)";
