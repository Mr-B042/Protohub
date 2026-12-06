import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Banknote, BarChart3, Box, Coins, Info, Layers, Users } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { stockBuyingApi, type HealthStatus, type StockHealthData } from "../../lib/api";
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

export function StockHealthTab() {
  const [data, setData] = useState<StockHealthData | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="space-y-5">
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
                <p className="flex items-center gap-1.5 text-sm text-gray-600"><Layers className="h-4 w-4" /> Stock Fund</p>
                <p className="mt-1 text-xl font-bold text-gray-900">{c.fundStarted ? millions(c.fund) : "Not started"}</p>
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
              {!c.fundStarted && " Start the Stock Fund to add its balance here."}
            </p>
          </div>
        </div>
      </Section>

      <Section icon={Box} title="Months of stock held per product">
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
              {data.products.map((row) => (
                <tr key={row.productId}>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-3">
                      {row.imageUrl ? <img src={row.imageUrl} alt="" className="h-11 w-14 shrink-0 rounded-lg object-cover" /> : <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><Box className="h-5 w-5" /></div>}
                      <span className="font-semibold text-gray-900">{row.name}</span>
                    </div>
                  </td>
                  <td className="px-3 py-3">{pcs(row.held)}</td>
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
              {data.products.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-500">No products in this branch yet.</td></tr>}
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
