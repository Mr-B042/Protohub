import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Truck, Wallet, X } from "lucide-react";
import { waybillCostsApi, type WaybillCostKind, type WaybillCostRow, type WaybillCostWallet } from "../lib/api";
import { money } from "../lib/money-privacy";

// Costs on one waybill (Bright, 13 Dec 2026): delivery fee (required), and the
// storekeeper fee, pickup fee or another cost, which can be added later. The
// server shares the total across the waybill's main products by piece count
// and books it in Expenses; free gifts riding along carry none.

const KINDS: Array<{ kind: WaybillCostKind; label: string; hint: string }> = [
  { kind: "delivery", label: "Delivery fee", hint: "What the carrier charged for this waybill. ₦0 only with a reason." },
  { kind: "storekeeper", label: "Storekeeper fee", hint: "Paid to the store / park keeper, if any." },
  { kind: "pickup", label: "Pickup fee", hint: "Paid to collect it at the park, if any." },
  { kind: "other", label: "Other cost", hint: "Anything else for this waybill (say what)." }
];
const parse = (t: string) => { const c = t.replace(/[^\d.]/g, ""); return c ? Number(c) : NaN; };

export function WaybillCostsModal({ waybill, onClose, onSaved }: {
  waybill: { id: string; label: string; products: string };
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [rows, setRows] = useState<WaybillCostRow[] | null>(null);
  const [wallet, setWallet] = useState<WaybillCostWallet[]>([]);
  const [text, setText] = useState<Record<WaybillCostKind, string>>({ delivery: "", storekeeper: "", pickup: "", other: "" });
  const [notes, setNotes] = useState<Record<WaybillCostKind, string>>({ delivery: "", storekeeper: "", pickup: "", other: "" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    waybillCostsApi.get(waybill.id).then((r) => {
      setRows(r.costs);
      setWallet(r.wallet);
      const t = { delivery: "", storekeeper: "", pickup: "", other: "" } as Record<WaybillCostKind, string>;
      const n = { delivery: "", storekeeper: "", pickup: "", other: "" } as Record<WaybillCostKind, string>;
      for (const c of r.costs) { t[c.kind] = String(c.amount); n[c.kind] = c.note ?? ""; }
      setText(t);
      setNotes(n);
    }).catch((err: Error) => setError(err.message || "The costs did not load. Check your connection."));
  }, [waybill.id]);

  const total = KINDS.reduce((s, k) => s + (Number.isFinite(parse(text[k.kind])) ? parse(text[k.kind]) : 0), 0);
  const walletPaid = wallet.reduce((s, w) => s + w.amount, 0);

  const save = async () => {
    setError(null);
    const entries: Array<{ kind: WaybillCostKind; amount: number | null; note?: string | null }> = [];
    for (const k of KINDS) {
      const t = text[k.kind].trim();
      const had = rows?.some((r) => r.kind === k.kind);
      if (!t) { if (had && k.kind !== "delivery") entries.push({ kind: k.kind, amount: null }); continue; }
      const n = parse(t);
      if (!Number.isFinite(n) || n < 0) return setError(`Type a number for the ${k.label.toLowerCase()}.`);
      entries.push({ kind: k.kind, amount: n, note: notes[k.kind].trim() || null });
    }
    if (!entries.some((e) => e.kind === "delivery") && !rows?.some((r) => r.kind === "delivery")) return setError("Type the delivery fee. If there was none, type 0 and say why.");
    if (entries.length === 0) return onClose();
    setSaving(true);
    try { const r = await waybillCostsApi.save(waybill.id, entries); onSaved(`Costs saved for ${waybill.id}: ${money(r.total)} in all.`); }
    catch (err) { setError((err as Error).message || "The costs were not saved. Try again."); }
    finally { setSaving(false); }
  };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="w-full max-w-xl overflow-hidden rounded-3xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="flex items-start gap-3 border-b border-gray-100 bg-gradient-to-r from-blue-50 to-white px-6 py-4 dark:border-slate-800 dark:from-blue-500/10 dark:to-slate-900">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md"><Truck className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[17px] font-black text-gray-900 dark:text-slate-50">Costs on {waybill.id}</h2>
            <p className="m-0 mt-0.5 truncate text-[12.5px] text-gray-500">{waybill.label} · {waybill.products}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="!min-h-0 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-3 px-6 py-5">
          {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] font-semibold text-rose-800">{error}</div>}
          {rows === null && !error && <p className="m-0 animate-pulse py-6 text-center text-[13px] text-gray-500">Loading…</p>}
          {rows !== null && KINDS.map((k) => {
            const n = parse(text[k.kind]);
            const needsNote = (k.kind === "delivery" && text[k.kind].trim() !== "" && n === 0) || (k.kind === "other" && n > 0);
            const logged = rows.find((r) => r.kind === k.kind);
            return (
              <div key={k.kind} className="rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <b className="text-[13.5px] text-gray-900 dark:text-slate-50">{k.label}{k.kind === "delivery" && <span className="text-rose-600"> *</span>}</b>
                    <span className="block text-[11.5px] text-gray-500">{k.hint}</span>
                  </div>
                  <input inputMode="decimal" value={text[k.kind]} onChange={(e) => setText({ ...text, [k.kind]: e.target.value })} placeholder={k.kind === "delivery" ? "Required" : "₦0"}
                    className="h-10 w-36 rounded-xl border border-gray-200 px-3 text-right text-[14px] font-bold outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-900" />
                </div>
                {needsNote && (
                  <input value={notes[k.kind]} onChange={(e) => setNotes({ ...notes, [k.kind]: e.target.value })} placeholder={k.kind === "delivery" ? "Why ₦0? e.g. agent paid it, our own rider" : "What was it for?"}
                    className="mt-2 h-9 w-full rounded-lg border border-amber-200 bg-amber-50/50 px-3 text-[13px] outline-none focus:border-amber-400" />
                )}
                {logged && <span className="mt-1 block text-[11px] text-gray-400">Logged by {logged.loggedByName || "—"}</span>}
              </div>
            );
          })}
          {rows !== null && (
            <div className="rounded-2xl bg-gray-50 p-3 text-[12.5px] text-gray-700 dark:bg-slate-800/60 dark:text-slate-300">
              <div className="flex justify-between"><span>Total for this waybill</span><b className="text-[15px] text-gray-900 dark:text-slate-50">{money(total)}</b></div>
              {wallet.length > 0 && (
                <div className="mt-2 border-t border-gray-200 pt-2 dark:border-slate-700">
                  <span className="flex items-center gap-1.5 font-bold"><Wallet className="h-4 w-4 text-violet-600" />Paid from the Manager wallet: {money(walletPaid)}</span>
                  {wallet.map((w) => <span key={w.txnId} className="block text-[11.5px] text-gray-500">{money(w.amount)}{w.sharedWith && w.sharedWith > 1 ? ` (one payment for ${w.sharedWith} waybills)` : ""} · {w.description || "waybill"} · {w.byName}</span>)}
                  {walletPaid > total + 0.5 && <span className="mt-1 block font-semibold text-amber-700">The wallet paid more than the costs logged here. Add the missing cost.</span>}
                </div>
              )}
              <span className="mt-2 block text-[11.5px] text-gray-500">Shared across the main products on this waybill by number of pieces (free gifts carry none) and booked in Expenses.</span>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-100 bg-gray-50/70 px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900">
          <button type="button" onClick={onClose} disabled={saving} className="!min-h-0 h-10 rounded-xl border border-gray-200 bg-white px-4 text-[13.5px] font-bold text-gray-700">Cancel</button>
          <button type="button" onClick={save} disabled={saving || rows === null} className="!min-h-0 h-10 rounded-xl bg-blue-600 px-4 text-[13.5px] font-bold text-white disabled:opacity-50">{saving ? "Saving…" : "Save costs"}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
