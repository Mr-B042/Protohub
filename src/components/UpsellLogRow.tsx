import { memo, useState } from "react";
import DraftTextarea from "./DraftTextarea";

// One record in Upsell & Cross-sell Log → Latest records (Phase 1 speed work,
// 28 Dec 2026).
//
// ⚠️ Why this exists. The log draws up to 500 records, and for a manager every
// record carried its own "Audit or correction note" box: 500 boxes mounted at
// once, and every pause in one of them redrew all 500 cards. Now a record is
// read-only until the manager taps "Audit", and only that record mounts the
// note box. Rows are memoised, so typing in one note redraws that row only.
//
// Saving is unchanged: the same note state, the same Verify / Flag / Void
// handlers in App.tsx, the same endpoints and messages. While a save is
// running the buttons are disabled, so a double tap cannot send it twice.

type Props = {
  attempt: any;
  managerView: boolean;
  /** True for the one record whose note box is open. */
  editing: boolean;
  /** True while ANY record's Verify / Flag / Void is saving (Phase 2). */
  locked?: boolean;
  note: string;
  formatMoney: (amount: number, currency: any) => string;
  onOpen: (attemptId: string) => void;
  onClose: (attemptId: string) => void;
  onNote: (attemptId: string, text: string) => void;
  onAudit: (attempt: any, status: "verified" | "flagged") => Promise<void> | void;
  onVoid: (attempt: any) => Promise<void> | void;
};

function UpsellLogRowInner({ attempt, managerView, editing, locked = false, note, formatMoney, onOpen, onClose, onNote, onAudit, onVoid }: Props) {
  const [ownBusy, setBusy] = useState(false);
  const busy = ownBusy || locked;
  const offerLines = attempt.offerLines ?? attempt.offer_lines ?? [];
  const run = async (action: () => Promise<void> | void) => {
    if (busy) return;
    setBusy(true);
    try { await action(); } finally { setBusy(false); }
  };
  return (
    <article className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-sm font-black text-gray-950">{attempt.orderId} · {attempt.order?.customer ?? "Customer"}</p><p className="text-xs text-gray-500">{attempt.repName} · {attempt.order?.productName}</p></div><span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${attempt.auditStatus === "verified" ? "bg-emerald-100 text-emerald-700" : attempt.auditStatus === "flagged" ? "bg-rose-100 text-rose-700" : "bg-gray-100 text-gray-600"}`}>{attempt.auditStatus ?? "pending"}</span></div>
      <div className="mt-3 flex flex-wrap gap-2">{attempt.eligibility === "exempt" ? <span className="rounded-md bg-amber-50 px-2 py-1 text-xs font-bold text-amber-800">Exempt: {attempt.exemptionReason?.replace(/_/g, " ")}</span> : offerLines.map((line: any) => <span key={line.id} className={`rounded-md px-2 py-1 text-xs font-bold ${line.response === "accepted" ? "bg-emerald-50 text-emerald-800" : "bg-gray-100 text-gray-700"}`}>{(line.offerType ?? line.offer_type).replace("_", "-")}: {line.response.replace(/_/g, " ")}</span>)}</div>
      <p className="mt-2 text-xs text-gray-500">Final value: {formatMoney(attempt.finalOrderValue ?? 0, attempt.currency ?? "NGN")} · Order: {attempt.order?.status ?? "unknown"}</p>
      {managerView && (editing ? (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <DraftTextarea as="input" autoFocus className="h-9 min-w-0 flex-1 rounded-lg border border-gray-200 px-3 text-xs" placeholder="Audit or correction note" value={note} onCommit={(typed) => onNote(attempt.id, typed)} />
          <button type="button" disabled={busy} className="!min-h-0 rounded-lg border border-emerald-200 px-3 py-2 text-xs font-black text-emerald-700 disabled:opacity-50" onClick={() => void run(() => onAudit(attempt, "verified"))}>Verify</button>
          <button type="button" disabled={busy} className="!min-h-0 rounded-lg border border-rose-200 px-3 py-2 text-xs font-black text-rose-700 disabled:opacity-50" onClick={() => void run(() => onAudit(attempt, "flagged"))}>Flag</button>
          <button type="button" disabled={busy} className="!min-h-0 rounded-lg border border-gray-300 px-3 py-2 text-xs font-black text-gray-700 disabled:opacity-50" onClick={() => void run(() => onVoid(attempt))}>Void</button>
          <button type="button" disabled={busy} className="!min-h-0 rounded-lg px-3 py-2 text-xs font-bold text-gray-500 disabled:opacity-50" onClick={() => onClose(attempt.id)}>Close</button>
        </div>
      ) : (
        <div className="mt-3">
          <button type="button" className="!min-h-0 rounded-lg border border-gray-300 px-3 py-2 text-xs font-black text-gray-700" onClick={() => onOpen(attempt.id)}>
            {note.trim() ? "Audit (note started)" : "Audit"}
          </button>
        </div>
      ))}
    </article>
  );
}

export const UpsellLogRow = memo(UpsellLogRowInner);
