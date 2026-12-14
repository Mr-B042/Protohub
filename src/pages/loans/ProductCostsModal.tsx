import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { loansApi, type LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { btnGhost, btnPrimary, ErrorCard, IconStock, Modal, parseAmount, pcs } from "./loan-ui";
import { useProblemPopup } from "../../lib/problem-popup";

// Cost of one piece per product for THIS loan (Bright, 12 Dec 2026): when the
// stock was bought dearer or cheaper than the cost in the system. Only this
// loan changes; the product's cost everywhere else stays as it is.

type Row = LoanEntry["products"][number];

export function ProductCostsModal({ entry, onClose, onSaved }: { entry: LoanEntry; onClose: () => void; onSaved: (message: string) => void }) {
  // One box per round x product: each restock can be bought at its own price.
  const keyOf = (p: Row) => `${p.round}:${p.productId}`;
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(entry.products.map((p) => [keyOf(p), p.loanCost === null ? "" : String(p.loanCost)])));
  const rounds = [...new Set(entry.products.map((p) => p.round))].sort((a, b) => a - b);
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  const [saving, setSaving] = useState(false);

  const costOf = (p: Row) => { const t = text[keyOf(p)]?.trim(); const n = t ? parseAmount(t) : NaN; return Number.isFinite(n) ? n : p.tickedCost; };
  const total = entry.products.reduce((s, p) => s + costOf(p) * p.pieces, 0);
  const before = entry.products.reduce((s, p) => s + p.usedCost * p.pieces, 0);

  const save = async () => {
    const costs: Record<string, number | null> = {};
    for (const p of entry.products) {
      const t = text[keyOf(p)]?.trim() ?? "";
      if (!t) { if (p.loanCost !== null) costs[keyOf(p)] = null; continue; }
      const n = parseAmount(t);
      if (!Number.isFinite(n) || n < 0) return setError(`Type a number for ${p.productName} (round ${p.round}), or leave it empty to use the system cost.`);
      if (n !== p.loanCost) costs[keyOf(p)] = n;
    }
    if (Object.keys(costs).length === 0) return onClose();
    setSaving(true); setError(null);
    try { await loansApi.setCosts(entry.loan.id, costs); onSaved("Loan product costs saved. Profit and money left are worked out again."); }
    catch (err) { setError((err as Error).message || "The costs were not saved. Try again."); }
    finally { setSaving(false); }
  };

  return (
    <Modal title="Product costs for this loan" icon={IconStock} busy={saving} onClose={onClose} wide
      sub="Bought dearer or cheaper than the cost in the system? Type what you really paid for one piece, round by round. Only this loan changes."
      footer={<>
        <span className="mr-auto text-[12.5px] text-gray-600">Loan stock at these costs: <b className="text-gray-900">{money(Math.round(total))}</b>
          {Math.round(total) !== Math.round(before) && <span className={`ml-1 font-bold ${total > before ? "text-rose-700" : "text-emerald-700"}`}>({total > before ? "+" : "−"}{money(Math.round(Math.abs(total - before)))})</span>}</span>
        <button type="button" className={btnGhost} onClick={onClose} disabled={saving}>Cancel</button>
        <button type="button" className={btnPrimary} onClick={save} disabled={saving}>{saving ? "Saving…" : "Save costs"}</button>
      </>}>
      {error && <ErrorCard>{error}</ErrorCard>}
      {entry.products.length === 0 ? <p className="m-0 py-8 text-center text-[13px] text-gray-500">Tick the loan's waybills first: their products show here.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full !min-w-[640px] text-[13px]">
            <thead><tr className="text-left text-[11.5px] font-bold uppercase tracking-wide text-gray-500">
              <th className="px-2 py-2">Product</th><th className="px-2 py-2 text-right">Pieces</th><th className="px-2 py-2 text-right">System cost</th>
              <th className="px-2 py-2">Cost for this loan</th><th className="px-2 py-2 text-right">Total</th>
            </tr></thead>
            {rounds.map((round) => {
              const rows = entry.products.filter((p) => p.round === round);
              const sub = rows.reduce((sum, p) => sum + costOf(p) * p.pieces, 0);
              const prev = rounds[rounds.indexOf(round) - 1];
              const copyFrom = prev !== undefined ? entry.products.filter((p) => p.round === prev) : [];
              const canCopy = rows.some((r) => copyFrom.some((c) => c.productId === r.productId));
              return (
                <tbody key={round}>
                  <tr className="bg-violet-50/60">
                    <td colSpan={5} className="px-2 py-2">
                      <span className="flex flex-wrap items-center gap-2">
                        <b className="text-[13px] text-violet-800">Round {round}</b>
                        <span className="text-[11.5px] text-gray-500">{round === 1 ? "bought with the loan" : "restocked with loan sales"} · {money(Math.round(sub))}</span>
                        {canCopy && (
                          <button type="button" className="!min-h-0 ml-auto text-[11.5px] font-bold text-violet-700 hover:underline"
                            onClick={() => { const next = { ...text }; for (const r of rows) { const c = copyFrom.find((x) => x.productId === r.productId); if (c) next[keyOf(r)] = text[keyOf(c)] || String(c.usedCost); } setText(next); }}>
                            Same costs as round {prev}
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  {rows.map((p) => {
                    const k = keyOf(p);
                    const c = costOf(p);
                    const diff = c - p.systemCost;
                    return (
                      <tr key={k} className="border-t border-gray-100">
                        <td className="px-2 py-2.5 font-bold text-gray-900">{p.productName}</td>
                        <td className="px-2 py-2.5 text-right">{pcs(p.pieces)}</td>
                        <td className="px-2 py-2.5 text-right text-gray-600">{money(p.systemCost)}{p.tickedCost !== p.systemCost && <span className="block text-[11px] text-gray-400">{money(p.tickedCost)} when ticked</span>}</td>
                        <td className="px-2 py-2.5">
                          <span className="flex items-center gap-1.5">
                            <input inputMode="decimal" value={text[k] ?? ""} placeholder={`${money(p.tickedCost)} (system)`} aria-label={`Cost of ${p.productName} in round ${p.round}`}
                              onChange={(e) => setText({ ...text, [k]: e.target.value })}
                              className="h-9 w-40 rounded-lg border border-gray-200 px-2.5 text-[13px] outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-100" />
                            {text[k] && <button type="button" title="Back to the system cost" onClick={() => setText({ ...text, [k]: "" })} className="!min-h-0 rounded-md p-1.5 text-gray-400 hover:bg-gray-100"><RotateCcw className="h-3.5 w-3.5" /></button>}
                            {text[k] && Math.abs(diff) >= 1 && <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold ${diff > 0 ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>{diff > 0 ? "dearer" : "cheaper"} {money(Math.abs(diff))}</span>}
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-right font-bold">{money(Math.round(c * p.pieces))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      <p className="m-0 mt-3 text-[11.5px] text-gray-500">Each round has its own costs, so a restock bought at a new price never changes an earlier round. Leave a box empty to use the cost in the system on the day the waybill was ticked. Round 1 costs change the loan money left; all rounds change turnovers and profit.</p>
    </Modal>
  );
}
