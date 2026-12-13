import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, Lock, RotateCcw, Truck, Unlock, Wallet } from "lucide-react";
import { waybillCostsApi, type WaybillCostFlag, type WaybillCostWeek, type WaybillCostWeekRow } from "../lib/api";
import { money } from "../lib/money-privacy";
import { WaybillCostsModal } from "./WaybillCostsModal";

/**
 * Waybill costs for the week (Bright, 13 Dec 2026). Every stock waybill sent
 * that week with its delivery / storekeeper / pickup fees, what the Manager
 * wallet paid toward it, and what is missing. The Manager ticks "all waybill
 * costs are logged" (refused while anything is missing), the Owner locks or
 * returns it. Shown on the Manager's Weekly Reports and the Owner's approval
 * page. It loads its own data.
 */

const FLAG: Record<WaybillCostFlag, { text: string; tone: string }> = {
  no_delivery_fee: { text: "No delivery fee", tone: "bg-rose-50 text-rose-700" },
  wallet_no_cost: { text: "Wallet paid, no cost logged", tone: "bg-rose-50 text-rose-700" },
  wallet_over_cost: { text: "Wallet paid more than logged", tone: "bg-amber-50 text-amber-800" },
  zero_fee: { text: "₦0 fee", tone: "bg-gray-100 text-gray-600" }
};
const STATUS: Record<WaybillCostWeek["status"], { text: string; tone: string }> = {
  open: { text: "Waiting for the Manager's check", tone: "bg-amber-50 text-amber-700 ring-amber-200" },
  returned: { text: "Returned to the Manager", tone: "bg-rose-50 text-rose-700 ring-rose-200" },
  checked: { text: "Checked · waiting for the Owner", tone: "bg-sky-50 text-sky-700 ring-sky-200" },
  locked: { text: "Locked", tone: "bg-emerald-50 text-emerald-700 ring-emerald-200" }
};
const day = (k: string) => new Date(`${k}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const KIND_LABEL = { delivery: "Delivery", storekeeper: "Storekeeper", pickup: "Pickup", other: "Other" } as const;

export default function WaybillCostsWeekCard({ weekStart }: { weekStart: string }) {
  const [week, setWeek] = useState<WaybillCostWeek | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(true);
  const [editing, setEditing] = useState<WaybillCostWeekRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    waybillCostsApi.week(weekStart).then(setWeek).catch((err: Error) => setError(err.message || "Waybill costs did not load."));
  }, [weekStart]);
  useEffect(load, [load]);

  const rows = useMemo(() => (week?.waybills ?? []).filter((w) => !onlyIssues || w.flags.some((f) => f !== "zero_fee")), [week, onlyIssues]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(null);
    try { await fn(); setMessage(done); setNote(""); load(); }
    catch (err) { setError((err as Error).message || "That did not save. Try again."); }
    finally { setBusy(false); }
  };

  if (!week && !error) return <section className="rounded-2xl border border-gray-200 bg-white p-5 text-sm text-gray-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading waybill costs…</section>;
  if (week && !week.applies) return null;
  const st = week ? STATUS[week.status] : null;
  const issues = week ? week.waybills.filter((w) => w.flags.some((f) => f !== "zero_fee")).length + week.unlinkedWallet.length : 0;

  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start gap-3 border-b border-gray-100 p-4 dark:border-slate-800">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md"><Truck className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-[16px] font-black text-gray-900 dark:text-slate-50">Waybill costs · {week ? `${day(week.weekStart)} – ${day(week.weekEnd)}` : ""}</h3>
            {st && <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-bold ring-1 ring-inset ${st.tone}`}>{st.text}</span>}
          </div>
          <p className="m-0 mt-0.5 text-[12.5px] text-gray-500">Every stock waybill sent this week with its own fees. Check nothing is missing before the week is closed.</p>
        </div>
      </div>
      {error && <div className="mx-4 mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-800">{error}</div>}
      {message && !error && <div className="mx-4 mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] font-semibold text-emerald-800">{message}</div>}
      {week && (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            <Fig label="Waybills sent" value={String(week.waybills.length)} />
            <Fig label="Costs logged" value={money(week.total)} />
            <Fig label="Paid from wallet" value={money(week.walletPaid)} />
            <Fig label="Missing delivery fee" value={String(week.missing)} warn={week.missing > 0} />
            <Fig label="To fix before checking" value={String(week.blocking)} warn={week.blocking > 0} />
          </div>

          {week.byProduct.length > 0 && (
            <div className="rounded-xl border border-gray-100 p-3 dark:border-slate-800">
              <b className="text-[13px] text-gray-900 dark:text-slate-50">Waybill cost by product</b>
              <span className="ml-2 text-[11.5px] text-gray-500">shared by pieces across main products · booked in Expenses</span>
              <div className="mt-2 flex flex-wrap gap-2">
                {week.byProduct.map((p) => <span key={p.productId} className="rounded-lg bg-blue-50 px-2.5 py-1 text-[12.5px] font-semibold text-blue-900">{p.productName}: <b>{money(p.amount)}</b> <span className="font-normal text-blue-700">({p.pieces} pcs)</span></span>)}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 text-[11.5px] text-gray-500">
                {(Object.keys(KIND_LABEL) as Array<keyof typeof KIND_LABEL>).filter((k) => week.byKind[k] > 0).map((k) => <span key={k}>{KIND_LABEL[k]}: <b className="text-gray-700">{money(week.byKind[k])}</b></span>)}
              </div>
            </div>
          )}

          {week.unlinkedWallet.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-900">
              <b className="flex items-center gap-1.5"><Wallet className="h-4 w-4" />{week.unlinkedWallet.length} wallet waybill payment{week.unlinkedWallet.length === 1 ? " names" : "s name"} no waybill</b>
              {week.unlinkedWallet.map((t) => <span key={t.txnId} className="block">{money(t.amount)} · {t.description || "waybill"} · {t.byName}</span>)}
              <span className="mt-1 block text-[11.5px]">Edit each one in Manager Funds and pick the waybill it paid.</span>
            </div>
          )}

          <div>
            <button type="button" onClick={() => setOpen(!open)} className="!min-h-0 flex w-full items-center justify-between rounded-xl bg-gray-50 px-3 py-2 text-left text-[13px] font-bold text-gray-800 dark:bg-slate-800 dark:text-slate-100">
              <span>{issues > 0 ? <><AlertTriangle className="mr-1.5 inline h-4 w-4 text-amber-600" />{issues} to look at</> : <><CheckCircle2 className="mr-1.5 inline h-4 w-4 text-emerald-600" />Nothing missing</>} · see all {week.waybills.length} waybills</span>
              <ChevronDown className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
            </button>
            {open && (
              <div className="mt-2">
                <label className="mb-2 flex items-center gap-2 text-[12.5px] text-gray-600"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />Only the ones to look at</label>
                <div className="space-y-2">
                  {rows.length === 0 && <p className="m-0 py-4 text-center text-[12.5px] text-gray-500">Nothing here.</p>}
                  {rows.map((w) => (
                    <div key={w.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-100 p-3 dark:border-slate-800">
                      <div className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <b className="text-[13px] text-gray-900 dark:text-slate-50">{w.id}</b>
                          <span className="text-[12px] text-gray-500">{day(w.sentOn)} · {w.route}</span>
                          {w.flags.map((f) => <span key={f} className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold ${FLAG[f].tone}`}>{FLAG[f].text}</span>)}
                        </span>
                        <span className="block truncate text-[12px] text-gray-500">{w.products.map((p) => `${p.quantity} ${p.productName}${p.share ? ` (${money(p.share)})` : ""}`).join(", ")}</span>
                        <span className="block text-[12px] text-gray-600">
                          {w.costs.length ? w.costs.map((c) => `${KIND_LABEL[c.kind]} ${money(c.amount)}${c.note ? ` (${c.note})` : ""}`).join(" · ") : "No costs logged"}
                          {w.walletPaid > 0 && <> · <b>wallet {money(w.walletPaid)}</b></>}
                        </span>
                      </div>
                      <b className="text-[14px] text-gray-900 dark:text-slate-50">{money(w.total)}</b>
                      {week.canLog && week.status !== "locked" && <button type="button" onClick={() => setEditing(w)} className="!min-h-0 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-[12px] font-bold text-blue-700">Costs</button>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {week.ownerNote && week.status === "returned" && <div className="rounded-xl bg-rose-50 px-3 py-2 text-[12.5px] text-rose-800"><b>Owner's note:</b> {week.ownerNote}</div>}
          {week.checkedByName && week.status !== "open" && <p className="m-0 text-[12px] text-gray-500">Checked by {week.checkedByName}{week.checkNote ? `: "${week.checkNote}"` : ""}{week.lockedByName && week.status === "locked" ? ` · locked by ${week.lockedByName}` : ""}</p>}

          <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3 dark:border-slate-800">
            {week.status !== "locked" && (week.canCheck || week.canDecide) && <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional; needed to return)" className="h-10 min-w-[14rem] flex-1 rounded-xl border border-gray-200 px-3 text-[13px] dark:border-slate-700 dark:bg-slate-900" />}
            {week.canCheck && (week.status === "open" || week.status === "returned") && (
              <button type="button" disabled={busy || !week.ended} onClick={() => act(() => waybillCostsApi.check(week.weekStart, note || null), "Checked: all waybill costs are logged. The Owner can now lock the week.")}
                className="!min-h-0 inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-[13px] font-bold text-white disabled:opacity-50" title={!week.ended ? "The week is not over yet" : week.blocking ? "Fix the flagged ones first" : ""}>
                <CheckCircle2 className="h-4 w-4" />All waybill costs are logged
              </button>
            )}
            {week.canDecide && week.status === "checked" && (
              <>
                <button type="button" disabled={busy} onClick={() => act(() => waybillCostsApi.decide(week.weekStart, "lock", note || null), "Week locked. Its waybill costs can no longer change.")} className="!min-h-0 inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-[13px] font-bold text-white"><Lock className="h-4 w-4" />Lock week</button>
                <button type="button" disabled={busy} onClick={() => act(() => waybillCostsApi.decide(week.weekStart, "return", note || null), "Returned to the Manager.")} className="!min-h-0 inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 text-[13px] font-bold text-rose-700"><RotateCcw className="h-4 w-4" />Return to Manager</button>
              </>
            )}
            {week.canDecide && week.status === "locked" && <button type="button" disabled={busy} onClick={() => act(() => waybillCostsApi.decide(week.weekStart, "reopen", note || null), "Week reopened.")} className="!min-h-0 inline-flex h-10 items-center gap-1.5 rounded-xl border border-gray-200 px-4 text-[13px] font-bold text-gray-700"><Unlock className="h-4 w-4" />Reopen</button>}
          </div>
        </div>
      )}
      {editing && (
        <WaybillCostsModal waybill={{ id: editing.id, label: editing.route, products: editing.products.map((p) => `${p.quantity} × ${p.productName}`).join(", ") }}
          onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); setMessage(m); load(); }} />
      )}
    </section>
  );
}

function Fig({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className={`rounded-xl border p-2.5 ${warn ? "border-rose-200 bg-rose-50" : "border-gray-100 dark:border-slate-800"}`}>
      <span className="block text-[11px] font-bold text-gray-500">{label}</span>
      <b className={`text-[17px] ${warn ? "text-rose-700" : "text-gray-900 dark:text-slate-50"}`}>{value}</b>
    </div>
  );
}
