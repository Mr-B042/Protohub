// Every "Copy" in Protohub goes through writeClipboard (audit, Bright, 14 Dec 2026:
// several buttons said "Copied" even when the phone refused, so people pasted
// nothing or something old into WhatsApp).
// - Returns true only when the text really went onto the clipboard.
// - When the phone refuses, the "Copy it yourself" sheet opens with the text
//   already selected (CopyFallbackHost, mounted once in App), so nothing is lost.
//   Callers just show their "copied" message when it returns true.

export type CopyFallbackRequest = { id: number; text: string; label: string };

let listener: ((req: CopyFallbackRequest) => void) | null = null;
let nextId = 1;

/** CopyFallbackHost listens here. Returns an unsubscribe. */
export function subscribeCopyFallback(fn: (req: CopyFallbackRequest) => void) {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}

/** Open the "Copy it yourself" sheet. False when no host is mounted (customer pages). */
export function showCopyFallback(text: string, label = "this"): boolean {
  if (!listener) return false;
  listener({ id: nextId++, text, label });
  return true;
}

/** The hidden-box copy that older phones and in-app browsers still allow. */
function copyWithHiddenBox(text: string): boolean {
  if (typeof document === "undefined") return false;
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.position = "fixed"; box.style.top = "0"; box.style.left = "0"; box.style.opacity = "0";
  document.body.appendChild(box);
  box.focus({ preventScroll: true });
  box.select();
  box.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  box.remove();
  return ok;
}

/**
 * Copy text to the clipboard. True only when it really copied.
 * On failure the "Copy it yourself" sheet opens, unless `fallback: false`.
 * `label` names what was being copied, e.g. "the order ID".
 */
export async function writeClipboard(text: string, opts: { label?: string; fallback?: boolean } = {}): Promise<boolean> {
  let ok = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { ok = false; }
  if (!ok) ok = copyWithHiddenBox(text);
  if (!ok && opts.fallback !== false) showCopyFallback(text, opts.label);
  return ok;
}

/** A phone number as it should be pasted: no spaces, dashes or brackets. */
export function plainPhone(phone: string | null | undefined): string {
  return String(phone ?? "").replace(/[\s\-().]/g, "");
}
