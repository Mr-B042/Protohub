import { useMemo, useState } from "react";
import { CalendarDays, Plus, Sparkles, Trash2 } from "lucide-react";
import { loansApi, type LoanEntry, type LoanInterestMode } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { addDaysKey, btnGhost, btnPrimary, ErrorCard, IconLoan, input, label, Modal, parseAmount, todayLagos } from "./loan-ui";
import { useProblemPopup } from "../../lib/problem-popup";

// New loan / change loan. The payments must add up to the amount borrowed +
// interest; the server checks the same rule (loan-model planProblem).

type Row = { dueOn: string; amount: string };
const MODES: Array<{ id: LoanInterestMode; label: string; hint: string }> = [
  { id: "amount", label: "Fixed amount", hint: "The exact interest in naira" },
  { id: "percent", label: "% of the loan", hint: "Once, on the amount borrowed" },
  { id: "percent_month", label: "% every month", hint: "Each month until the last payment" }
];
const EVERY = [{ days: 7, label: "Weekly" }, { days: 14, label: "Every 2 weeks" }, { days: 30, label: "Monthly" }];

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

export function LoanFormModal({ entry, onClose, onSaved }: { entry: LoanEntry | null; onClose: () => void; onSaved: (message: string, id?: string) => void }) {
  const editing = entry?.loan ?? null;
  const [lender, setLender] = useState(editing?.lender ?? "");
  const [amountText, setAmountText] = useState(editing ? String(editing.amount) : "");
  const [receivedOn, setReceivedOn] = useState(editing?.receivedOn ?? todayLagos());
  const [mode, setMode] = useState<LoanInterestMode>(editing?.interestMode ?? "amount");
  const [interestText, setInterestText] = useState(editing ? String(editing.interestValue) : "");
  const [turnovers, setTurnovers] = useState(editing?.targetTurnovers ?? 2);
  const [note, setNote] = useState(editing?.note ?? "");
  const [count, setCount] = useState(Math.max(1, entry?.summary.installments.length ?? 2));
  const [every, setEvery] = useState(30);
  const [firstDue, setFirstDue] = useState(entry?.summary.installments[0]?.dueOn ?? addDaysKey(todayLagos(), 30));
  const [rows, setRows] = useState<Row[]>(entry?.summary.installments.map((i) => ({ dueOn: i.dueOn, amount: String(i.amount) })) ?? []);
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  const [saving, setSaving] = useState(false);

  const amount = parseAmount(amountText);
  const interestValue = parseAmount(interestText) || 0;
  const lastDue = rows.reduce((m, r) => (r.dueOn > m ? r.dueOn : m), receivedOn);
  const months = Math.max(1, Math.ceil(daysBetween(receivedOn, lastDue) / 30));
  const interest = !(amount > 0) ? 0 : mode === "amount" ? interestValue : mode === "percent" ? (amount * interestValue) / 100 : (amount * interestValue * months) / 100;
  const toPay = Math.round(((amount > 0 ? amount : 0) + interest) * 100) / 100;
  const planned = Math.round(rows.reduce((s, r) => s + (parseAmount(r.amount) || 0), 0) * 100) / 100;
  const gap = Math.round((toPay - planned) * 100) / 100;

  const spread = (n = count, first = firstDue, gapDays = every) => {
    if (!(toPay > 0)) { setError("Type the amount you borrowed first."); return; }
    setError(null);
    const each = Math.floor(toPay / n);
    setRows(Array.from({ length: n }, (_, i) => ({ dueOn: addDaysKey(first, i * gapDays), amount: String(i === n - 1 ? Math.round((toPay - each * (n - 1)) * 100) / 100 : each) })));
  };
  // % every month depends on the last date, so the even split is redone from the new total.
  const totalHint = useMemo(() => (mode === "percent_month" ? `${months} month${months === 1 ? "" : "s"} × ${interestValue || 0}%` : null), [mode, months, interestValue]);

  const save = async () => {
    setError(null);
    if (lender.trim().length < 2) return setError("Type who lent you the money.");
    if (!(amount > 0)) return setError("Type the amount you borrowed.");
    if (rows.length === 0) return setError("Add the payment dates: pick how many payments and press \"Make the plan\".");
    const installments = rows.map((r) => ({ dueOn: r.dueOn, amount: parseAmount(r.amount) }));
    if (installments.some((i) => !(i.amount > 0) || !i.dueOn)) return setError("Every payment needs a date and an amount above zero.");
    if (Math.abs(gap) > 0.5) return setError(`The payments add up to ${money(planned)} but you owe ${money(toPay)}. Press "Make the plan" again or fix the amounts.`);
    setSaving(true);
    try {
      const body = { lender: lender.trim(), amount, receivedOn, interestMode: mode, interestValue, targetTurnovers: turnovers, note: note.trim() || null, installments };
      if (editing) { await loansApi.update(editing.id, body); onSaved("Loan updated."); }
      else { const r = await loansApi.create(body); onSaved(`Loan from ${lender.trim()} added. Now tick the waybills it filled.`, r.id); }
    } catch (err) {
      setError((err as Error).message || "The loan was not saved. Check your connection and try again.");
    } finally { setSaving(false); }
  };

  return (
    <Modal title={editing ? "Change loan" : "New loan"} icon={IconLoan} busy={saving} onClose={onClose} wide
      sub="What you borrowed, the interest, and when each payment is due."
      footer={<>
        <button type="button" className={btnGhost} onClick={onClose} disabled={saving}>Cancel</button>
        <button type="button" className={btnPrimary} onClick={save} disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Add loan"}</button>
      </>}>
      {error && <ErrorCard>{error}</ErrorCard>}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          <div>
            <label className={label}>Who lent the money</label>
            <input className={input} value={lender} onChange={(e) => setLender(e.target.value)} placeholder="e.g. Access Bank, Uncle Femi" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Amount borrowed</label>
              <input className={input} inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="₦0" />
            </div>
            <div>
              <label className={label}>Day you got it</label>
              <input className={input} type="date" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={label}>Interest</label>
            <div className="grid grid-cols-3 gap-2">
              {MODES.map((m) => (
                <button key={m.id} type="button" onClick={() => setMode(m.id)}
                  className={`!min-h-0 rounded-xl border px-2.5 py-2 text-left transition ${mode === m.id ? "border-violet-400 bg-violet-50 ring-2 ring-violet-100" : "border-gray-200 hover:border-violet-200"}`}>
                  <b className="block text-[12.5px] text-gray-900">{m.label}</b>
                  <span className="block text-[11px] leading-snug text-gray-500">{m.hint}</span>
                </button>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input className={`${input} max-w-[12rem]`} inputMode="decimal" value={interestText} onChange={(e) => setInterestText(e.target.value)} placeholder={mode === "amount" ? "₦0" : "0%"} />
              <span className="text-[12.5px] text-gray-600">= <b className="text-gray-900">{money(Math.round(interest))}</b> interest{totalHint ? ` (${totalHint})` : ""}</span>
            </div>
          </div>
          <div>
            <label className={label}>How many times do you want the money to go round before you pay it off?</label>
            <div className="flex gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" onClick={() => setTurnovers(n)}
                  className={`!min-h-0 h-10 w-12 rounded-xl border text-[14px] font-black transition ${turnovers === n ? "border-violet-500 bg-violet-600 text-white" : "border-gray-200 text-gray-700 hover:border-violet-300"}`}>{n}×</button>
              ))}
            </div>
            <p className="m-0 mt-1 text-[11.5px] text-gray-500">Each time = all the loan stock sold and the money used to restock again.</p>
          </div>
          <div>
            <label className={label}>Note (optional)</label>
            <input className={input} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. for the December restock" />
          </div>
        </div>

        <div className="rounded-2xl border border-violet-100 bg-violet-50/40 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <b className="text-[14px] text-gray-900">Payback plan</b>
            <span className="rounded-full bg-white px-2.5 py-1 text-[12px] font-bold text-violet-700 ring-1 ring-violet-200">You owe {money(Math.round(toPay))}</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className={label}>Payments</label>
              <select className={input} value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? "1 (one go)" : n}</option>)}
              </select>
            </div>
            <div className="col-span-2">
              <label className={label}>First payment</label>
              <input className={input} type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} />
            </div>
          </div>
          {count > 1 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EVERY.map((e) => (
                <button key={e.days} type="button" onClick={() => setEvery(e.days)}
                  className={`!min-h-0 h-8 rounded-lg px-3 text-[12px] font-bold ${every === e.days ? "bg-violet-600 text-white" : "border border-gray-200 bg-white text-gray-700"}`}>{e.label}</button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => spread()} className="!min-h-0 mt-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-violet-300 bg-white text-[13px] font-bold text-violet-700 hover:bg-violet-50">
            <Sparkles className="h-4 w-4" />Make the plan
          </button>

          <div className="mt-3 space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-[12px] font-black text-violet-700 ring-1 ring-violet-200">{i + 1}</span>
                <span className="relative flex-1"><CalendarDays className="pointer-events-none absolute left-2.5 top-3 h-4 w-4 text-gray-400" />
                  <input className={`${input} pl-8`} type="date" value={r.dueOn} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, dueOn: e.target.value } : x)))} /></span>
                <input className={`${input} max-w-[9.5rem]`} inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="!min-h-0 rounded-lg p-2 text-gray-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Remove payment"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            <button type="button" onClick={() => setRows([...rows, { dueOn: addDaysKey(rows[rows.length - 1]?.dueOn ?? firstDue, every), amount: gap > 0 ? String(gap) : "" }])}
              className="!min-h-0 inline-flex items-center gap-1 text-[12.5px] font-bold text-violet-700 hover:underline"><Plus className="h-4 w-4" />Add a payment</button>
          </div>
          {rows.length > 0 && (
            <div className={`mt-3 rounded-xl px-3 py-2 text-[12.5px] font-semibold ${Math.abs(gap) <= 0.5 ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
              {Math.abs(gap) <= 0.5 ? `Payments add up to ${money(planned)}: matches what you owe.` : gap > 0 ? `${money(gap)} not planned yet. Add it to a payment.` : `Payments are ${money(-gap)} more than you owe.`}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
