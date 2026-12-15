// Win back or not (Bright, 15 Dec 2026): sort one failed or cancelled order into
// "we can win this customer back" or "we can't", with a reason from the list.
// "Can't" orders leave the Recovery queue; Closed Orders shows the split.
import { useState } from "react";
import { createPortal } from "react-dom";
import { Ban, HeartHandshake, Loader2, RotateCcw, X } from "lucide-react";
import { ordersApi } from "../lib/api";
import { WIN_BACK_CAN, WIN_BACK_CANNOT } from "../lib/win-back";

type Decision = "can_win" | "cannot_win";

type Props = {
  order: {
    id: string; customer: string; status: string; amountText: string; product: string;
    lastOutcome?: string | null; winBack?: Decision; winBackReason?: string; winBackNote?: string; winBackByName?: string; winBackAt?: string;
    /** Sorted from the reps' notes, not saved by a person yet. */
    suggestion?: { decision: Decision; reason: string; fromNote: string } | null;
  };
  onClose: () => void;
  onSaved: (row: any, message: string) => void;
};

const when = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" });
};

export default function WinBackModal({ order, onClose, onSaved }: Props) {
  const [decision, setDecision] = useState<Decision | null>(order.winBack ?? order.suggestion?.decision ?? null);
  const [reason, setReason] = useState<string>(order.winBackReason ?? order.suggestion?.reason ?? "");
  const [note, setNote] = useState<string>(order.winBackNote ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasons: readonly string[] = decision === "can_win" ? WIN_BACK_CAN : decision === "cannot_win" ? WIN_BACK_CANNOT : [];

  const pick = (d: Decision) => {
    setDecision(d);
    setError(null);
    const list: readonly string[] = d === "can_win" ? WIN_BACK_CAN : WIN_BACK_CANNOT;
    if (!list.includes(reason)) setReason("");
  };

  const save = async (clear = false) => {
    if (saving) return;
    if (!clear) {
      if (!decision) return setError("Pick \"Can win back\" or \"Can't win back\" first.");
      if (!reason) return setError("Pick the reason that fits best.");
      if (reason === "Other reason" && note.trim().length < 5) return setError("You picked \"Other reason\". Write the reason in the note box (at least 5 letters).");
    }
    setSaving(true); setError(null);
    try {
      const row = await ordersApi.winBack(order.id, clear ? { decision: null } : { decision, reason, note: note.trim() || null });
      onSaved(row, clear ? `Order ${order.id} is back to "not sorted yet".` : decision === "can_win" ? `Order ${order.id} marked: can win back.` : `Order ${order.id} marked: can't win back. It leaves the Recovery queue.`);
    } catch (e: any) {
      setError(e?.message || "Not saved. Check your internet and try again.");
    } finally { setSaving(false); }
  };

  const card = (d: Decision) => {
    const on = decision === d;
    const can = d === "can_win";
    const Icon = can ? HeartHandshake : Ban;
    return (
      <button
        type="button"
        onClick={() => pick(d)}
        className={`!min-h-0 flex flex-1 items-start gap-3 rounded-2xl border-2 p-4 text-left transition-all ${on
          ? can ? "border-emerald-500 bg-emerald-50 shadow-[0_0_0_4px_rgba(16,185,129,0.12)] dark:bg-emerald-500/10" : "border-rose-500 bg-rose-50 shadow-[0_0_0_4px_rgba(244,63,94,0.12)] dark:bg-rose-500/10"
          : "border-gray-200 bg-white hover:border-gray-300 dark:border-slate-700 dark:bg-slate-900"}`}
      >
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${can ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300" : "bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300"}`}><Icon className="h-5 w-5" /></span>
        <span className="min-w-0">
          <span className="block text-[15px] font-black text-gray-900 dark:text-slate-100">{can ? "Can win back" : "Can't win back"}</span>
          <span className="mt-0.5 block text-xs text-gray-500 dark:text-slate-400">{can ? "The customer may still buy. Keep them for Recovery to call." : "Stop chasing. Remove from the Recovery queue."}</span>
        </span>
      </button>
    );
  };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-slate-900/55 p-3 backdrop-blur-[3px] sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="w-full max-w-2xl overflow-hidden rounded-[24px] bg-white shadow-2xl ring-1 ring-black/5 dark:bg-slate-900">
        <div className="flex items-start gap-3 border-b border-gray-100 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[11px] font-bold uppercase tracking-widest text-gray-400">Win back or not · Order {order.id}</p>
            <h2 className="m-0 mt-0.5 text-lg font-black text-gray-900 dark:text-slate-100">{order.customer || "Customer"}</h2>
            <p className="m-0 mt-0.5 text-xs text-gray-500 dark:text-slate-400">
              <span className={`mr-1.5 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${order.status === "Failed" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-700"}`}>{order.status}</span>
              {order.product} · {order.amountText}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="!min-h-0 rounded-lg p-2 text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex flex-col gap-4 px-5 py-4">
          {order.lastOutcome && (
            <div className="rounded-xl bg-gray-50 px-3.5 py-2.5 text-xs text-gray-600 dark:bg-slate-800/60 dark:text-slate-300">
              <span className="font-bold text-gray-800 dark:text-slate-100">Last note on this order: </span>{order.lastOutcome}
            </div>
          )}

          {order.suggestion && (
            <div className="rounded-xl border border-dashed border-sky-300 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900 dark:border-sky-500/40 dark:bg-sky-500/10 dark:text-sky-200">
              <span className="font-bold">Sorted from the note </span>"{order.suggestion.fromNote}". Check it is right, change it if not, then tap Save to confirm.
            </div>
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row">{card("can_win")}{card("cannot_win")}</div>

          {decision && (
            <div>
              <p className="m-0 mb-2 text-xs font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">{decision === "can_win" ? "Why can we win them back?" : "Why can't we?"}</p>
              <div className="flex flex-wrap gap-2">
                {reasons.map((r) => {
                  const on = reason === r;
                  return (
                    <button key={r} type="button" onClick={() => { setReason(r); setError(null); }}
                      className={`!min-h-0 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${on
                        ? decision === "can_win" ? "border-emerald-500 bg-emerald-600 text-white" : "border-rose-500 bg-rose-600 text-white"
                        : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}>
                      {r}
                    </button>
                  );
                })}
              </div>
              <label className="mt-3 block">
                <span className="text-xs font-bold text-gray-600 dark:text-slate-300">Note {reason === "Other reason" ? <span className="text-red-600">(required)</span> : <span className="font-medium text-gray-400">(optional)</span>}</span>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500}
                  placeholder={decision === "can_win" ? "e.g. Back from Lagos on Monday, call after 4pm" : "e.g. Said she bought one at the market"}
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
              </label>
            </div>
          )}

          {order.winBack && order.winBackByName && (
            <p className="m-0 text-[11px] text-gray-400">Last sorted by {order.winBackByName}{when(order.winBackAt) ? `, ${when(order.winBackAt)}` : ""}.</p>
          )}

          {error && <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">{error}</div>}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-gray-100 px-5 py-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
          {order.winBack ? (
            <button type="button" disabled={saving} onClick={() => save(true)} className="!min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-800"><RotateCcw className="h-3.5 w-3.5" /> Set back to not sorted</button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" disabled={saving} onClick={onClose} className="!min-h-0 flex-1 rounded-lg border border-gray-200 px-4 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 sm:flex-none">Cancel</button>
            <button type="button" disabled={saving} onClick={() => save(false)} className={`!min-h-0 inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold text-white sm:flex-none ${decision === "cannot_win" ? "bg-rose-600 hover:bg-rose-700" : "bg-emerald-600 hover:bg-emerald-700"}`}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
