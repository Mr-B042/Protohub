import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowDownLeft, ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, Info, Landmark, Layers, Lock, Truck, X } from "lucide-react";
import { stockBuyingApi, type StockAutoFund, type StockFundData } from "../../lib/api";
import { currencySymbol, money } from "../../lib/money-privacy";
import { askConfirm } from "../../lib/ask-confirm";
import { popProblem } from "../../lib/problem-popup";

// Stock Fund (Bright, 5 Dec 2026, design 2). Money kept only for buying stock.
// Each finished week: move the stock money (product cost inside the agents'
// payments) into the Stock account, tick "I have moved it", and only then is
// that week's profit safe to take. Labels only: no bank balance or expense
// is written (same rule as Reserves).

const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short" });
const weekLabel = (start: string, end?: string) => `${dayLabel(start)} – ${dayLabel(end ?? addDays(start, 6))}`;
function addDays(key: string, days: number) { const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const parseMoney = (text: string) => { const c = text.replace(/[^\d.]/g, ""); return c ? Number(c) : NaN; };
const todayLagos = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());


/**
 * Automatic Stock Fund (Bright, 6 Dec 2026: "should be auto"; any waybill an
 * agent receives from the warehouse is stock money spent). Read only.
 */
export function AutoFundPanel() {
  const [d, setD] = useState<StockAutoFund | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => {
    setError(null);
    stockBuyingApi.fundAuto().then(setD).catch((err: Error) => setError(err.message || "Could not work out the Stock Fund. Check your connection and try again."));
  }, []);
  useEffect(() => load(), [load]);
  if (error) return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
      <button type="button" onClick={load} className="ml-auto font-semibold underline">Try again</button>
    </div>
  );
  if (!d) return <div className="rounded-xl border border-gray-200 bg-white px-5 py-8 text-center text-sm text-gray-500">Working out the Stock Fund…</div>;
  const weeks = [...d.weeks].reverse();
  const shown = showAll ? weeks : weeks.slice(0, 6);
  const negative = d.balance < 0;
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-[#1F8FE0]"><Layers className="h-5 w-5" /></div>
        <div>
          <h2 className="text-xl font-bold text-gray-900">Stock Fund (automatic)</h2>
          <p className="text-sm text-gray-600">Since {dayLabel(d.start)}: stock money agents paid in, minus stock agents received from the warehouse (at cost).</p>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-emerald-50 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-800"><ArrowDownLeft className="h-4 w-4" /> Stock money in</p>
          <p className="mt-1 text-2xl font-bold text-emerald-800">{money(d.totalIn)}</p>
          <p className="text-xs text-emerald-700">product cost inside agents' payments</p>
        </div>
        <div className="rounded-xl bg-amber-50 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-800"><ArrowUpRight className="h-4 w-4" /> Stock sent to agents</p>
          <p className="mt-1 text-2xl font-bold text-amber-800">{money(d.totalOut)}</p>
          <p className="text-xs text-amber-700">warehouse waybills received, at cost</p>
        </div>
        <div className={`rounded-xl border-2 p-4 ${negative ? "border-rose-300 bg-rose-50" : "border-[#1F8FE0] bg-sky-50"}`}>
          <p className={`text-sm font-semibold ${negative ? "text-rose-800" : "text-[#1F8FE0]"}`}>Fund balance</p>
          <p className={`mt-1 text-2xl font-bold ${negative ? "text-rose-700" : "text-gray-900"}`}>{money(d.balance)}</p>
          <p className={`text-xs ${negative ? "text-rose-700" : "text-gray-600"}`}>{negative ? "More stock went out than stock money came back: the rest came from profit or old stock." : "Stock money not yet used for stock."}</p>
        </div>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
            <tr><th className="px-3 py-2">Week</th><th className="px-3 py-2">Stock money in</th><th className="px-3 py-2">Sent to agents</th><th className="px-3 py-2">Waybills</th><th className="px-3 py-2">Balance</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((w) => (
              <tr key={w.weekStart}>
                <td className="whitespace-nowrap px-3 py-2 font-semibold text-gray-800">{weekLabel(w.weekStart, w.weekEnd)}</td>
                <td className="px-3 py-2 text-emerald-700">{w.stockIn > 0 ? `+ ${money(w.stockIn)}` : "—"}</td>
                <td className="px-3 py-2 text-amber-700">{w.stockOut > 0 ? `− ${money(w.stockOut)}` : "—"}</td>
                <td className="px-3 py-2 text-gray-600">{w.waybills > 0 ? <span className="inline-flex items-center gap-1"><Truck className="h-3.5 w-3.5" /> {w.waybills} · {w.pieces.toLocaleString("en-NG")} pcs</span> : "—"}</td>
                <td className={`px-3 py-2 font-bold ${w.balance < 0 ? "text-rose-700" : "text-gray-900"}`}>{money(w.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-gray-500">
        {weeks.length > 6 && <button type="button" onClick={() => setShowAll((v) => !v)} className="font-semibold text-[#1F8FE0] hover:underline">{showAll ? "Show fewer weeks" : `Show all ${weeks.length} weeks`}</button>}
        <span>Worked out from agent payments and waybills each time: nothing to tick.</span>
        {d.waybillsMissingCost > 0 && <span className="text-amber-700">{d.waybillsMissingCost} waybill{d.waybillsMissingCost === 1 ? " has" : "s have"} a product with no cost set, so stock sent out is too low.</span>}
      </div>
    </div>
  );
}

export function StockFundTab({ onToast, onChanged }: { onToast: (m: string) => void; onChanged?: () => void }) {
  const [data, setData] = useState<StockFundData | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"setup" | "move" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback((w: string | null) => {
    setError(null);
    stockBuyingApi.fund(w).then(setData).catch((err: Error) => setError(err.message || "Could not load the Stock Fund. Check your connection and refresh."));
  }, []);
  useEffect(() => load(week), [load, week]);
  const refresh = () => { load(week); onChanged?.(); };

  const undo = async () => {
    if (!data?.week.move) return;
    if (!await askConfirm("Undo \"I have moved it\" for this week? Only do this if it was ticked by mistake.")) return;
    setBusy(true);
    try { await stockBuyingApi.undoMove(data.week.weekStart); onToast("Move undone."); refresh(); }
    catch (err) { onToast((err as Error).message || "Could not undo the move. Try again."); }
    finally { setBusy(false); }
  };

  if (error) return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
      <button type="button" onClick={() => load(week)} className="ml-auto font-semibold underline">Try again</button>
    </div>
  );
  if (!data) return <div className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center text-sm text-gray-500">Working out the Stock Fund…</div>;
  if (!data.ready) return <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">The Stock Fund is still being set up. Try again in a few minutes.</div>;

  const w = data.week;
  const weekIndex = data.weeks.findIndex((x) => x.weekStart === w.weekStart);
  const older = data.weeks[weekIndex + 1]?.weekStart ?? null;
  const newer = weekIndex > 0 ? data.weeks[weekIndex - 1].weekStart : null;
  const splitTotal = Math.max(1, w.stockMoney + w.runningCosts + Math.max(0, w.profit));

  return (
    <div className="space-y-5">
      <AutoFundPanel />
      {!data.setup && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border-2 border-dashed border-[#1F8FE0]/40 bg-sky-50/60 p-5">
          <Landmark className="h-10 w-10 shrink-0 text-[#1F8FE0]" />
          <div className="min-w-[240px] flex-1">
            <p className="text-lg font-bold text-gray-900">Optional: track a Stock bank account too</p>
            <p className="text-sm text-gray-700">Pick the bank account you keep only for buying stock, and type how much is in it today. From then on, stock buys come out of it, and each week's stock money goes into it.</p>
          </div>
          <button type="button" onClick={() => setDialog("setup")} className="rounded-lg bg-[#1F8FE0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#1a7cc4]">Start the Stock Fund</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-3">
        <button type="button" disabled={!older} onClick={() => setWeek(older)} className="rounded-lg border border-gray-300 p-2 disabled:opacity-40" aria-label="Older week"><ChevronLeft className="h-4 w-4" /></button>
        <select value={w.weekStart} onChange={(e) => setWeek(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold">
          {data.weeks.map((x) => <option key={x.weekStart} value={x.weekStart}>{weekLabel(x.weekStart)}{x.current ? " (this week, so far)" : x.moved ? " · moved" : " · not moved"}</option>)}
        </select>
        <button type="button" disabled={!newer} onClick={() => setWeek(newer)} className="rounded-lg border border-gray-300 p-2 disabled:opacity-40" aria-label="Newer week"><ChevronRight className="h-4 w-4" /></button>
        {!w.finished && <span className="ml-2 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">Week still running: figures will change</span>}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-[#1F8FE0]"><Layers className="h-6 w-6" /></div>
            <div className="min-w-0">
              <p className="flex items-center gap-1 font-semibold text-gray-800">Stock Fund balance <Info className="h-4 w-4 text-gray-400" aria-label="Starting amount + stock money moved in − stock buys paid from the fund" /></p>
              <p className="mt-1 text-3xl font-bold text-[#1F8FE0]">{data.setup ? money(data.balance) : "—"}</p>
              <p className="mt-1 text-sm text-gray-600">Money kept only for buying stock</p>
              {data.setup && (
                <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm text-emerald-800">
                  <Landmark className="h-4 w-4" /> {data.setup.bankAccountLabel ? <>Separate account: <b>{data.setup.bankAccountLabel}</b></> : "No account picked yet"}
                  <button type="button" onClick={() => setDialog("setup")} className="ml-1 text-xs font-semibold underline">Change</button>
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600"><ArrowRight className="h-6 w-6" /></div>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-gray-800">Move to Stock account for this week</p>
              <p className="mt-1 text-3xl font-bold text-gray-900">{money(w.move ? w.move.amount : w.stockMoney)}</p>
              {w.move ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-sm font-semibold text-emerald-700"><Check className="h-4 w-4" /> Moved {dayLabel(w.move.movedOn)}</span>
                  {w.move.amount !== w.move.expectedAmount && <span className="text-xs text-amber-700">Asked for {money(w.move.expectedAmount)}</span>}
                  <button type="button" disabled={busy} onClick={() => void undo()} className="text-xs font-semibold text-gray-500 underline">Undo</button>
                </div>
              ) : (
                <>
                  <span className="mt-2 inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2.5 py-1 text-sm font-semibold text-amber-800"><AlertTriangle className="h-4 w-4" /> Not moved yet</span>
                  <button type="button" disabled={!w.finished || !data.setup} onClick={() => setDialog("move")}
                    className="mt-3 block w-full rounded-lg bg-[#1F8FE0] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1a7cc4] disabled:opacity-50">
                    I have moved it
                  </button>
                  {!w.finished && <p className="mt-1 text-xs text-gray-500">You can tick this once the week is over (Sunday).</p>}
                  {w.finished && !data.setup && <p className="mt-1 text-xs text-gray-500">Start the Stock Fund first.</p>}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${w.locked ? "bg-gray-100 text-gray-500" : "bg-emerald-50 text-emerald-600"}`}>{w.locked ? <Lock className="h-6 w-6" /> : <Check className="h-6 w-6" />}</div>
            <div className="min-w-0">
              <p className="font-semibold text-gray-800">Profit safe to take for this week</p>
              <p className={`mt-1 text-3xl font-bold ${w.locked ? "text-gray-400" : "text-emerald-700"}`}>{money(w.locked ? Math.max(0, w.profit) : w.safeToTake)}</p>
              {w.locked
                ? <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-gray-100 px-2.5 py-1.5 text-sm text-gray-600"><Lock className="h-4 w-4" /> Locked until stock money is moved</p>
                : <p className="mt-2 text-sm text-emerald-700">Stock money is in the Stock account. This profit is yours to take.</p>}
              {w.profit < 0 && <p className="mt-2 text-sm font-semibold text-rose-700">This week lost {money(-w.profit)}: costs and stock money were more than the cash paid in.</p>}
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-bold text-gray-900">How this week's cash was split</h2>
          <p className="text-gray-600">Cash paid in by agents: <b className="text-2xl text-[#1F8FE0]">{money(w.cashIn)}</b></p>
        </div>
        {w.cashIn <= 0 ? <p className="mt-4 text-sm text-gray-500">No cash was paid in by agents this week.</p> : (
          <>
            <div className="mt-4 flex h-12 overflow-hidden rounded-lg text-sm font-bold text-white">
              {w.stockMoney > 0 && <div className="flex items-center justify-center bg-[#1F8FE0] px-2" style={{ width: `${(w.stockMoney / splitTotal) * 100}%` }}>{money(w.stockMoney)} ({pct(w.stockMoney, w.cashIn)}%)</div>}
              {w.runningCosts > 0 && <div className="flex items-center justify-center bg-gray-400 px-2" style={{ width: `${(w.runningCosts / splitTotal) * 100}%` }}>{money(w.runningCosts)} ({pct(w.runningCosts, w.cashIn)}%)</div>}
              {w.profit > 0 && <div className="flex items-center justify-center bg-emerald-500 px-2" style={{ width: `${(w.profit / splitTotal) * 100}%` }}>{money(w.profit)} ({pct(w.profit, w.cashIn)}%)</div>}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm text-gray-700">
              <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded bg-[#1F8FE0]" /> Stock money (product cost): <b>{money(w.stockMoney)}</b></span>
              <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded bg-gray-400" /> Running costs (delivery, ads, salary): <b>{money(w.runningCosts)}</b></span>
              <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded bg-emerald-500" /> Profit: <b className={w.profit < 0 ? "text-rose-700" : ""}>{money(w.profit)}</b></span>
            </div>
          </>
        )}
        <p className="mt-3 text-xs text-gray-500">
          Stock money = the product cost inside each agent payment ({w.payments.toLocaleString("en-NG")} payments). Running costs = this week's expenses.{(w.deliveryFeesKept ?? 0) > 0 && <> Delivery fees agents kept ({money(w.deliveryFeesKept ?? 0)}) are left out: the cash came in without them.</>}
          {w.paymentsMissingCost > 0 && <span className="text-amber-700"> {w.paymentsMissingCost} payments are on orders with a product that has no cost set, so stock money may be too low.</span>}
        </p>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white">
        <h2 className="px-5 pt-4 text-xl font-bold text-gray-900">Stock Fund history</h2>
        <div className="overflow-x-auto p-3">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-700">
              <tr><th className="px-3 py-3">Date</th><th className="px-3 py-3">What happened</th><th className="px-3 py-3">In</th><th className="px-3 py-3">Out</th><th className="px-3 py-3">From profit</th><th className="px-3 py-3">Balance</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.history.map((row, i) => (
                <tr key={`${row.date}-${i}`} className={row.kind === "profit" ? "bg-rose-50 text-rose-700" : ""}>
                  <td className="whitespace-nowrap px-3 py-3">{dayLabel(row.date)}</td>
                  <td className="px-3 py-3">{row.label}</td>
                  <td className="whitespace-nowrap px-3 py-3 font-semibold text-emerald-700">{row.moneyIn > 0 ? `+${money(row.moneyIn)}` : "—"}</td>
                  <td className="whitespace-nowrap px-3 py-3 font-semibold text-rose-700">{row.moneyOut > 0 ? `−${money(row.moneyOut)}` : "—"}</td>
                  <td className="whitespace-nowrap px-3 py-3 font-semibold text-rose-700">{row.fromProfit > 0 ? `−${money(row.fromProfit)}` : "—"}</td>
                  <td className="whitespace-nowrap px-3 py-3 font-bold text-gray-900">{money(row.balance)}</td>
                </tr>
              ))}
              {data.history.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-500">Nothing yet. Start the Stock Fund to see its history here.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {dialog === "setup" && <SetupDialog data={data} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); onToast("Stock Fund saved."); refresh(); }} />}
      {dialog === "move" && <MoveDialog data={data} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); onToast("Stock money marked as moved. This week's profit is now safe to take."); refresh(); }} />}
    </div>
  );
}

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-900">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}
const box = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-[#1F8FE0]";

function SetupDialog({ data, onClose, onSaved }: { data: StockFundData; onClose: () => void; onSaved: () => void }) {
  const [accountId, setAccountId] = useState(data.setup?.bankAccountId ?? "");
  const [amount, setAmount] = useState(data.setup ? String(data.setup.openingAmount) : "");
  const [startedOn, setStartedOn] = useState(data.setup?.startedOn ?? todayLagos());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const value = parseMoney(amount);
    if (!Number.isFinite(value)) return setError(popProblem("Type how much is in the Stock account today, like 2500000. Type 0 if it is empty."));
    setSaving(true); setError(null);
    try { await stockBuyingApi.setupFund({ bankAccountId: accountId || null, openingAmount: value, startedOn }); onSaved(); }
    catch (err) { setError((err as Error).message || "The Stock Fund was not saved. Try again."); }
    finally { setSaving(false); }
  };
  return (
    <Shell title={data.setup ? "Change the Stock Fund" : "Start the Stock Fund"} onClose={onClose}>
      {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      <div className="space-y-4 text-sm">
        <label className="block"><span className="mb-1 block font-semibold text-gray-800">Stock account</span>
          <select className={box} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">No account picked yet</option>
            {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
          <span className="mt-1 block text-xs text-gray-500">Use an account kept only for stock. Add one in Finance &amp; Accounting › Cash Flow › Bank Accounts.</span>
        </label>
        <label className="block"><span className="mb-1 block font-semibold text-gray-800">Money in it on the start date</span>
          <div className="relative"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">{currencySymbol()}</span>
            <input className={`${box} pl-8`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 2500000" /></div>
        </label>
        <label className="block"><span className="mb-1 block font-semibold text-gray-800">Start date</span>
          <input type="date" className={box} value={startedOn} max={todayLagos()} onChange={(e) => setStartedOn(e.target.value)} />
          <span className="mt-1 block text-xs text-gray-500">Stock buys from this date are paid from the fund.</span>
        </label>
      </div>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold">Cancel</button>
        <button type="button" disabled={saving} onClick={() => void save()} className="rounded-lg bg-[#1F8FE0] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{saving ? "Saving…" : "Save"}</button>
      </div>
    </Shell>
  );
}

function MoveDialog({ data, onClose, onSaved }: { data: StockFundData; onClose: () => void; onSaved: () => void }) {
  const w = data.week;
  const [amount, setAmount] = useState(String(Math.round(w.stockMoney)));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = parseMoney(amount);
  const short = Number.isFinite(value) && value < w.stockMoney - 0.5;
  const save = async () => {
    if (!Number.isFinite(value)) return setError(popProblem("Type how much you moved, like 1920000."));
    if (short && !note.trim()) return setError(popProblem("You moved less than the stock money. Type why, so it is on record."));
    setSaving(true); setError(null);
    try { await stockBuyingApi.markMoved({ weekStart: w.weekStart, amount: value, note: note.trim() || null }); onSaved(); }
    catch (err) { setError((err as Error).message || "The move was not saved. Try again."); }
    finally { setSaving(false); }
  };
  return (
    <Shell title="I have moved the stock money" onClose={onClose}>
      {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      <p className="mb-4 text-sm text-gray-700">Week of {weekLabel(w.weekStart, w.weekEnd)}. Stock money for this week: <b>{money(w.stockMoney)}</b>{data.setup?.bankAccountLabel ? <>, to <b>{data.setup.bankAccountLabel}</b></> : null}.</p>
      <div className="space-y-4 text-sm">
        <label className="block"><span className="mb-1 block font-semibold text-gray-800">Amount you moved</span>
          <div className="relative"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">{currencySymbol()}</span>
            <input className={`${box} pl-8`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        </label>
        {short && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">That is {money(w.stockMoney - value)} less than the stock money. The fund will be short by that much.</p>}
        <label className="block"><span className="mb-1 block font-semibold text-gray-800">Note {short ? <span className="text-rose-500">*</span> : <span className="font-normal text-gray-500">(optional)</span>}</span>
          <textarea className={`${box} min-h-[64px]`} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Moved by transfer from Opay" />
        </label>
      </div>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold">Cancel</button>
        <button type="button" disabled={saving} onClick={() => void save()} className="rounded-lg bg-[#1F8FE0] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{saving ? "Saving…" : "Save"}</button>
      </div>
    </Shell>
  );
}
