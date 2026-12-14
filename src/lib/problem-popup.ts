import { useEffect, useRef } from "react";

// Screens with their own red error line (setSaveError("...")) also open the
// error popup with the same words (Bright, 14 Dec 2026: errors must pop up and
// say how to fix). App listens for "protohub:problem" and calls showProblem.
// Only for errors from an action (save, send, approve); a "could not load"
// line stays inline so a slow network doesn't throw popups on every visit.

export const PROBLEM_EVENT = "protohub:problem";

export function reportProblem(message: string) {
  if (typeof window === "undefined" || !message.trim()) return;
  window.dispatchEvent(new window.CustomEvent(PROBLEM_EVENT, { detail: message }));
}

/** Pops the error up each time `error` becomes a new non-empty message. */
export function useProblemPopup(error: string | null | undefined) {
  const last = useRef("");
  useEffect(() => {
    const text = typeof error === "string" ? error.trim() : "";
    if (text && text !== last.current) reportProblem(text);
    last.current = text;
  }, [error]);
}

/** App side: forwards every reported problem to the popup. */
export function useProblemListener(show: (message: string) => void) {
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    const onProblem = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      if (typeof message === "string" && message.trim()) showRef.current(message);
    };
    window.addEventListener(PROBLEM_EVENT, onProblem);
    return () => window.removeEventListener(PROBLEM_EVENT, onProblem);
  }, []);
}

/** Wraps an action's error as it is set: `setError(popProblem(message))`. Pops it up, returns it unchanged. */
export function popProblem<T>(message: T): T {
  if (typeof message === "string") reportProblem(message);
  return message;
}
