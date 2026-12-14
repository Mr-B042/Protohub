import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Boxes, Crosshair, Search, Settings2, ShoppingCart, Trash2, X } from "lucide-react";
import { stockBuyingApi, type BuyPlanData, type BuyPlanRow, type BuyStatus, type StockBuy } from "../../lib/api";
import { money, shortMoney } from "../../lib/money-privacy";
import { EXTRA_REASON_LABEL, RecordBuyModal } from "./RecordBuyModal";
import { StockFundTab } from "./StockFundTab";
import { StockHealthTab } from "./StockHealthTab";
import { askConfirm } from "../../lib/ask-confirm";

// Stock Buying (Bright, 5 Dec 2026, designs 1a + 1b). Part 1: buy only what
// you will sell. Need − what you already have = what to buy.
// Owner only (it shows what the business pays for stock). Stock Fund and
// Stock Health come in later parts.

type Tab = "plan" | "buys" | "fund" | "health";
const pcs = (n: number) => n.toLocaleString("en-NG");
const monthLabel = (key: string) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString("en-NG", { month: "short", year: "numeric" });
const dayLabel = (key: string | null) => (key ? new Date(`${key}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "—");

const STATUS: Record<BuyStatus, { label: (row: BuyPlanRow) => string; chip: string }> = {
  buy: { label: () => "Buy", chip: "bg-emerald-50 text-emerald-700" },
  enough: { label: () => "Enough", chip: "bg-gray-100 text-gray-600" },
  overstocked: { label: (row) => `Overstocked ${row.monthsHeld} months`, chip: "bg-rose-50 text-rose-700" },
  not_selling: { label: () => "Not selling", chip: "bg-rose-50 text-rose-700" }
};

function StatCard({ icon: Icon, tone, title, children }: { icon: typeof Boxes; tone: string; title: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-gray-200 bg-white p-4">
      <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${tone}`}><Icon className="h-6 w-6" /></div>
      <div className="min-w-0">
        <p className="text-sm text-gray-600">{title}</p>
        <div className="mt-0.5 text-xl font-bold text-gray-900">{children}</div>
      </div>
    </div>
  );
}

export default function StockBuyingPage({ onToast }: { onToast: (message: string) => void }) {
  const [tab, setTab] = useState<Tab>("plan");
  const [plan, setPlan] = useState<BuyPlanData | null>(null);
  const [buys, setBuys] = useState<StockBuy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | BuyStatus>("all");
  const [recordFor, setRecordFor] = useState<string | null | undefined>(undefined);
  const [showSettings, setShowSettings] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([stockBuyingApi.plan(), stockBuyingApi.buys()])
      .then(([p, b]) => { setPlan(p); setBuys(b.buys); })
      .catch((err: Error) => setError(err.message || "Could not load Stock Buying. Check your connection and refresh."));
  }, []);
  useEffect(load, [load]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (plan?.rows ?? []).filter((r) => (statusFilter === "all" || r.status === statusFilter) && (!q || r.name.toLowerCase().includes(q)));
  }, [plan, search, statusFilter]);

  const setArrived = async (buy: StockBuy, arrived: boolean) => {
    setBusyId(buy.id);
    try { await stockBuyingApi.setArrived(buy.id, arrived); onToast(arrived ? `${buy.productName} marked as arrived.` : `${buy.productName} is back to on the way.`); load(); }
    catch (err) { onToast((err as Error).message || "Could not update the buy. Try again."); }
    finally { setBusyId(null); }
  };
  const remove = async (buy: StockBuy) => {
    if (!await askConfirm(`Remove the buy of ${pcs(buy.pieces)} ${buy.productName} from ${buy.supplier}? Only do this if it was typed by mistake.`)) return;
    setBusyId(buy.id);
    try { await stockBuyingApi.remove(buy.id); onToast("Buy removed."); load(); }
    catch (err) { onToast((err as Error).message || "Could not remove the buy. Try again."); }
    finally { setBusyId(null); }
  };

  const monthKey = (plan?.today ?? "").slice(0, 7);
  const thisMonth = (buys ?? []).filter((b) => b.boughtOn.slice(0, 7) === monthKey);
  const extraThisMonth = thisMonth.reduce((sum, b) => sum + b.extraPieces * b.costPerPiece, 0);
  const onTheWay = (buys ?? []).filter((b) => b.status === "on_the_way");

  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Stock Buying</h1>
        <p className="mt-1 text-gray-600">Buy only what you will sell. Need − what you already have = what to buy.</p>
      </div>

      <div className="inline-flex overflow-hidden rounded-xl border border-gray-200 bg-white">
        {([["plan", "Buy Plan"], ["buys", "Stock Buys"], ["fund", "Stock Fund"], ["health", "Stock Health"]] as Array<[Tab, string]>).map(([key, text]) => (
          <button key={key} type="button" onClick={() => setTab(key)}
            className={`px-6 py-2.5 text-sm font-semibold ${tab === key ? "bg-[#1F8FE0] text-white" : "text-gray-700 hover:bg-gray-50"} ${key !== "plan" ? "border-l border-gray-200" : ""}`}>
            {text}{key === "buys" && onTheWay.length > 0 ? ` · ${onTheWay.length} on the way` : ""}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          <button type="button" onClick={load} className="ml-auto font-semibold underline">Try again</button>
        </div>
      )}
      {plan && !plan.ready && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Stock Buying is still being set up. The plan below is right, but buys can't be saved for a few minutes.
        </div>
      )}
      {!plan && !error && <div className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center text-sm text-gray-500">Working out what to buy…</div>}

      {plan && tab === "plan" && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon={ShoppingCart} tone="bg-sky-50 text-[#1F8FE0]" title="Safe to buy now">{money(plan.totals.safeToBuyCost)}</StatCard>
            <StatCard icon={Boxes} tone="bg-sky-50 text-[#1F8FE0]" title="Stock you already hold">
              {pcs(plan.totals.piecesHeld)} pcs <span className="text-base font-semibold text-gray-600">· {shortMoney(plan.totals.heldAtCost)} at cost</span>
            </StatCard>
            <StatCard icon={Crosshair} tone="bg-sky-50 text-[#1F8FE0]" title="Products to buy">{plan.totals.productsToBuy} of {plan.totals.products}</StatCard>
            <StatCard icon={AlertTriangle} tone="bg-rose-50 text-rose-600" title="Products overstocked">
              <span className={`inline-flex min-w-[2rem] justify-center rounded-lg px-2 ${plan.totals.overstocked > 0 ? "bg-rose-600 text-white" : "bg-gray-100 text-gray-700"}`}>{plan.totals.overstocked}</span>
            </StatCard>
          </div>

          {plan.missingCost.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              No cost per piece set for {plan.missingCost.join(", ")}, so their cost shows ₦0. Add it in Products &amp; Stock.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search products" className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-[#1F8FE0]" />
            </div>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="all">All products</option>
              <option value="buy">To buy</option>
              <option value="overstocked">Overstocked</option>
              <option value="not_selling">Not selling</option>
              <option value="enough">Enough</option>
            </select>
            <button type="button" onClick={() => setRecordFor(null)} disabled={plan.rows.length === 0}
              className="rounded-lg bg-[#1F8FE0] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1a7cc4] disabled:opacity-50">+ Record stock buy</button>
          </div>

          <div className="rounded-xl border border-gray-200 bg-white">
            <h2 className="px-5 pt-4 text-lg font-bold text-gray-900">Buy plan per product</h2>
            <div className="overflow-x-auto p-3">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-700">
                  <tr>
                    <th className="px-3 py-3">Product</th>
                    <th className="px-3 py-3" title={`Average of ${plan.months.map(monthLabel).join(", ")}`}>Sold a month<br /><span className="font-normal text-gray-500">(last {plan.months.length} months)</span></th>
                    <th className="px-3 py-3">Need next {plan.settings.monthsToCover === 1 ? "month" : `${plan.settings.monthsToCover} months`}</th>
                    <th className="px-3 py-3">In warehouse</th>
                    <th className="px-3 py-3">In agent hubs</th>
                    <th className="px-3 py-3">On the way</th>
                    <th className="px-3 py-3">Already have</th>
                    <th className="px-3 py-3">Safe to buy</th>
                    <th className="px-3 py-3">Cost</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3"><span className="sr-only">Record</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {rows.map((row) => (
                    <tr key={row.productId} className="align-middle">
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-3">
                          {row.imageUrl ? <img src={row.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-lg border border-gray-200 object-cover" /> : <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-gray-100"><Boxes className="h-5 w-5 text-gray-400" /></div>}
                          <span className="font-semibold text-gray-900">{row.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3" title={plan.months.map((m, i) => `${monthLabel(m)}: ${pcs(row.monthlyPieces[i] ?? 0)}`).join("\n")}>{pcs(row.soldPerMonth)} / mo</td>
                      <td className="px-3 py-3">{pcs(row.need)}</td>
                      <td className="px-3 py-3">{pcs(row.warehouse)}</td>
                      <td className="px-3 py-3">{pcs(row.inHubs)}</td>
                      <td className="px-3 py-3" title={row.onTheWayFromSupplier > 0 ? `${pcs(row.onTheWayFromSupplier)} from the supplier, ${pcs(row.onTheWay - row.onTheWayFromSupplier)} on waybills` : undefined}>{pcs(row.onTheWay)}</td>
                      <td className="px-3 py-3 font-semibold">{pcs(row.alreadyHave)}</td>
                      <td className="px-3 py-3">
                        <span className={`inline-flex whitespace-nowrap rounded-lg px-2.5 py-1 font-semibold ${row.safeToBuy > 0 ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>
                          {row.safeToBuy > 0 ? `Buy ${pcs(row.safeToBuy)} pcs` : "Buy 0"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">{money(row.cost)}</td>
                      <td className="px-3 py-3"><span className={`inline-flex whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold ${STATUS[row.status].chip}`}>{STATUS[row.status].label(row)}</span></td>
                      <td className="px-3 py-3 text-right">
                        <button type="button" onClick={() => setRecordFor(row.productId)} className="whitespace-nowrap rounded-lg bg-[#1F8FE0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1a7cc4]">Record buy</button>
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr><td colSpan={11} className="px-3 py-10 text-center text-gray-500">{plan.rows.length === 0 ? "No products with sales or stock yet." : "No products match this search."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 px-5 py-3 text-sm text-gray-600">
              Need = average pieces delivered a month over {plan.months.map(monthLabel).join(", ")}
              {plan.settings.monthsToCover !== 1 ? ` × ${plan.settings.monthsToCover} months` : ""}. Overstocked = more than {plan.settings.overstockMonths} months held.
              <button type="button" onClick={() => setShowSettings(true)} className="inline-flex items-center gap-1 font-semibold text-[#1F8FE0] underline"><Settings2 className="h-4 w-4" /> Change</button>
            </div>
          </div>
        </>
      )}

      {plan && tab === "buys" && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard icon={ShoppingCart} tone="bg-sky-50 text-[#1F8FE0]" title="Spent on stock this month">{money(thisMonth.reduce((s, b) => s + b.totalCost, 0))}</StatCard>
            <StatCard icon={AlertTriangle} tone="bg-amber-50 text-amber-600" title="Bought above the plan this month">{money(extraThisMonth)}</StatCard>
            <StatCard icon={Boxes} tone="bg-sky-50 text-[#1F8FE0]" title="On the way from suppliers">{pcs(onTheWay.reduce((s, b) => s + b.pieces, 0))} pcs</StatCard>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white">
            <div className="flex items-center justify-between px-5 pt-4">
              <h2 className="text-lg font-bold text-gray-900">Stock buys</h2>
              <button type="button" onClick={() => setRecordFor(null)} disabled={plan.rows.length === 0} className="rounded-lg bg-[#1F8FE0] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1a7cc4] disabled:opacity-50">+ Record stock buy</button>
            </div>
            <div className="overflow-x-auto p-3">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-700">
                  <tr>
                    <th className="px-3 py-3">Date</th><th className="px-3 py-3">Product</th><th className="px-3 py-3">Supplier</th>
                    <th className="px-3 py-3">Pieces</th><th className="px-3 py-3">Cost per piece</th><th className="px-3 py-3">Total</th>
                    <th className="px-3 py-3">Paid from</th><th className="px-3 py-3">Safe then</th><th className="px-3 py-3">Above the plan</th><th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Recorded by</th><th className="px-3 py-3"><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(buys ?? []).map((buy) => (
                    <tr key={buy.id} className={buy.extraPieces > 0 ? "bg-amber-50/40" : ""}>
                      <td className="whitespace-nowrap px-3 py-3">{dayLabel(buy.boughtOn)}</td>
                      <td className="px-3 py-3 font-semibold text-gray-900">{buy.productName}</td>
                      <td className="px-3 py-3">{buy.supplier}</td>
                      <td className="px-3 py-3">{pcs(buy.pieces)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{money(buy.costPerPiece)}</td>
                      <td className="whitespace-nowrap px-3 py-3 font-semibold">{money(buy.totalCost)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs">
                        {buy.profitPaid > 0 ? (
                          <div><span className="font-semibold text-rose-700">{money(buy.profitPaid)} from profit</span>{buy.fundPaid > 0 && <p className="text-gray-600">{money(buy.fundPaid)} from Stock Fund</p>}</div>
                        ) : buy.fundPaid > 0 ? <span className="font-semibold text-emerald-700">Stock Fund</span> : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-3 py-3">{pcs(buy.safeToBuy)}</td>
                      <td className="px-3 py-3">
                        {buy.extraPieces > 0 ? (
                          <div>
                            <span className="font-semibold text-amber-700">{pcs(buy.extraPieces)} pcs · {money(buy.extraPieces * buy.costPerPiece)}</span>
                            <p className="text-xs text-gray-600">{buy.extraReason ? EXTRA_REASON_LABEL[buy.extraReason] : ""}{buy.extraNote ? `: ${buy.extraNote}` : ""}</p>
                          </div>
                        ) : <span className="text-emerald-700">Within plan</span>}
                      </td>
                      <td className="px-3 py-3">
                        {buy.status === "received" ? (
                          <button type="button" disabled={busyId === buy.id} onClick={() => void setArrived(buy, false)} title="Tap to set back to on the way"
                            className="whitespace-nowrap rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">Arrived {dayLabel(buy.receivedOn)}</button>
                        ) : (
                          <button type="button" disabled={busyId === buy.id} onClick={() => void setArrived(buy, true)}
                            className="whitespace-nowrap rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100">On the way · Mark arrived</button>
                        )}
                      </td>
                      <td className="px-3 py-3 text-gray-600">{buy.createdByName || "—"}</td>
                      <td className="px-3 py-3 text-right">
                        <button type="button" disabled={busyId === buy.id} onClick={() => void remove(buy)} className="rounded-lg p-1.5 text-gray-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Remove buy"><Trash2 className="h-4 w-4" /></button>
                      </td>
                    </tr>
                  ))}
                  {(buys ?? []).length === 0 && <tr><td colSpan={12} className="px-3 py-10 text-center text-gray-500">No stock buys recorded yet. Tap "Record stock buy" when you pay a supplier.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="border-t border-gray-100 px-5 py-3 text-sm text-gray-600">
              Marking a buy as arrived does not add stock. Add the pieces to the warehouse in Products &amp; Stock as usual.
            </p>
          </div>
        </>
      )}

      {tab === "fund" && <StockFundTab onToast={onToast} />}
      {tab === "health" && <StockHealthTab />}

      {plan && recordFor !== undefined && (
        <RecordBuyModal rows={plan.rows} initialProductId={recordFor} onClose={() => setRecordFor(undefined)}
          onSaved={(message) => { setRecordFor(undefined); onToast(message); setTab("buys"); load(); }} />
      )}
      {plan && showSettings && (
        <SettingsDialog initial={plan.settings} onClose={() => setShowSettings(false)} onSaved={() => { setShowSettings(false); onToast("Buy plan settings saved."); load(); }} />
      )}
    </div>
  );
}

function SettingsDialog({ initial, onClose, onSaved }: { initial: BuyPlanData["settings"]; onClose: () => void; onSaved: () => void }) {
  const [average, setAverage] = useState(String(initial.monthsToAverage));
  const [cover, setCover] = useState(String(initial.monthsToCover));
  const [over, setOver] = useState(String(initial.overstockMonths));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setError(null);
    try { await stockBuyingApi.saveSettings({ monthsToAverage: Number(average), monthsToCover: Number(cover), overstockMonths: Number(over) }); onSaved(); }
    catch (err) { setError((err as Error).message || "Could not save the settings. Try again."); }
    finally { setSaving(false); }
  };
  const box = "w-24 rounded-lg border border-gray-300 px-3 py-2 text-sm";
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-900">How the buy plan works</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
        <div className="space-y-4 text-sm text-gray-800">
          <label className="flex items-center justify-between gap-3">Average sales over the last <span className="flex items-center gap-2"><input className={box} inputMode="numeric" value={average} onChange={(e) => setAverage(e.target.value)} /> months</span></label>
          <label className="flex items-center justify-between gap-3">Buy enough stock for <span className="flex items-center gap-2"><input className={box} inputMode="decimal" value={cover} onChange={(e) => setCover(e.target.value)} /> months</span></label>
          <label className="flex items-center justify-between gap-3">Overstocked above <span className="flex items-center gap-2"><input className={box} inputMode="decimal" value={over} onChange={(e) => setOver(e.target.value)} /> months</span></label>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold">Cancel</button>
          <button type="button" disabled={saving} onClick={() => void save()} className="rounded-lg bg-[#1F8FE0] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}
