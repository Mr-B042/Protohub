import { useState } from "react";
import { loansApi, type LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { btnGhost, btnPrimary, ErrorCard, IconPayback, input, label, Modal, parseAmount, shortDay, todayLagos } from "./loan-ui";
import { askConfirm } from "../../lib/ask-confirm";
import { useProblemPopup } from "../../lib/problem-popup";

// Record money paid back to the lender. Loan page only (Bright, 12 Dec 2026):
// it does not write an expense or move a bank balance.

export function RepaymentModal({ entry, onClose, onSaved }: { entry: LoanEntry; onClose: () => void; onSaved: (message: string) => void }) {
  const next = entry.summary.next;
  const [amountText, setAmountText] = useState(next ? String(next.left) : "");
  const [paidOn, setPaidOn] = useState(todayLagos());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  const [saving, setSaving] = useState(false);
  const amount = parseAmount(amountText);

  const save = async () => {
    if (!(amount > 0)) return setError("Type how much you paid back.");
    if (amount > entry.summary.owedLeft + 0.5 && !await askConfirm(`That is ${money(amount - entry.summary.owedLeft)} more than you still owe. Save it anyway?`)) return;
    setSaving(true); setError(null);
    try { await loansApi.repay(entry.loan.id, { paidOn, amount, note: note.trim() || null }); onSaved(`${money(amount)} paid back to ${entry.loan.lender} recorded.`); }
    catch (err) { setError((err as Error).message || "The payment was not saved. Try again."); }
    finally { setSaving(false); }
  };

  return (
    <Modal title="Record a payment to the lender" icon={IconPayback} busy={saving} onClose={onClose}
      sub={`${entry.loan.lender} · still owed ${money(entry.summary.owedLeft)}`}
      footer={<>
        <button type="button" className={btnGhost} onClick={onClose} disabled={saving}>Cancel</button>
        <button type="button" className={btnPrimary} onClick={save} disabled={saving}>{saving ? "Saving…" : "Save payment"}</button>
      </>}>
      {error && <ErrorCard>{error}</ErrorCard>}
      {next && (
        <div className="mb-4 flex items-center justify-between rounded-2xl bg-violet-50 px-4 py-3">
          <span className="text-[12.5px] text-gray-700">Payment {next.position} due {shortDay(next.dueOn)}</span>
          <b className="text-[15px] text-violet-800">{money(next.left)} left</b>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div><label className={label}>Amount paid</label><input className={input} inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="₦0" /></div>
        <div><label className={label}>Day paid</label><input className={input} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></div>
      </div>
      <div className="mt-3"><label className={label}>Note (optional)</label><input className={input} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. transfer from Opay" /></div>
      <p className="m-0 mt-3 text-[11.5px] text-gray-500">Recorded on this page only. It is not added to Expenses.</p>
    </Modal>
  );
}
