import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HelpCircle, Trash2, X } from "lucide-react";
import { confirmLabelFor, isDangerQuestion, splitQuestion, subscribeConfirm, type ConfirmRequest } from "../lib/ask-confirm";

// The "are you sure?" popup (Bright, 14 Dec 2026: replace the phone's plain grey
// confirm boxes). Same look and motion as the error popup (ErrorPopup.tsx).
// - The question is the bold line; anything after it sits underneath.
// - The main button is named for the action ("Delete", "Disconnect"), red
//   when it can't be undone.
// - Escape / tapping outside = Cancel. Enter = the main button.

export function ConfirmPopup({ message, detail, confirmLabel, danger, onConfirm, onCancel }: {
  message: string; detail?: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const split = splitQuestion(message);
  const question = split.question;
  const more = [split.detail, detail].filter(Boolean).join(" ");
  const isDanger = danger ?? isDangerQuestion(message);
  const label = confirmLabel ?? confirmLabelFor(message);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    okRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); onCancel(); } };
    // Capture first, so the form underneath never also gets this Escape.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return createPortal(
    <div className="error-popup-wrap confirm-popup-wrap" role="alertdialog" aria-modal="true" aria-labelledby="confirm-popup-title" onClick={onCancel}>
      <div className={`error-popup confirm-popup ${isDanger ? "confirm-popup-danger" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="error-popup-head">
          <div className="error-popup-icon confirm-popup-icon" aria-hidden="true">{isDanger ? <Trash2 strokeWidth={2.4} /> : <HelpCircle strokeWidth={2.4} />}</div>
          <h3 id="confirm-popup-title" className="error-popup-title confirm-popup-title">{question}</h3>
          <button type="button" className="error-popup-close" aria-label="Cancel" onClick={onCancel}><X /></button>
        </div>
        {more ? <div className="error-popup-body"><p className="error-popup-text confirm-popup-detail">{more}</p></div> : null}
        <div className="error-popup-actions">
          <button type="button" className="error-popup-btn confirm-popup-cancel" onClick={onCancel}>Cancel</button>
          <button ref={okRef} type="button" className={`error-popup-btn ${isDanger ? "confirm-popup-ok-danger" : "confirm-popup-ok"}`} onClick={onConfirm}>{label}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Mounted once (App): shows askConfirm() questions one at a time. */
export function ConfirmHost() {
  const [queue, setQueue] = useState<ConfirmRequest[]>([]);
  useEffect(() => subscribeConfirm((req) => setQueue((q) => [...q, req])), []);
  const current = queue[0];
  if (!current) return null;
  const finish = (answer: boolean) => { current.resolve(answer); setQueue((q) => q.slice(1)); };
  return <ConfirmPopup key={current.id} message={current.message} detail={current.detail} confirmLabel={current.confirmLabel} danger={current.danger}
    onConfirm={() => finish(true)} onCancel={() => finish(false)} />;
}
