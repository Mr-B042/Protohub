import { useEffect, useMemo, useState } from "react";
import { Check, Search } from "lucide-react";
import { loansApi, type LoanEntry, type LoanWaybillOption } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { btnGhost, btnPrimary, ErrorCard, IconTruck, input, Modal, pcs, shortDay } from "./loan-ui";
import { useProblemPopup } from "../../lib/problem-popup";

// Tick the waybills a loan filled. A waybill can sit on one loan only, so loan
// stock is never mixed with old stock or counted for two loans.

export function TickWaybillsModal({ entry, onClose, onSaved }: { entry: LoanEntry; onClose: () => void; onSaved: (message: string) => void }) {
  const lastRound = entry.waybills.reduce((m, w) => Math.max(m, w.round), 0);
  const [options, setOptions] = useState<LoanWaybillOption[] | null>(null);
  const [days, setDays] = useState(60);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [state, setState] = useState("all");
  const [round, setRound] = useState(Math.max(1, lastRound));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  useProblemPopup(error);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setOptions(null); setLoadError(null);
    loansApi.waybillOptions(days).then((r) => setOptions(r.waybills)).catch((err: Error) => setLoadError(err.message || "Waybills did not load. Check your connection."));
  }, [days]);

  const states = useMemo(() => [...new Set((options ?? []).map((o) => o.state).filter(Boolean))].sort(), [options]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (options ?? []).filter((o) => !o.tickedTo || o.tickedTo.loanId === entry.loan.id)
      .filter((o) => state === "all" || o.state === state)
      .filter((o) => !q || [o.id, o.agentName, o.hubName, o.state, ...o.products.map((p) => p.productName)].join(" ").toLowerCase().includes(q));
  }, [options, search, state, entry.loan.id]);
  const onOtherLoans = (options ?? []).filter((o) => o.tickedTo && o.tickedTo.loanId !== entry.loan.id).length;
  const chosen = (options ?? []).filter((o) => picked.has(o.id));
  // Priced at this loan's own product costs where set, else the system cost.
  // Priced at this loan's own cost for the chosen round where set, else the system cost.
  const loanCost = new Map(entry.products.filter((p) => p.loanCost !== null).map((p) => [`${p.round}:${p.productId}`, p.loanCost!]));
  const priced = (o: LoanWaybillOption) => Math.round(o.products.reduce((s, p) => s + p.pieces * (loanCost.get(`${round}:${p.productId}`) ?? p.unitCost), 0));
  const chosenCost = chosen.reduce((s, o) => s + priced(o) + o.fee, 0);
  const leftAfter = entry.summary.loanLeft - chosenCost;

  const toggle = (id: string) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const save = async () => {
    if (picked.size === 0) return setError("Tick at least one waybill.");
    setSaving(true); setError(null);
    try {
      await loansApi.tick(entry.loan.id, [...picked], round);
      onSaved(`${picked.size} waybill${picked.size === 1 ? "" : "s"} ticked to round ${round}.`);
    } catch (err) { setError((err as Error).message || "The waybills were not ticked. Try again."); }
    finally { setSaving(false); }
  };

  return (
    <Modal title="Tick the waybills this loan filled" icon={IconTruck} busy={saving} onClose={onClose} wide
      sub={<>Tick only the waybills that brought loan stock from your store. When a hub (e.g. Abuja) sends it on, the page follows it there by itself. {onOtherLoans > 0 && <>{onOtherLoans} waybill{onOtherLoans === 1 ? " is" : "s are"} already on another loan and hidden.</>}</>}
      footer={<>
        <span className="mr-auto text-[12.5px] text-gray-600">
          <b className="text-gray-900">{picked.size}</b> ticked · stock + waybill fees <b className="text-gray-900">{money(chosenCost)}</b>
          {round === 1 && <> · loan money left after this: <b className={leftAfter < 0 ? "text-rose-700" : "text-emerald-700"}>{leftAfter < 0 ? `${money(-leftAfter)} over the loan` : money(leftAfter)}</b></>}
        </span>
        <button type="button" className={btnGhost} onClick={onClose} disabled={saving}>Cancel</button>
        <button type="button" className={btnPrimary} onClick={save} disabled={saving || picked.size === 0}>{saving ? "Ticking…" : `Tick to round ${round}`}</button>
      </>}>
      {error && <ErrorCard>{error}</ErrorCard>}
      <div className="mb-4 grid gap-3 md:grid-cols-[1fr_auto]">
        <div className="rounded-2xl border border-violet-100 bg-violet-50/50 p-3">
          <b className="block text-[13px] text-gray-900">Which round is this stock?</b>
          <p className="m-0 mb-2 text-[11.5px] text-gray-600">Round 1 = bought with the loan. Round 2, 3… = restocked with money the loan stock already made.</p>
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: Math.min(12, Math.max(3, lastRound + 1)) }, (_, i) => i + 1).map((n) => (
              <button key={n} type="button" onClick={() => setRound(n)}
                className={`!min-h-0 h-9 rounded-xl px-3.5 text-[13px] font-bold transition ${round === n ? "bg-violet-600 text-white shadow-sm" : "border border-gray-200 bg-white text-gray-700 hover:border-violet-300"}`}>
                Round {n}{n === lastRound + 1 && lastRound > 0 ? " (new)" : ""}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2 md:w-64">
          <span className="relative"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-gray-400" />
            <input className={`${input} pl-9`} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Waybill, agent, product" /></span>
          <div className="grid grid-cols-2 gap-2">
            <select className={input} value={state} onChange={(e) => setState(e.target.value)}>
              <option value="all">All states</option>
              {states.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select className={input} value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[30, 60, 90, 180].map((d) => <option key={d} value={d}>Last {d} days</option>)}
            </select>
          </div>
        </div>
      </div>

      {loadError && <ErrorCard>{loadError}</ErrorCard>}
      {!options && !loadError && <p className="m-0 animate-pulse py-10 text-center text-[13px] text-gray-500">Loading waybills…</p>}
      {options && rows.length === 0 && <p className="m-0 py-10 text-center text-[13px] text-gray-500">No waybills to an agent match. Try a longer period or another state.</p>}
      <div className="space-y-2">
        {rows.map((o) => {
          const mine = o.tickedTo?.loanId === entry.loan.id;
          const on = picked.has(o.id);
          // Hub-to-hub: loan stock follows it by itself, so it can't be ticked.
          const relayed = o.fromAgent && !mine;
          return (
            <button key={o.id} type="button" disabled={mine || relayed} onClick={() => toggle(o.id)}
              className={`!min-h-0 flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition ${relayed ? "cursor-not-allowed border-gray-100 bg-gray-50 opacity-70" : mine ? "cursor-default border-emerald-200 bg-emerald-50/50" : on ? "border-violet-400 bg-violet-50 ring-2 ring-violet-100" : "border-gray-200 bg-white hover:border-violet-200"}`}>
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 ${mine ? "border-emerald-500 bg-emerald-500 text-white" : on ? "border-violet-600 bg-violet-600 text-white" : "border-gray-300"}`}>{(on || mine) && <Check className="h-4 w-4" />}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <b className="text-[13.5px] text-gray-900">{o.agentName}{o.hubName ? ` · ${o.hubName}` : ""}</b>
                  <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-bold text-gray-600">{o.state || "No state"}</span>
                  <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold ${o.status === "Received" ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700"}`}>{o.status === "Received" ? `Received ${shortDay(o.receivedOn)}` : "On the way"}</span>
                  {o.fromAgent && <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-700" title="Loan stock follows hub-to-hub waybills by itself">From another agent: followed by itself</span>}
                  {mine && <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-700">On this loan · round {o.tickedTo!.round}</span>}
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-gray-500">{o.id} · sent {shortDay(o.dispatchedOn)} from {o.from || "store"} · {o.products.map((p) => `${pcs(p.pieces)} ${p.productName}`).join(", ")}</span>
              </span>
              <span className="shrink-0 text-right">
                <b className="block text-[13.5px] text-gray-900">{money(priced(o))}</b>
                <span className="block text-[11.5px] text-gray-500">{pcs(o.pieces)} pcs{o.fee > 0 ? ` · fee ${money(o.fee)}` : ""}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
