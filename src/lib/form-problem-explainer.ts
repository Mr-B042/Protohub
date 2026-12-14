import { useEffect, useRef } from "react";
import { setNextProblemTarget } from "../components/ErrorPopup";

// Two places where Protohub used to stay silent (audit, Bright, 14 Dec 2026:
// "if some text is missing or something is wrong, a pop up telling us what we
// did wrong and how to fix it"):
//
// 1. A box marked `required` that was left empty: the browser showed its own
//    small bubble (and inside the Android app, often nothing). We stop that
//    bubble and show the error popup with every empty box listed.
// 2. A greyed-out Save / Submit / Approve button: tapping it did nothing. Now
//    the tap explains. The button says why with `data-why="..."`; without
//    one, the empty required boxes near it are listed, else the nearest empty
//    box above it is named, else a general "a step before it isn't finished".
//    Page arrows and the tab you are on stay quiet (nothing to fix).
//
// Not on the public order form (customers): it has its own checks.

const ACTION_WORDS = /\b(save|submit|create|confirm|send|add|approve|reject|log|record|mark|update|continue|next|place|apply|pay|lock|close|book|assign|upload|request|start|finish|done|post|publish|import|export|review|accept|decline|waive|claim|transfer|move|change|set|use|go|run|test|check)\b/i;
const BUSY_TEXT = /(saving|sending|loading|working|uploading|please wait|…|\.\.\.)/i;
// Greyed for a reason anyone can see: page arrows, the tab you are already on.
const NAV_TEXT = /^(prev|previous|next|back|first|last|older|newer|[‹›«»<>←→]|\d+)$/i;
const NAV_ARIA = /\b(page|previous|next|scroll|carousel|slide)\b/i;

/** True for buttons whose grey needs no explaining. */
function isNavOrCurrent(btn: Element, label: string): boolean {
  if (btn.getAttribute("aria-pressed") === "true" || btn.getAttribute("aria-selected") === "true" || btn.hasAttribute("aria-current")) return true;
  if (btn.getAttribute("role") === "tab") return true;
  if (NAV_TEXT.test(label)) return true;
  return NAV_ARIA.test(btn.getAttribute("aria-label") ?? "") && !ACTION_WORDS.test(label);
}

const visible = (el: Element) => {
  const r = (el as HTMLElement).getBoundingClientRect?.();
  return !!r && (r.width > 0 || r.height > 0);
};

const clean = (s: string) => s.replace(/\*/g, "").replace(/\s+/g, " ").replace(/[:\s]+$/, "").trim();

/** The name people see for a box: its label, else aria-label / placeholder. */
export function fieldName(el: HTMLElement): string {
  const id = el.getAttribute("id");
  if (id) {
    const lab = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (lab?.textContent && clean(lab.textContent)) return clean(lab.textContent);
  }
  const wrap = el.closest("label");
  if (wrap) {
    const copy = wrap.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("input, select, textarea, option").forEach((n) => n.remove());
    if (clean(copy.textContent ?? "")) return clean(copy.textContent ?? "");
  }
  // A label just before the box in the same block.
  let box: Element | null = el.parentElement;
  for (let i = 0; i < 2 && box; i++, box = box.parentElement) {
    const lab = box.querySelector("label");
    if (lab && lab.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && clean(lab.textContent ?? "").length <= 60) return clean(lab.textContent ?? "");
  }
  const aria = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title");
  if (aria && clean(aria)) return clean(aria);
  return "A box on this form";
}

/** What is wrong with one box, in plain words. */
export function fieldProblem(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string {
  const name = fieldName(el);
  const v = el.validity;
  const input = el as HTMLInputElement;
  if (v.valueMissing) return el.tagName === "SELECT" || input.type === "radio" || input.type === "checkbox" ? `${name} is not picked.` : `${name} is empty.`;
  if (v.badInput) return `${name} is not a number.`;
  if (v.typeMismatch) return input.type === "email" ? `${name} is not an email address.` : input.type === "url" ? `${name} is not a web link.` : `${name} is not filled in properly.`;
  if (v.rangeUnderflow) return `${name} must be at least ${input.min}.`;
  if (v.rangeOverflow) return `${name} must be ${input.max} or less.`;
  if (v.tooShort) return `${name} is too short. It needs at least ${input.minLength} characters.`;
  if (v.tooLong) return `${name} is too long. Keep it to ${input.maxLength} characters.`;
  if (v.stepMismatch) return `${name} must be a whole number.`;
  if (v.patternMismatch) return `${name} is not in the right form.${input.title ? ` ${input.title}` : ""}`;
  return `${name} is not filled in properly.`;
}

const FIX_FOR_FIELDS = "Fill in the boxes listed, then try again. Tap Show me to go to the first one.";

const scopeOf = (from: Element) => from.closest('[role="dialog"], [aria-modal="true"], form, section, .fixed.inset-0') ?? document.body;

/** Empty / wrong required boxes inside the block that holds `from`. */
function problemsNear(from: Element): { lines: string[]; first: HTMLElement | null } {
  const bad = Array.from(scopeOf(from).querySelectorAll<HTMLInputElement>("input:invalid, select:invalid, textarea:invalid")).filter(visible);
  return { lines: Array.from(new Set(bad.slice(0, 6).map(fieldProblem))), first: bad[0] ?? null };
}

/** The box a greyed button is waiting for: the nearest empty one in its block. */
function emptyBoxNear(from: Element): HTMLElement | null {
  const boxes = Array.from(scopeOf(from).querySelectorAll<HTMLInputElement>("textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]), select"))
    .filter(visible)
    // search and filter boxes are meant to be empty
    .filter((b) => !/search|filter|find/i.test(`${b.getAttribute("placeholder") ?? ""} ${b.getAttribute("aria-label") ?? ""}`));
  const empty = boxes.filter((b) => !String(b.value ?? "").trim() || (b.tagName === "TEXTAREA" && String(b.value).trim().length < 5));
  // the last empty box above the button is usually the one it needs
  const above = empty.filter((b) => b.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING);
  return above[above.length - 1] ?? empty[0] ?? null;
}

/** Installs both listeners. `show` is App's showToast. */
export function useFormProblemExplainer(show: (message: string) => void) {
  const showRef = useRef(show);
  showRef.current = show;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onPublicForm = () => /order-form/.test(window.location.hash) || /order-form/.test(window.location.pathname);

    // 1. Required boxes: gather every "invalid" of one submit, show one popup.
    let pending: string[] = [];
    let timer: number | null = null;
    const onInvalid = (event: Event) => {
      if (onPublicForm()) return;
      const el = event.target as HTMLInputElement;
      if (!el || !("validity" in el)) return;
      event.preventDefault(); // no browser bubble
      if (pending.length === 0) setNextProblemTarget(el);
      pending.push(fieldProblem(el));
      if (timer === null) {
        timer = window.setTimeout(() => {
          const lines = Array.from(new Set(pending)).slice(0, 6);
          pending = []; timer = null;
          if (lines.length) showRef.current(`${lines.join("\n")}\n${FIX_FOR_FIELDS}`);
        }, 0);
      }
    };

    // 2. Greyed-out buttons: a tap on them still sends pointer events.
    let lastAt = 0;
    const onPointerUp = (event: PointerEvent) => {
      if (onPublicForm() || event.button !== 0) return;
      const target = event.target as Element | null;
      const btn = target?.closest?.('button:disabled, button[aria-disabled="true"], a[aria-disabled="true"]') as HTMLButtonElement | null;
      if (!btn || btn.closest(".error-popup-wrap") || btn.getAttribute("aria-busy") === "true") return;
      const text = clean(btn.textContent ?? "");
      if (BUSY_TEXT.test(text)) return;
      const label = (text || clean(btn.getAttribute("aria-label") ?? "") || clean(btn.getAttribute("title") ?? "")).slice(0, 40);
      if (Date.now() - lastAt < 400) return;
      // data-why="" means "greyed only while busy": say nothing.
      if (btn.hasAttribute("data-why") && !btn.getAttribute("data-why")?.trim()) return;
      const why = btn.getAttribute("data-why")?.trim();
      let message = "";
      let pointAt: HTMLElement | null = null;
      if (why) { message = why; pointAt = emptyBoxNear(btn); }
      else {
        const problems = problemsNear(btn);
        if (problems.lines.length) { message = `${problems.lines.join("\n")}\n${FIX_FOR_FIELDS}`; pointAt = problems.first; }
        else if (btn.title && btn.title.trim().length > 8) message = btn.title.trim();
        else if (!isNavOrCurrent(btn, label)) {
          // Every other greyed button explains itself too (audit part 3, 14 Dec 2026).
          const name = label || "This button";
          const box = emptyBoxNear(btn);
          const field = box ? fieldName(box) : "";
          if (box && field !== "A box on this form") {
            message = `"${name}" needs "${field}" first: it's still empty.\nFill in "${field}", then tap "${name}" again. Tap Show me to go to it.`;
            pointAt = box;
          } else {
            message = `"${name}" can't be used yet: a step before it isn't finished.\nPick or fill in what's still missing above it, or wait a moment if it's still saving, then tap it again.`;
            pointAt = box;
          }
        }
      }
      if (!message) return;
      lastAt = Date.now();
      event.preventDefault();
      setNextProblemTarget(pointAt);
      showRef.current(message);
    };

    document.addEventListener("invalid", onInvalid, true);
    document.addEventListener("pointerup", onPointerUp, true);
    return () => {
      document.removeEventListener("invalid", onInvalid, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
}
