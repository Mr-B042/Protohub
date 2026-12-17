import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowUpDown, BarChart3, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle,
  ClipboardCheck, Clock3, Coins, Info, Layers, List, Pencil, Search, Tag, Truck, User, X, AlertTriangle, CheckCircle2
} from "lucide-react";

/**
 * Record Batch Remittance, step 4 (Bright's design, 11 Dec 2026): where the
 * cash lands, order by order - with each order's sales rep and whether
 * Logistics has "added" the delivery (closed it in stock: Delivered stock
 * reconciled). Pure display: the oldest-first split itself is worked out in
 * App.tsx and passed in, so this cannot change what gets saved.
 */
export type AllocationRow = {
  order: {
    id: string;
    customer: string;
    status?: string;
    assignedRepId?: string | null;
    currency?: string;
    stockReconciliationStatus?: string;
    stockReconciledAt?: string;
    /** Delivery fee the agent charged (orders.logistics_cost). */
    logisticsCost?: number | null;
    /** What the customer paid for the order. */
    amount?: number;
    /** Cash already recorded on this order before today. */
    amountRemitted?: number | null;
  };
  orderDate: string;
  outstanding: number;
  applied: number;
  excessApplied: number;
  after: number;
};

type Props = {
  rows: AllocationRow[];
  repName: (id: string | null | undefined) => string;
  money: (value: number) => string;
  totalToApply: number;
  stepBadge: ReactNode;
  /** Pencil: open this one order to record or fix its cash on its own. */
  onOpenOrder?: (orderId: string) => void;
  footer?: ReactNode;
  /** "Fee added" time + who, by order id (from useFeeStamps). */
  feeStamps?: Record<string, { at: string; by: string | null }>;
  feeStampsError?: string | null;
};

type Tab = "orders" | "reps" | "summary";
type AddedKey = "added" | "notAdded" | "partial" | "problem" | "notNeeded" | "na";
const PAGE = 5;

const isDelivered = (status: string | undefined) => status === "Delivered";
export function addedOf(row: AllocationRow): AddedKey { return addedKeyFor(row.order); }
export function addedKeyFor(order: { status?: string; stockReconciliationStatus?: string }): AddedKey {
  if (!isDelivered(order.status)) return "na";
  switch (order.stockReconciliationStatus) {
    case "reconciled": return "added";
    case "pending": return "notAdded";
    case "partial": return "partial";
    case "exception": return "problem";
    default: return "notNeeded";
  }
}
const ADDED_LABEL: Record<AddedKey, string> = { added: "Added", notAdded: "Not Added", partial: "Part added", problem: "Problem", notNeeded: "Before the check", na: "-" };

/** "4 Dec 2026, 3:02 pm" in Lagos time. */
export const stampOf = (raw?: string | null) => {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).replace(" am", " am").replace(" pm", " pm");
};

export function AddedPill({ k, at }: { k: AddedKey; at?: string | null }) {
  const pill = <AddedBadge k={k} />;
  if (k !== "added" || !stampOf(at)) return pill;
  return <span className="inline-block">{pill}<span className="mt-1 block whitespace-nowrap text-[11.5px] text-gray-500 dark:text-slate-400">Added {stampOf(at)}</span></span>;
}

/**
 * Under the Delivery Fee: when the fee was added and by whom (database clock,
 * Lagos time). Amber when it was added after Logistics had already closed the
 * delivery in stock (Bright, 17 Dec 2026).
 */
export function FeeStampLine({ stamp, stockAt }: { stamp?: { at: string; by: string | null } | null; stockAt?: string | null }) {
  if (!stamp || !stampOf(stamp.at)) return null;
  const late = !!stockAt && new Date(stamp.at).getTime() > new Date(stockAt).getTime();
  return (
    <span className={`mt-1 block whitespace-nowrap text-[11.5px] ${late ? "font-semibold text-amber-600 dark:text-amber-400" : "text-gray-500 dark:text-slate-400"}`}
      title={late ? "This fee was added after Logistics had already closed the delivery in stock." : "When this delivery fee was added (Lagos time)."}>
      Fee added {stampOf(stamp.at)}{stamp.by ? ` · ${stamp.by}` : ""}
      {late && <span className="block text-[11px]">after stock was closed</span>}
    </span>
  );
}

function AddedBadge({ k }: { k: AddedKey }) {
  if (k === "na") return <span className="text-gray-400">—</span>;
  const tone = k === "added" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : k === "partial" ? "border-amber-200 bg-amber-50 text-amber-700" : k === "problem" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-gray-200 bg-white text-gray-600";
  const Icon = k === "added" ? CheckCircle2 : k === "problem" ? AlertTriangle : Circle;
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12px] font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 ${tone}`}><Icon className="h-3.5 w-3.5" />{ADDED_LABEL[k]}</span>;
}

export function StatusPill({ status: raw }: { status?: string }) {
  const status = raw || "Unknown";
  const transit = status === "Dispatched" || status === "In Process" || status === "Confirmed";
  const tone = isDelivered(status) ? "bg-emerald-50 text-emerald-700" : transit ? "bg-amber-50 text-amber-700" : status === "Failed" || status === "Cancelled" ? "bg-rose-50 text-rose-700" : "bg-gray-100 text-gray-600";
  const Icon = isDelivered(status) ? Check : transit ? Truck : Circle;
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-semibold dark:bg-slate-800 dark:text-slate-200 ${tone}`}><Icon className="h-3.5 w-3.5" />{transit ? "In Transit" : status}</span>;
}

export function RepChip({ name }: { name: string }) {
  const palette = ["bg-violet-100 text-violet-700", "bg-sky-100 text-sky-700", "bg-emerald-100 text-emerald-700", "bg-amber-100 text-amber-700", "bg-rose-100 text-rose-700"];
  const tone = palette[[...name].reduce((s, c) => s + c.charCodeAt(0), 0) % palette.length];
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${tone}`}>{(name.trim()[0] ?? "?").toUpperCase()}</span>
      <span className="truncate text-[13.5px] text-gray-800 dark:text-slate-200">{name}</span>
    </span>
  );
}

function Kpi({ icon: Icon, label, value, tone = "slate" }: { icon: typeof Layers; label: string; value: ReactNode; tone?: "slate" | "green" | "amber" }) {
  const box = tone === "green" ? "border-emerald-100 bg-emerald-50/40" : tone === "amber" ? "border-orange-100 bg-orange-50/50" : "border-slate-200/80 bg-slate-50/60";
  const ic = tone === "green" ? "text-emerald-600" : tone === "amber" ? "text-orange-500" : "text-slate-500";
  return (
    <div className={`flex items-center gap-3 rounded-xl border px-4 py-3 dark:border-slate-700 dark:bg-slate-800/40 ${box}`}>
      <Icon className={`h-6 w-6 shrink-0 ${ic}`} />
      <span className="min-w-0">
        <span className="block truncate text-[12.5px] text-gray-500 dark:text-slate-400">{label}</span>
        <span className="block truncate text-[17px] font-black text-gray-900 dark:text-slate-50">{value}</span>
      </span>
    </div>
  );
}

function Pick({ icon: Icon, value, onChange, options }: { icon: typeof Layers; value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) {
  return (
    <label className="relative flex h-10 min-w-[150px] flex-1 items-center rounded-xl border border-gray-200 bg-white pl-9 text-[13px] dark:border-slate-700 dark:bg-slate-900 sm:flex-none">
      <Icon className="pointer-events-none absolute left-3 h-4 w-4 text-gray-400" />
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="h-full w-full cursor-pointer appearance-none !border-0 bg-transparent !py-0 !pl-0 !pr-8 font-medium text-gray-800 !shadow-none outline-none !ring-0 dark:text-slate-100">
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 h-4 w-4 text-gray-400" />
    </label>
  );
}

/** "Delivery fee ₦3,500" under the Added badge, or an amber warning when a delivered order has none. */
export function DeliveryFeeLine({ status, fee, money }: { status?: string; fee?: number | null; money: (v: number) => string }) {
  if (!isDelivered(status)) return null;
  return Number(fee) > 0
    ? <span className="mt-1 block whitespace-nowrap text-[12px] text-gray-500 dark:text-slate-400">Delivery fee <b className="text-gray-800 dark:text-slate-200">{money(Number(fee))}</b></span>
    : <span className="mt-1 block whitespace-nowrap text-[12px] font-semibold text-amber-600">No delivery fee yet</span>;
}

/** Amount paid − delivery fee = what the agent must send us for this order. */
export const toRemitOf = (order: { amount?: number; logisticsCost?: number | null }) => Math.max(0, Number(order.amount ?? 0) - Number(order.logisticsCost ?? 0));

function Head({ label, tip, right }: { label: string; tip: string; right?: boolean }) {
  return <th className={`px-3 py-3 text-[12.5px] font-semibold text-gray-600 dark:text-slate-300 ${right ? "text-right" : "text-left"}`}><span className="inline-flex items-center gap-1 whitespace-nowrap" title={tip}>{label}<Info className="h-3.5 w-3.5 text-gray-400" /></span></th>;
}

export default function BatchAllocationPreview({ rows, repName, money, totalToApply, stepBadge, onOpenOrder, footer, feeStamps, feeStampsError }: Props) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<Tab>("orders");
  const [q, setQ] = useState("");
  const [rep, setRep] = useState("all");
  const [status, setStatus] = useState("all");
  const [alloc, setAlloc] = useState("all");
  const [sort, setSort] = useState("oldest");
  const [page, setPage] = useState(1);
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const oldest = rows[0]?.order.id;
  const newest = rows[rows.length - 1]?.order.id;
  const addedCount = rows.filter((r) => addedOf(r) === "added").length;
  const nameOf = (r: AllocationRow) => repName(r.order.assignedRepId ?? null);

  const repOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const r of rows) names.set(r.order.assignedRepId ?? "", nameOf(r));
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  const statusOptions = useMemo(() => [...new Set(rows.map((r) => r.order.status || "Unknown"))].sort(), [rows]);

  const filtered = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = rows.map((r, i) => ({ r, i })).filter(({ r }) => {
      if (rep !== "all" && (r.order.assignedRepId ?? "") !== rep) return false;
      if (status !== "all" && (r.order.status || "Unknown") !== status) return false;
      const k = addedOf(r);
      if (alloc === "gets" && r.applied <= 0) return false;
      if (alloc === "paid" && !(r.after <= 0)) return false;
      if (alloc === "owes" && !(r.after > 0)) return false;
      if (alloc === "added" && k !== "added") return false;
      if (alloc === "notAdded" && !(k === "notAdded" || k === "partial" || k === "problem")) return false;
      const text = `${r.order.id} ${r.order.customer} ${nameOf(r)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    list.sort((a, b) => sort === "newest" ? b.i - a.i : sort === "biggest" ? b.r.outstanding - a.r.outstanding || a.i - b.i : sort === "rep" ? nameOf(a.r).localeCompare(nameOf(b.r)) || a.i - b.i : a.i - b.i);
    return list.map(({ r }) => r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, rep, status, alloc, sort]);
  useEffect(() => setPage(1), [q, rep, status, alloc, sort]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const shown = filtered.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const allShownTicked = shown.length > 0 && shown.every((r) => ticked.has(r.order.id));
  const tickedRows = rows.filter((r) => ticked.has(r.order.id));
  const sum = (list: AllocationRow[], f: (r: AllocationRow) => number) => list.reduce((s, r) => s + f(r), 0);

  const byRep = useMemo(() => {
    const m = new Map<string, { name: string; rows: AllocationRow[] }>();
    for (const r of rows) { const id = r.order.assignedRepId ?? ""; const e = m.get(id) ?? { name: nameOf(r), rows: [] }; e.rows.push(r); m.set(id, e); }
    return [...m.entries()].map(([id, e]) => ({ id, ...e })).sort((a, b) => sum(b.rows, (r) => r.outstanding) - sum(a.rows, (r) => r.outstanding));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const TABS: Array<{ key: Tab; label: string; icon: typeof List }> = [
    { key: "orders", label: "Order Allocation", icon: List }, { key: "reps", label: "By Sales Rep", icon: User }, { key: "summary", label: "Summary", icon: BarChart3 }
  ];
  const th = "whitespace-nowrap px-3 py-3 text-left text-[12.5px] font-semibold text-gray-600 dark:text-slate-300";
  const td = "px-2.5 py-3 align-middle";

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {stepBadge}
          <div>
            <h3 className="m-0 flex flex-wrap items-center gap-2 text-[17px] font-bold leading-tight text-gray-900 dark:text-slate-50">
              Allocation Preview
              <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[12px] font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{rows.length} order{rows.length === 1 ? "" : "s"}</span>
            </h3>
            <p className="m-0 text-[13px] text-gray-500 dark:text-slate-400">Orders will be settled (oldest delivered first).</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {open && (
            <div className="flex overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-900">
              {TABS.map(({ key, label, icon: Icon }) => (
                <button key={key} type="button" onClick={() => setTab(key)}
                  className={`!min-h-0 inline-flex h-10 items-center gap-2 px-4 text-[13px] font-semibold transition ${tab === key ? "bg-[#5B3FD9] text-white" : "text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-slate-800"}`}>
                  <Icon className="h-4 w-4" />{label}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
            className="!min-h-0 inline-flex h-10 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-4 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            {open ? <>Collapse<ChevronUp className="h-4 w-4" /></> : <>View Allocation<ChevronDown className="h-4 w-4" /></>}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Kpi icon={ClipboardCheck} label="Oldest Order" value={oldest ? `#${oldest}` : "-"} />
        <Kpi icon={CalendarDays} label="Newest Order" value={newest ? `#${newest}` : "-"} />
        <Kpi icon={Layers} label="Total Orders" value={rows.length} />
        <Kpi icon={CheckCircle2} label="Delivered (Added)" value={addedCount} tone="green" />
        <Kpi icon={Clock3} label="Pending to Add" value={rows.length - addedCount} tone="amber" />
        <Kpi icon={Coins} label="Cash You Entered" value={money(totalToApply)} />
      </div>

      {open && tab === "orders" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-[1.4]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order, customer or rep..."
                className="h-10 w-full rounded-xl border border-gray-200 bg-white pl-9 pr-8 text-[13.5px] outline-none focus:border-[#5B3FD9] focus:ring-2 focus:ring-[#5B3FD9]/15 dark:border-slate-700 dark:bg-slate-900" />
              {q && <button type="button" onClick={() => setQ("")} aria-label="Clear search" className="!min-h-0 absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700"><X className="h-3.5 w-3.5" /></button>}
            </div>
            <Pick icon={User} value={rep} onChange={setRep} options={[{ value: "all", label: "All Sales Reps" }, ...repOptions.map(([id, name]) => ({ value: id, label: name }))]} />
            <Pick icon={Layers} value={status} onChange={setStatus} options={[{ value: "all", label: "All Status" }, ...statusOptions.map((s) => ({ value: s, label: s }))]} />
            <Pick icon={Tag} value={alloc} onChange={setAlloc} options={[
              { value: "all", label: "All Allocation" }, { value: "gets", label: "Gets cash now" }, { value: "paid", label: "Fully paid after save" },
              { value: "owes", label: "Still owes after save" }, { value: "added", label: "Delivery added" }, { value: "notAdded", label: "Delivery not added" }
            ]} />
            <span className="hidden flex-1 lg:block" />
            <Pick icon={ArrowUpDown} value={sort} onChange={setSort} options={[
              { value: "oldest", label: "Order (Oldest First)" }, { value: "newest", label: "Order (Newest First)" },
              { value: "biggest", label: "Biggest outstanding" }, { value: "rep", label: "Sales rep A–Z" }
            ]} />
          </div>

          <p className="m-0 text-[12.5px] leading-5 text-gray-500 dark:text-slate-400">
            <b className="text-gray-700 dark:text-slate-200">How to read it:</b> Amount Paid − Delivery Fee = <b className="text-gray-700 dark:text-slate-200">To Remit</b>.{" "}
            <b className="text-gray-700 dark:text-slate-200">From This Cash</b> is the part of the cash you typed that goes to each order (oldest first).{" "}
            <b className="text-gray-700 dark:text-slate-200">Still Owed</b> is what is left after you save.
          </p>

          {tickedRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl border border-violet-200 bg-violet-50 px-4 py-2 text-[13px] text-violet-900 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-100">
              <b>{tickedRows.length} ticked</b>
              <span>To remit {money(sum(tickedRows, (r) => r.outstanding))}</span>
              <span>From this cash {money(sum(tickedRows, (r) => r.applied))}</span>
              <span>Still owed {money(sum(tickedRows, (r) => Math.max(0, r.after)))}</span>
              <button type="button" onClick={() => setTicked(new Set())} className="!min-h-0 ml-auto font-semibold underline">Clear</button>
            </div>
          )}

          {feeStampsError && (
            <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              Couldn't load when each delivery fee was added ({feeStampsError}). The fees themselves are fine; close and reopen this window to try again.
            </p>
          )}
          <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1040px] border-collapse text-[13.5px]">
                <thead className="bg-slate-50 dark:bg-slate-800/60">
                  <tr>
                    <th className="w-10 px-3 py-3">
                      <input type="checkbox" aria-label="Tick all on this page" checked={allShownTicked} className="!min-h-0 h-4 w-4 accent-[#5B3FD9]"
                        onChange={() => setTicked((cur) => { const next = new Set(cur); for (const r of shown) { if (allShownTicked) next.delete(r.order.id); else next.add(r.order.id); } return next; })} />
                    </th>
                    <th className={th}>Order #</th><th className={th}>Customer</th><th className={th}>Sales Rep</th>
                    <th className={th}>Delivery Status</th>
                    <Head label="Delivered Added?" tip="Added = Logistics has closed this delivery in stock (Delivered stock reconciled). Not Added = still waiting for Logistics." />
                    <Head right label="Amount Paid" tip="What the customer paid for this order." />
                    <Head right label="Delivery Fee" tip="What the agent charged to deliver it. The agent keeps this." />
                    <Head right label="To Remit" tip="Amount Paid minus Delivery Fee: what the agent must send us for this order." />
                    <Head right label="From This Cash" tip="How much of the cash you typed above goes to this order. Cash is shared out oldest delivered first." />
                    <Head right label="Still Owed" tip="What the agent will still owe on this order after you save." />
                    <th className="w-12" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                  {shown.length === 0 && <tr><td colSpan={12} className="px-3 py-8 text-center text-gray-500">No orders match these filters.</td></tr>}
                  {shown.map((r) => (
                    <tr key={r.order.id} className={`transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${ticked.has(r.order.id) ? "bg-violet-50/50 dark:bg-violet-500/5" : ""}`}>
                      <td className={td}>
                        <input type="checkbox" aria-label={`Tick order ${r.order.id}`} checked={ticked.has(r.order.id)} className="!min-h-0 h-4 w-4 accent-[#5B3FD9]"
                          onChange={() => setTicked((cur) => { const next = new Set(cur); if (next.has(r.order.id)) next.delete(r.order.id); else next.add(r.order.id); return next; })} />
                      </td>
                      <td className={`${td} whitespace-nowrap`}><span className="block font-bold text-[#5B3FD9]">#{r.order.id}</span><span className="block text-[11.5px] text-gray-500">{r.orderDate || "-"}</span></td>
                      <td className={`${td} max-w-[160px] truncate text-gray-900 dark:text-slate-100`}>{r.order.customer}</td>
                      <td className={`${td} max-w-[160px]`}><RepChip name={nameOf(r)} /></td>
                      <td className={td}><StatusPill status={r.order.status} /></td>
                      <td className={td}>
                        <AddedPill k={addedOf(r)} at={r.order.stockReconciledAt} />
                      </td>
                      <td className={`${td} whitespace-nowrap text-right font-semibold text-gray-900 dark:text-slate-100`}>{money(Number(r.order.amount ?? 0))}</td>
                      <td className={`${td} whitespace-nowrap text-right`}>
                        {Number(r.order.logisticsCost) > 0 ? <span className="font-semibold text-gray-700 dark:text-slate-200">− {money(Number(r.order.logisticsCost))}</span>
                          : isDelivered(r.order.status) ? <span className="text-[12px] font-semibold text-amber-600">Not recorded</span> : <span className="text-gray-400">—</span>}
                        {Number(r.order.logisticsCost) > 0 && <span className="flex justify-end"><FeeStampLine stamp={feeStamps?.[r.order.id]} stockAt={r.order.stockReconciledAt} /></span>}
                      </td>
                      <td className={`${td} whitespace-nowrap text-right`}>
                        <span className="font-bold text-gray-900 dark:text-slate-50">{money(toRemitOf(r.order))}</span>
                        {Number(r.order.amountRemitted) > 0 && <span className="block text-[11.5px] text-gray-500">{money(Number(r.order.amountRemitted))} received before</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap text-right font-bold ${r.applied > 0 ? "text-emerald-700" : "text-gray-400"}`}>
                        {r.applied > 0 ? money(r.applied) : "—"}
                        {r.excessApplied > 0 && <span className="block text-[11px] font-semibold">incl. {money(r.excessApplied)} extra</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap text-right font-bold ${r.after > 0 ? "text-orange-600" : "text-emerald-700"}`}>
                        {r.after < 0 ? `${money(Math.abs(r.after))} extra` : r.after === 0 ? <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" />Paid</span> : money(r.after)}
                      </td>
                      <td className={td}>
                        {onOpenOrder && (
                          <button type="button" onClick={() => onOpenOrder(r.order.id)} title="Record or fix cash for this order on its own" aria-label={`Open order ${r.order.id}`}
                            className="!min-h-0 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:border-[#5B3FD9] hover:text-[#5B3FD9] dark:border-slate-700"><Pencil className="h-3.5 w-3.5" /></button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-4 py-3 text-[13px] text-gray-600 dark:border-slate-800 dark:text-slate-300">
              <span>{filtered.length === 0 ? "No orders" : `Showing ${(Math.min(page, pages) - 1) * PAGE + 1} – ${Math.min(Math.min(page, pages) * PAGE, filtered.length)} of ${filtered.length} orders`}</span>
              {pages > 1 && (
                <span className="flex items-center gap-1.5">
                  <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page" className="!min-h-0 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 disabled:opacity-40 dark:border-slate-700"><ChevronLeft className="h-4 w-4" /></button>
                  {Array.from({ length: pages }, (_, i) => i + 1).filter((n) => pages <= 7 || n === 1 || n === pages || Math.abs(n - page) <= 1).map((n, i, arr) => (
                    <Fragment key={n}>
                      {i > 0 && n - arr[i - 1] > 1 && <span className="px-1 text-gray-400">…</span>}
                      <button type="button" onClick={() => setPage(n)} className={`!min-h-0 inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 font-semibold ${n === page ? "border-[#5B3FD9] bg-[#5B3FD9] text-white" : "border-gray-200 hover:bg-gray-50 dark:border-slate-700"}`}>{n}</button>
                    </Fragment>
                  ))}
                  <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page" className="!min-h-0 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 disabled:opacity-40 dark:border-slate-700"><ChevronRight className="h-4 w-4" /></button>
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {open && tab === "reps" && (
        <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-slate-700">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-[13.5px]">
              <thead className="bg-slate-50 dark:bg-slate-800/60">
                <tr><th className={th}>Sales Rep</th><th className={th}>Orders</th><th className={th}>Delivered (Added)</th><th className={th}>Pending to Add</th><th className={th}>Delivery Fees</th><th className={th}>To Remit</th><th className={th}>From This Cash</th><th className={th}>Still Owed</th></tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {byRep.map((g) => {
                  const added = g.rows.filter((r) => addedOf(r) === "added").length;
                  return (
                    <tr key={g.id} className="cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40" title="See this rep's orders" onClick={() => { setRep(g.id); setTab("orders"); }}>
                      <td className={td}><RepChip name={g.name} /></td>
                      <td className={`${td} font-semibold`}>{g.rows.length}</td>
                      <td className={`${td} font-semibold text-emerald-700`}>{added}</td>
                      <td className={`${td} font-semibold text-orange-600`}>{g.rows.length - added}</td>
                      <td className={`${td} font-semibold text-gray-700 dark:text-slate-200`}>{money(sum(g.rows, (r) => Number(r.order.logisticsCost ?? 0)))}</td>
                      <td className={`${td} font-bold text-gray-900 dark:text-slate-50`}>{money(sum(g.rows, (r) => r.outstanding))}</td>
                      <td className={`${td} font-bold text-emerald-700`}>{money(sum(g.rows, (r) => r.applied))}</td>
                      <td className={`${td} font-bold text-gray-700 dark:text-slate-200`}>{money(sum(g.rows, (r) => Math.max(0, r.after)))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="m-0 border-t border-gray-100 px-4 py-2.5 text-[12.5px] text-gray-500 dark:border-slate-800">Click a rep to see only their orders.</p>
        </div>
      )}

      {open && tab === "summary" && (() => {
        const outstanding = sum(rows, (r) => r.outstanding);
        const applied = sum(rows, (r) => r.applied);
        const excess = sum(rows, (r) => r.excessApplied);
        const owes = sum(rows, (r) => Math.max(0, r.after));
        const paidOff = rows.filter((r) => r.after <= 0).length;
        const counts = (keys: AddedKey[]) => rows.filter((r) => keys.includes(addedOf(r))).length;
        const statuses = statusOptions.map((s) => [s, rows.filter((r) => (r.order.status || "Unknown") === s).length] as const);
        const pct = outstanding > 0 ? Math.min(100, Math.round((applied - excess) / outstanding * 100)) : 0;
        return (
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="rounded-xl border border-gray-200 p-4 dark:border-slate-700 lg:col-span-2">
              <div className="mb-2 flex items-baseline justify-between text-[13px]"><b className="text-gray-900 dark:text-slate-50">Cash against this batch</b><span className="text-gray-500">{pct}% covered</span></div>
              <div className="h-3 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[["To remit", money(outstanding), "text-gray-900 dark:text-slate-50"], ["From this cash", money(applied), "text-emerald-700"], ["Still owed after save", money(owes), "text-orange-600"], ["Extra cash", money(excess), "text-emerald-700"]].map(([l, v, c]) => (
                  <div key={l}><div className="text-[12px] text-gray-500">{l}</div><div className={`text-[16px] font-black ${c}`}>{v}</div></div>
                ))}
              </div>
              <p className="m-0 mt-3 text-[12.5px] text-gray-500">{paidOff} of {rows.length} orders fully paid after this save.</p>
            </div>
            <div className="space-y-3">
              <div className="rounded-xl border border-gray-200 p-4 dark:border-slate-700">
                <div className="mb-2 text-[13px] font-bold text-gray-900 dark:text-slate-50">Delivered added?</div>
                {([["Added", counts(["added"]), "text-emerald-700"], ["Not added yet", counts(["notAdded", "partial"]), "text-orange-600"], ["Problem", counts(["problem"]), "text-rose-700"], ["Before the check", counts(["notNeeded"]), "text-gray-500"], ["Not delivered", counts(["na"]), "text-gray-500"]] as const).filter(([, n]) => n > 0).map(([l, n, c]) => (
                  <div key={l} className="flex justify-between py-0.5 text-[13px]"><span className="text-gray-600 dark:text-slate-300">{l}</span><b className={c}>{n}</b></div>
                ))}
              </div>
              <div className="rounded-xl border border-gray-200 p-4 dark:border-slate-700">
                <div className="mb-2 text-[13px] font-bold text-gray-900 dark:text-slate-50">Delivery status</div>
                {statuses.map(([s, n]) => <div key={s} className="flex justify-between py-0.5 text-[13px]"><span className="text-gray-600 dark:text-slate-300">{s}</span><b>{n}</b></div>)}
              </div>
            </div>
          </div>
        );
      })()}
      {footer}
    </section>
  );
}
