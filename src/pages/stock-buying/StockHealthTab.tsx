import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Banknote, BarChart3, Box, CheckCircle2, Coins, Filter, Info, Layers, MapPin, Sparkles, Truck, Users, Warehouse, X } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { stockBuyingApi, type HealthStatus, type StockDetailPeriod, type StockHealthData, type StockProductDetail } from "../../lib/api";
import { currencySymbol, isMoneyHidden, money, shortMoney } from "../../lib/money-privacy";

/** ₦29.7m, like the design: one decimal, so a ₦0.6m change still shows. */
const millions = (v: number) => {
  if (isMoneyHidden() || Math.abs(v) < 1_000_000) return shortMoney(v);
  return `${v < 0 ? "-" : ""}${currencySymbol()}${(Math.abs(v) / 1_000_000).toFixed(1)}m`;
};

// Stock Health (Bright, 5 Dec 2026, design 3). Part 3 of Stock Buying.
//  1. Where this month's profit went: cash, or stock bought above the plan.
//  2. Capital check: stock at cost + Stock Fund + cash with agents, weekly trend.
//  3. Months of stock held per product.

const pcs = (n: number) => Math.round(n).toLocaleString("en-NG");
const monthName = (key: string) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString("en-NG", { month: "long", year: "numeric" });
const dayShort = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short" });

const STATUS: Record<HealthStatus, { label: string; chip: string; bar: string }> = {
  overstocked: { label: "Overstocked", chip: "bg-rose-50 text-rose-700", bar: "bg-rose-500" },
  buy_soon: { label: "Buy soon", chip: "bg-amber-50 text-amber-700", bar: "bg-amber-500" },
  healthy: { label: "Healthy", chip: "bg-emerald-50 text-emerald-700", bar: "bg-emerald-500" },
  not_selling: { label: "Not selling", chip: "bg-rose-50 text-rose-700", bar: "bg-rose-500" }
};
const monthsColour = (s: HealthStatus) => (s === "healthy" ? "text-emerald-700" : s === "buy_soon" ? "text-amber-600" : "text-rose-700");

function Section({ icon: Icon, title, right, children }: { icon: typeof Box; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-[#1F8FE0]"><Icon className="h-5 w-5" /></div>
        <h2 className="text-xl font-bold text-gray-900">{title}</h2>
        {right && <div className="ml-auto">{right}</div>}
      </div>
      {children}
    </div>
  );
}


const VERDICT: Record<StockProductDetail["hubs"][number]["advice"]["verdict"], { chip: string; card: string }> = {
  send: { chip: "bg-[#1F8FE0] text-white", card: "border-sky-200 bg-sky-50/60" },
  enough: { chip: "bg-emerald-50 text-emerald-700", card: "border-emerald-100 bg-emerald-50/40" },
  too_much: { chip: "bg-rose-50 text-rose-700", card: "border-rose-100 bg-rose-50/40" },
  not_selling: { chip: "bg-rose-50 text-rose-700", card: "border-rose-100 bg-rose-50/40" }
};
const verdictLabel = (a: StockProductDetail["hubs"][number]["advice"]) =>
  a.verdict === "send" ? `Send ${pcs(a.send)} pcs` : a.verdict === "enough" ? "Don't send: enough" : a.verdict === "too_much" ? "Don't send: too much" : "Don't send: not selling";


function Tile({ icon: Icon, label, value, sub, tone = "default" }: { icon: typeof Box; label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "default" | "muted" }) {
  return (
    <div className={`rounded-xl p-3 ${tone === "muted" ? "border border-dashed border-gray-300 bg-white" : "bg-gray-50"}`}>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500"><Icon className="h-4 w-4" /> {label}</p>
      <p className={`mt-1 text-xl font-bold ${tone === "muted" ? "text-gray-500" : "text-gray-900"}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}

/** One product, every number (Bright, 6 Dec 2026: "a very detailed breakdown"). */
const PERIODS: Array<{ key: StockDetailPeriod; label: string }> = [
  { key: "this_week", label: "This Week" }, { key: "last_week", label: "Last Week" },
  { key: "this_month", label: "This Month" }, { key: "last_month", label: "Last Month" }
];
const WINDOWS = [7, 14, 21, 28];
const windowName = (days: number) => (days === 7 ? "1 week" : `${days / 7} weeks`);
const dayRange = (from: string, to: string) => `${dayShort(from)} – ${dayShort(to)}`;

function ProductBreakdown({ productId, month, onClose }: { productId: string; month: string; onClose: () => void }) {
  const [d, setD] = useState<StockProductDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Week by week like Stock Intelligence (Bright, 6 Dec 2026).
  const [period, setPeriod] = useState<StockDetailPeriod>("this_week");
  const [windowDays, setWindowDays] = useState(7);
  const load = useCallback(() => {
    setError(null);
    stockBuyingApi.healthProduct(productId, { month, period, windowDays }).then(setD)
      .catch((err: Error) => setError(err.message || "Could not load this product's breakdown. Check your connection and try again."));
  }, [productId, month, period, windowDays]);
  useEffect(() => load(), [load]);

  if (error) return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
      <button type="button" onClick={load} className="ml-auto font-semibold underline">Try again</button>
    </div>
  );
  if (!d) return <div className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-500">Working out the breakdown…</div>;

  const st = d.stock;
  const over = d.settings.overstockMonths;
  const barMax = Math.max(3, over * 2);
  const maxWeek = Math.max(1, ...d.weekly.map((w) => w.total));
  const periodLabel = PERIODS.find((p) => p.key === d.period)?.label ?? monthName(d.month);
  const cashGross = d.monthMoney.cashIn - d.monthMoney.stockMoney;
  return (
    <div className="rounded-xl border-2 border-[#1F8FE0]/40 bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        {d.product.imageUrl
          ? <img src={d.product.imageUrl} alt="" className="h-14 w-16 shrink-0 rounded-lg object-cover" />
          : <div className="flex h-14 w-16 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><Box className="h-6 w-6" /></div>}
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-gray-900">{d.product.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className={`rounded-lg px-2.5 py-1 text-sm ${STATUS[st.status].chip}`}>{STATUS[st.status].label}</span>
            <span className={`rounded-full px-2.5 py-1 ${d.product.onOrderForm ? "bg-sky-50 text-[#1F8FE0]" : "bg-gray-100 text-gray-600"}`}>{d.product.onOrderForm ? "On the order form" : "Gift / add-on only"}</span>
            <span className="text-gray-500">Cost {money(d.product.unitCost)} a piece</span>
          </div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
          <X className="h-4 w-4" /> Close
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-gray-50/70 p-2">
        {PERIODS.map((p) => (
          <button key={p.key} type="button" onClick={() => setPeriod(p.key)}
            className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${period === p.key ? "border border-emerald-200 bg-emerald-50 text-emerald-800" : "text-gray-600 hover:bg-white"}`}>{p.label}</button>
        ))}
        <span className="ml-1 text-sm text-gray-500">{dayRange(d.periodFrom, d.periodTo)}</span>
        <label className="ml-auto flex items-center gap-2 text-sm text-gray-600">
          Window:
          <select value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-900">
            {WINDOWS.map((w) => <option key={w} value={w}>{windowName(w)}</option>)}
          </select>
        </label>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Tile icon={Users} label="With agents" value={`${pcs(st.withAgents)} pcs`} sub={(() => { const n = d.hubs.filter((h) => h.left > 0).length; return `${n} hub${n === 1 ? "" : "s"}`; })()} />
        <Tile icon={Truck} label="On the way to agents" value={`${pcs(st.onTheWay)} pcs`} sub="waybills in transit" />
        <Tile icon={BarChart3} label="Sells per month" value={`${pcs(st.soldPerMonth)} pcs`} sub={`about ${pcs((st.soldPerMonth * 12) / 52)} a week · last ${d.settings.monthsToAverage} months`} />
        <Tile icon={Layers} label="Months held" value={<span className={monthsColour(st.status)}>{st.monthsHeld === null ? (st.held > 0 ? "No sales" : "—") : `${st.monthsHeld} month${st.monthsHeld === 1 ? "" : "s"}`}</span>} sub={`${pcs(st.held)} pcs ÷ ${pcs(st.soldPerMonth)} a month`} />
        <Tile icon={Coins} label="Money tied up" value={money(st.moneyTiedUp)} sub={st.extraValue > 0 ? <span className="text-rose-700">{money(st.extraValue)} ({pcs(st.extraPieces)} pcs) above {over} months</span> : `nothing above ${over} months`} />
        <Tile icon={Warehouse} label="Warehouse (not counted)" value={`${pcs(st.warehouse)} pcs`} sub={money(st.warehouse * d.product.unitCost)} tone="muted" />
      </div>

      <div className="mt-5 rounded-xl border border-violet-100 bg-gradient-to-br from-violet-50/70 via-white to-sky-50/60 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-5 w-5 text-violet-600" />
          <p className="font-bold text-gray-900">Restock advice: each agent</p>
          <span className="text-xs text-gray-500">from the last {windowName(d.restock.windowDays)} of deliveries · same rule as Stock Intelligence</span>
        </div>
        <p className="mt-2 text-[15px] text-gray-800">
          {d.restock.sendTotal > 0
            ? <>Send <b className="text-[#1F8FE0]">{pcs(d.restock.sendTotal)} pcs</b> to <b>{d.restock.sendHubs}</b> hub{d.restock.sendHubs === 1 ? "" : "s"}.</>
            : <>No hub needs a restock right now.</>}
          {d.restock.enoughHubs > 0 && <> <b>{d.restock.enoughHubs}</b> ha{d.restock.enoughHubs === 1 ? "s" : "ve"} enough: don't send.</>}
          {d.restock.tooMuchHubs > 0 && <> <b className="text-rose-700">{d.restock.tooMuchHubs}</b> hold{d.restock.tooMuchHubs === 1 ? "s" : ""} too much ({pcs(d.restock.tooMuchPieces)} pcs could move to a hub that is short).</>}
        </p>
        <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {d.hubs.map((h) => (
            <div key={h.locationId} className={`rounded-xl border p-3 ${VERDICT[h.advice.verdict].card}`}>
              <div className="flex items-start gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-gray-900">{h.state || h.hubName}</p>
                  <p className="truncate text-xs text-gray-500">{h.agentName}</p>
                </div>
                <span className={`ml-auto shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${VERDICT[h.advice.verdict].chip}`}>
                  {h.advice.verdict === "enough" && <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />}{verdictLabel(h.advice)}
                </span>
              </div>
              {h.advice.urgency === "Critical" && <p className="mt-1 text-xs font-bold text-rose-700">Urgent: runs out before a restock can arrive.</p>}
              <ul className="mt-2 space-y-0.5 text-xs leading-5 text-gray-600">
                {h.advice.reasons.map((r, i) => <li key={i}>• {r}</li>)}
              </ul>
            </div>
          ))}
          {d.hubs.length === 0 && <p className="text-sm text-gray-500">No agent holds or sold this product recently.</p>}
        </div>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.2fr_1fr]">
        <div>
          <p className="mb-2 text-sm font-semibold text-gray-700">Pieces delivered week by week</p>
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
              <tr><th className="px-3 py-2">Week</th><th className="px-3 py-2">Sold (main)</th><th className="px-3 py-2">Add-on</th><th className="px-3 py-2">Free gift</th><th className="px-3 py-2">Total</th><th className="px-3 py-2">Orders</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {[...d.weekly].reverse().map((w, i) => (
                <tr key={w.weekStart} className={w.soFar ? "bg-emerald-50/40" : ""}>
                  <td className="whitespace-nowrap px-3 py-2 font-semibold text-gray-800">
                    {w.soFar ? "This week" : i === 1 ? "Last week" : dayRange(w.weekStart, w.weekEnd)}
                    {(w.soFar || i === 1) && <span className="ml-1 text-xs font-normal text-gray-500">{dayRange(w.weekStart, w.weekEnd)}</span>}
                  </td>
                  <td className="px-3 py-2">{pcs(w.main)}</td>
                  <td className="px-3 py-2">{pcs(w.addOn)}</td>
                  <td className="px-3 py-2">{pcs(w.gift)}</td>
                  <td className="min-w-[120px] px-3 py-2">
                    <p className="font-bold text-gray-900">{pcs(w.total)}</p>
                    <div className="mt-1 h-1.5 rounded-full bg-gray-100"><div className="h-1.5 rounded-full bg-[#1F8FE0]" style={{ width: `${(w.total / maxWeek) * 100}%` }} /></div>
                  </td>
                  <td className="px-3 py-2">{pcs(w.orders)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-gray-500">Orders = delivered orders where this is the main product. Weeks run Sunday to Saturday. Gifts and add-ons use stock too, so they count in sells per month.</p>
        </div>

        <div className="space-y-3">
          <p className="text-sm font-semibold text-gray-700">{periodLabel} <span className="font-normal text-gray-500">({dayRange(d.periodFrom, d.periodTo)})</span></p>
          <div className="rounded-xl bg-gray-50 p-3">
            <p className="text-xs font-semibold text-gray-500">Orders placed for it</p>
            <p className="text-xl font-bold text-gray-900">{pcs(d.monthMoney.ordersPlaced)}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {d.monthMoney.byStatus.map((b) => (
                <span key={b.status} className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-gray-700 shadow-sm">{b.status} · {b.count}</span>
              ))}
            </div>
          </div>
          <div className="divide-y divide-gray-200 rounded-xl bg-gray-50 px-3 text-sm">
            <div className="flex items-baseline justify-between gap-3 py-2"><span className="text-gray-600">Cash paid in on its orders <span className="text-xs text-gray-400">({pcs(d.monthMoney.payments)} payments)</span></span><b className="text-gray-900">{money(d.monthMoney.cashIn)}</b></div>
            <div className="flex items-baseline justify-between gap-3 py-2"><span className="text-gray-600">Stock money in it <span className="text-xs text-gray-400">(goes back to stock)</span></span><b className="text-gray-900">− {money(d.monthMoney.stockMoney)}</b></div>
            <div className="flex items-baseline justify-between gap-3 py-2"><span className="font-semibold text-gray-700">Left after stock <span className="text-xs font-normal text-gray-400">(before running costs)</span></span><b className="text-[#1F8FE0]">{money(cashGross)}</b></div>
          </div>
          <div className="rounded-xl border border-sky-100 bg-sky-50 p-3 text-sm text-gray-700">
            <b>Buy Plan:</b> need {pcs(d.plan.need)} pcs, already have {pcs(d.plan.alreadyHave)} (warehouse included) →{" "}
            {d.plan.safeToBuy > 0 ? <b className="text-[#1F8FE0]">safe to buy {pcs(d.plan.safeToBuy)} pcs</b> : <b className="text-rose-700">don't buy now</b>}.
          </div>
        </div>
      </div>

      <div className="mt-5">
        <p className="mb-2 text-sm font-semibold text-gray-700">By agent hub</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
              <tr><th className="px-3 py-2">Agent / hub</th><th className="px-3 py-2">With agent</th><th className="px-3 py-2">On the way</th><th className="px-3 py-2">Sells per month</th><th className="px-3 py-2">Months held</th><th className="px-3 py-2">Money tied up</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Restock</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {d.hubs.map((h) => (
                <tr key={h.locationId}>
                  <td className="px-3 py-2">
                    <p className="font-semibold text-gray-900">{h.agentName}</p>
                    <p className="flex items-center gap-1 text-xs text-gray-500"><MapPin className="h-3 w-3" /> {[h.hubName, h.state].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className="px-3 py-2">{pcs(h.left)}</td>
                  <td className="px-3 py-2">{h.onTheWay > 0 ? pcs(h.onTheWay) : "—"}</td>
                  <td className="px-3 py-2">{pcs(h.soldPerMonth)}</td>
                  <td className="min-w-[150px] px-3 py-2">
                    <p className={`font-bold ${monthsColour(h.status)}`}>{h.monthsHeld === null ? (h.left + h.onTheWay > 0 ? "No sales" : "—") : `${h.monthsHeld} months`}</p>
                    <div className="mt-1 h-1.5 rounded-full bg-gray-100"><div className={`h-1.5 rounded-full ${STATUS[h.status].bar}`} style={{ width: `${h.monthsHeld === null ? (h.left + h.onTheWay > 0 ? 100 : 0) : Math.min(100, (h.monthsHeld / barMax) * 100)}%` }} /></div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="font-semibold">{money(h.value)}</span>
                    {h.extraValue > 0 && <p className="text-xs text-rose-700">{money(h.extraValue)} is extra</p>}
                  </td>
                  <td className="px-3 py-2"><span className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold ${STATUS[h.status].chip}`}>{h.left + h.onTheWay === 0 && h.soldPerMonth > 0 ? "Out of stock" : STATUS[h.status].label}</span></td>
                  <td className="px-3 py-2"><span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${VERDICT[h.advice.verdict].chip}`}>{verdictLabel(h.advice)}</span></td>
                </tr>
              ))}
              {d.hubs.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-gray-500">No agent holds or sold this product in the last {d.settings.monthsToAverage} months.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-gray-500">Each hub's sells per month = pieces it delivered over the last {d.settings.monthsToAverage} full months ÷ {d.settings.monthsToAverage}.</p>
      </div>
    </div>
  );
}

export function StockHealthTab() {
  const [data, setData] = useState<StockHealthData | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Product filter (Bright, 6 Dec 2026): order-form products first; pick one for its breakdown.
  const [productId, setProductId] = useState("");
  const [showAll, setShowAll] = useState(false);

  const load = useCallback((m: string | null) => {
    setError(null);
    stockBuyingApi.health(m).then(setData).catch((err: Error) => setError(err.message || "Could not load Stock Health. Check your connection and refresh."));
  }, []);
  useEffect(() => load(month), [load, month]);

  if (error) return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
      <button type="button" onClick={() => load(month)} className="ml-auto font-semibold underline">Try again</button>
    </div>
  );
  if (!data) return <div className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center text-sm text-gray-500">Checking stock health…</div>;

  const p = data.profit;
  const c = data.capital;
  const over = data.settings.overstockMonths;
  const cashShare = p.profit > 0 ? Math.round((p.inCash / p.profit) * 100) : 0;
  const barMax = Math.max(3, over * 2);
  const chart = c.weeks.map((w) => ({ week: dayShort(w.weekStart), total: w.total }));
  const missingCost = data.products.filter((r) => r.missingCost && r.held > 0);
  const tableRows = data.products.filter((r) => showAll || r.onOrderForm !== false || r.productId === productId);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><Filter className="h-4 w-4" /> Product</span>
        <select value={productId} onChange={(e) => setProductId(e.target.value)} className="min-w-[240px] rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold">
          <option value="">All order-form products</option>
          <optgroup label="On the order form">
            {data.products.filter((r) => r.onOrderForm !== false).map((r) => <option key={r.productId} value={r.productId}>{r.name}</option>)}
          </optgroup>
          {data.products.some((r) => r.onOrderForm === false) && (
            <optgroup label="Gifts & add-ons">
              {data.products.filter((r) => r.onOrderForm === false).map((r) => <option key={r.productId} value={r.productId}>{r.name}</option>)}
            </optgroup>
          )}
        </select>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="rounded border-gray-300" />
          Show gifts &amp; add-ons in the table
        </label>
        {productId && <button type="button" onClick={() => setProductId("")} className="ml-auto text-sm font-semibold text-[#1F8FE0] hover:underline">Back to all products</button>}
      </div>

      {productId && <ProductBreakdown productId={productId} month={data.month} onClose={() => setProductId("")} />}

      {!data.ready && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Stock Health is still being set up, so the weekly capital trend is not saved yet. Try again in a few minutes.</div>}

      <Section icon={BarChart3} title={`${monthName(data.month).split(" ")[0]} profit: where did it go?`}
        right={
          <select value={data.month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold">
            {data.months.map((m, i) => <option key={m} value={m}>{monthName(m)}{i === 0 ? " (so far)" : ""}</option>)}
          </select>
        }>
        <div className="flex flex-wrap items-center gap-6">
          <div className="min-w-[220px]">
            <p className="text-gray-600">{p.profit >= 0 ? "You made" : "You lost"}</p>
            <p className={`text-4xl font-bold ${p.profit >= 0 ? "text-[#1F8FE0]" : "text-rose-700"}`}>{money(Math.abs(p.profit))} <span className="text-lg font-medium text-gray-500">{p.profit >= 0 ? "profit" : "this month"}</span></p>
          </div>
          <div className="min-w-[300px] flex-1">
            {p.profit > 0 ? (
              <div className="flex h-16 overflow-hidden rounded-xl text-white">
                {p.inCash > 0 && (
                  <div className="flex min-w-[150px] items-center gap-3 bg-emerald-600 px-4" style={{ width: `${cashShare}%` }}>
                    <Banknote className="h-7 w-7 shrink-0" />
                    <div className="min-w-0"><p className="text-sm">In cash</p><p className="text-xl font-bold">{money(p.inCash)}</p></div>
                    <span className="ml-auto rounded-full bg-white/20 px-2 py-0.5 text-sm font-bold">{cashShare}%</span>
                  </div>
                )}
                {p.inExtraStock > 0 && (
                  <div className="flex min-w-[170px] flex-1 items-center gap-3 bg-orange-500 px-4">
                    <Box className="h-7 w-7 shrink-0" />
                    <div className="min-w-0"><p className="text-sm">Sitting in extra stock</p><p className="text-xl font-bold">{money(p.inExtraStock)}</p></div>
                    <span className="ml-auto rounded-full bg-white/20 px-2 py-0.5 text-sm font-bold">{100 - cashShare}%</span>
                  </div>
                )}
              </div>
            ) : (
              <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">No profit to split: running costs and stock money were more than the cash agents paid in.</p>
            )}
            <p className="mt-2 flex items-center gap-1.5 text-sm text-gray-600">
              <Info className="h-4 w-4 shrink-0" />
              {p.inExtraStock > 0
                ? "Extra stock = pieces bought this month above the Buy Plan's safe amount."
                : "No stock bought above the Buy Plan this month. Only buys saved in Stock Buys count here."}
            </p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-lg bg-gray-50 px-3 py-2">Cash paid in by agents: <b>{money(p.cashIn)}</b></div>
          <div className="rounded-lg bg-gray-50 px-3 py-2">Stock money (product cost): <b>{money(p.stockMoney)}</b></div>
          <div className="rounded-lg bg-gray-50 px-3 py-2">Running costs: <b>{money(p.runningCosts)}</b></div>
        </div>
        <p className="mt-2 text-xs text-gray-500">
          {money(p.cashIn)} − {money(p.stockMoney)} − {money(p.runningCosts)} = {money(p.profit)}.
          {(p.deliveryFeesKept ?? 0) > 0 && <> Delivery fees agents kept ({money(p.deliveryFeesKept ?? 0)}) are not in running costs: the cash came in without them.</>}
        </p>
        {p.extraStockNow > 0 && (
          <p className="mt-3 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm text-orange-800">
            Right now <b>{money(p.extraStockNow)}</b> of stock with agents (and on the way) is more than {over} months of sales. That is money that could be cash.
          </p>
        )}
      </Section>

      <Section icon={Coins} title="Your money (capital check)">
        <div className="grid gap-6 xl:grid-cols-[1fr_1.1fr]">
          <div>
            <p className="mb-2 text-sm font-semibold text-gray-700">Total capital over the last 12 weeks</p>
            {chart.length >= 2 ? (
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chart} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                    <defs><linearGradient id="capFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1F8FE0" stopOpacity={0.25} /><stop offset="100%" stopColor="#1F8FE0" stopOpacity={0} /></linearGradient></defs>
                    <CartesianGrid stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="week" tick={{ fontSize: 12, fill: "#6b7280" }} tickLine={false} axisLine={false} />
                    <YAxis tickFormatter={(v: number) => millions(v)} tick={{ fontSize: 12, fill: "#6b7280" }} tickLine={false} axisLine={false} width={70} domain={["auto", "auto"]} />
                    <Tooltip formatter={(v: number) => [money(v), "Total capital"]} labelFormatter={(l: string) => `Week of ${l}`} />
                    <Area type="monotone" dataKey="total" stroke="#1F8FE0" strokeWidth={2.5} fill="url(#capFill)" dot={{ r: 3.5, fill: "#1F8FE0" }} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-gray-300 bg-gray-50 px-6 py-6 text-center text-sm text-gray-600">
                <p className="text-2xl font-bold text-[#1F8FE0]">{millions(c.total)}</p>
                <p className="mt-1">This week is saved. The line fills in week by week from here, so check back next week.</p>
              </div>
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-[130px] flex-1 rounded-xl bg-gray-50 p-3">
                <p className="flex items-center gap-1.5 text-sm text-gray-600"><Box className="h-4 w-4" /> Agent stock at cost</p>
                <p className="mt-1 text-xl font-bold text-gray-900">{millions(c.stockValue)}</p>
              </div>
              <span className="text-xl font-bold text-gray-400">+</span>
              <div className="min-w-[130px] flex-1 rounded-xl bg-gray-50 p-3">
                <p className="flex items-center gap-1.5 text-sm text-gray-600"><Layers className="h-4 w-4" /> Stock Fund{c.fundAuto ? " (auto)" : ""}</p>
                <p className={`mt-1 text-xl font-bold ${c.fund < 0 ? "text-rose-700" : "text-gray-900"}`}>{c.fundStarted ? millions(c.fund) : "Not started"}</p>
              </div>
              <span className="text-xl font-bold text-gray-400">+</span>
              <div className="min-w-[130px] flex-1 rounded-xl bg-gray-50 p-3">
                <p className="flex items-center gap-1.5 text-sm text-gray-600"><Users className="h-4 w-4" /> With agents</p>
                <p className="mt-1 text-xl font-bold text-gray-900">{millions(c.withAgents)}</p>
              </div>
              <span className="text-xl font-bold text-gray-400">=</span>
              <div className="min-w-[140px] flex-1 rounded-xl border-2 border-[#1F8FE0] bg-sky-50 p-3">
                <p className="text-sm font-semibold text-[#1F8FE0]">Total capital</p>
                <p className="mt-1 text-2xl font-bold text-gray-900">{millions(c.total)}</p>
              </div>
            </div>
            {c.change !== null && (
              <p className={`mt-4 inline-flex items-center gap-2 rounded-lg px-3 py-2 font-semibold ${c.change >= 0 ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                {c.change >= 0 ? <ArrowUp className="h-5 w-5" /> : <ArrowDown className="h-5 w-5" />}
                {c.change >= 0 ? "Up" : "Down"} {millions(Math.abs(c.change))} vs last week
              </p>
            )}
            <p className="mt-3 text-xs text-gray-500">
              Agent stock at cost = pieces agents hold in their hubs + waybills on the way to them, at each product's cost. The warehouse is not counted. With agents = cash collected by agents and not yet handed over.
              {c.fundAuto && ` Stock Fund = stock money agents paid in − warehouse waybills agents received (at cost), since ${dayShort(c.fundAuto.start)}.`}
              {!c.fundStarted && " Start the Stock Fund to add its balance here."}
            </p>
          </div>
        </div>
      </Section>

      <Section icon={Box} title={showAll ? "Months of stock held per product" : "Months of stock held: order-form products"}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-700">
              <tr>
                <th className="px-3 py-3">Product</th><th className="px-3 py-3">With agents + on the way</th><th className="px-3 py-3">Sells per month</th>
                <th className="px-3 py-3"><span className="inline-flex items-center gap-1">Months held <Info className="h-3.5 w-3.5" aria-label="Pieces held ÷ pieces sold per month" /></span></th>
                <th className="px-3 py-3">Money tied up</th><th className="px-3 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {tableRows.map((row) => (
                <tr key={row.productId} onClick={() => setProductId(row.productId)} title="Open the full breakdown"
                  className={`cursor-pointer hover:bg-sky-50/60 ${row.productId === productId ? "bg-sky-50" : ""}`}>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-3">
                      {row.imageUrl ? <img src={row.imageUrl} alt="" className="h-11 w-14 shrink-0 rounded-lg object-cover" /> : <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><Box className="h-5 w-5" /></div>}
                      <span className="font-semibold text-gray-900">{row.name}</span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    {row.withAgents === undefined ? pcs(row.held) : (
                      <span title={`${pcs(row.withAgents)} with agents + ${pcs(row.onTheWay ?? 0)} on the way = ${pcs(row.held)}`}>
                        <b className="text-gray-900">{pcs(row.withAgents)}</b>
                        {(row.onTheWay ?? 0) > 0 && <span className="text-amber-700"> + {pcs(row.onTheWay ?? 0)} <span className="text-xs">on the way</span></span>}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">{pcs(row.soldPerMonth)}</td>
                  <td className="min-w-[180px] px-3 py-3">
                    <p className={`font-bold ${monthsColour(row.status)}`}>{row.monthsHeld === null ? (row.held > 0 ? "No sales" : "—") : `${row.monthsHeld} months`}</p>
                    <div className="mt-1 h-2 rounded-full bg-gray-100">
                      <div className={`h-2 rounded-full ${STATUS[row.status].bar}`} style={{ width: `${row.monthsHeld === null ? (row.held > 0 ? 100 : 0) : Math.min(100, (row.monthsHeld / barMax) * 100)}%` }} />
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    <span className="font-semibold">{row.missingCost ? "No cost set" : money(row.moneyTiedUp)}</span>
                    {row.extraValue > 0 && <p className="text-xs text-rose-700">{money(row.extraValue)} is extra</p>}
                  </td>
                  <td className="px-3 py-3"><span className={`whitespace-nowrap rounded-lg px-3 py-1 text-sm font-semibold ${STATUS[row.status].chip}`}>{STATUS[row.status].label}</span></td>
                </tr>
              ))}
              {tableRows.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-500">{data.products.length === 0 ? "No products in this branch yet." : "No order-form products hold stock. Tick \"Show gifts & add-ons\" to see the rest."}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-gray-600">
          <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-emerald-500" /> {data.settings.monthsToCover}–{over} months (healthy)</span>
          <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-amber-500" /> Under {data.settings.monthsToCover} month{data.settings.monthsToCover === 1 ? "" : "s"} (buy soon)</span>
          <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-rose-500" /> Over {over} months (overstocked)</span>
        </div>
        {missingCost.length > 0 && <p className="mt-2 text-xs text-amber-700">{missingCost.length} product{missingCost.length === 1 ? " has" : "s have"} no cost set, so the money tied up is too low. Set costs in Products &amp; Stock.</p>}
      </Section>
    </div>
  );
}
