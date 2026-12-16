import { useState } from "react";
import { loansApi, type LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { btnGhost, btnPrimary, ErrorCard, IconPot, input, label, Modal, signedMoney } from "./loan-ui";

// How a round was paid for (Bright, 16 Dec 2026: "I sent a new waybill but added
// my personal money, so isolate the loan money from the money left and mine").

export function OwnMoneyModal({ entry, round, onClose, onSaved }: { entry: LoanEntry; round: number; onClose: () => void; onSaved: (message: string) => void }) {
  const s = entry.summary;
  const r = s.rounds.find((x) => x.round === round);
  const cost = r?.cost ?? Math.round((r?.stockCost ?? 0) + (r?.fees ?? 0));
  const savedOwn = r?.ownMoney ?? 0;
  // Loan cash there was for this round: today's pot without this round's own money,
  // plus what this round cost (it already came out of the pot).
  const potBefore = Math.round(s.pot - savedOwn + cost);
  const loanCould = Math.max(0, Math.min(cost, potBefore));
  const suggest = Math.max(0, Math.round(cost - loanCould));
  const [amount, setAmount] = useState(String(savedOwn > 0 ? Math.round(savedOwn) : suggest));
  const [note, setNote] = useState(r?.ownNote ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = Math.max(0, Number(String(amount).replace(/[^0-9.]/g, "")) || 0);
  const tooMuch = own > cost && cost > 0;
  const loanPart = Math.max(0, cost - own);
  const ownPct = cost > 0 ? Math.min(100, (own / cost) * 100) : 0;
  const save = async (value: number) => {
    if (value > cost && cost > 0) { setError(`Your own money can't be more than the round cost (${money(cost)}). Type ${money(cost)} or less.`); return; }
    setBusy(true); setError(null);
    try {
      await loansApi.setOwnMoney(entry.loan.id, round, value, note.trim() || null);
      onSaved(value > 0 ? `Round ${round}: ${money(value)} of your own money saved. The loan's numbers now leave it out.` : `Round ${round}: all loan money now.`);
    } catch (err) { setError((err as Error).message || "That did not save. Check your connection and try again."); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Round ${round}: whose money paid for it?`} icon={IconPot} busy={busy} onClose={onClose}
      sub="Split this round's cost into loan money and your own money. The loan's pot, turnovers and profit then count the loan's part only."
      footer={<>
        {savedOwn > 0 && <button type="button" className={`${btnGhost} mr-auto`} disabled={busy} onClick={() => void save(0)}>Remove my money</button>}
        <button type="button" className={btnGhost} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className={btnPrimary} disabled={busy} onClick={() => void save(own)}>{busy ? "Saving…" : "Save"}</button>
      </>}>
      {error && <ErrorCard>{error}</ErrorCard>}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
          <span className="text-[11px] font-black uppercase tracking-wide text-gray-400">Round {round} cost</span>
          <b className="mt-1 block text-[20px] font-black text-gray-900 dark:text-slate-50">{money(cost)}</b>
          <span className="text-[11.5px] text-gray-500">stock + waybill fee from your store</span>
        </div>
        <div className="rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
          <span className="text-[11px] font-black uppercase tracking-wide text-gray-400">Loan cash there was</span>
          <b className="mt-1 block text-[20px] font-black text-gray-900 dark:text-slate-50">{signedMoney(potBefore)}</b>
          <span className="text-[11.5px] text-gray-500">left in the pot from earlier rounds</span>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-amber-950/30">
          <span className="text-[11px] font-black uppercase tracking-wide text-amber-700 dark:text-amber-300">Short by</span>
          <b className="mt-1 block text-[20px] font-black text-amber-900 dark:text-amber-200">{money(suggest)}</b>
          <span className="text-[11.5px] text-amber-800 dark:text-amber-300">{suggest > 0 ? "so at least this was yours" : "the loan cash covered it"}</span>
        </div>
      </div>

      <label className={`${label} mt-4`} htmlFor="own-money">How much of your own money went in?</label>
      <div className="flex flex-wrap items-center gap-2">
        <input id="own-money" inputMode="numeric" className={`${input} max-w-[14rem] text-[16px] font-bold`} value={amount}
          onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        {suggest > 0 && Math.round(own) !== suggest && <button type="button" className="!min-h-0 rounded-lg bg-amber-100 px-3 py-2 text-[12px] font-bold text-amber-900 hover:bg-amber-200" onClick={() => setAmount(String(suggest))}>Use {money(suggest)} (the shortfall)</button>}
        {own !== cost && cost > 0 && <button type="button" className="!min-h-0 rounded-lg bg-gray-100 px-3 py-2 text-[12px] font-bold text-gray-700 hover:bg-gray-200 dark:bg-slate-800 dark:text-slate-200" onClick={() => setAmount(String(Math.round(cost)))}>All of it</button>}
      </div>
      {tooMuch && <p className="m-0 mt-1 text-[12px] font-bold text-rose-600">That's more than the round cost ({money(cost)}).</p>}

      <div className="mt-4 rounded-2xl bg-gray-50 p-4 dark:bg-slate-800/50">
        <div className="flex h-4 overflow-hidden rounded-full bg-gray-200 dark:bg-slate-700">
          <span className="bg-violet-600 transition-all" style={{ width: `${100 - ownPct}%` }} />
          <span className="bg-amber-500 transition-all" style={{ width: `${ownPct}%` }} />
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[12.5px]">
          <span><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full bg-violet-600" />Loan money <b className="block text-[15px]">{money(loanPart)}</b></span>
          <span className="text-right"><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />Your own money <b className="block text-[15px]">{money(Math.min(own, cost || own))}</b></span>
        </div>
        <p className="m-0 mt-2 text-[11.5px] text-gray-500">Sales from this round are shared the same way: {Math.round(100 - ownPct)}% counts for the loan, {Math.round(ownPct)}% is the return on your own money.</p>
      </div>

      <label className={`${label} mt-4`} htmlFor="own-note">Note (optional)</label>
      <input id="own-note" className={input} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Paid from my Opay on 16 Dec" />
    </Modal>
  );
}
