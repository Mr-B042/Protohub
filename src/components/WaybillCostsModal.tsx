import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle, Building2, Check, CheckCircle2, ChevronRight, Gift, Info, Landmark, Loader2, PackageOpen, Plus, Sparkles, Truck, Users, Wallet, Warehouse, X
} from "lucide-react";
import { waybillCostsApi, type WaybillCostDetail, type WaybillCostKind, type WaybillCostPayer } from "../lib/api";
import { money } from "../lib/money-privacy";
import { popProblem } from "../lib/problem-popup";

// Costs on one waybill (Bright, 13–14 Dec 2026). Logged by the Inventory
// Manager when the waybill is received: the delivery fee (required) and any
// storekeeper / pickup / other cost, each with WHO PAID it: the Manager expense
// wallet, an agent (taken off their remittance), the Owerri office or the
// company account. The server shares the total across the waybill's main
// products by piece count (free gifts carry none) and books it in Expenses.

type Icon = ComponentType<{ className?: string }>;
const KINDS: Array<{ kind: WaybillCostKind; label: string; hint: string; icon: Icon; tone: string }> = [
  { kind: "delivery", label: "Delivery fee", hint: "What it cost to send, even if an agent or our rider paid", icon: Truck, tone: "#2563eb" },
  { kind: "storekeeper", label: "Storekeeper fee", hint: "Paid to the store or park keeper", icon: Warehouse, tone: "#7c3aed" },
  { kind: "pickup", label: "Pickup fee", hint: "Paid to collect it at the park", icon: PackageOpen, tone: "#0891b2" },
  { kind: "other", label: "Other cost", hint: "Anything else for this waybill", icon: Plus, tone: "#64748b" }
];
const PAYERS: Array<{ id: WaybillCostPayer; label: string; sub: string; icon: Icon; tone: string }> = [
  { id: "manager_wallet", label: "Manager expense wallet", sub: "Onyin paid it", icon: Wallet, tone: "#7c3aed" },
  { id: "agent", label: "Agent paid", sub: "Take it off their remittance", icon: Users, tone: "#d97706" },
  { id: "office", label: "Owerri office", sub: "Paid from the office", icon: Building2, tone: "#0891b2" },
  { id: "company", label: "Company account", sub: "Owner / bank transfer", icon: Landmark, tone: "#059669" }
];
const parse = (t: string) => { const c = t.replace(/[^\d.]/g, ""); return c ? Number(c) : NaN; };

type Line = { open: boolean; amount: string; note: string; paidBy: WaybillCostPayer | null; agentId: string | null };
const blank = (open: boolean): Line => ({ open, amount: "", note: "", paidBy: null, agentId: null });

/** Same rule as the server: main products by piece count, whole naira. */
function shareByPieces(products: Array<{ productId: string; quantity: number; main: boolean }>, total: number) {
  const bearers = products.some((p) => p.main) ? products.filter((p) => p.main) : products;
  const pieces = bearers.reduce((s, p) => s + p.quantity, 0);
  const whole = Math.round(Math.max(0, total));
  const out = new Map<string, number>();
  if (!pieces || whole <= 0) return out;
  const raw = bearers.map((p) => ({ id: p.productId, exact: (whole * p.quantity) / pieces, amount: Math.floor((whole * p.quantity) / pieces) }));
  let left = whole - raw.reduce((s, r) => s + r.amount, 0);
  for (const r of [...raw].sort((a, b) => (b.exact % 1) - (a.exact % 1))) { if (left <= 0) break; r.amount += 1; left -= 1; }
  for (const r of raw) out.set(r.id, r.amount);
  return out;
}

const STYLE = `
@keyframes wbc-in { from { opacity: 0; transform: translateY(14px) scale(.97) } to { opacity: 1; transform: none } }
@keyframes wbc-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes wbc-pop { 0% { transform: scale(.9); opacity: 0 } 60% { transform: scale(1.03); opacity: 1 } 100% { transform: scale(1) } }
.wbc-backdrop { animation: wbc-fade .18s ease-out both }
.wbc-panel { animation: wbc-in .28s cubic-bezier(.2,.8,.2,1) both }
.wbc-card { animation: wbc-in .3s cubic-bezier(.2,.8,.2,1) both }
.wbc-pop { animation: wbc-pop .25s ease-out both }
.wbc-collapse { display: grid; grid-template-rows: 0fr; transition: grid-template-rows .28s ease, opacity .2s ease; opacity: 0 }
.wbc-collapse.open { grid-template-rows: 1fr; opacity: 1 }
.wbc-collapse > div { overflow: hidden }
`;

export function WaybillCostsModal({ waybill, mode = "edit", onClose, onSaved }: {
  waybill: { id: string; label: string; products: string };
  /** receive = logged on arrival: the next step marks it received. */
  mode?: "edit" | "receive";
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [detail, setDetail] = useState<WaybillCostDetail | null>(null);
  const [lines, setLines] = useState<Record<WaybillCostKind, Line>>({ delivery: blank(true), storekeeper: blank(false), pickup: blank(false), other: blank(false) });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Blocks a second tap at once; `saving` greys the button one render later (double save, 15 Dec 2026).
  const savingRef = useRef(false);

  useEffect(() => {
    waybillCostsApi.get(waybill.id).then((r) => {
      setDetail(r);
      const next = { delivery: blank(true), storekeeper: blank(false), pickup: blank(false), other: blank(false) } as Record<WaybillCostKind, Line>;
      for (const c of r.costs) next[c.kind] = { open: true, amount: String(c.amount), note: c.note ?? "", paidBy: c.paidBy, agentId: c.paidByAgentId };
      setLines(next);
    }).catch((err: Error) => setError(err.message || "The costs did not load. Check your connection."));
  }, [waybill.id]);

  const set = (kind: WaybillCostKind, patch: Partial<Line>) => setLines((prev) => ({ ...prev, [kind]: { ...prev[kind], ...patch } }));
  const amountOf = (k: WaybillCostKind) => { const n = parse(lines[k].amount); return lines[k].open && Number.isFinite(n) ? n : 0; };
  const total = KINDS.reduce((s, k) => s + amountOf(k.kind), 0);
  const products = detail?.waybill.products ?? [];
  const shares = useMemo(() => shareByPieces(products, total), [products, total]);
  const byPayer = PAYERS.map((p) => ({ ...p, amount: KINDS.reduce((s, k) => s + (lines[k.kind].paidBy === p.id ? amountOf(k.kind) : 0), 0) })).filter((p) => p.amount > 0);
  const fromWallet = byPayer.find((p) => p.id === "manager_wallet")?.amount ?? 0;
  const walletPaid = (detail?.wallet ?? []).reduce((s, w) => s + w.amount, 0);
  const agents = [detail?.waybill.fromAgent ? { ...detail.waybill.fromAgent, role: "Sending agent" } : null, detail?.waybill.toAgent ? { ...detail.waybill.toAgent, role: "Receiving agent" } : null].filter(Boolean) as Array<{ id: string; name: string; role: string }>;
  const locked = detail?.waybill.locked ?? false;
  // Sent before 13 Dec, landed after: its delivery fee was paid and booked when it was sent.
  const carryOver = detail?.waybill.carryOver ?? false;

  const save = async () => {
    if (savingRef.current) return;
    setError(null);
    const entries: Array<{ kind: WaybillCostKind; amount: number | null; note?: string | null; paidBy?: WaybillCostPayer | null; paidByAgentId?: string | null }> = [];
    for (const k of KINDS) {
      const line = lines[k.kind];
      const had = detail?.costs.some((c) => c.kind === k.kind);
      const t = line.amount.trim();
      if (!line.open || !t) { if (had && k.kind !== "delivery") entries.push({ kind: k.kind, amount: null }); continue; }
      const n = parse(t);
      if (!Number.isFinite(n) || n < 0) return setError(popProblem(`Type a number for the ${k.label.toLowerCase()}.`));
      if (k.kind === "delivery" && n <= 0) return setError(popProblem("Type what the delivery cost. It can't be ₦0: if an agent or our own rider paid, type the amount and pick who paid it."));
      if (k.kind === "other" && n > 0 && line.note.trim().length < 3) return setError(popProblem("Say what the other cost was for."));
      if (n > 0 && !line.paidBy) return setError(popProblem(`${k.label}: choose who paid it.`));
      if (line.paidBy === "agent" && !line.agentId) return setError(popProblem(`${k.label}: choose which agent paid it.`));
      entries.push({ kind: k.kind, amount: n, note: line.note.trim() || null, paidBy: n > 0 ? line.paidBy : null, paidByAgentId: line.paidBy === "agent" ? line.agentId : null });
    }
    if (!carryOver && !entries.some((e) => e.kind === "delivery") && !detail?.costs.some((c) => c.kind === "delivery")) return setError(popProblem("Type what the delivery cost, then pick who paid it."));
    savingRef.current = true;
    setSaving(true);
    try {
      const r = await waybillCostsApi.save(waybill.id, entries);
      const we = (r as any).walletEntry as { action: string; amount: number; note?: string } | null | undefined;
      const walletLine = we?.action === "added" ? ` ${money(we.amount)} was added to the Manager's wallet expenses for her to check.`
        : we?.action === "updated" ? ` The Manager's wallet entry was changed to ${money(we.amount)} for her to check again.`
        : we?.action === "removed" ? " The Manager's wallet entry was removed, as nothing is paid from her wallet now."
        : we?.note ? ` ${we.note}` : "";
      onSaved((mode === "receive" ? (r.total > 0 ? `Costs logged (${money(r.total)}). Now confirm what arrived.` : "Nothing paid on arrival. Now confirm what arrived.") : `Costs saved for ${waybill.id}: ${money(r.total)} in all.`) + walletLine);
    } catch (err) {
      const message = (err as Error).message || "";
      // "Already saved" means the database already holds these costs (another tap
      // or another person got there first). Look at what is saved: when it is what
      // was typed, carry on instead of stopping the person (15 Dec 2026).
      if (/already saved|duplicate key/i.test(message)) {
        try {
          const saved = await waybillCostsApi.get(waybill.id);
          const same = entries.every((e) => {
            const row = saved.costs.find((c) => c.kind === e.kind);
            if (e.amount === null) return !row;
            return Boolean(row) && Math.abs(Number(row!.amount) - e.amount) < 0.01 && (row!.paidBy ?? null) === (e.paidBy ?? null) && (e.paidBy !== "agent" || (row!.paidByAgentId ?? null) === (e.paidByAgentId ?? null));
          });
          if (same) {
            const total = saved.costs.reduce((sum, c) => sum + Number(c.amount || 0), 0);
            onSaved(mode === "receive" ? (total > 0 ? `Costs logged (${money(total)}). Now confirm what arrived.` : "Nothing paid on arrival. Now confirm what arrived.") : `Costs saved for ${waybill.id}: ${money(total)} in all.`);
            return;
          }
          setError("Someone else changed this waybill's costs while you were typing. Close this window, open it again to see what is saved now, then fix anything that is wrong and save.");
          return;
        } catch { /* fall through to the server's message */ }
      }
      setError(message || "The costs were not saved. Try again.");
    }
    finally { savingRef.current = false; setSaving(false); }
  };

  return createPortal(
    <div className="wbc-backdrop fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-slate-900/55 p-3 backdrop-blur-[3px] sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <style>{STYLE}</style>
      <div className="wbc-panel w-full max-w-4xl overflow-hidden rounded-[28px] bg-white shadow-2xl ring-1 ring-black/5 dark:bg-slate-900">
        {/* Header */}
        <div className="relative overflow-hidden bg-gradient-to-br from-blue-600 via-indigo-600 to-violet-600 px-6 pb-5 pt-5 text-white">
          <Truck className="pointer-events-none absolute -right-6 -top-4 h-40 w-40 text-white/10" />
          <div className="relative flex items-start gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25"><Truck className="h-6 w-6" /></span>
            <div className="min-w-0 flex-1">
              <span className="text-[11.5px] font-black uppercase tracking-widest text-white/75">{mode === "receive" ? "Waybill arrived" : "Waybill costs"}</span>
              <h2 className="m-0 text-[20px] font-black leading-tight">{waybill.id} · {detail?.waybill.route || waybill.label}</h2>
              <p className="m-0 mt-0.5 text-[12.5px] text-white/80">{detail?.waybill.sentOn ? `Sent ${detail.waybill.sentOn}` : ""}{detail?.waybill.receivedOn ? ` · received ${detail.waybill.receivedOn}` : ""}</p>
            </div>
            <button type="button" onClick={onClose} disabled={saving} className="!min-h-0 rounded-xl p-2 text-white/80 hover:bg-white/15" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
          {mode === "receive" && (
            <div className="relative mt-4 flex items-center gap-2 text-[12px] font-bold">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-indigo-700"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] text-white">1</span>Log the costs</span>
              <ChevronRight className="h-4 w-4 text-white/60" />
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-white/85"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/25 text-[11px]">2</span>Confirm what arrived</span>
            </div>
          )}
        </div>

        {!detail && !error && <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-gray-500"><Loader2 className="h-5 w-5 animate-spin" />Loading…</div>}
        {error && <div className="wbc-pop mx-6 mt-4 flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] font-semibold text-rose-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}

        {detail && (
          <div className="grid gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
            {/* Cost lines */}
            <div className="space-y-3">
              {locked && <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-[12.5px] font-semibold text-amber-800">This week is locked by the Owner: costs can't change.</div>}
              {carryOver && (
                <div className="wbc-pop flex items-start gap-2.5 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-[12.5px] text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span><b>Sent before 13 Dec.</b> Its delivery fee was paid when it was sent and is already counted the old way, so leave it empty unless it was paid on arrival. Log anything paid when it landed: storekeeper, pickup or other. If nothing was paid, just save.</span>
                </div>
              )}
              {KINDS.map((k, index) => {
                const line = lines[k.kind];
                const n = parse(line.amount);
                const Icon = k.icon;
                if (!line.open) {
                  return (
                    <button key={k.kind} type="button" disabled={locked} onClick={() => set(k.kind, { open: true })}
                      className="wbc-card !min-h-0 flex w-full items-center gap-3 rounded-2xl border-2 border-dashed border-gray-200 px-4 py-3 text-left text-[13px] font-bold text-gray-500 transition hover:border-indigo-300 hover:bg-indigo-50/40 hover:text-indigo-700 dark:border-slate-700"
                      style={{ animationDelay: `${index * 50}ms` }}>
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gray-100 dark:bg-slate-800"><Plus className="h-4 w-4" /></span>
                      Add {k.label.toLowerCase()}<span className="font-normal text-gray-400">· {k.hint.toLowerCase()}</span>
                    </button>
                  );
                }
                const needsNote = k.kind === "other" && n > 0;
                return (
                  <div key={k.kind} className="wbc-card rounded-2xl border border-gray-200 bg-white p-4 shadow-sm transition hover:shadow-md dark:border-slate-700 dark:bg-slate-900" style={{ animationDelay: `${index * 50}ms` }}>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-white shadow-md" style={{ background: k.tone, boxShadow: `0 8px 18px -10px ${k.tone}` }}><Icon className="h-5 w-5" /></span>
                      <div className="min-w-0 flex-1">
                        <b className="block text-[14.5px] text-gray-900 dark:text-slate-50">{k.label}{k.kind === "delivery" && !carryOver && <span className="text-rose-500"> *</span>}</b>
                        <span className="text-[12px] text-gray-500">{k.hint}</span>
                      </div>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[15px] font-black text-gray-400">₦</span>
                        <input inputMode="decimal" disabled={locked} value={line.amount} onChange={(e) => set(k.kind, { amount: e.target.value })} placeholder={k.kind === "delivery" && !carryOver ? "Required" : "0"}
                          className="h-12 w-40 rounded-2xl border-2 border-gray-200 bg-gray-50 pl-8 pr-3 text-right text-[18px] font-black text-gray-900 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-50" />
                      </div>
                      {k.kind !== "delivery" && !locked && (
                        <button type="button" title="Remove" onClick={() => set(k.kind, blank(false))} className="!min-h-0 rounded-lg p-1.5 text-gray-300 hover:bg-rose-50 hover:text-rose-500"><X className="h-4 w-4" /></button>
                      )}
                    </div>

                    <div className={`wbc-collapse ${needsNote ? "open" : ""}`}><div>
                      <input value={line.note} disabled={locked} onChange={(e) => set(k.kind, { note: e.target.value })} placeholder="What was it for?"
                        className="mt-3 h-10 w-full rounded-xl border border-amber-200 bg-amber-50/60 px-3 text-[13px] outline-none focus:border-amber-400" />
                    </div></div>

                    <div className={`wbc-collapse ${n > 0 ? "open" : ""}`}><div>
                      <span className="mt-3 block text-[11.5px] font-black uppercase tracking-wider text-gray-400">Who paid it?</span>
                      <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {PAYERS.map((p) => {
                          const on = line.paidBy === p.id;
                          const PIcon = p.icon;
                          return (
                            <button key={p.id} type="button" disabled={locked} onClick={() => set(k.kind, { paidBy: p.id, agentId: p.id === "agent" ? (line.agentId ?? (agents.length === 1 ? agents[0].id : null)) : null })}
                              className={`!min-h-0 relative flex flex-col items-start gap-1 rounded-xl border-2 px-2.5 py-2 text-left transition ${on ? "shadow-md" : "border-gray-100 hover:border-gray-200 hover:bg-gray-50 dark:border-slate-800"}`}
                              style={on ? { borderColor: p.tone, background: `${p.tone}0F` } : undefined}>
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${p.tone}1A`, color: p.tone }}><PIcon className="h-4 w-4" /></span>
                              <b className="text-[12px] leading-tight text-gray-900 dark:text-slate-100">{p.label}</b>
                              <span className="text-[10.5px] leading-tight text-gray-500">{p.sub}</span>
                              {on && <span className="wbc-pop absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full text-white" style={{ background: p.tone }}><Check className="h-3 w-3" /></span>}
                            </button>
                          );
                        })}
                      </div>
                      <div className={`wbc-collapse ${line.paidBy === "agent" ? "open" : ""}`}><div>
                        <div className="mt-2 flex flex-wrap gap-2 rounded-xl bg-amber-50/70 p-2">
                          {agents.length === 0 && <span className="text-[12px] text-amber-800">This waybill has no agent on it.</span>}
                          {agents.map((a) => (
                            <button key={a.id} type="button" disabled={locked} onClick={() => set(k.kind, { agentId: a.id })}
                              className={`!min-h-0 rounded-lg border px-3 py-1.5 text-left text-[12px] font-bold transition ${line.agentId === a.id ? "border-amber-500 bg-white text-amber-800 shadow-sm" : "border-transparent text-amber-900/70 hover:bg-white/70"}`}>
                              {a.name}<span className="block text-[10.5px] font-semibold text-amber-700/70">{a.role}</span>
                            </button>
                          ))}
                        </div>
                      </div></div>
                    </div></div>
                  </div>
                );
              })}
            </div>

            {/* Live summary */}
            <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start">
              <div className="rounded-3xl bg-gradient-to-br from-slate-900 to-indigo-950 p-4 text-white shadow-lg">
                <span className="text-[11px] font-black uppercase tracking-widest text-white/60">Total for this waybill</span>
                <b key={total} className="wbc-pop block text-[30px] font-black leading-tight">{money(total)}</b>
                <div className="mt-3 space-y-1.5">
                  {byPayer.length === 0 && <span className="text-[12px] text-white/60">Choose who paid each cost.</span>}
                  {byPayer.map((p) => (
                    <div key={p.id} className="flex items-center gap-2 text-[12.5px]">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.tone }} /><span className="flex-1 text-white/85">{p.label}</span><b>{money(p.amount)}</b>
                    </div>
                  ))}
                </div>
                {total > 0 && (
                  <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-white/10">
                    {byPayer.map((p) => <span key={p.id} className="h-full transition-all duration-500" style={{ width: `${(p.amount / total) * 100}%`, background: p.tone }} />)}
                  </div>
                )}
              </div>

              <div className="rounded-3xl border border-gray-100 p-4 dark:border-slate-800">
                <span className="flex items-center gap-1.5 text-[12px] font-black uppercase tracking-wider text-gray-400"><Sparkles className="h-3.5 w-3.5 text-indigo-500" />Shared to products</span>
                <div className="mt-2 space-y-1.5">
                  {products.map((p) => (
                    <div key={p.productId} className={`flex items-center gap-2 text-[12.5px] ${p.main || !products.some((x) => x.main) ? "" : "opacity-60"}`}>
                      {p.main || !products.some((x) => x.main) ? <span className="h-2 w-2 rounded-full bg-indigo-500" /> : <Gift className="h-3.5 w-3.5 text-gray-400" />}
                      <span className="min-w-0 flex-1 truncate text-gray-700 dark:text-slate-300">{p.quantity} × {p.productName}</span>
                      <b className="text-gray-900 dark:text-slate-50">{shares.has(p.productId) ? money(shares.get(p.productId)!) : <span className="text-[11px] font-semibold text-gray-400">free gift · none</span>}</b>
                    </div>
                  ))}
                </div>
                <span className="mt-2 block text-[11px] text-gray-500">Main products share by number of pieces. Booked in Expenses by itself.</span>
              </div>

              {(fromWallet > 0 || walletPaid > 0) && (
                <div className={`wbc-pop rounded-3xl border p-4 text-[12.5px] ${Math.abs(fromWallet - walletPaid) <= 0.5 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
                  <span className="flex items-center gap-1.5 font-black">{Math.abs(fromWallet - walletPaid) <= 0.5 ? <CheckCircle2 className="h-4 w-4" /> : <Wallet className="h-4 w-4" />}Manager expense wallet</span>
                  <span className="mt-1 block">Marked paid from the wallet: <b>{money(fromWallet)}</b></span>
                  <span className="block">Wallet entries naming this waybill: <b>{money(walletPaid)}</b></span>
                  {Math.abs(fromWallet - walletPaid) > 0.5 && <span className="mt-1 block text-[11.5px] font-semibold">{walletPaid < fromWallet ? "Onyin should log the wallet payment and pick this waybill." : "The wallet paid more than marked here: check who paid each cost."}</span>}
                </div>
              )}
            </aside>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 bg-gray-50/80 px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
          <button type="button" onClick={onClose} disabled={saving} className="!min-h-0 h-11 rounded-2xl border border-gray-200 bg-white px-5 text-[13.5px] font-bold text-gray-700 hover:bg-gray-50">Cancel</button>
          <button type="button" onClick={save} disabled={saving || !detail || locked}
            className="!min-h-0 inline-flex h-11 items-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 text-[13.5px] font-black text-white shadow-lg shadow-indigo-200 transition hover:brightness-110 disabled:opacity-50 dark:shadow-none">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}{mode === "receive" ? "Save costs & continue" : "Save costs"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
