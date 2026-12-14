import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Box, CalendarDays, Layers, X } from "lucide-react";
import { stockBuyingApi, type BuyPlanRow, type ExtraReason } from "../../lib/api";
import { currencySymbol, money } from "../../lib/money-privacy";
import { useProblemPopup } from "../../lib/problem-popup";

// Record stock buy (design 1b, Bright 5 Dec 2026). Buying more than the
// Buy Plan's safe amount is allowed, but only with a reason on record.
// The server works the safe amount out again and refuses a buy above it
// with no reason, so an old page can't slip one through.

export const EXTRA_REASON_LABEL: Record<ExtraReason, string> = {
  bulk_discount: "Bulk discount from supplier",
  launch_push: "New product launch / sales push",
  supplier_running_out: "Supplier will run out",
  other: "Other (explain)"
};

const pcs = (n: number) => n.toLocaleString("en-NG");
const todayKey = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return parts.slice(0, 10);
};
/** "5,000" or "₦5,000" typed into a money box reads as 5000, never 0. */
const parseNumber = (text: string) => {
  const cleaned = text.replace(/[^\d.]/g, "");
  return cleaned ? Number(cleaned) : NaN;
};

export function RecordBuyModal({ rows, initialProductId, onClose, onSaved }: {
  rows: BuyPlanRow[];
  initialProductId: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [productId, setProductId] = useState(initialProductId ?? rows[0]?.productId ?? "");
  const row = rows.find((r) => r.productId === productId) ?? null;
  const [supplier, setSupplier] = useState("");
  const [piecesText, setPiecesText] = useState(row && row.safeToBuy > 0 ? String(row.safeToBuy) : "");
  const [costText, setCostText] = useState(row && row.unitCost > 0 ? String(row.unitCost) : "");
  const [boughtOn, setBoughtOn] = useState(todayKey());
  const [arrived, setArrived] = useState(false);
  const [reason, setReason] = useState<ExtraReason | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  // Stock Fund (Part 2): the buy is paid from the fund first, the rest from profit.
  const [fund, setFund] = useState<{ balance: number; startedOn: string } | null>(null);
  useEffect(() => {
    let alive = true;
    stockBuyingApi.fund().then((f) => { if (alive && f.ready && f.setup) setFund({ balance: f.balance, startedOn: f.setup.startedOn }); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const pieces = Math.round(parseNumber(piecesText));
  const costPerPiece = parseNumber(costText);
  const total = Number.isFinite(pieces) && Number.isFinite(costPerPiece) ? pieces * costPerPiece : 0;
  const safe = row?.safeToBuy ?? 0;
  const extra = Number.isFinite(pieces) ? Math.max(0, pieces - safe) : 0;
  const extraCost = Number.isFinite(costPerPiece) ? extra * costPerPiece : 0;
  const extraMonths = row && row.soldPerMonth > 0 ? Math.round((extra / row.soldPerMonth) * 10) / 10 : null;
  const safeShare = useMemo(() => (pieces > 0 ? Math.min(100, Math.round((Math.min(safe, pieces) / pieces) * 100)) : 0), [pieces, safe]);

  const pickProduct = (id: string) => {
    setProductId(id);
    const next = rows.find((r) => r.productId === id);
    setPiecesText(next && next.safeToBuy > 0 ? String(next.safeToBuy) : "");
    setCostText(next && next.unitCost > 0 ? String(next.unitCost) : "");
    setReason(null);
    setError(null);
  };

  const save = async () => {
    setError(null);
    if (!row) return setError("Pick the product you bought.");
    if (!supplier.trim()) return setError("Type who you bought from (the supplier), then save again.");
    if (!Number.isFinite(pieces) || pieces <= 0) return setError("Type how many pieces you bought, like 500.");
    if (!Number.isFinite(costPerPiece) || costPerPiece < 0) return setError("Type the cost of one piece, like 11500.");
    if (extra > 0 && !reason) return setError(`You are buying ${pcs(extra)} more than you need. Pick why, or tap "Buy only ${pcs(safe)}".`);
    if (extra > 0 && !note.trim()) return setError("Type the reason for buying more, so it is on record.");
    setSaving(true);
    try {
      await stockBuyingApi.record({
        productId: row.productId, supplier: supplier.trim(), pieces, costPerPiece, boughtOn, arrived,
        extraReason: extra > 0 ? reason : null, extraNote: extra > 0 ? note.trim() : null
      });
      onSaved(extra > 0
        ? `Recorded ${pcs(pieces)} ${row.name}. ${pcs(extra)} are extra, and the reason is saved.`
        : `Recorded ${pcs(pieces)} ${row.name}.`);
    } catch (err) {
      setError((err as Error).message || "The buy was not saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const label = "text-sm font-semibold text-gray-800";
  const input = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-[#1F8FE0] focus:ring-2 focus:ring-[#1F8FE0]/20";

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="flex items-center gap-2 text-xl font-bold text-gray-900"><Box className="h-6 w-6 text-[#1F8FE0]" /> Record stock buy</h2>
          <button type="button" onClick={onClose} disabled={saving} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        <div className="space-y-3 px-6 py-5">
          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </div>
          )}
          <div className="grid items-center gap-x-4 gap-y-3 sm:grid-cols-[160px_1fr]">
            <span className={label}>Product <span className="text-rose-500">*</span></span>
            <select className={input} value={productId} onChange={(e) => pickProduct(e.target.value)}>
              {rows.map((r) => <option key={r.productId} value={r.productId}>{r.name}</option>)}
            </select>
            <span className={label}>Supplier <span className="text-rose-500">*</span></span>
            <input className={input} value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Who you bought from" maxLength={120} />
            <span className={label}>Pieces bought <span className="text-rose-500">*</span></span>
            <input className={input} inputMode="numeric" value={piecesText} onChange={(e) => setPiecesText(e.target.value)} placeholder="e.g. 500" />
            <span className={label}>Cost per piece <span className="text-rose-500">*</span></span>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">{currencySymbol()}</span>
              <input className={`${input} pl-8`} inputMode="decimal" value={costText} onChange={(e) => setCostText(e.target.value)} placeholder="e.g. 11500" />
            </div>
            <span className={label}>Total cost</span>
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm font-semibold text-gray-900">{money(total)}</div>
            <span className={label}>Date bought <span className="text-rose-500">*</span></span>
            <div className="relative">
              <input type="date" className={input} value={boughtOn} max={todayKey()} onChange={(e) => setBoughtOn(e.target.value)} />
              <CalendarDays className="pointer-events-none absolute right-3 top-1/2 hidden h-4 w-4 -translate-y-1/2 text-gray-400 sm:block" />
            </div>
            <span className={label}>Already arrived?</span>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={arrived} onChange={(e) => setArrived(e.target.checked)} className="h-4 w-4 rounded border-gray-300" />
              Yes, it is in the warehouse (otherwise it counts as on the way)
            </label>
          </div>

          {fund && total > 0 && boughtOn >= fund.startedOn && (() => {
            const fromFund = Math.min(total, Math.max(0, fund.balance));
            const fromProfit = total - fromFund;
            return fromProfit > 0 ? (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-800">
                <Layers className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Stock Fund has <b>{money(Math.max(0, fund.balance))}</b>. <b>{money(fromProfit)}</b> of this buy will come from profit.</span>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
                <Layers className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Paid from Stock Fund: <b>{money(fromFund)}</b>. The fund will have {money(fund.balance - fromFund)} left.</span>
              </div>
            );
          })()}

          {row && extra > 0 && (
            <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4">
              <div className="flex gap-3">
                <AlertTriangle className="mt-0.5 h-7 w-7 shrink-0 text-amber-500" />
                <div className="min-w-0">
                  <p className="text-lg font-bold text-amber-800">You are buying {pcs(extra)} more than you need</p>
                  <p className="mt-1 text-sm text-gray-800">
                    Safe to buy: {pcs(safe)} pcs (need {pcs(row.need)} − already have {pcs(row.alreadyHave)}). This extra {pcs(extra)} pcs puts{" "}
                    <b className="text-rose-700">{money(extraCost)}</b> of profit into stock.
                    {extraMonths !== null && <> At current sales it will take <b className="text-rose-700">{extraMonths} extra month{extraMonths === 1 ? "" : "s"}</b> to sell.</>}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex h-9 overflow-hidden rounded-lg text-sm font-bold text-white">
                {safe > 0 && <div className="flex items-center justify-center bg-emerald-500 px-2" style={{ width: `${safeShare}%` }}>Safe {pcs(Math.min(safe, pieces))}</div>}
                <div className="flex flex-1 items-center justify-center bg-amber-500 px-2">Extra {pcs(extra)}</div>
              </div>
            </div>
          )}

          {row && extra > 0 && (
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[160px_1fr]">
              <span className={label}>Why are you buying more? <span className="text-rose-500">*</span></span>
              <div className="space-y-2">
                {(Object.keys(EXTRA_REASON_LABEL) as ExtraReason[]).map((key) => (
                  <label key={key} className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name="extra-reason" checked={reason === key} onChange={() => setReason(key)} className="h-4 w-4" />
                    {EXTRA_REASON_LABEL[key]}
                  </label>
                ))}
              </div>
              <span className={label}>Reason <span className="text-rose-500">*</span></span>
              <textarea className={`${input} min-h-[72px]`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
                placeholder={`Type the reason for buying ${pcs(extra)} more than you need…`} />
            </div>
          )}
          {row && row.status === "overstocked" && extra === 0 && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">This product already has {row.monthsHeld} months of stock.</p>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-3 border-t border-gray-200 px-6 py-4">
          {extra > 0 && safe > 0 && (
            <button type="button" disabled={saving} onClick={() => { setPiecesText(String(safe)); setReason(null); setError(null); }}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50">
              Buy only {pcs(safe)}
            </button>
          )}
          <button type="button" disabled={saving} onClick={() => void save()}
            className="rounded-lg bg-[#1F8FE0] px-5 py-2 text-sm font-semibold text-white hover:bg-[#1a7cc4] disabled:opacity-60">
            {saving ? "Saving…" : Number.isFinite(pieces) && pieces > 0 ? `Record ${pcs(pieces)} pcs` : "Record buy"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
