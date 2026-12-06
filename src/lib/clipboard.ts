/** Copy text to the clipboard. Returns false when the browser refuses, so the
 *  caller can tell the person instead of failing silently. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers / non-secure pages: fall back to a hidden text box.
    const box = document.createElement("textarea");
    box.value = text; box.setAttribute("readonly", ""); box.style.position = "fixed"; box.style.opacity = "0";
    document.body.appendChild(box); box.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    box.remove();
    return ok;
  }
}

/** A phone number as it should be pasted: no spaces, dashes or brackets. */
export function plainPhone(phone: string | null | undefined): string {
  return String(phone ?? "").replace(/[\s\-().]/g, "");
}
