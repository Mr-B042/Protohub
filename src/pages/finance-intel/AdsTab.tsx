import { useEffect, useMemo, useState } from "react";
import {
  BadgePercent, BarChart3, Boxes, CircleDollarSign, Layers, Megaphone, PackageCheck, Percent, ShoppingCart, Sparkles, Target, Truck, Users, X
} from "lucide-react";
import { Area, Bar, CartesianGrid, ComposedChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { trackingHubApi, type HubAdSpend } from "../../lib/api";
import { Donut, Empty, downloadCsv } from "../expense-intel/ui";
import PeriodBar, { type TabProps } from "./PeriodBar";
import { Box, Change, Panel, RatePill, Say, Stat, Tag, compact, linkBtn, n0, p1, td, th, type Tone } from "./kit";
import {
  adSpendIn, buckets, cohort, comparePeriod, counted, decide, deliveredFor, productTable, stockAtEnd, sum, type Period, type Verdict
} from "./model";

/** Tab 4 of Finance & Accounting: are the ads bringing delivered, profitable orders? (spec §7 + design). */

export const VERDICT_TONE: Record<Verdict, Tone> = {
  Scale: "green", Maintain: "blue", Optimize: "amber", Pause: "red", Restock: "purple", "Insufficient Data": "grey", "Awaiting Delivery Outcomes": "grey"
};
const roasText = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}x`);

export default function AdsTab({ ctx, stock, exporter, view, setView }: TabProps) {
  const { today, money } = ctx;
  const { period, basis, filter } = view;
  const cp = counted(period, today);
  const f = { productId: filter.productId };
  const names = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.name])), [ctx.products]);
  const images = useMemo(() => new Map(ctx.products.map((p) => [p.id, p.image])), [ctx.products]);

  const head = useMemo(() => {
    const now = ctx.profit({ period: cp, basis, filter: f });
    const cmp = comparePeriod(period, today);
    const before = ctx.profit({ period: cmp.period, basis, filter: f });
    const ad = adSpendIn(ctx.expenses, cp, f), adBefore = adSpendIn(ctx.expenses, cmp.period, f);
    const coh = cohort(ctx.orders, cp, f), cohBefore = cohort(ctx.orders, cmp.period, f);
    const delivered = deliveredFor(ctx.orders, cp, basis, f).length, deliveredBefore = deliveredFor(ctx.orders, cmp.period, basis, f).length;
    return { now, before, ad, adBefore, coh, cohBefore, delivered, deliveredBefore, label: cmp.label };
  }, [ctx, cp.from, cp.to, basis, f.productId, period, today]);

  const series = useMemo(() => buckets(period, today).map((b) => {
    const p: Period = { kind: b.from === b.to ? "day" : "custom", from: b.from, to: b.to };
    const r = ctx.profit({ period: p, basis: "calendar", filter: f });
    const ad = adSpendIn(ctx.expenses, p, f);
    return { label: b.label.replace(/^\w+, /, ""), ad: Math.round(ad), revenue: Math.round(r.revenue), roas: ad > 0 ? Number((r.revenue / ad).toFixed(2)) : null };
  }), [ctx, period.from, period.to, today, f.productId]);

  const products = useMemo(() => productTable({
    orders: ctx.orders, expenses: ctx.expenses, profit: ctx.profit, period: cp, basis, filter: f, names,
    stockEnd: stock ? stockAtEnd(stock, cp.to > stock.today ? stock.today : cp.to) : null, today
  }).filter((r) => r.adSpend > 0 || r.placed > 0), [ctx, cp.from, cp.to, basis, f.productId, names, stock, today]);
  const decisions = useMemo(() => new Map(products.map((r) => [r.productId, decide(r, money)])), [products, money]);

  // Campaigns and ad sets come from the Tracking Hub (Owner only there too).
  const owner = ctx.role === "Owner";
  const [campaigns, setCampaigns] = useState<HubAdSpend | null>(null);
  const [campErr, setCampErr] = useState("");
  const [campLevel, setCampLevel] = useState<"campaign" | "adset">("campaign");
  useEffect(() => {
    if (!owner) return;
    let live = true;
    setCampErr("");
    trackingHubApi.adSpend({ from: cp.from, to: cp.to, view: campLevel, platform: "all", productId: f.productId })
      .then((d) => { if (live) setCampaigns(d); })
      .catch((err: any) => { if (live) setCampErr(`${err?.message ?? "No answer from the server."} Check your connection and try again.`); });
    return () => { live = false; };
  }, [owner, cp.from, cp.to, campLevel, f.productId]);

  const { now, before, ad, coh, delivered } = head;
  const roas = ad > 0 ? now.revenue / ad : null;
  const roasBefore = head.adBefore > 0 ? before.revenue / head.adBefore : 0;
  const cpd = coh.delivered ? ad / coh.delivered : null;
  const cpo = coh.placed ? ad / coh.placed : null;
  const allIn = delivered ? (now.revenue - now.netProfit) / delivered : null;
  const gm = now.revenue ? (now.grossProfit / now.revenue) * 100 : null;
  const nm = now.revenue ? (now.netProfit / now.revenue) * 100 : null;
  const T = { ad: sum(products, (r) => r.adSpend), placed: sum(products, (r) => r.placed), delivered: sum(products, (r) => r.delivered), revenue: sum(products, (r) => r.revenue), cogs: sum(products, (r) => r.cogs), net: sum(products, (r) => r.net) };
  const basisWord = basis === "cohort" ? "orders placed in these dates and what became of them" : "money counted on the day it was delivered";

  exporter.current = () => downloadCsv(`advertising-profitability-${cp.from}-${cp.to}.csv`, [
    ["Product", "Ad spend", "Orders", "Delivered", "Delivery rate %", "Revenue", "COGS", "Gross profit", "Net profit", "ROAS", "Cost per delivered", "Break-even cost per delivered", "Decision", "Why"],
    ...products.map((r) => { const d = decisions.get(r.productId)!; return [r.name, Math.round(r.adSpend), r.placed, r.delivered, r.rate?.toFixed(1) ?? "", Math.round(r.revenue), Math.round(r.cogs), Math.round(r.revenue - r.cogs - r.delivery), Math.round(r.net), r.roas?.toFixed(2) ?? "", r.cpd ? Math.round(r.cpd) : "", r.breakEvenCpd ? Math.round(r.breakEvenCpd) : "", d.verdict, d.reason]; })
  ]);

  const ranked = [...products].filter((r) => r.adSpend > 0);
  const best = [...ranked].sort((a, b) => (b.roas ?? 0) - (a.roas ?? 0))[0];
  const worst = ranked.length > 1 ? [...ranked].sort((a, b) => (a.roas ?? 0) - (b.roas ?? 0))[0] : null;

  return (
    <div className="space-y-4">
      <PeriodBar ctx={ctx} view={view} setView={setView} show={{ basis: true }} note={<> · ad spend cannot be split by agent or state</>} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        <Stat icon={Megaphone} tone="#7C3AED" label="Ad Spend" value={money(ad)} sub={<Change now={ad} before={head.adBefore} label={head.label} lowerIsBetter />} />
        <Stat icon={ShoppingCart} tone="#16A34A" label="Orders" value={n0(coh.placed)} sub={<Change now={coh.placed} before={head.cohBefore.placed} label={head.label} />} />
        <Stat icon={Truck} tone="#16A34A" label="Delivered" value={n0(delivered)} sub={<>DR {p1(coh.rate)} · <Change now={delivered} before={head.deliveredBefore} label={head.label} /></>} />
        <Stat icon={Layers} tone="#2563EB" label="Revenue (Delivered)" value={money(now.revenue)} sub={<Change now={now.revenue} before={before.revenue} label={head.label} />} />
        <Stat icon={Boxes} tone="#DC2626" label="COGS (Delivered)" value={money(now.cogs)} />
        <Stat icon={BarChart3} tone="#7C3AED" label="Gross Profit" value={money(now.grossProfit)} sub={`${p1(gm)} margin`} />
        <Stat icon={CircleDollarSign} tone="#16A34A" label="Net Profit" value={money(now.netProfit)} sub={`${p1(nm)} margin`} />
        <Stat icon={Target} tone="#16A34A" label="ROAS" value={roasText(roas)} sub={<Change now={roas ?? 0} before={roasBefore} label={head.label} />} />
      </div>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.85fr)]">
        <Panel title={<>Ad Spend vs Delivered Revenue <span className="font-semibold text-gray-500">({series.length && series[0].label.includes("–") ? "Weekly" : "Daily"})</span></>}>
          {series.length ? (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => compact(Number(v))} tick={{ fontSize: 11 }} width={56} />
                  <Tooltip formatter={(v: any, k: any) => [money(Number(v)), k === "ad" ? "Ad Spend" : "Delivered Revenue"]} />
                  <Legend formatter={(k) => (k === "ad" ? "Ad Spend" : "Delivered Revenue")} wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="ad" fill="#A78BFA" radius={[4, 4, 0, 0]} maxBarSize={22} />
                  <Bar dataKey="revenue" fill="#4ADE80" radius={[4, 4, 0, 0]} maxBarSize={22} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : <Empty>These dates have not happened yet.</Empty>}
        </Panel>
        <Panel title="Overall Ad Performance">
          <div className="flex flex-wrap items-center gap-4">
            <Donut size={150} center={roasText(roas)} sub="ROAS" data={[{ name: "Revenue − Ad Spend", value: Math.max(0, now.revenue - ad), color: "#16A34A" }, { name: "Ad Spend", value: ad, color: "#E5E7EB" }]} />
            <dl className="m-0 min-w-0 flex-1 space-y-1.5 text-[13px]">
              {([[money(now.revenue), "Delivered Revenue"], [money(ad), "Ad Spend"], [money(now.revenue - ad), "Revenue – Ad Spend"], [roasText(roas), "ROAS"], [cpd === null ? "—" : money(cpd), "Cost per Delivered Order"], [cpo === null ? "—" : money(cpo), "Cost per Order (Placed)"]] as const).map(([v, k]) => (
                <div key={k} className="flex gap-3"><dd className="m-0 w-28 shrink-0 font-black text-gray-900 dark:text-slate-50">{v}</dd><dt className="text-gray-600">{k}</dt></div>
              ))}
            </dl>
          </div>
        </Panel>
        <Panel title="Delivery Funnel" sub="Orders placed in these dates and what became of them">
          <Funnel rows={[
            { icon: ShoppingCart, n: coh.placed, label: "Orders Placed", w: 100 },
            { icon: Truck, n: coh.delivered, label: `Delivered (${p1(coh.rate)})`, w: 94 },
            { icon: PackageCheck, n: coh.pending, label: `Still Pending (${p1(coh.placed ? (coh.pending / coh.placed) * 100 : null)})`, w: 88 },
            { icon: X, n: coh.failed, label: `Failed / Cancelled (${p1(coh.placed ? (coh.failed / coh.placed) * 100 : null)})`, w: 82 }
          ]} />
        </Panel>
      </div>

      <div className="grid gap-4 min-[1900px]:grid-cols-[minmax(0,1fr)_30rem]">
        <Panel title={<>Product Ad Performance <span className="font-semibold text-gray-500">({basis === "cohort" ? "by order date" : "by delivery date"})</span></>} sub={`Figures follow ${basisWord}. Decisions use cost per delivered order against break-even, never ROAS alone.`}>
          {products.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[66rem]">
                <thead><tr><th className={th}>Product</th><th className={th}>Ad Spend</th><th className={th}>Orders</th><th className={th}>Delivered</th><th className={th}>DR</th><th className={th}>Revenue</th><th className={th}>COGS</th><th className={th}>Gross Profit</th><th className={th}>Net Profit</th><th className={th}>ROAS</th><th className={th}>CPD</th><th className={th}>Break-even CPD</th><th className={th}>Decision</th></tr></thead>
                <tbody>
                  {products.map((r) => {
                    const d = decisions.get(r.productId)!;
                    return (
                      <tr key={r.productId} className="border-t border-gray-100 dark:border-slate-800">
                        <td className={td}><span className="flex items-center gap-2">{images.get(r.productId) ? <img src={images.get(r.productId)!} alt="" className="h-7 w-7 rounded-md object-cover" /> : null}<b className="min-w-[9rem] max-w-[16rem] whitespace-normal leading-snug">{r.name}</b></span></td>
                        <td className={td}>{money(r.adSpend)}</td><td className={td}>{n0(r.placed)}</td><td className={td}>{n0(r.delivered)}</td><td className={td}><RatePill rate={r.rate} /></td>
                        <td className={td}>{money(r.revenue)}</td><td className={td}>{money(r.cogs)}</td><td className={td}>{money(r.revenue - r.cogs - r.delivery)}</td>
                        <td className={`${td} font-bold ${r.net >= 0 ? "!text-emerald-700" : "!text-rose-700"}`}>{money(r.net)}</td>
                        <td className={td}>{roasText(r.roas)}</td><td className={td}>{r.cpd === null ? "—" : money(r.cpd)}</td><td className={td}>{r.breakEvenCpd === null ? "—" : money(r.breakEvenCpd)}</td>
                        <td className={td} title={`${d.reason} ${d.action}`}><Tag tone={VERDICT_TONE[d.verdict]}>{d.verdict}</Tag></td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-violet-200 bg-violet-50/60 font-bold dark:bg-violet-500/10">
                    <td className={`${td} font-black`}>Total</td><td className={td}>{money(T.ad)}</td><td className={td}>{n0(T.placed)}</td><td className={td}>{n0(T.delivered)}</td><td className={td}>{p1(coh.rate)}</td>
                    <td className={td}>{money(T.revenue)}</td><td className={td}>{money(T.cogs)}</td><td className={td} /><td className={td}>{money(T.net)}</td><td className={td}>{roasText(T.ad ? T.revenue / T.ad : null)}</td><td className={td}>{T.delivered ? money(T.ad / T.delivered) : "—"}</td><td className={td} colSpan={2} />
                  </tr>
                </tbody>
              </table>
            </div>
          ) : <Empty>No ad spend or orders in these dates.</Empty>}
          <p className="m-0 mt-2 text-[11.5px] text-gray-500">Break-even CPD = what a delivered order leaves after product cost, delivery fee and bonuses. Spending more than that per delivered order loses money. Hover a decision to see why.</p>
        </Panel>

        <Panel title={`${campLevel === "campaign" ? "Campaign" : "Ad Set"} Performance`} action={owner ? (
          <span className="flex items-center gap-2">
            <select aria-label="Level" value={campLevel} onChange={(e) => setCampLevel(e.target.value as "campaign" | "adset")} className="!min-h-0 h-8 rounded-lg border border-gray-200 bg-white px-2 text-[12px] font-bold dark:border-slate-700 dark:bg-slate-900"><option value="campaign">Campaigns</option><option value="adset">Ad sets</option></select>
            <button type="button" onClick={ctx.openAdSpend} className={linkBtn}>View All →</button>
          </span>
        ) : undefined}>
          {!owner ? <Empty>Campaign figures come from the Tracking Hub, which only the Owner can open.</Empty>
            : campErr ? <p className="m-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-800"><b>Campaign figures did not load.</b> {campErr}</p>
            : !campaigns ? <p className="m-0 animate-pulse py-6 text-center text-[12.5px] text-gray-500">Loading campaigns…</p>
            : campaigns.rows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[30rem]">
                  <thead><tr><th className={th}>{campLevel === "campaign" ? "Campaign" : "Ad Set"}</th><th className={th}>Spend</th><th className={th}>Delivered</th><th className={th}>DR</th><th className={th}>ROAS</th><th className={th}>CPD</th></tr></thead>
                  <tbody>{campaigns.rows.slice(0, 12).map((r) => (
                    <tr key={r.id} className="border-t border-gray-100 dark:border-slate-800">
                      <td className={`${td} min-w-[10rem] max-w-[16rem] !whitespace-normal leading-snug`}>{r.name}</td><td className={td}>{money(r.spend)}</td><td className={td}>{n0(r.delivered)}</td>
                      <td className={td}><RatePill rate={r.deliveryRate ?? (r.orders ? (r.delivered / r.orders) * 100 : null)} /></td><td className={td}>{roasText(r.roas)}</td><td className={td}>{r.cpdo === null ? "—" : money(r.cpdo)}</td>
                    </tr>
                  ))}</tbody>
                </table>
                {campaigns.unmapped.spend > 0 && <p className="m-0 mt-2 text-[11.5px] text-amber-700">{money(campaigns.unmapped.spend)} of spend is on {campaigns.unmapped.campaigns} campaign{campaigns.unmapped.campaigns === 1 ? "" : "s"} not yet linked to a product.</p>}
              </div>
            ) : <Empty>No campaign spend synced for these dates.</Empty>}
        </Panel>
      </div>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title="Cost & Efficiency Metrics">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Box icon={Target} label="CAC" value={cpd === null ? "—" : money(cpd)} tip="Ad spend ÷ delivered orders (from orders placed in these dates)" />
            <Box icon={Users} label="CPO" value={cpo === null ? "—" : money(cpo)} tip="Ad spend ÷ orders placed" />
            <Box icon={Truck} label="CPP" value={allIn === null ? "—" : money(allIn)} tip="All costs ÷ delivered orders" />
            <Box icon={BarChart3} label="Gross Margin" value={p1(gm)} />
            <Box icon={Percent} label="Net Margin" value={p1(nm)} />
            <Box icon={BadgePercent} label="Ads ÷ Revenue" value={p1(now.revenue ? (ad / now.revenue) * 100 : null)} />
          </div>
          <p className="m-0 mt-2 text-[11.5px] text-gray-500">CAC = ad spend per delivered order · CPO = per order placed · CPP = every cost per delivered order.</p>
        </Panel>
        <Panel title="Ad Performance Trend (ROAS)">
          {series.some((s) => s.roas !== null) ? (
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EEF0F4" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v) => `${v}x`} tick={{ fontSize: 11 }} width={40} />
                  <Tooltip formatter={(v: any) => [`${v}x`, "ROAS"]} />
                  <Area type="monotone" dataKey="roas" stroke="#7C3AED" fill="#7C3AED" fillOpacity={0.12} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : <Empty>No ad spend in these dates.</Empty>}
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-violet-600" />Insights &amp; Recommended Actions</span>} className="!bg-violet-50/30">
          <ul className="m-0 list-none space-y-2 p-0">
            {best && <Say tone="good">{best.name} brings the most back per naira (ROAS {roasText(best.roas)}, DR {p1(best.rate)}) — {decisions.get(best.productId)!.verdict}.</Say>}
            {products.filter((r) => decisions.get(r.productId)!.verdict === "Scale" && r !== best).slice(0, 2).map((r) => <Say key={r.productId} tone="good">{r.name}: {decisions.get(r.productId)!.reason} {decisions.get(r.productId)!.action}</Say>)}
            {products.filter((r) => ["Pause", "Optimize"].includes(decisions.get(r.productId)!.verdict)).slice(0, 2).map((r) => <Say key={r.productId} tone="warn">{r.name} – {decisions.get(r.productId)!.verdict}: {decisions.get(r.productId)!.reason}</Say>)}
            {worst && worst !== best && <Say tone="warn">{worst.name} has the lowest ROAS ({roasText(worst.roas)}). Test a new creative or audience.</Say>}
            {roas !== null && <Say tone="info">Overall ROAS is {roasText(roas)} ({basis === "cohort" ? "by order date" : "by delivery date"}). Judge spend on delivered orders and profit, not on clicks.</Say>}
            {!products.length && <Say tone="info">No ad spend or orders in these dates.</Say>}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

function Funnel({ rows }: { rows: Array<{ icon: typeof ShoppingCart; n: number; label: string; w: number }> }) {
  const shades = ["#7C3AED", "#8B5CF6", "#A78BFA", "#C4B5FD"];
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => { const I = r.icon; return (
        <div key={r.label} className="mx-auto flex min-h-11 items-center gap-3 rounded-lg px-4 py-1.5 text-white" style={{ width: `${r.w}%`, background: shades[i], clipPath: "polygon(0 0,100% 0,97% 100%,3% 100%)" }}>
          <I className="h-4 w-4 shrink-0" /><b className="text-[17px]">{n0(r.n)}</b><span className="text-[12px] font-semibold leading-tight">{r.label}</span>
        </div>
      ); })}
    </div>
  );
}
