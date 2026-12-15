// Waybill Details window (Bright, 15 Dec 2026): the whole story of one waybill on
// one screen - the trip, every cost that makes up the total (delivery, storekeeper,
// pickup, other), who paid each one, wallet payments linked to it, and how the
// total is shared across the products on board.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowRight, Boxes, CalendarCheck2, CalendarClock, Info, Loader2, Lock, PackageOpen,
  Receipt, RefreshCw, StickyNote, Truck, UserRound, Wallet, Warehouse
} from "lucide-react";
import {
  WAYBILL_PAYER_LABEL, waybillCostsApi,
  type WaybillCostDetail, type WaybillCostKind, type WaybillCostPayer, type WaybillCostRow
} from "../lib/api";

export type WaybillDetailsItem = { productId?: string; productName: string; quantity: number };

type Props = {
  waybillId: string;
  status: string;
  statusClass: string;
  flowLabel: string;
  fromLabel: string;
  toLabel: string;
  items: WaybillDetailsItem[];
  logisticsPartner?: string | null;
  dateSent?: string | null;
  dateReceived?: string | null;
  createdText?: string | null;
  note?: string | null;
  /** The single fee old-style waybills carry. */
  legacyFee: number;
  /** Owner / Admin / Inventory: may see money. */
  canSeeMoney: boolean;
  /** This waybill logs costs one by one (stock waybills from 13 Dec). */
  usesCosts: boolean;
  /** Saved before costs were logged one by one (one fee only). */
  isOlder: boolean;
  money: (amount: number) => string;
  formatDate: (day: string) => string;
  onLogCosts?: () => void;
  actions: ReactNode;
};

const KIND: Record<WaybillCostKind, { label: string; help: string; icon: typeof Truck; bar: string; tint: string }> = {
  delivery: { label: "Delivery fee", help: "Paid to move the goods", icon: Truck, bar: "bg-blue-500", tint: "bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300" },
  storekeeper: { label: "Storekeeper fee", help: "Paid to the store or park keeper", icon: Warehouse, bar: "bg-amber-500", tint: "bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300" },
  pickup: { label: "Pickup fee", help: "Paid to collect the goods", icon: PackageOpen, bar: "bg-emerald-500", tint: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300" },
  other: { label: "Other cost", help: "Anything else on this trip", icon: Receipt, bar: "bg-violet-500", tint: "bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300" }
};
const KIND_ORDER: WaybillCostKind[] = ["delivery", "storekeeper", "pickup", "other"];
const PAYER_DOT: Record<WaybillCostPayer | "unknown", string> = {
  manager_wallet: "bg-sky-500", agent: "bg-orange-500", office: "bg-teal-500", company: "bg-indigo-500", unknown: "bg-gray-300"
};

const dayGap = (from?: string | null, to?: string | null): number | null => {
  if (!from || !to) return null;
  const a = Date.parse(from.slice(0, 10)), b = Date.parse(to.slice(0, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
};

const payerText = (c: WaybillCostRow): string => {
  if (!c.paidBy) return "Who paid isn't picked";
  if (c.paidBy === "agent") return c.paidByAgentName ? `${c.paidByAgentName} (agent) paid` : "An agent paid";
  return WAYBILL_PAYER_LABEL[c.paidBy];
};

const momentText = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" });
};

function Card({ title, icon: Icon, right, children }: { title: string; icon: typeof Truck; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-slate-800 dark:bg-slate-900/40 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h4 className="m-0 flex items-center gap-2 text-[13px] font-extrabold text-gray-900 dark:text-slate-100">
          <Icon className="h-4 w-4 text-gray-400 dark:text-slate-500" /> {title}
        </h4>
        {right}
      </div>
      {children}
    </section>
  );
}

export default function WaybillDetailsView(p: Props) {
  const [detail, setDetail] = useState<WaybillCostDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!p.canSeeMoney || !p.usesCosts) return;
    let alive = true;
    setLoading(true); setError(null);
    waybillCostsApi.get(p.waybillId)
      .then((d) => { if (alive) setDetail(d); })
      .catch((e: any) => { if (alive) setError(e?.message || "The costs did not load."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [p.waybillId, p.canSeeMoney, p.usesCosts, tick]);

  const costs = useMemo(() => {
    const rows = (detail?.costs ?? []).filter((c) => Number(c.amount) > 0 || c.kind === "delivery");
    return [...rows].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  }, [detail]);
  const total = p.usesCosts ? costs.reduce((s, c) => s + Number(c.amount || 0), 0) : p.legacyFee;
  const missingKinds = KIND_ORDER.filter((k) => !costs.some((c) => c.kind === k));

  const byPayer = useMemo(() => {
    const m = new Map<string, { key: WaybillCostPayer | "unknown"; label: string; amount: number; parts: string[] }>();
    for (const c of costs) {
      if (!(Number(c.amount) > 0)) continue;
      const key = (c.paidBy ?? "unknown") as WaybillCostPayer | "unknown";
      const id = c.paidBy === "agent" ? `agent:${c.paidByAgentId ?? ""}` : key;
      const row = m.get(id) ?? { key, label: c.paidBy ? payerText(c) : "Not picked yet", amount: 0, parts: [] };
      row.amount += Number(c.amount);
      row.parts.push(KIND[c.kind].label);
      m.set(id, row);
    }
    return [...m.values()].sort((a, b) => b.amount - a.amount);
  }, [costs]);

  const products = useMemo(() => {
    const fromServer = detail?.waybill.products;
    if (fromServer && fromServer.length) return fromServer.map((x) => ({ name: x.productName, qty: x.quantity, main: x.main, share: x.share ?? 0 }));
    return p.items.map((it) => ({ name: it.productName, qty: it.quantity, main: true, share: 0 }));
  }, [detail, p.items]);
  const totalQty = products.reduce((s, x) => s + x.qty, 0);
  const mainQty = products.filter((x) => x.main).reduce((s, x) => s + x.qty, 0);
  const walletPaid = (detail?.wallet ?? []).reduce((s, w) => s + w.amount, 0);
  const fromWalletLogged = costs.filter((c) => c.paidBy === "manager_wallet").reduce((s, c) => s + Number(c.amount || 0), 0);
  const days = dayGap(p.dateSent, p.dateReceived);
  const showMoney = p.canSeeMoney;
  const lastLogged = costs.reduce<WaybillCostRow | null>((best, c) => (!best || (c.updatedAt ?? "") > (best.updatedAt ?? "") ? c : best), null);

  return (
    <div className="flex flex-col gap-4 bg-gray-50/70 px-4 py-4 dark:bg-transparent sm:px-6 sm:py-5">
      {/* ── Top: who, where, how much ─────────────────────────────── */}
      <div className="overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-slate-800 dark:bg-slate-900/40">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
          <div className="min-w-0">
            <p className="m-0 text-[11px] font-bold uppercase tracking-[0.12em] text-gray-400 dark:text-slate-500">Waybill</p>
            <p className="m-0 mt-0.5 font-mono text-lg font-black tracking-tight text-gray-900 dark:text-slate-100">{p.waybillId}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold ${p.statusClass}`}>{p.status}</span>
              <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:bg-slate-700/40 dark:text-slate-200">{p.flowLabel}</span>
              {detail?.waybill.locked && <span className="inline-flex items-center gap-1 rounded-full bg-gray-900 px-2.5 py-1 text-[11px] font-bold text-white dark:bg-slate-700"><Lock className="h-3 w-3" /> Week locked</span>}
            </div>
          </div>
          {showMoney && (
            <div className="rounded-2xl bg-gradient-to-br from-[#1F8FE0] to-[#1560a8] px-5 py-3.5 text-white shadow-lg shadow-blue-500/20 sm:min-w-[220px] sm:text-right">
              <p className="m-0 text-[11px] font-bold uppercase tracking-[0.12em] text-white/75">Total cost of this trip</p>
              <p className="m-0 mt-0.5 text-[28px] font-black leading-tight tabular-nums">{loading && !detail ? "…" : money(total)}</p>
              <p className="m-0 mt-0.5 text-[11px] font-semibold text-white/80">
                {p.usesCosts
                  ? costs.length ? `${costs.filter((c) => c.amount > 0).length} cost${costs.filter((c) => c.amount > 0).length === 1 ? "" : "s"} · ${mainQty > 0 ? `${money(total / mainQty)} a piece` : "no main products"}` : "No costs logged yet"
                  : p.isOlder ? "One fee (older waybill)" : "Total of all logged costs"}
              </p>
            </div>
          )}
        </div>

        {/* Journey */}
        <div className="grid grid-cols-1 gap-3 border-t border-gray-100 bg-gray-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/30 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:p-5">
          <div className="min-w-0">
            <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500">From</p>
            <p className="m-0 mt-0.5 break-words text-base font-extrabold text-gray-900 dark:text-slate-100">{p.fromLabel}</p>
            {detail?.waybill.fromAgent && <p className="m-0 mt-0.5 flex items-center gap-1 text-xs text-gray-500 dark:text-slate-400"><UserRound className="h-3 w-3" /> {detail.waybill.fromAgent.name}</p>}
          </div>
          <div className="flex items-center gap-2 text-gray-400 sm:flex-col sm:gap-1">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white shadow ring-1 ring-gray-200 dark:bg-slate-800 dark:ring-slate-700"><Truck className="h-4 w-4 text-[#1F8FE0]" /></div>
            <span className="text-[11px] font-bold text-gray-500 dark:text-slate-400">
              {days === null ? (p.dateReceived ? "" : "On the road") : days <= 0 ? "Same day" : `${days} day${days === 1 ? "" : "s"} on the road`}
            </span>
          </div>
          <div className="min-w-0 sm:text-right">
            <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500">To</p>
            <p className="m-0 mt-0.5 break-words text-base font-extrabold text-gray-900 dark:text-slate-100">{p.toLabel}</p>
            {detail?.waybill.toAgent && <p className="m-0 mt-0.5 flex items-center gap-1 text-xs text-gray-500 dark:text-slate-400 sm:justify-end"><UserRound className="h-3 w-3" /> {detail.waybill.toAgent.name}</p>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-px border-t border-gray-100 bg-gray-100 dark:border-slate-800 dark:bg-slate-800 sm:grid-cols-4">
          {[
            { icon: CalendarClock, label: "Sent", value: p.dateSent ? p.formatDate(p.dateSent) : "-" },
            { icon: CalendarCheck2, label: "Received", value: p.dateReceived ? p.formatDate(p.dateReceived) : "Not yet" },
            { icon: Truck, label: "Sent with", value: p.logisticsPartner || "-" },
            { icon: Boxes, label: "On board", value: `${totalQty} pcs · ${products.length} item${products.length === 1 ? "" : "s"}` }
          ].map((f) => (
            <div key={f.label} className="bg-white px-4 py-3 dark:bg-slate-900/60">
              <p className="m-0 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500"><f.icon className="h-3 w-3" /> {f.label}</p>
              <p className="m-0 mt-0.5 truncate text-sm font-bold text-gray-900 dark:text-slate-100" title={f.value}>{f.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Money ──────────────────────────────────────────────────── */}
      {showMoney && p.usesCosts && error && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="m-0 font-bold">The cost breakdown didn't load.</p>
            <p className="m-0 mt-0.5 text-xs">{error} Check your internet, then tap Try again.</p>
          </div>
          <button type="button" className="!min-h-0 inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50" onClick={() => setTick((t) => t + 1)}><RefreshCw className="h-3.5 w-3.5" /> Try again</button>
        </div>
      )}

      {showMoney && p.usesCosts && loading && !detail && (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-gray-200 bg-white p-8 text-sm font-semibold text-gray-500 dark:border-slate-800 dark:bg-slate-900/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading the cost breakdown…</div>
      )}

      {showMoney && !p.usesCosts && p.isOlder && (
        <div className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900/40">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <p className="m-0 text-gray-600 dark:text-slate-300">
            This is an older waybill. It was saved with <b className="text-gray-900 dark:text-slate-100">one fee of {money(p.legacyFee)}</b>, so there is no split into delivery, storekeeper or pickup, and no record of who paid. Waybills sent from 13 Dec log each cost and its payer.
          </p>
        </div>
      )}

      {showMoney && p.usesCosts && detail && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.35fr_1fr]">
          <Card
            title={`What makes up the ${money(total)}`}
            icon={Receipt}
            right={p.onLogCosts && !detail.waybill.locked ? <button type="button" className="!min-h-0 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300" onClick={p.onLogCosts}>Edit costs</button> : undefined}
          >
            {costs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="m-0 font-bold">No costs logged for this waybill yet.</p>
                <p className="m-0 mt-0.5 text-xs">Tap <b>Edit costs</b> and type the delivery fee, any storekeeper or pickup fee, and who paid each one.</p>
              </div>
            ) : (
              <>
                {total > 0 && (
                  <div className="mb-3 flex h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
                    {costs.filter((c) => c.amount > 0).map((c) => <div key={c.kind} className={KIND[c.kind].bar} style={{ width: `${(c.amount / total) * 100}%` }} title={`${KIND[c.kind].label} ${money(c.amount)}`} />)}
                  </div>
                )}
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {costs.map((c) => {
                    const k = KIND[c.kind];
                    const pct = total > 0 ? Math.round((c.amount / total) * 100) : 0;
                    return (
                      <li key={c.kind} className="flex items-start gap-3 rounded-xl border border-gray-100 p-3 dark:border-slate-800">
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${k.tint}`}><k.icon className="h-4 w-4" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="m-0 text-sm font-extrabold text-gray-900 dark:text-slate-100">{k.label}</p>
                            <p className="m-0 shrink-0 text-base font-black tabular-nums text-gray-900 dark:text-slate-100">{money(c.amount)}</p>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${c.paidBy ? "bg-gray-100 text-gray-700 dark:bg-slate-800 dark:text-slate-200" : "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300"}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${PAYER_DOT[c.paidBy ?? "unknown"]}`} /> {payerText(c)}
                            </span>
                            {total > 0 && <span className="text-[11px] font-semibold text-gray-400 dark:text-slate-500">{pct}% of total</span>}
                          </div>
                          {c.note && <p className="m-0 mt-1.5 flex items-start gap-1 text-xs text-gray-600 dark:text-slate-300"><StickyNote className="mt-0.5 h-3 w-3 shrink-0 text-gray-400" /> {c.note}</p>}
                          <p className="m-0 mt-1 text-[11px] text-gray-400 dark:text-slate-500">Logged by {c.loggedByName || "someone"}{momentText(c.updatedAt) ? ` · ${momentText(c.updatedAt)}` : ""}</p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {missingKinds.length > 0 && (
                  <p className="m-0 mt-2.5 text-[11px] text-gray-400 dark:text-slate-500">
                    Not charged on this trip: {missingKinds.map((k) => KIND[k].label.toLowerCase()).join(", ")}.
                  </p>
                )}
                <div className="mt-3 flex items-center justify-between rounded-xl bg-gray-900 px-4 py-3 text-white dark:bg-slate-800">
                  <span className="text-sm font-bold">Total</span>
                  <span className="text-lg font-black tabular-nums">{money(total)}</span>
                </div>
              </>
            )}
          </Card>

          <div className="flex flex-col gap-4">
            <Card title="Who paid" icon={Wallet}>
              {byPayer.length === 0 ? (
                <p className="m-0 text-sm text-gray-500 dark:text-slate-400">Nothing paid yet.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {byPayer.map((r) => (
                    <li key={r.label}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2 text-sm font-bold text-gray-900 dark:text-slate-100"><span className={`h-2 w-2 shrink-0 rounded-full ${PAYER_DOT[r.key]}`} /> <span className="truncate">{r.label}</span></span>
                        <span className="shrink-0 text-sm font-black tabular-nums text-gray-900 dark:text-slate-100">{money(r.amount)}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className={`h-full ${PAYER_DOT[r.key]}`} style={{ width: `${total > 0 ? (r.amount / total) * 100 : 0}%` }} /></div>
                      <p className="m-0 mt-1 text-[11px] text-gray-500 dark:text-slate-400">{r.parts.join(" + ")}</p>
                    </li>
                  ))}
                </ul>
              )}
              {(fromWalletLogged > 0 || (detail.wallet ?? []).length > 0) && (
                <div className="mt-3 border-t border-gray-100 pt-3 dark:border-slate-800">
                  <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500">Expense wallet payments</p>
                  {(detail.wallet ?? []).length === 0 ? (
                    <p className="m-0 mt-1.5 flex items-start gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {money(fromWalletLogged)} is marked as paid from the wallet, but no wallet payment names this waybill yet.</p>
                  ) : (
                    <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
                      {detail.wallet.map((w) => (
                        <li key={w.txnId} className="rounded-lg bg-sky-50 px-2.5 py-2 text-xs dark:bg-sky-500/10">
                          <div className="flex items-baseline justify-between gap-2"><span className="font-bold text-sky-900 dark:text-sky-200">{w.byName || "Wallet"}</span><span className="font-black tabular-nums text-sky-900 dark:text-sky-200">{money(w.amount)}</span></div>
                          {w.description && <p className="m-0 mt-0.5 text-sky-800/80 dark:text-sky-200/70">{w.description}</p>}
                          {(w.sharedWith ?? 1) > 1 && <p className="m-0 mt-0.5 text-[11px] text-sky-700/70 dark:text-sky-300/70">One payment for {w.sharedWith} waybills</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {(detail.wallet ?? []).length > 0 && Math.abs(walletPaid - fromWalletLogged) >= 1 && (detail.wallet ?? []).every((w) => (w.sharedWith ?? 1) <= 1) && (
                    <p className="m-0 mt-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">Wallet payments add up to {money(walletPaid)}, but {money(fromWalletLogged)} of costs say the wallet paid.</p>
                  )}
                </div>
              )}
            </Card>

            {lastLogged && (
              <div className="flex items-start gap-2 rounded-2xl border border-gray-200/80 bg-white px-4 py-3 text-xs text-gray-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>All these costs are booked as Waybill expenses and shared across the main products by pieces. Last change by <b className="text-gray-700 dark:text-slate-200">{lastLogged.loggedByName || "someone"}</b>{momentText(lastLogged.updatedAt) ? `, ${momentText(lastLogged.updatedAt)}` : ""}.</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Items ──────────────────────────────────────────────────── */}
      <Card title={`On board · ${totalQty} pcs`} icon={Boxes}>
        <div className="overflow-x-auto">
          <table className="w-full !min-w-0 text-sm">
            <thead>
              <tr className="text-left text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500">
                <th className="pb-2 pr-3 font-bold">Product</th>
                <th className="pb-2 pr-3 text-right font-bold">Pieces</th>
                {showMoney && p.usesCosts && detail && <th className="pb-2 pr-3 text-right font-bold">Its share</th>}
                {showMoney && p.usesCosts && detail && <th className="pb-2 text-right font-bold">A piece</th>}
              </tr>
            </thead>
            <tbody>
              {products.map((x, i) => (
                <tr key={`${x.name}-${i}`} className="border-t border-gray-100 dark:border-slate-800">
                  <td className="py-2.5 pr-3">
                    <span className="font-bold text-gray-900 dark:text-slate-100">{x.name}</span>
                    {detail && !x.main && <span className="ml-2 inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-500 dark:bg-slate-800 dark:text-slate-400">Add-on · carries no cost</span>}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-bold tabular-nums text-gray-700 dark:text-slate-300">{x.qty}</td>
                  {showMoney && p.usesCosts && detail && <td className="py-2.5 pr-3 text-right font-bold tabular-nums text-gray-900 dark:text-slate-100">{x.share > 0 ? money(x.share) : "-"}</td>}
                  {showMoney && p.usesCosts && detail && <td className="py-2.5 text-right tabular-nums text-gray-500 dark:text-slate-400">{x.share > 0 && x.qty > 0 ? money(x.share / x.qty) : "-"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {showMoney && p.usesCosts && detail && products.some((x) => !x.main) && (
          <p className="m-0 mt-2 text-[11px] text-gray-400 dark:text-slate-500">Add-ons like hooks and glue ride along with the main products, so the trip's cost is shared over the main products only.</p>
        )}
      </Card>

      {(p.note || p.createdText) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {p.note && (
            <div className="rounded-2xl border border-gray-200/80 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900/40">
              <p className="m-0 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500"><StickyNote className="h-3 w-3" /> Note</p>
              <p className="m-0 mt-0.5 break-words text-sm font-semibold text-gray-900 dark:text-slate-100">{p.note}</p>
            </div>
          )}
          {p.createdText && (
            <div className="rounded-2xl border border-gray-200/80 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900/40">
              <p className="m-0 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-500"><ArrowRight className="h-3 w-3" /> Created</p>
              <p className="m-0 mt-0.5 text-sm font-semibold text-gray-900 dark:text-slate-100">{p.createdText}</p>
            </div>
          )}
        </div>
      )}

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-col-reverse gap-2 border-t border-gray-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-slate-800 dark:bg-[#0f1822]/95 sm:-mx-6 sm:-mb-5 sm:flex-row sm:items-center sm:justify-end sm:px-6">
        {p.actions}
      </div>
    </div>
  );

  function money(n: number) { return p.money(n); }
}
