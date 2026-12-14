import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowRight, X } from "lucide-react";
import { splitErrorText } from "../lib/error-text";

// The "this didn't go through / fix this first" popup (Bright, 14 Dec 2026:
// "an error message pop up telling us what we did wrong and how to fix it").
//
// - Every message is split into WHAT'S WRONG (the facts) and HOW TO FIX IT
//   (the sentences that tell you what to do). Several problems (one per line)
//   show as a list.
// - It bounces in, then shakes once. Showing the same message again (a second
//   tap on Save) shakes it again, so the tap is never "nothing happened".
// - "Show me" closes it, scrolls to the box that needs fixing and outlines it
//   in red. The box is found from the message (its label is named in it) or
//   from the form's own empty required boxes.
// - Rendered into <body>, above any open form. Success messages use
//   SuccessToast instead.

const visible = (el: Element) => {
  const r = (el as HTMLElement).getBoundingClientRect?.();
  return !!r && (r.width > 0 || r.height > 0) && getComputedStyle(el as HTMLElement).visibility !== "hidden";
};
const norm = (s: string) => s.toLowerCase().replace(/[*:()₦]/g, " ").replace(/\s+/g, " ").trim();

/**
 * The box this message is about, in the window on top (an open form) or the page.
 * 1) a label whose text is named in the message, 2) a box marked invalid,
 * 3) the first empty required box.
 */
// A box named by whoever raised the error (the form listener knows exactly
// which box it means). Used once, within a second.
let nextTarget: { el: HTMLElement; at: number } | null = null;
export function setNextProblemTarget(el: HTMLElement | null) { nextTarget = el ? { el, at: Date.now() } : null; }

export function findProblemField(message: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  if (nextTarget && Date.now() - nextTarget.at < 1500 && nextTarget.el.isConnected && visible(nextTarget.el)) {
    const el = nextTarget.el; nextTarget = null; return el;
  }
  nextTarget = null;
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], .fixed.inset-0'))
    .filter((d) => visible(d) && !d.closest(".error-popup-wrap"));
  const scope: ParentNode = dialogs[dialogs.length - 1] ?? document;
  const msg = norm(message);
  const controlFor = (label: Element): HTMLElement | null => {
    const id = label.getAttribute("for");
    if (id) { const el = document.getElementById(id); if (el) return el; }
    const inside = label.querySelector("input, select, textarea");
    if (inside) return inside as HTMLElement;
    let box: Element | null = label.parentElement;
    for (let i = 0; i < 2 && box; i++, box = box.parentElement) {
      const el = box.querySelector("input:not([type=hidden]), select, textarea, [contenteditable=true]");
      if (el) return el as HTMLElement;
    }
    return null;
  };
  let best: { el: HTMLElement; len: number } | null = null;
  for (const label of Array.from(scope.querySelectorAll("label"))) {
    const text = norm(label.textContent ?? "");
    if (text.length < 4 || text.length > 60 || !msg.includes(text)) continue;
    const el = controlFor(label);
    if (el && visible(el) && (!best || text.length > best.len)) best = { el, len: text.length };
  }
  if (best) return best.el;
  // Only guess from empty / invalid boxes when the message is about boxes.
  if (!/\b(is empty|not picked|boxes?|not filled|fill (it|them) in|is required|are required)\b/i.test(message)) return null;
  const marked = Array.from(scope.querySelectorAll<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]')).find(visible);
  if (marked) return marked;
  const empty = Array.from(scope.querySelectorAll<HTMLElement>("input:invalid, select:invalid, textarea:invalid")).find(visible);
  return empty ?? null;
}

export function flashField(el: HTMLElement) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("error-field-flash");
  void el.offsetWidth; // restart the animation
  el.classList.add("error-field-flash");
  window.setTimeout(() => { try { el.focus({ preventScroll: true }); } catch { /* not focusable */ } }, 350);
  window.setTimeout(() => el.classList.remove("error-field-flash"), 3200);
}

export function ErrorPopup({ message, failed, nonce, onClose }: { message: string; failed: boolean; nonce: number; onClose: () => void }) {
  const parts = useMemo(() => splitErrorText(message, failed), [message, failed]);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { setTarget(failed ? null : findProblemField(message)); }, [message, failed, nonce]);

  // Shake again when the same message is shown again.
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    card.classList.remove("error-popup-shake");
    void card.offsetWidth;
    card.classList.add("error-popup-shake");
  }, [nonce]);

  useEffect(() => {
    okRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    // Capture first, so the form underneath never also gets this Escape.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const showMe = () => {
    const el = target;
    onClose();
    if (el) window.setTimeout(() => flashField(el), 60);
  };

  return createPortal(
    <div className="error-popup-wrap" role="alertdialog" aria-modal="true" aria-labelledby="error-popup-title" aria-live="assertive" onClick={onClose}>
      <div ref={cardRef} className="error-popup" onClick={(e) => e.stopPropagation()}>
        <div className="error-popup-head">
          <div className="error-popup-icon" aria-hidden="true"><AlertTriangle strokeWidth={2.5} /></div>
          <h3 id="error-popup-title" className="error-popup-title">{parts.title}</h3>
          <button type="button" className="error-popup-close" aria-label="Close message" onClick={onClose}><X /></button>
        </div>
        <div className="error-popup-body">
          <p className="error-popup-label">What's wrong</p>
          {parts.problems.length > 1 ? (
            <ul className="error-popup-list">{parts.problems.map((p, i) => <li key={i} style={{ animationDelay: `${140 + i * 60}ms` }}>{p}</li>)}</ul>
          ) : (
            <p className="error-popup-text">{parts.problems[0]}</p>
          )}
          <div className="error-popup-fix">
            <p className="error-popup-label error-popup-label-fix">How to fix it</p>
            <p className="error-popup-text">{parts.fixes.join(" ")}</p>
          </div>
        </div>
        <div className="error-popup-actions">
          {target && <button type="button" className="error-popup-btn error-popup-btn-ghost" onClick={showMe}>Show me <ArrowRight /></button>}
          <button ref={okRef} type="button" className="error-popup-btn error-popup-btn-main" onClick={onClose}>OK</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
