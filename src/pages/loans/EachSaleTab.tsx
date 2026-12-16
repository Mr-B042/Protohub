import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { LoanEntry, LoanSale } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { card } from "../finance-intel/kit";
import { pcs, shortDay, signedMoney } from "./loan-ui";

// Every sale of loan stock, order by order (Bright, 16 Dec 2026: "track each sold
// rack, full detailed breakdown, so we understand").

const place = (label: string) => { const p = label.split(" · "); return p.length > 1 ? p[p.length - 1] : label; };
const COLORS = { stock: "#64748b", fee: "#0ea5e9", ads: "#f59e0b", ops: "#8b5cf6", profit: "#10b981", loss: "#e11d48" };

function Split({ stock, fee, ads, ops = 0, profit }: { stock: number; fee: number; ads: number; ops?: number; profit: number }) {
  const total = Math.max(1, stock + fee + ads + ops + Math.max(0, profit));
  const seg = (v: number, c: string, t: string) => v > 0 ? <span key={t} title={`${t} ${money(v)}`} style={{ width: `${(v / total) * 100}%`, background: c }} /> : null;
  return (
    <span className="flex h-2.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
      {seg(stock, COLORS.stock, "Stock")}{seg(fee, COLORS.fee, "Waybill fees")}{seg(ads, COLORS.ads, "Ads")}{seg(ops, COLORS.ops, "Running costs")}{seg(Math.max(0, profit), COLORS.profit, "Profit")}
    </span>
  );
}

function Step({ label, note, value, tone, strong }: { label: string; note?: string; value: number; tone?: string; strong?: boolean }) {
  return (
    <div className={`flex items-start gap-3 py-1.5 ${strong ? "border-t border-dashed border-gray-200 pt-2.5 dark:border-slate-700" : ""}`}>
      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: tone ?? "transparent" }} />
      <span className="min-w-0 flex-1">
        <span className={`block text-[13px] ${strong ? "font-black text-gray-900 dark:text-slate-50" : "font-semibold text-gray-700 dark:text-slate-300"}`}>{label}</span>
        {note && <span className="block text-[11.5px] text-gray-500">{note}</span>}
      </span>
      <b className={`text-[13.5px] ${strong ? "text-[15px]" : ""} ${value < 0 ? "text-gray-700 dark:text-slate-300" : "text-gray-900 dark:text-slate-50"}`}>{signedMoney(value)}</b>
    </div>
  );
}

function SaleCard({ s, open, onToggle, opsPerOrder }: { s: LoanSale; open: boolean; onToggle: () => void; opsPerOrder?: number }) {
  const perPiece = s.mainPieces > 0 ? s.profit / s.mainPieces : null;
  const main = s.lines.filter((l) => l.main);
  const addOns = s.lines.filter((l) => !l.main);
  return (
    <div className={`${card} overflow-hidden`}>
      <button type="button" onClick={onToggle} className="!min-h-0 flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-gray-50/70 dark:hover:bg-slate-800/40">
        <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">
          <b className="text-[15px] leading-none">{s.mainPieces}</b><span className="text-[9px] font-bold uppercase">pcs</span>
        </span>
        <span className="min-w-[160px] flex-1">
          <b className="block text-[14px] text-gray-900 dark:text-slate-50">#{s.orderId}{s.customer ? ` · ${s.customer}` : ""}</b>
          <span className="block text-[11.5px] text-gray-500">{shortDay(s.day)} · {place(s.hub)}{s.state ? `, ${s.state}` : ""} · Round {s.rounds.join(" & ")}{s.packageName ? ` · ${s.packageName}` : ""}</span>
        </span>
        <span className="hidden w-40 sm:block"><Split stock={s.stock} fee={s.fee} ads={s.ads} ops={s.ops ?? 0} profit={s.profit} /></span>
        <span className="text-right">
          <b className={`block text-[16px] font-black ${s.profit >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700"}`}>{signedMoney(s.profit)}</b>
          <span className="block text-[11px] text-gray-500">{perPiece !== null && s.mainPieces > 1 ? `${signedMoney(Math.round(perPiece))} a piece` : "profit"}</span>
        </span>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${s.withAgent > 0 ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"}`}>
          {s.withAgent > 0 ? `${money(s.withAgent)} with agent` : "Paid in"}
        </span>
        <ChevronDown className={`h-4 w-4 text-gray-400 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="grid gap-4 border-t border-gray-100 px-4 py-4 dark:border-slate-800 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div>
            <span className="mb-1 block text-[11px] font-black uppercase tracking-wide text-gray-400">Where the money went</span>
            <Step label="Customer paid" value={s.gross} tone="#0891b2" note={s.packageName || undefined} />
            {s.agentFee > 0 && <Step label="− Agent's delivery fee" value={-s.agentFee} tone="#94a3b8" note="kept by the agent before paying in" />}
            {s.notLoan > 0 && <Step label="− Other products on this order" value={-s.notLoan} tone="#cbd5e1" note="not loan stock, so not counted here" />}
            <Step label="= Money for loan stock" value={s.earned} strong />
            {s.lines.map((l, i) => <Step key={`s${i}`} label={`− ${l.pieces}× ${l.productName}`} value={-l.stock} tone={COLORS.stock} note={`stock cost${l.pieces > 1 ? `, ${money(l.stock / l.pieces)} each` : ""}${l.main ? "" : " · add-on"}`} />)}
            {s.fee > 0 && <Step label="− Waybill fees" value={-s.fee} tone={COLORS.fee} note={s.via.length > 1 ? `its share of every trip: ${["Your store", ...s.via.map(place)].join(" → ")}` : "its share of the trip from your store"} />}
            {s.ads > 0 && <Step label="− Ads" value={-s.ads} tone={COLORS.ads} note={s.adDay
              ? `ordered ${shortDay(s.adDay.day)}: ${money(s.adDay.spend)} of ads that day ÷ ${s.adDay.delivered} delivered${s.adDay.open > 0 ? ` + ${s.adDay.open} still open (counted at the usual rate)` : ""} of ${s.adDay.placed} orders`
              : "this order's share of its order day's ads"} />}
            {s.ads <= 0 && s.mainPieces > 0 && <Step label="− Ads" value={0} tone={COLORS.ads} note="no ads charged: the order wasn't for this product, or no ad spend that day" />}
            {(s.ops ?? 0) > 0 && <Step label="− Running costs" value={-(s.ops ?? 0)} tone={COLORS.ops} note={`its share of salaries, bonuses, data and other running costs${opsPerOrder ? ` (${money(opsPerOrder)} a delivered order)` : ""}`} />}
            <Step label="= Profit on this sale" value={s.profit} tone={s.profit >= 0 ? COLORS.profit : COLORS.loss} strong />
          </div>
          <div className="space-y-3">
            <div className="rounded-xl bg-gray-50 p-3 dark:bg-slate-800/50">
              <span className="mb-1 block text-[11px] font-black uppercase tracking-wide text-gray-400">The cash</span>
              <div className="flex justify-between text-[12.5px]"><span>Paid in by the agent</span><b className="text-emerald-700">{money(s.paidIn)}</b></div>
              <div className="flex justify-between text-[12.5px]"><span>Still with the agent</span><b className={s.withAgent > 0 ? "text-amber-700" : ""}>{money(s.withAgent)}</b></div>
            </div>
            <div className="rounded-xl bg-gray-50 p-3 text-[12.5px] dark:bg-slate-800/50">
              <span className="mb-1 block text-[11px] font-black uppercase tracking-wide text-gray-400">The journey</span>
              <span className="block">{["Your store", ...s.via.map(place)].join(" → ")} → customer</span>
              {s.sellDays !== null && <span className="block text-gray-500">{s.sellDays === 0 ? "Sold the day it left your store" : `${s.sellDays} day${s.sellDays === 1 ? "" : "s"} from your store to the customer`}</span>}
              <span className="mt-1 block text-gray-500">Loan waybill{main.length + addOns.length > 1 ? "s" : ""}: {[...new Set(s.lines.map((l) => l.waybillId))].join(", ")}</span>
            </div>
            {addOns.length > 0 && <p className="m-0 text-[11.5px] text-gray-500">Hooks, glue and other add-ons are counted in money and cost but not as pieces.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function EachSaleTab({ entry }: { entry: LoanEntry }) {
  const all = entry.sales ?? [];
  const [round, setRound] = useState<number | "all">("all");
  const [owed, setOwed] = useState(false);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const rounds = useMemo(() => [...new Set(all.flatMap((s) => s.rounds))].sort((a, b) => a - b), [all]);
  const list = all.filter((s) => (round === "all" || s.rounds.includes(round)) && (!owed || s.withAgent > 0)
    && (!q || `${s.orderId} ${s.customer} ${s.hub} ${s.state}`.toLowerCase().includes(q.toLowerCase())));
  const t = list.reduce((a, s) => ({ pcs: a.pcs + s.mainPieces, earned: a.earned + s.earned, stock: a.stock + s.stock, fee: a.fee + s.fee, ads: a.ads + s.ads, ops: a.ops + (s.ops ?? 0), profit: a.profit + s.profit, owed: a.owed + s.withAgent }),
    { pcs: 0, earned: 0, stock: 0, fee: 0, ads: 0, ops: 0, profit: 0, owed: 0 });
  const each = (v: number) => (t.pcs > 0 ? money(Math.round(v / t.pcs)) : "—");
  if (all.length === 0) return <div className={`${card} p-6 text-center text-[13px] text-gray-500`}>No loan stock sold yet. Each sale shows here once an order with loan stock is delivered.</div>;
  return (
    <div className="space-y-4">
      <div className={`${card} p-5`}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <span className="text-[11.5px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300">Each piece sold, on average</span>
            <h3 className="m-0 mt-0.5 text-[20px] font-black text-gray-900 dark:text-slate-50">{pcs(t.pcs)} sold on {list.length} order{list.length === 1 ? "" : "s"} · {each(t.profit)} profit a piece</h3>
          </div>
          <span className={`rounded-full px-3 py-1 text-[12px] font-bold ${t.owed > 0 ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-700"}`}>{t.owed > 0 ? `${money(t.owed)} still with agents` : "All paid in"}</span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-6">
          {[
            ["Money in", each(t.earned), "#0891b2", "after agents' fees"],
            ["Stock", each(t.stock), COLORS.stock, "rack + glue + hooks"],
            ["Waybill fees", each(t.fee), COLORS.fee, "every trip"],
            ["Ads", each(t.ads), COLORS.ads, "from each order's day"],
            ["Running costs", each(t.ops), COLORS.ops, "salaries, data…"],
            ["Profit", each(t.profit), t.profit >= 0 ? COLORS.profit : COLORS.loss, "before interest"]
          ].map(([l, v, c, n]) => (
            <div key={l} className="rounded-xl border border-gray-100 p-3 dark:border-slate-800">
              <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase text-gray-500"><span className="h-2 w-2 rounded-full" style={{ background: c }} />{l}</span>
              <b className="mt-0.5 block text-[17px] font-black text-gray-900 dark:text-slate-50">{v}</b>
              <span className="text-[10.5px] text-gray-400">{n}</span>
            </div>
          ))}
        </div>
        <div className="mt-3"><Split stock={t.stock} fee={t.fee} ads={t.ads} ops={t.ops} profit={t.profit} /></div>
        <p className="m-0 mt-2 text-[11.5px] text-gray-500">Totals for the orders shown: money in {money(t.earned)} − stock {money(t.stock)} − waybill fees {money(t.fee)} − ads {money(t.ads)} − running costs {money(t.ops)} = <b>{signedMoney(t.profit)}</b>. Interest ({money(entry.summary.interest)}) comes off the loan as a whole, not each sale.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-xl border border-gray-200 text-[12px] font-bold dark:border-slate-700">
          {(["all", ...rounds] as const).map((r) => (
            <button key={String(r)} type="button" onClick={() => setRound(r)} className={`!min-h-0 px-3 py-1.5 ${round === r ? "bg-violet-600 text-white" : "bg-white text-gray-600 hover:bg-gray-50 dark:bg-slate-900 dark:text-slate-300"}`}>{r === "all" ? "All rounds" : `Round ${r}`}</button>
          ))}
        </div>
        <button type="button" onClick={() => setOwed(!owed)} className={`!min-h-0 rounded-xl border px-3 py-1.5 text-[12px] font-bold ${owed ? "border-amber-300 bg-amber-50 text-amber-800" : "border-gray-200 bg-white text-gray-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"}`}>Not paid in yet</button>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order #, customer or hub" className="h-9 min-w-[12rem] flex-1 rounded-xl border border-gray-200 bg-white px-3 text-[13px] outline-none focus:border-violet-400 dark:border-slate-700 dark:bg-slate-900" />
      </div>

      <div className="space-y-2">
        {list.length === 0 && <div className={`${card} p-5 text-center text-[13px] text-gray-500`}>No sales match. Clear the search or pick All rounds.</div>}
        {list.map((s) => <SaleCard key={s.orderId} s={s} open={openId === s.orderId} onToggle={() => setOpenId(openId === s.orderId ? null : s.orderId)} opsPerOrder={entry.ops?.perOrder} />)}
      </div>
    </div>
  );
}
