// Hold background redraws while someone is typing (28 Dec 2026).
//
// ⚠️ Why this exists. Clocks and refreshes held in App (the 60-second response
// tick, the follow-up clock, the social-leads badge, list catch-up polls) each
// redraw the whole ~116k-line App. On a low-end phone one redraw takes long
// enough that letters stop appearing while it runs. A rep writing a follow-up
// note got four or five of these a minute.
//
// A wrapped tick runs at once when nobody is typing. While a text box is being
// typed in, it waits, and runs once typing has paused for TYPING_QUIET_MS.
// Several held ticks then run in the same task, so React draws them together.
// Nothing is skipped: every held tick runs exactly once afterwards.

/** A pause this long counts as "stopped typing". */
export const TYPING_QUIET_MS = 2500;
const CHECK_EVERY_MS = 500;

let lastTypedAt = -Infinity;
let now: () => number = () => Date.now();

const isTextTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
};

/** Call on every keystroke in a text box. The document listener below does this. */
export const noteTyping = () => { lastTypedAt = now(); };

if (typeof document !== "undefined") {
  // Capture phase, passive: sees every box, including ones that stop events.
  document.addEventListener("input", (event) => { if (isTextTarget(event.target)) noteTyping(); }, { capture: true, passive: true });
}

export const isTypingNow = () => now() - lastTypedAt < TYPING_QUIET_MS;

type Held = { run: () => void };
const held = new Set<Held>();
let checker: ReturnType<typeof setTimeout> | null = null;

const check = () => {
  checker = null;
  if (held.size === 0) return;
  if (isTypingNow()) { checker = setTimeout(check, CHECK_EVERY_MS); return; }
  const due = [...held];
  held.clear();
  for (const entry of due) {
    try { entry.run(); } catch (error) { console.error(error); }
  }
};

const startChecking = () => { if (!checker) checker = setTimeout(check, CHECK_EVERY_MS); };

export type HeldTick = (() => void) & { cancel: () => void };

/**
 * Wrap a background tick (a clock update or a refresh). Call the result from
 * setInterval as before; call .cancel() in the effect cleanup so a held tick
 * never runs after its effect has gone.
 */
export function deferWhileTyping(fn: () => void): HeldTick {
  const entry: Held = { run: fn };
  const tick = (() => {
    if (!isTypingNow()) { held.delete(entry); fn(); return; }
    held.add(entry); // at most once per wrapper, however many ticks arrive
    startChecking();
  }) as HeldTick;
  tick.cancel = () => { held.delete(entry); };
  return tick;
}

/** Tests only: drive the clock and clear state. */
export const __typingGuardForTests = {
  setNow: (fn: () => number) => { now = fn; },
  reset: () => { lastTypedAt = -Infinity; held.clear(); if (checker) clearTimeout(checker); checker = null; now = () => Date.now(); },
  heldCount: () => held.size
};
