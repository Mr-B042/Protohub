import { useCallback, useSyncExternalStore } from "react";
import { matchWithoutMatchMedia } from "./media-width";

/**
 * True while the screen matches a CSS media query, kept in step with resizes
 * and rotation. Used to mount ONE layout (phone or desktop) instead of both
 * with one hidden by CSS: a hidden layout still costs every box and figure in
 * it on each redraw (Phase 1 speed work, 28 Dec 2026).
 *
 * The listener is removed when the component that reads this goes away.
 *
 * Where matchMedia is missing (some old in-app browsers), a `(min-width: Npx)`
 * query is answered from the window width and kept in step with resizes
 * (Phase 2 review follow-up): a guessed `fallback` could mount the desktop
 * layout on a phone, which CSS then hides, leaving an empty list. Only when the
 * width cannot be read either is `fallback` used.
 */
export function useMediaQuery(query: string, fallback = true): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window === "undefined") return () => {};
    if (typeof window.matchMedia !== "function") {
      window.addEventListener("resize", onChange);
      return () => window.removeEventListener("resize", onChange);
    }
    const list = window.matchMedia(query);
    if (typeof list.addEventListener === "function") {
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    }
    list.addListener(onChange);
    return () => list.removeListener(onChange);
  }, [query]);
  const read = () => {
    if (typeof window === "undefined") return fallback;
    if (typeof window.matchMedia !== "function") return matchWithoutMatchMedia(query, window.innerWidth, fallback);
    return window.matchMedia(query).matches;
  };
  return useSyncExternalStore(subscribe, read, () => fallback);
}

/** Tailwind's `sm` breakpoint: 640px and wider. */
export const SM_UP = "(min-width: 640px)";
