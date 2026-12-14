import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ClipboardCopy, X } from "lucide-react";
import { subscribeCopyFallback, writeClipboard, type CopyFallbackRequest } from "../lib/clipboard";

// "Copy it yourself" sheet (audit, Bright, 14 Dec 2026). Opens when the phone
// refuses to copy, so a "Copy" tap never fails without a word. The text is shown
// already selected: press and hold, then Copy. "Try again" retries the copy.
// Same card and motion as the error popup (ErrorPopup.tsx).

function CopyFallbackSheet({ req, onClose }: { req: CopyFallbackRequest; onClose: () => void }) {
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");

  const selectAll = () => {
    const box = boxRef.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    box.select();
    box.setSelectionRange(0, box.value.length);
  };

  useEffect(() => {
    selectAll();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const retry = async () => {
    const ok = await writeClipboard(req.text, { fallback: false });
    setState(ok ? "done" : "failed");
    if (ok) window.setTimeout(onClose, 900);
    else selectAll();
  };

  const rows = Math.min(7, Math.max(2, req.text.split("\n").length + Math.ceil(req.text.length / 34)));

  return createPortal(
    <div className="error-popup-wrap" role="dialog" aria-modal="true" aria-labelledby="copy-fallback-title" onClick={onClose}>
      <div className="error-popup copy-fallback" onClick={(e) => e.stopPropagation()}>
        <div className="error-popup-head">
          <div className="error-popup-icon copy-fallback-icon" aria-hidden="true">{state === "done" ? <Check strokeWidth={2.6} /> : <ClipboardCopy strokeWidth={2.4} />}</div>
          <h3 id="copy-fallback-title" className="error-popup-title">{state === "done" ? "Copied" : "Copy it yourself"}</h3>
          <button type="button" className="error-popup-close" aria-label="Close" onClick={onClose}><X /></button>
        </div>
        <div className="error-popup-body">
          <p className="error-popup-label">What's wrong</p>
          <p className="error-popup-text">Your phone didn't let Protohub copy {req.label === "this" ? "this" : req.label}, so nothing new is on your clipboard.</p>
          <div className="error-popup-fix">
            <p className="error-popup-label error-popup-label-fix">How to fix it</p>
            <p className="error-popup-text">{state === "failed" ? "It was blocked again. " : ""}Press and hold the text below, tap Select all, then Copy. On a computer, press Ctrl+C (⌘C on Mac).</p>
          </div>
          <textarea ref={boxRef} readOnly value={req.text} rows={rows} className="copy-fallback-text" onFocus={selectAll} onClick={selectAll} aria-label="Text to copy" />
        </div>
        <div className="error-popup-actions">
          <button type="button" className="error-popup-btn confirm-popup-cancel" onClick={onClose}>Done</button>
          <button type="button" className="error-popup-btn confirm-popup-ok" onClick={() => void retry()}>{state === "done" ? "Copied" : "Try copying again"}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Mounted once (App): shows the sheet whenever a copy is refused. */
export function CopyFallbackHost() {
  const [req, setReq] = useState<CopyFallbackRequest | null>(null);
  useEffect(() => subscribeCopyFallback(setReq), []);
  if (!req) return null;
  return <CopyFallbackSheet key={req.id} req={req} onClose={() => setReq(null)} />;
}
