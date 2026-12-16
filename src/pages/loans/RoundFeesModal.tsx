import { money } from "../../lib/money-privacy";
import type { LoanEntry, LoanFeeLine } from "../../lib/api";
import { btnGhost, IconTruck, Modal, pcs, shortDay } from "./loan-ui";

// A round's waybill fees, waybill by waybill (Bright, 16 Dec 2026: "Waybills 1 ·
// fees ₦47,334, if I click on it give me a detailed breakdown").

const KIND: Record<string, { label: string; color: string }> = {
  delivery: { label: "Delivery fee", color: "#7c3aed" },
  storekeeper: { label: "Storekeeper fee", color: "#0ea5e9" },
  pickup: { label: "Pickup fee", color: "#f59e0b" },
  other: { label: "Other cost", color: "#64748b" }
};
const place = (label: string) => { const p = label.split(" · "); return p.length > 1 ? p[p.length - 1] : label; };

function WaybillCard({ line, roundTotal }: { line: LoanFeeLine; roundTotal: number }) {
  const shared = line.waybillFee > 0 && Math.abs(line.waybillFee - line.loanFee) >= 1;
  const sharePct = roundTotal > 0 ? Math.round((line.loanFee / roundTotal) * 100) : 0;
  const partsTotal = line.parts.reduce((t, p) => t + p.amount, 0);
  const main = line.products.filter((p) => p.main);
  const addOns = line.products.filter((p) => !p.main);
  return (
    <div className="overflow-hidden rounded-2xl border border-gray-100 dark:border-slate-800">
      <div className="flex flex-wrap items-start gap-3 bg-gray-50/70 px-4 py-3 dark:bg-slate-800/40">
        <span className={`rounded-lg px-2 py-0.5 text-[10.5px] font-black uppercase tracking-wide ${line.leg === "first" ? "bg-violet-100 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300" : "bg-sky-100 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300"}`}>
          {line.leg === "first" ? "From your store" : "Sent on"}
        </span>
        <div className="min-w-[180px] flex-1">
          <b className="block text-[14.5px] text-gray-900 dark:text-slate-50">{place(line.from)} → {place(line.to)}</b>
          <span className="block text-[11.5px] text-gray-500">{line.waybillId} · sent {shortDay(line.sentOn)}{line.receivedOn ? ` · arrived ${shortDay(line.receivedOn)}` : " · on the road"}</span>
        </div>
        <div className="text-right">
          <b className="block text-[17px] font-black text-gray-900 dark:text-slate-50">{money(line.loanFee)}</b>
          <span className="block text-[11px] text-gray-500">{sharePct}% of this round's fees</span>
        </div>
      </div>
      <div className="grid gap-4 px-4 py-3 md:grid-cols-2">
        <div>
          <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-gray-400">What the waybill cost</span>
          {line.parts.length > 0 ? (
            <ul className="m-0 list-none space-y-1.5 p-0">
              {line.parts.map((p) => {
                const k = KIND[p.kind] ?? KIND.other;
                return (
                  <li key={p.kind} className="flex items-start gap-2 text-[12.5px]">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: k.color }} />
                    <span className="min-w-0 flex-1">
                      <b className="text-gray-800 dark:text-slate-200">{k.label}</b>
                      <span className={`block text-[11.5px] ${p.paidBy ? "text-gray-500" : "font-bold text-rose-600"}`}>{p.paidBy ? `Paid from ${p.paidBy}` : "No payer picked"}{p.note ? ` · ${p.note}` : ""}</span>
                    </span>
                    <b className="text-gray-900 dark:text-slate-50">{money(p.amount)}</b>
                  </li>
                );
              })}
              <li className="flex justify-between border-t border-dashed border-gray-200 pt-1.5 text-[12.5px] dark:border-slate-700">
                <span className="font-bold text-gray-600 dark:text-slate-300">Waybill total</span><b>{money(line.waybillFee || partsTotal)}</b>
              </li>
            </ul>
          ) : line.waybillFee <= 0 ? (
            <p className="m-0 rounded-xl bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><b>Costs not logged yet.</b> They're entered when this waybill is marked received, and show here after that.</p>
          ) : (
            <p className="m-0 text-[12.5px] text-gray-600 dark:text-slate-300">One fee of <b>{money(line.waybillFee)}</b>. This waybill was saved before costs were split into delivery, storekeeper and pickup, so there's no breakdown or payer.</p>
          )}
        </div>
        <div>
          <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-gray-400">This loan's part</span>
          <p className="m-0 text-[12.5px] text-gray-700 dark:text-slate-300">
            {line.waybillFee <= 0 && !line.parts.length ? <>Carries <b>{pcs(line.loanPieces)}</b> loan pieces. Its fee is added to the round once logged.</> : shared
              ? <>The waybill carried <b>{pcs(line.onBoardPieces)}</b> main pieces; <b>{pcs(line.loanPieces)}</b> were loan stock, so the loan carries <b>{money(line.loanFee)}</b> of the {money(line.waybillFee)}.</>
              : <>All <b>{pcs(line.loanPieces)}</b> main pieces on it were loan stock, so the loan carries the whole <b>{money(line.loanFee)}</b>.</>}
            {line.loanPieces > 0 && line.loanFee > 0 && <> That's <b>{money(line.loanFee / line.loanPieces)}</b> a piece.</>}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {main.map((p) => <span key={p.productName} className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-bold text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">{p.pieces}× {p.productName}</span>)}
            {addOns.map((p) => <span key={p.productName} className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500 dark:bg-slate-800">+{p.pieces} {p.productName} · no fee</span>)}
          </div>
        </div>
      </div>
    </div>
  );
}

export function RoundFeesModal({ entry, round, onClose }: { entry: LoanEntry; round: number; onClose: () => void }) {
  const fr = entry.feeRounds?.find((r) => r.round === round);
  const lines = fr?.lines ?? [];
  const total = fr?.total ?? entry.summary.rounds.find((r) => r.round === round)?.fees ?? 0;
  const first = lines.filter((l) => l.leg === "first").reduce((t, l) => t + l.loanFee, 0);
  const onward = lines.filter((l) => l.leg === "onward").reduce((t, l) => t + l.loanFee, 0);
  const pieces = entry.summary.rounds.find((r) => r.round === round)?.pieces ?? 0;
  const byKind = new Map<string, number>();
  const byPayer = new Map<string, number>();
  for (const l of lines) {
    const ratio = l.waybillFee > 0 ? l.loanFee / l.waybillFee : 1;
    if (!l.parts.length && l.loanFee <= 0) continue;
    if (!l.parts.length) { byKind.set("single", (byKind.get("single") ?? 0) + l.loanFee); byPayer.set("Not recorded (older waybill)", (byPayer.get("Not recorded (older waybill)") ?? 0) + l.loanFee); continue; }
    for (const p of l.parts) {
      byKind.set(p.kind, (byKind.get(p.kind) ?? 0) + p.amount * ratio);
      const who = p.paidBy ?? "No payer picked";
      byPayer.set(who, (byPayer.get(who) ?? 0) + p.amount * ratio);
    }
  }
  const kinds = [...byKind.entries()].sort((a, b) => b[1] - a[1]);
  const payers = [...byPayer.entries()].sort((a, b) => b[1] - a[1]);
  return (
    <Modal title={`Round ${round}: waybill fees`} icon={IconTruck} onClose={onClose} wide
      sub={`Every waybill that moved this round's loan stock, what it cost, and the part this loan carries.`}
      footer={<button type="button" className={btnGhost} onClick={onClose}>Close</button>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 p-4 text-white shadow-md">
          <span className="text-[11px] font-black uppercase tracking-wide opacity-80">Fees this round</span>
          <b className="mt-1 block text-[26px] font-black leading-none">{money(total)}</b>
          <span className="mt-1 block text-[11.5px] opacity-90">{lines.length} waybill{lines.length === 1 ? "" : "s"}{pieces > 0 ? ` · ${money(total / pieces)} a piece over ${pcs(pieces)}` : ""}</span>
        </div>
        <div className="rounded-2xl border border-gray-100 p-4 dark:border-slate-800">
          <span className="text-[11px] font-black uppercase tracking-wide text-gray-400">Where it went</span>
          <div className="mt-2 space-y-1 text-[12.5px]">
            <div className="flex justify-between"><span>From your store</span><b>{money(first)}</b></div>
            <div className="flex justify-between"><span>Sent on between hubs</span><b>{money(onward)}</b></div>
          </div>
          {total > 0 && <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="bg-violet-600" style={{ width: `${(first / total) * 100}%` }} /><span className="bg-sky-500" style={{ width: `${(onward / total) * 100}%` }} /></div>}
        </div>
        <div className="rounded-2xl border border-gray-100 p-4 dark:border-slate-800">
          <span className="text-[11px] font-black uppercase tracking-wide text-gray-400">What it was for</span>
          <div className="mt-2 space-y-1 text-[12.5px]">
            {kinds.length === 0 && <span className="text-gray-500">No fees recorded.</span>}
            {kinds.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: (KIND[k] ?? KIND.other).color }} />{k === "single" ? "One fee (not split)" : (KIND[k] ?? KIND.other).label}</span><b>{money(v)}</b>
              </div>
            ))}
          </div>
        </div>
      </div>

      {payers.length > 0 && (
        <div className="mt-3 rounded-2xl border border-gray-100 p-4 dark:border-slate-800">
          <span className="text-[11px] font-black uppercase tracking-wide text-gray-400">Who paid (this loan's part)</span>
          <div className="mt-2 space-y-2">
            {payers.map(([who, v]) => (
              <div key={who}>
                <div className="flex justify-between text-[12.5px]"><span className={who === "No payer picked" ? "font-bold text-rose-600" : "text-gray-700 dark:text-slate-300"}>{who}</span><b>{money(v)}</b></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className={`block h-full ${who === "No payer picked" ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${total > 0 ? Math.min(100, (v / total) * 100) : 0}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4 space-y-3">
        {lines.length === 0
          ? <p className="m-0 rounded-xl bg-gray-50 p-4 text-[13px] text-gray-600 dark:bg-slate-800/50">No waybill fees for this round yet. Refresh the page once the server update is out.</p>
          : lines.map((l) => <WaybillCard key={l.waybillId} line={l} roundTotal={total} />)}
      </div>
      <p className="m-0 mt-3 text-[11.5px] text-gray-500">A waybill's fee is shared over the main products on it by pieces; hooks, glue and gifts carry none. When a hub sends loan stock on, that waybill's fee for the loan pieces is added here too.</p>
    </Modal>
  );
}
