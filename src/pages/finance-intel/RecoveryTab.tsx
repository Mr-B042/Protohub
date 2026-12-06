import { useMemo, useState } from "react";
import {
  BarChart3, Boxes, CheckCircle2, ChevronRight, Layers, Lightbulb, Package, Percent, RefreshCcw,
  Search, ShoppingBag, Tag as TagIcon, Target, Wallet
} from "lucide-react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Donut, Empty, downloadCsv, select } from "../expense-intel/ui";
import PeriodBar, { type TabProps } from "./PeriodBar";
import { BarRow, FitText, Panel, Say, Stat, StockState, SubTabs, Tag, card, compact, linkBtn, n0, p1, td, th } from "./kit";
import {
  RECOVERY_TONE, adSpendIn, afterSellingCosts, agentTable, buckets, costByDay, counted, dayLabel, deliveredFor, cohort, inRange,
  piecesOf, productTable, recovery, recoveryLabel, stockAtEnd, sum, type Period
} from "./model";

/** Tab 2 of Finance & Accounting: money put into each product, and how much has come back (spec §5 + design). */

const SUB = ["Daily Breakdown", "Agent Breakdown", "Stock Movement", "Cost & Expense Log", "Batches"] as const;
type Sub = (typeof SUB)[number];
const GREEN = "#16A34A", PURPLE_L = "#8B5CF6", BLUE = "#3B82F6", AMBER = "#F59E0B";

export default function RecoveryTab({ ctx, stock, stockError, stockLoading, reloadStock, exporter, view, setView }: TabProps) {
  const { today, money } = ctx;
  const { period, filter } = view;
  const cp = counted(period, today);
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState("");
  const [sub, setSub] = useState<Sub>("Daily Breakdown");
  const [measure, setMeasure] = useState<"cost" | "cash">("cost");

  // Every product with money in it since the stock log start, with its recovery and contribution to date.
  const life: Period | null = stock ? { kind: "custom", from: stock.start, to: today } : null;
  const rows = useMemo(() => {
    if (!stock || !life) return [];
    return ctx.products.map((p) => {
      const r = recovery(stock, ctx.orders, ctx.unitCost, p.id);
      if (r.investment <= 0) return null;
      const prof = ctx.profit({ period: life, basis: "calendar", filter: { productId: p.id } });
      const ad = adSpendIn(ctx.expenses, life, { productId: p.id });
      const left = afterSellingCosts(prof, ad);
      const cash = sum(stock.remittedByProduct.filter((x) => x.productId === p.id), (x) => x.amount);
      return { p, r, prof, ad, left, cash, contribution: prof.netProfit, label: recoveryLabel(r, prof.netProfit) };
    }).filter(<T,>(x: T | null): x is T => x !== null).sort((a, b) => b.r.investment - a.r.investment);
  }, [stock, ctx.products, ctx.orders, ctx.unitCost, ctx.expenses, ctx.profit, today]);

  const selectedId = filter.productId ?? (rows.some((x) => x.p.id === pick) ? pick : rows[0]?.p.id ?? "");
  const sel = rows.find((x) => x.p.id === selectedId) ?? null;
  const all = useMemo(() => (stock ? recovery(stock, ctx.orders, ctx.unitCost, null) : null), [stock, ctx.orders, ctx.unitCost]);
  const allPieces = useMemo(() => (stock ? piecesOf(stock, ctx.orders, null) : null), [stock, ctx.orders]);
  const pieces = useMemo(() => (stock && selectedId ? piecesOf(stock, ctx.orders, selectedId) : null), [stock, ctx.orders, selectedId]);
  const atBreakEven = rows.filter((x) => x.left >= x.r.investment).length;

  // The selected product, for the chosen period.
  const perf = useMemo(() => (selectedId ? productTable({
    orders: ctx.orders, expenses: ctx.expenses, profit: ctx.profit, period: cp, basis: "calendar", filter: { productId: selectedId },
    names: new Map(ctx.products.map((p) => [p.id, p.name])), stockEnd: stock ? stockAtEnd(stock, cp.to > stock.today ? stock.today : cp.to) : null, today, onlyIds: [selectedId]
  })[0] : null), [selectedId, ctx, cp.from, cp.to, stock, today]);

  // Day (or week) rows: what came back, cumulative from the stock log start.
  const table = useMemo(() => {
    if (!stock || !sel) return [];
    const cost = costByDay(ctx.orders, ctx.unitCost, sel.p.id, stock.start);
    const cash = new Map<string, number>();
    for (const x of stock.remittedByProduct) if (x.productId === sel.p.id) cash.set(x.date, (cash.get(x.date) ?? 0) + x.amount);
    const upTo = (m: Map<string, number>, day: string) => sum([...m].filter(([d]) => d <= day), ([, v]) => v);
    return buckets(cp, today).filter((b) => b.to >= stock.start).map((b) => {
      const p: Period = { kind: b.from === b.to ? "day" : "custom", from: b.from, to: b.to };
      const f = { productId: sel.p.id };
      const r = ctx.profit({ period: p, basis: "calendar", filter: f });
      const ad = adSpendIn(ctx.expenses, p, f);
      const d = deliveredFor(ctx.orders, p, "calendar", f);
      const cumCost = upTo(cost, b.to), cumCash = upTo(cash, b.to);
      return {
        b, orders: cohort(ctx.orders, p, f).placed, delivered: d.length, units: sum(d, (o) => sum(o.lines.filter((l) => l.productId === sel.p.id), (l) => l.qty)),
        revenue: r.revenue, cogs: r.cogs, ad, other: Math.max(0, r.revenue - r.cogs - ad - r.netProfit), net: r.netProfit,
        cash: cumCash - upTo(cash, addBefore(b.from)), cumCost, cumCash
      };
    });
  }, [stock, sel, ctx, cp.from, cp.to, today]);

  const agents = useMemo(() => (selectedId ? agentTable({ orders: ctx.orders, agents: ctx.agents, stock, period: cp, filter: { productId: selectedId }, today, unitCost: ctx.unitCost }) : []),
    [selectedId, ctx.orders, ctx.agents, ctx.unitCost, stock, cp.from, cp.to, today]);

  const movement = useMemo(() => {
    if (!stock || !selectedId) return [];
    const end = (day: string) => stockAtEnd(stock, day).get(selectedId) ?? 0;
    return buckets(cp, today).map((b) => {
      const ms = stock.moves.filter((m) => m.productId === selectedId && inRange(m.date, b.from, b.to));
      return { b, opening: end(addBefore(b.from)), received: sum(ms, (m) => m.received), toAgents: sum(ms, (m) => m.toAgents), delivered: sum(ms, (m) => m.delivered), back: sum(ms, (m) => m.toWarehouse), adjust: sum(ms, (m) => m.adjust), closing: end(b.to) };
    });
  }, [stock, selectedId, cp.from, cp.to, today]);

  const costLog = useMemo(() => ctx.expenses.filter((e) => e.productId === selectedId && inRange(e.date, cp.from, cp.to)).sort((a, b) => b.date.localeCompare(a.date)), [ctx.expenses, selectedId, cp.from, cp.to]);
  const batches = useMemo(() => (stock ? stock.buys.filter((b) => b.productId === selectedId).sort((a, b) => b.boughtOn.localeCompare(a.boughtOn)) : []), [stock, selectedId]);

  const shown = rows.filter((x) => !search || x.p.name.toLowerCase().includes(search.toLowerCase()));

  exporter.current = () => downloadCsv(`product-money-recovery-${today}.csv`, [
    ["Product", "Money put in", "Cost recovered", "Not yet recovered", "Recovered %", "Cash received", "Cash cover %", "Left after selling costs", "Break-even %", "Status"],
    ...rows.map((x) => [x.p.name, Math.round(x.r.investment), Math.round(x.r.recovered), Math.round(x.r.unrecovered), x.r.recoveredPct?.toFixed(1) ?? "", Math.round(x.cash),
      ((x.cash / x.r.investment) * 100).toFixed(1), Math.round(x.left), ((x.left / x.r.investment) * 100).toFixed(1), x.label])
  ]);

  if (!stock) return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: false, states: false }} />
      <StockState loading={stockLoading} error={stockError} retry={reloadStock} />
    </div>
  );

  const startNote = <> · money put in counts from {dayLabel(stock.start)}, when the stock log became exact</>;
  const tableTotal = { orders: sum(table, (r) => r.orders), delivered: sum(table, (r) => r.delivered), units: sum(table, (r) => r.units), revenue: sum(table, (r) => r.revenue), cogs: sum(table, (r) => r.cogs), ad: sum(table, (r) => r.ad), other: sum(table, (r) => r.other), net: sum(table, (r) => r.net), cash: sum(table, (r) => r.cash) };
  const breakPct = sel ? (sel.left / sel.r.investment) * 100 : null;
  const cashPct = sel ? (sel.cash / sel.r.investment) * 100 : null;
  const notRemitted = sel ? sum(agents, (a) => a.holding) : 0;
  const last28Pieces = sel ? sum(ctx.orders.filter((o) => o.status === "Delivered" && o.deliveredKey >= addBefore(today, 27)), (o) => sum(o.lines.filter((l) => l.productId === sel.p.id), (l) => l.qty)) : 0;
  const daysLeft = pieces && last28Pieces > 0 ? pieces.remaining / (last28Pieces / 28) : null;

  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ agents: false, states: false }} note={startNote} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        <Stat icon={Layers} tone="#7C3AED" label="Total Stock Investment" value={money(all?.investment ?? 0)} sub="opening stock + goods received + buys on the way" />
        <Stat icon={RefreshCcw} tone={GREEN} label="Recovered (from Delivered)" value={money(all?.recovered ?? 0)} sub={<Tag tone="green">{p1(all?.recoveredPct ?? null)} recovered</Tag>} />
        <Stat icon={Wallet} tone={AMBER} label="Unrecovered Balance" value={money(all?.unrecovered ?? 0)} sub="product cost still in stock" />
        <Stat icon={ShoppingBag} tone={BLUE} label="Total Units Purchased" value={`${n0(allPieces?.purchased ?? 0)} pcs`} sub="held on day one + received + on the way" />
        <Stat icon={TagIcon} tone="#DB2777" label="Units Sold (Delivered)" value={`${n0(allPieces?.sold ?? 0)} pcs`} />
        <Stat icon={Package} tone="#7C3AED" label="Units Remaining" value={`${n0(allPieces?.remaining ?? 0)} pcs`} sub="warehouse + agents + on the road" />
        <Stat icon={BarChart3} tone="#7C3AED" label="Overall Recovery Rate" value={p1(all?.recoveredPct ?? null)} />
        <Stat icon={Target} tone={GREEN} label="Products at Break-even" value={`${atBreakEven} / ${rows.length}`} sub="money after selling costs ≥ money put in" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[19rem_minmax(0,1fr)]">
        {/* Product list + summary */}
        <div className="space-y-4">
          <Panel title={`Products (${rows.length})`} action={
            <label className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" aria-label="Search products" className={`${select} !h-9 w-32 pl-8`} />
            </label>
          }>
            {shown.length ? (
              <div className="max-h-[26rem] space-y-2 overflow-y-auto pr-1">
                {shown.map((x) => (
                  <button key={x.p.id} type="button" onClick={() => { setPick(x.p.id); if (filter.productId) setView((v) => ({ filter: { ...v.filter, productId: x.p.id } })); }}
                    className={`!min-h-0 flex w-full items-center gap-3 rounded-xl border p-2 text-left ${x.p.id === selectedId ? "border-violet-400 bg-violet-50/60 dark:bg-violet-500/10" : "border-gray-100 hover:bg-gray-50 dark:border-slate-800 dark:hover:bg-slate-800"}`}>
                    {x.p.image ? <img src={x.p.image} alt="" className="h-11 w-11 shrink-0 rounded-lg object-cover" /> : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-gray-100 dark:bg-slate-800"><Boxes className="h-5 w-5 text-gray-400" /></span>}
                    <span className="min-w-0 flex-1">
                      <b className="block text-[13px] leading-snug text-gray-900 dark:text-slate-50">{x.p.name}</b>
                      <span className="block text-[11.5px] leading-snug"><b className="text-emerald-700">{p1(x.r.recoveredPct)} recovered</b> <span className="text-gray-500">· {compact(x.r.investment)} in · {compact(x.r.unrecovered)} left</span></span>
                      <span className="mt-0.5 block"><Tag tone={RECOVERY_TONE[x.label]}>{x.label}</Tag></span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
                  </button>
                ))}
              </div>
            ) : <Empty>{rows.length ? "No product matches that search." : "No stock recorded since the log start."}</Empty>}
          </Panel>
          <Panel title="Investment & Recovery Summary" sub="Product cost recovered through deliveries">
            <div className="space-y-2.5">
              {rows.slice(0, 12).map((x) => <BarRow key={x.p.id} label={x.p.name} value={x.r.recoveredPct ?? 0} max={100} color={(x.r.recoveredPct ?? 0) >= 75 ? GREEN : (x.r.recoveredPct ?? 0) >= 50 ? AMBER : "#EF4444"} text={p1(x.r.recoveredPct)} />)}
            </div>
          </Panel>
        </div>

        {/* Selected product */}
        {sel && pieces ? (
          <div className="min-w-0 space-y-4">
            <section className={`${card} p-4`}>
              <div className="mb-3 flex flex-wrap items-center gap-3">
                {sel.p.image ? <img src={sel.p.image} alt="" className="h-14 w-14 rounded-xl object-cover" /> : <span className="flex h-14 w-14 items-center justify-center rounded-xl bg-gray-100"><Boxes className="h-6 w-6 text-gray-400" /></span>}
                <div className="min-w-0">
                  <div className="flex items-center gap-2"><h2 className="m-0 text-xl font-black text-gray-900 dark:text-slate-50">{sel.p.name}</h2><Tag tone={sel.p.onForm ? "purple" : "grey"}>{sel.p.onForm ? "Active" : "Not on the order form"}</Tag></div>
                  <p className="m-0 text-[12.5px] text-gray-500">Investment, recovery, profit and stock for this product.</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 min-[1900px]:grid-cols-6">
                <Stat icon={Layers} tone="#7C3AED" label="Stock Investment" value={money(sel.r.investment)} />
                <Stat icon={CheckCircle2} tone={GREEN} label="Cost Recovered" value={money(sel.r.recovered)} />
                <Stat icon={Layers} tone="#EF4444" label="Unrecovered Cost" value={money(sel.r.unrecovered)} />
                <Stat icon={Percent} tone="#7C3AED" label="Recovery Rate" value={p1(sel.r.recoveredPct)} />
                <div className={`${card} relative min-w-0 overflow-hidden p-3.5`}>
                  <span className="absolute inset-x-0 top-0 h-1 bg-emerald-500" />
                  <span className="block text-[12px] font-bold text-gray-600">Break-even Progress</span>
                  <FitText max={13} className="text-gray-900 dark:text-slate-50">{compact(Math.max(0, sel.left))} / {compact(sel.r.investment)}</FitText>
                  <span className="mt-1.5 flex items-center gap-2"><span className="block h-2 flex-1 overflow-hidden rounded-full bg-gray-100"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, Math.max(0, breakPct ?? 0))}%` }} /></span><b className="text-[12px] text-emerald-700">{p1(breakPct)}</b></span>
                </div>
                <div className={`${card} relative min-w-0 overflow-hidden p-3.5`}>
                  <span className="absolute inset-x-0 top-0 h-1 bg-violet-500" />
                  <span className="mb-1 block text-[12px] font-bold text-gray-600">Status</span>
                  <Tag tone={RECOVERY_TONE[sel.label]}>{sel.label}</Tag>
                  <span className="mt-1 block text-[11.5px] text-gray-500">{sel.r.weeksToRecover === null ? "no deliveries in the last 4 weeks" : sel.r.weeksToRecover === 0 ? "all money put in is back" : `about ${Math.ceil(sel.r.weeksToRecover)} weeks left at the last 4 weeks' pace`}</span>
                </div>
              </div>
            </section>

            <Panel title="Three ways to measure recovery" sub="They answer different questions, so they are shown apart (spec §5.3).">
              <div className="grid gap-3 md:grid-cols-3">
                <Measure title="A. Stock turned into sales" pct={sel.r.recoveredPct} line={`${money(sel.r.recovered)} of ${money(sel.r.investment)}`} note="Product cost of pieces delivered ÷ money put in. Goods sold, not cash in hand." />
                <Measure title="B. Cash received" pct={cashPct} line={`${money(sel.cash)} remitted`} note="Cash agents have handed over for this product ÷ money put in. Over 100% does not mean profit." />
                <Measure title="C. Break-even" pct={breakPct} line={`${money(sel.left)} after selling costs`} note="Revenue − delivery fees − bonuses − ads and other costs, against money put in. Product cost is not taken off twice." />
              </div>
            </Panel>

            <div className="grid gap-4 xl:grid-cols-2 xl:[&>*:nth-child(3)]:col-span-2 min-[1900px]:[&>*:nth-child(3)]:col-span-1 min-[1900px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <Panel title="Cumulative Cost Recovery" sub={`Since ${dayLabel(stock.start)}, to the end of each ${table.length && table[0].b.from !== table[0].b.to ? "week" : "day"}`}>
                {table.length ? (
                  <div className="h-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={table.map((r) => ({ label: r.b.label.replace(/^\w+, /, ""), cost: Math.round(r.cumCost), cash: Math.round(r.cumCash) }))} margin={{ left: 0, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis domain={[0, (max: number) => Math.max(max, sel.r.investment) * 1.05]} tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                        <Tooltip formatter={(v: any, k: any) => [money(Number(v)), k === "cost" ? "Cost recovered" : "Cash received"]} />
                        <ReferenceLine y={sel.r.investment} stroke="#9CA3AF" strokeDasharray="6 4" label={{ value: `Investment ${compact(sel.r.investment)}`, fontSize: 11, fill: "#6B7280", position: "insideTopLeft" }} />
                        <Area type="monotone" dataKey="cost" stroke={PURPLE_L} fill={PURPLE_L} fillOpacity={0.15} strokeWidth={2.5} dot={{ r: 3 }} />
                        <Line type="monotone" dataKey="cash" stroke={GREEN} strokeWidth={2} dot={false} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                ) : <Empty>These dates are before the stock log start.</Empty>}
                <p className="m-0 mt-1 text-[11.5px] text-gray-500"><span className="text-violet-600">■</span> Cost recovered · <span className="text-emerald-600">■</span> Cash received · dashed line = money put in</p>
              </Panel>
              <Panel title={<>Product Performance <span className="font-semibold text-gray-500">(these dates)</span></>}>
                {perf ? (
                  <dl className="m-0 space-y-2 text-[13px]">
                    {([["Units Sold (Delivered)", `${n0(perf.units)} pcs`], ["Revenue (Delivered)", money(perf.revenue)], ["COGS (Goods Cost)", money(perf.cogs)], ["Ad Spend", money(perf.adSpend)], ["Other Expenses", money(perf.delivery + perf.bonus + perf.otherDirect)]] as const).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2"><dt className="text-gray-600">{k}</dt><dd className="m-0 font-bold text-gray-900 dark:text-slate-50">{v}</dd></div>
                    ))}
                    <div className="rounded-xl bg-emerald-50 p-2.5 dark:bg-emerald-500/10">
                      <div className="flex justify-between"><dt className="font-bold text-emerald-800">Net Profit</dt><dd className="m-0 font-black text-emerald-800">{money(perf.net)}</dd></div>
                      <div className="flex justify-between text-[12px]"><dt className="text-emerald-800">Profit Margin</dt><dd className="m-0 font-bold text-emerald-800">{p1(perf.margin)}</dd></div>
                    </div>
                  </dl>
                ) : <Empty>No orders or costs for this product in these dates.</Empty>}
              </Panel>
              <Panel title="Recovery Status">
                <div className="flex flex-wrap items-center gap-4">
                  <Donut size={150} center={p1(sel.r.recoveredPct)} sub="Recovered" data={[{ name: "Recovered", value: sel.r.recovered, color: GREEN }, { name: "Unrecovered", value: sel.r.unrecovered, color: "#E5E7EB" }]} />
                  <dl className="m-0 min-w-0 max-w-md flex-1 space-y-2 text-[13px]">
                    <div className="flex justify-between gap-2"><dt>● Recovered Cost</dt><dd className="m-0 font-bold">{money(sel.r.recovered)}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-gray-500">● Unrecovered</dt><dd className="m-0 font-bold">{money(sel.r.unrecovered)}</dd></div>
                    <div className="flex justify-between gap-2"><dt>Total Investment</dt><dd className="m-0 font-bold">{money(sel.r.investment)}</dd></div>
                  </dl>
                </div>
              </Panel>
            </div>

            <div className="grid gap-4 min-[1900px]:grid-cols-[minmax(0,1fr)_20rem]">
              <section className={`${card} min-w-0 p-4`}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <SubTabs tabs={SUB} value={sub} onChange={setSub} />
                  {sub === "Daily Breakdown" && (
                    <select aria-label="Recovery measure" className={`${select} !h-9`} value={measure} onChange={(e) => setMeasure(e.target.value as "cost" | "cash")}>
                      <option value="cost">View: cost recovery</option><option value="cash">View: cash recovery</option>
                    </select>
                  )}
                </div>
                <div className="overflow-x-auto">
                  {sub === "Daily Breakdown" && (table.length ? (
                    <table className="w-full min-w-[60rem]">
                      <thead><tr><th className={th}>Date</th><th className={th}>Orders</th><th className={th}>Delivered</th><th className={th}>Units Sold</th><th className={th}>Revenue</th><th className={th}>COGS</th><th className={th}>Ad Spend</th><th className={th}>Other Cost</th><th className={th}>Net Profit</th><th className={th}>Cash In</th><th className={th}>Recovery (Cumulative)</th><th className={th}>Remaining</th><th className={th}>Recovery Rate</th></tr></thead>
                      <tbody>
                        {table.map((r) => {
                          const cum = measure === "cost" ? r.cumCost : r.cumCash;
                          return (
                            <tr key={r.b.key} className="border-t border-gray-100 dark:border-slate-800">
                              <td className={td}>{r.b.label}</td><td className={td}>{n0(r.orders)}</td><td className={td}>{n0(r.delivered)}</td><td className={td}>{n0(r.units)}</td>
                              <td className={td}>{money(r.revenue)}</td><td className={td}>{money(r.cogs)}</td><td className={td}>{money(r.ad)}</td><td className={td}>{money(r.other)}</td>
                              <td className={`${td} font-bold ${r.net >= 0 ? "!text-emerald-700" : "!text-rose-700"}`}>{money(r.net)}</td><td className={td}>{money(r.cash)}</td>
                              <td className={td}>{money(cum)}</td><td className={td}>{money(Math.max(0, sel.r.investment - cum))}</td>
                              <td className={td}><Tag tone="green">{p1((cum / sel.r.investment) * 100)}</Tag></td>
                            </tr>
                          );
                        })}
                        <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10">
                          <td className={`${td} font-black`}>Total</td><td className={td}>{n0(tableTotal.orders)}</td><td className={td}>{n0(tableTotal.delivered)}</td><td className={td}>{n0(tableTotal.units)}</td>
                          <td className={td}>{money(tableTotal.revenue)}</td><td className={td}>{money(tableTotal.cogs)}</td><td className={td}>{money(tableTotal.ad)}</td><td className={td}>{money(tableTotal.other)}</td>
                          <td className={`${td} !text-emerald-700`}>{money(tableTotal.net)}</td><td className={td}>{money(tableTotal.cash)}</td><td className={`${td} !whitespace-normal`} colSpan={3}>{measure === "cost" ? "Product cost recovered" : "Cash received"} to date: {money(measure === "cost" ? sel.r.recovered : sel.cash)}</td>
                        </tr>
                      </tbody>
                    </table>
                  ) : <Empty>These dates are before the stock log start.</Empty>)}
                  {sub === "Agent Breakdown" && (agents.length ? (
                    <table className="w-full min-w-[48rem]">
                      <thead><tr><th className={th}>Agent</th><th className={th}>State</th><th className={th}>Pieces Given</th><th className={th}>Delivered</th><th className={th}>Returned</th><th className={th}>Stock Now</th><th className={th}>Stock Value</th><th className={th}>Cash Held</th></tr></thead>
                      <tbody>{agents.map((a) => (
                        <tr key={a.agentId} className="border-t border-gray-100 dark:border-slate-800"><td className={`${td} font-bold`}>{a.name}</td><td className={td}>{a.state || "—"}</td><td className={td}>{n0(a.given)}</td><td className={td}>{n0(a.piecesDelivered)}</td><td className={td}>{n0(a.returned)}</td><td className={td}>{n0(a.stockLeft + a.inTransit)}</td><td className={td}>{money(a.stockValue)}</td><td className={`${td} ${a.holding ? "!text-rose-700 font-bold" : ""}`}>{money(a.holding)}</td></tr>
                      ))}</tbody>
                    </table>
                  ) : <Empty>No agent holds or delivered this product in these dates.</Empty>)}
                  {sub === "Stock Movement" && (movement.length ? (
                    <table className="w-full min-w-[44rem]">
                      <thead><tr><th className={th}>Date</th><th className={th}>Opening</th><th className={th}>Received</th><th className={th}>Sent to Agents</th><th className={th}>Delivered</th><th className={th}>Back to Warehouse</th><th className={th}>Corrections</th><th className={th}>Closing</th></tr></thead>
                      <tbody>{movement.map((m) => (
                        <tr key={m.b.key} className="border-t border-gray-100 dark:border-slate-800"><td className={td}>{m.b.label}</td><td className={td}>{n0(m.opening)}</td><td className={td}>{n0(m.received)}</td><td className={td}>{n0(m.toAgents)}</td><td className={td}>{n0(m.delivered)}</td><td className={td}>{n0(m.back)}</td><td className={td}>{m.adjust > 0 ? "+" : ""}{n0(m.adjust)}</td><td className={`${td} font-bold`}>{n0(m.closing)}</td></tr>
                      ))}</tbody>
                    </table>
                  ) : <Empty>No stock movement in these dates.</Empty>)}
                  {sub === "Cost & Expense Log" && (costLog.length ? (
                    <table className="w-full min-w-[36rem]">
                      <thead><tr><th className={th}>Date</th><th className={th}>Type</th><th className={th}>Note</th><th className={th}>Amount</th></tr></thead>
                      <tbody>{costLog.map((e) => <tr key={e.id} className="border-t border-gray-100 dark:border-slate-800"><td className={td}>{dayLabel(e.date)}</td><td className={td}>{e.type}</td><td className={`${td} max-w-[22rem] truncate`}>{e.description || "—"}</td><td className={`${td} font-bold`}>{money(e.amount)}</td></tr>)}</tbody>
                    </table>
                  ) : <Empty>No expenses recorded against this product in these dates.</Empty>)}
                  {sub === "Batches" && (
                    <table className="w-full min-w-[40rem]">
                      <thead><tr><th className={th}>Batch</th><th className={th}>Supplier</th><th className={th}>Pieces</th><th className={th}>Cost</th><th className={th}>Cost / Piece</th><th className={th}>Status</th></tr></thead>
                      <tbody>
                        <tr className="border-t border-gray-100 dark:border-slate-800"><td className={td}>Held on {dayLabel(stock.start)}</td><td className={td}>—</td><td className={td}>{n0(pieces.opening)}</td><td className={td}>{money(sel.r.openingValue)}</td><td className={td}>{pieces.opening ? money(sel.r.openingValue / pieces.opening) : "—"}</td><td className={td}><Tag tone="grey">Opening stock</Tag></td></tr>
                        {batches.map((b, i) => (
                          <tr key={i} className="border-t border-gray-100 dark:border-slate-800"><td className={td}>Bought {dayLabel(b.boughtOn)}</td><td className={td}>{b.supplier || "—"}</td><td className={td}>{n0(b.pieces)}</td><td className={td}>{money(b.cost)}</td><td className={td}>{b.pieces ? money(b.cost / b.pieces) : "—"}</td><td className={td}><Tag tone={b.receivedOn ? "green" : "amber"}>{b.receivedOn ? `Received ${dayLabel(b.receivedOn)}` : b.status}</Tag></td></tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                {sub === "Batches" && <p className="m-0 mt-2 text-[11.5px] text-gray-500">Each batch keeps its own cost. Goods sold are costed at the product's cost on the delivery day (one rule for every product), so different batch prices are never silently merged.</p>}
              </section>

              <div className="space-y-4">
                <Panel title={<>Inventory &amp; Stock <span className="font-semibold text-gray-500">({sel.p.name})</span></>}>
                  <dl className="m-0 grid gap-x-8 gap-y-1.5 text-[13px] min-[700px]:grid-cols-2 min-[1900px]:grid-cols-1">
                    {([["Total units purchased", pieces.purchased], ["Held on day one", pieces.opening], ["Received since", pieces.received], ["On the way from suppliers", pieces.onTheWay], ["Units sold (delivered)", pieces.sold], ["Out for delivery now", pieces.pending], ["Stock corrections", pieces.corrections], ["In the warehouse", pieces.warehouse], ["With agents", pieces.hubs], ["On the road to agents", pieces.inTransit]] as const).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2"><dt className="text-gray-600">{k}</dt><dd className="m-0 font-bold">{n0(v)} pcs</dd></div>
                    ))}
                    <div className="col-span-full flex justify-between rounded-lg bg-violet-50 px-2 py-1.5 dark:bg-violet-500/10"><dt className="font-bold">Remaining Stock</dt><dd className="m-0 font-black">{n0(pieces.remaining)} pcs</dd></div>
                  </dl>
                  <p className="m-0 mt-2 text-[11px] text-gray-500">Moving goods between the warehouse and agents is not a sale. Damaged or lost pieces show as stock corrections.</p>
                </Panel>
                <Panel title={<span className="inline-flex items-center gap-2"><Lightbulb className="h-4 w-4 text-emerald-600" />Insights &amp; Next Action</span>} className="!bg-emerald-50/40">
                  <ul className="m-0 list-none space-y-2 p-0">
                    <Say tone="good">{p1(sel.r.recoveredPct)} of the money put in ({money(sel.r.recovered)}) has been turned into delivered goods.</Say>
                    {sel.r.unrecovered > 0 && <Say tone="info">{money(sel.r.unrecovered)} of product cost is still in unsold stock.</Say>}
                    {notRemitted > 0 && <Say tone="warn">{money(notRemitted)} collected from customers has not yet been handed over by agents.</Say>}
                    {daysLeft !== null && <Say tone={daysLeft < 7 ? "bad" : "info"}>At the last 4 weeks' deliveries ({n0(last28Pieces)} pcs), the {n0(pieces.remaining)} pieces left last about {Math.round(daysLeft)} days. A guide only: it assumes the same pace.</Say>}
                    {perf?.rate !== null && perf?.rate !== undefined && <Say tone={perf.rate >= 65 ? "good" : "warn"}>Delivery rate in these dates: {p1(perf.rate)}.</Say>}
                    <Say tone={sel.label === "On Track" || sel.label === "Capital Recovered" ? "good" : "warn"}>Action: {
                      sel.label === "Capital Recovered" ? "the money is back; keep it running and restock in time." :
                      sel.label === "On Track" ? "keep running; consider more ad spend if delivery rate holds." :
                      sel.label === "Recovering" ? "recovering slowly; look at ad spend and delivery rate before buying more." :
                      sel.label === "At Risk" ? "slow to pay back; hold new buying and push the stock already held." :
                      "losing money or not selling; check price, ads and delivery costs."
                    }</Say>
                  </ul>
                </Panel>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {([["View Orders", ctx.openOrders], ["View Stock", ctx.openStock], ["View Purchase Batches", () => setSub("Batches")], ["View Advertising", ctx.openAdSpend], ["View Agent Holdings", () => setSub("Agent Breakdown")], ["View Expense History", ctx.openExpenses], ["Export Recovery Report", () => exporter.current?.()]] as const).map(([label, fn]) => (
                <button key={label} type="button" onClick={fn} className={`${linkBtn} rounded-xl border border-gray-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900`}>{label}</button>
              ))}
            </div>
          </div>
        ) : <Empty>No product has stock recorded since {dayLabel(stock.start)}.</Empty>}
      </div>
    </div>
  );
}

const addBefore = (day: string, n = 1) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

function Measure({ title, pct, line, note }: { title: string; pct: number | null; line: string; note: string }) {
  const v = pct === null || !Number.isFinite(pct) ? null : pct;
  return (
    <div className="rounded-xl border border-gray-100 p-3 dark:border-slate-800">
      <span className="text-[12.5px] font-bold text-gray-700 dark:text-slate-300">{title}</span>
      <b className="mt-0.5 block text-[22px] font-black text-gray-900 dark:text-slate-50">{p1(v)}</b>
      <span className="mt-1 block h-2 overflow-hidden rounded-full bg-gray-100"><span className="block h-full rounded-full bg-violet-500" style={{ width: `${Math.min(100, Math.max(0, v ?? 0))}%` }} /></span>
      <span className="mt-1.5 block text-[12px] font-semibold text-gray-700">{line}</span>
      <span className="mt-1 block text-[11.5px] text-gray-500">{note}</span>
    </div>
  );
}

