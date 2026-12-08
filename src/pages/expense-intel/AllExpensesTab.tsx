import { useMemo, useState } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Clock3, Columns3, Download, Grid2X2, List, MapPin, Paperclip, Plus, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Upload, UserRound, Wallet, X
} from "lucide-react";
import { expenseIntelApi } from "../../lib/api";
import DateWindowNav from "../../components/DateWindowNav";
import { LONGER_PRESETS, PRESET_LABEL, presetRange, type DateWindow, type PresetKey } from "../../lib/date-window";
import type { TabProps } from "./context";
import { budgetRows, inRange, labelOf, monthEnd, monthKey, monthStart, sum, type EExpense } from "./model";
import { spentFor } from "./data";
import { CATEGORY_STYLE, CategoryPill, ExpenseDrawer, SourcePill, StatusPill, dateTime, useRowFacts } from "./rows";
import { RequestForm } from "./ApprovalsTab";
import { Bar, C, Card, Empty, Field, Kpi, Modal, btn, delta, downloadCsv, input, select, td, th } from "./ui";

type Row = EExpense & { pendingRequestId?: string };
// The same date bar as My Orders: shortcuts with counts, then the day stepper.
const SHORTCUTS: PresetKey[] = ["today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "lastMonth", ...LONGER_PRESETS];
const COLUMNS = ["Date & Time", "Expense ID", "Category", "Product / Reference", "Amount", "Payment Source", "Description", "Status"] as const;
type Col = (typeof COLUMNS)[number];
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export default function AllExpensesTab(p: TabProps & { focus: Record<string, string> }) {
  const { ctx, state } = p;
  const facts = useRowFacts(ctx);
  const full = state.me.full;
  const approver = state.me.approver;
  const isAccountant = ctx.role === "Accountant";
  const today = ctx.today;
  // Opens on This Month, as before. "All Expenses" is not a range, so it is its own toggle.
  const [win, setWin] = useState<DateWindow>(() => presetRange("thisMonth", today));
  const [showAll, setShowAll] = useState(false);
  const firstDay = useMemo(() => ctx.expenses.reduce((m, e) => (e.date && e.date < m ? e.date : m), today), [ctx.expenses, today]);
  const lastDay = useMemo(() => ctx.expenses.reduce((m, e) => (e.date && e.date > m ? e.date : m), today), [ctx.expenses, today]);
  // Days after today hold nothing yet; stopping at today keeps "vs the same days before" like for like.
  const range = useMemo(() => showAll ? { from: firstDay, to: lastDay }
    : { from: win.start, to: win.start <= today && win.end > today ? today : win.end }, [showAll, firstDay, lastDay, win, today]);
  const [f, setF] = useState({ search: "", category: p.focus.category ?? "", product: "", source: "", status: p.focus.status ?? "", person: "", state: "", min: "", max: "", receipt: "" });
  const [advanced, setAdvanced] = useState(false);
  const [sort, setSort] = useState<"new" | "old" | "high" | "low">("new");
  // Cards by default (Bright, 2 Dec 2026: "nice card design of each expense"); the table is one tap away.
  const [view, setView] = useState<"list" | "grid">("grid");
  const [cols, setCols] = useState<Set<Col>>(new Set(COLUMNS));
  const [colsOpen, setColsOpen] = useState(false);
  const [perPage, setPerPage] = useState(48);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState<EExpense | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const pendingIn = (from: string, to: string) => state.requests.filter((r) => r.status === "pending" && inRange(r.expenseDate, from, to)).length;
  // Counted as LINES, like the list below, so a button never promises more rows than it shows.
  const countFor = (from: string, to: string) => ctx.mergeWaybills(p.expensesIn(from, to)).length + pendingIn(from, to);

  const inPeriod = useMemo(() => p.expensesIn(range.from, range.to), [p, range]);
  const lines: Row[] = useMemo(() => {
    const merged = ctx.mergeWaybills(inPeriod) as Row[];
    // Requests still waiting are shown with the expenses, marked Pending.
    const pending: Row[] = state.requests.filter((r) => r.status === "pending" && inRange(r.expenseDate, range.from, range.to)).map((r) => ({
      id: r.code, category: r.category, amount: r.amount, date: r.expenseDate, createdAt: r.createdAt, productId: r.productId ?? undefined,
      productName: ctx.products.find((x) => x.id === r.productId)?.name ?? "", description: r.purpose, paidBy: r.paymentSource,
      checkStatus: "unchecked", recordedByName: r.requestedByName, pendingRequestId: r.id
    }));
    return [...pending, ...merged];
  }, [ctx, inPeriod, state.requests, range]);

  const people = useMemo(() => [...new Set(lines.map((e) => facts(e).person).filter(Boolean))].sort(), [lines, facts]);
  const states = useMemo(() => [...new Set(lines.map((e) => facts(e).state).filter(Boolean))].sort(), [lines, facts]);
  const categories = useMemo(() => [...new Set(lines.map((e) => e.category))].sort(), [lines]);

  // Every filter except the type, so each type tab can show what it would hold.
  const matches = useMemo(() => {
    const s = f.search.trim().toLowerCase();
    const min = Number(f.min.replace(/[,₦\s]/g, "")) || 0, max = Number(f.max.replace(/[,₦\s]/g, "")) || Infinity;
    return (e: Row) => {
      const x = facts(e);
      const status = e.pendingRequestId ? "pending" : e.checkStatus;
      return (!f.product || e.productId === f.product) && (!f.source || (e.pendingRequestId ? e.paidBy : x.source) === f.source)
        && (!f.status || status === f.status) && (!f.person || x.person === f.person) && (!f.state || x.state === f.state)
        && e.amount >= min && e.amount <= max && (!f.receipt || (f.receipt === "yes") === Boolean(e.receiptUrl))
        && (!s || `${e.id} ${e.category} ${labelOf(e.category)} ${e.productName} ${e.description} ${x.person} ${x.state}`.toLowerCase().includes(s));
    };
  }, [f, facts]);
  const beforeType = useMemo(() => lines.filter(matches), [lines, matches]);
  const typeTabs = useMemo(() => {
    const map = new Map<string, { count: number; total: number }>();
    for (const e of beforeType) { const t = map.get(e.category) ?? { count: 0, total: 0 }; t.count += 1; t.total += e.amount; map.set(e.category, t); }
    return [...map.entries()].map(([category, t]) => ({ category, ...t })).sort((a, b) => b.total - a.total);
  }, [beforeType]);
  const filtered = useMemo(() => {
    const out = beforeType.filter((e) => !f.category || e.category === f.category);
    const key = (e: Row) => e.createdAt && e.createdAt.slice(0, 10) >= e.date ? `${e.date}|${e.createdAt}` : `${e.date}|`;
    return out.sort((a, b) => sort === "new" ? key(b).localeCompare(key(a)) : sort === "old" ? key(a).localeCompare(key(b)) : sort === "high" ? b.amount - a.amount : a.amount - b.amount);
  }, [beforeType, f.category, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / perPage));
  const at = Math.min(page, pages);
  const shown = filtered.slice((at - 1) * perPage, at * perPage);

  // KPIs over the chosen dates (records, not lines).
  const total = sum(inPeriod, (e) => e.amount);
  const verified = sum(inPeriod.filter((e) => e.checkStatus !== "unchecked"), (e) => e.amount);
  const unchecked = sum(inPeriod.filter((e) => e.checkStatus === "unchecked"), (e) => e.amount);
  const pendingSum = sum(state.requests.filter((r) => r.status === "pending"), (r) => r.amount);
  const span = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) + 1;
  const prevTo = addDays(range.from, -1), prevFrom = addDays(range.from, -span);
  const prevTotal = sum(p.expensesIn(prevFrom, prevTo), (e) => e.amount);
  const m = monthKey(range.to);
  const monthRows = p.expensesIn(monthStart(m), monthEnd(m));
  const overBudget = full ? budgetRows(m, state.budgets, (c) => { const s = ctx.profit(monthStart(m), monthEnd(m)); return spentFor(c, monthRows, s.cogs, s.recognizedLogistics); }).filter((b) => b.status === "Over Budget").length : null;
  const dailyTotals = Array.from({ length: Math.min(span, 31) }, (_, i) => sum(inPeriod.filter((e) => e.date === addDays(range.to, i - Math.min(span, 31) + 1)), (e) => e.amount));

  const exportRows = (rows: Row[]) => downloadCsv(`expenses-${range.from}-to-${range.to}.csv`, [
    ["Date", "Recorded at", "Expense ID", "Category", "Product", "Amount", "Payment source", "Agent / staff", "State", "Description", "Status"],
    ...rows.map((e) => { const x = facts(e); return [e.date, e.createdAt ?? "", e.id, labelOf(e.category), e.productName, e.amount, e.pendingRequestId ? e.paidBy : x.source, x.person, x.state, e.description, e.pendingRequestId ? "Pending" : e.checkStatus === "auto" ? "Reconciled" : e.checkStatus === "verified" ? "Verified" : "Not checked"]; })
  ]);
  const verify = async (ids: string[]) => {
    setBusy(true);
    try { const { checked } = await expenseIntelApi.checkExpenses(ids); ctx.toast(`${checked} expense${checked === 1 ? "" : "s"} marked verified.`); setPicked(new Set()); ctx.refresh(); }
    catch (e: any) { ctx.toast(e?.message ?? "Could not save."); } finally { setBusy(false); }
  };
  const open = (e: Row) => (e.pendingRequestId ? p.go("approvals", { request: e.pendingRequestId }) : setDrawer(e));
  const pickedRows = filtered.filter((e) => picked.has(e.id) && !e.pendingRequestId);
  const pickedIds = pickedRows.flatMap((e) => (e.partIds ?? [e.id]));
  const clear = () => { setF({ search: "", category: "", product: "", source: "", status: "", person: "", state: "", min: "", max: "", receipt: "" }); setPage(1); };
  const chip = (label: string, value: string, set: (v: string) => void, options: Array<[string, string]>) => (
    <label className="inline-flex h-10 min-w-0 items-center gap-1 whitespace-nowrap rounded-xl border border-gray-200 bg-white pl-3 text-[12.5px] font-semibold text-gray-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
      {label}:
      <select value={value} onChange={(e) => { set(e.target.value); setPage(1); }} className="h-full min-w-0 max-w-[170px] flex-1 rounded-xl border-0 bg-transparent pr-2 text-[12.5px] font-bold text-gray-900 outline-none sm:flex-none dark:text-slate-50">
        <option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );

  const statusOf = (e: Row) => (e.pendingRequestId ? "pending" : e.checkStatus);
  const active: Array<{ label: string; clear: () => void }> = [
    f.category && { label: `Type: ${labelOf(f.category)}`, clear: () => setF({ ...f, category: "" }) },
    f.status && { label: `Status: ${STATUS_TEXT[f.status] ?? f.status}`, clear: () => setF({ ...f, status: "" }) },
    f.product && { label: `Product: ${ctx.products.find((x) => x.id === f.product)?.name ?? "?"}`, clear: () => setF({ ...f, product: "" }) },
    f.source && { label: `Paid by: ${f.source}`, clear: () => setF({ ...f, source: "" }) },
    f.person && { label: `Agent/staff: ${f.person}`, clear: () => setF({ ...f, person: "" }) },
    f.state && { label: `State: ${f.state}`, clear: () => setF({ ...f, state: "" }) },
    (f.min || f.max) && { label: `Amount: ${f.min || "0"} – ${f.max || "any"}`, clear: () => setF({ ...f, min: "", max: "" }) },
    f.receipt && { label: f.receipt === "yes" ? "Has receipt" : "No receipt", clear: () => setF({ ...f, receipt: "" }) },
    f.search && { label: `“${f.search}”`, clear: () => setF({ ...f, search: "" }) }
  ].filter(Boolean) as Array<{ label: string; clear: () => void }>;
  const allTotal = sum(beforeType, (e) => e.amount);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="m-0 text-[22px] font-black text-gray-900 dark:text-slate-50">All Expenses</h2>
          <p className="m-0 text-[13px] text-gray-500 dark:text-slate-400">Every business expense. Pick the dates and a type, filter, and the totals follow.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {full && <button type="button" className={btn.outline} onClick={() => setImportOpen(true)}><Upload className="h-4 w-4" />Import Expenses</button>}
          <button type="button" className={btn.outline} onClick={() => exportRows(filtered)}><Download className="h-4 w-4" />Export</button>
          {isAccountant ? <button type="button" className={btn.primary} onClick={() => setRequestOpen(true)}><Plus className="h-4 w-4" />New Expense Request</button>
            : approver ? <button type="button" className={btn.primary} onClick={ctx.onAddExpense}><Plus className="h-4 w-4" />Add Expense</button> : null}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Kpi icon={Wallet} tone={C.blue} label="Total Expenses" value={ctx.money(total)} spark={dailyTotals} d={delta(total, prevTotal, { lowerIsBetter: true, label: "the same days before", beforeText: ctx.money(prevTotal) })} />
        <Kpi icon={CheckCircle2} tone={C.green} label="Verified Expenses" value={ctx.money(verified)} sub={`${total ? ((verified / total) * 100).toFixed(1) : "0"}% of total (checked or matched to source)`} onClick={() => setF({ ...f, status: "verified" })} />
        <Kpi icon={Clock3} tone={C.orange} label="Pending Approval" value={ctx.money(pendingSum)} sub={`${state.requests.filter((r) => r.status === "pending").length} request(s) waiting`} onClick={() => p.go("approvals")} />
        <Kpi icon={RefreshCw} tone={C.purple} label="Unreconciled" value={ctx.money(unchecked)} sub={`${total ? ((unchecked / total) * 100).toFixed(1) : "0"}% of total · not checked yet`} onClick={() => setF({ ...f, status: "unchecked" })} />
        {overBudget !== null && <Kpi icon={AlertTriangle} tone={C.red} label="Over Budget" value={`${overBudget} categor${overBudget === 1 ? "y" : "ies"}`} sub={`In ${new Date(`${m}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" })}`} onClick={() => p.go("budgets")} />}
      </div>

      {/* One filter panel: dates, type, then everything else */}
      <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1 border-b border-gray-100 px-4 py-3 dark:border-slate-800">
          <span className="mr-1 text-[11.5px] font-bold uppercase tracking-wide text-gray-400">Dates</span>
          {SHORTCUTS.map((preset) => {
            const r = presetRange(preset, today);
            const on = !showAll && win.start === r.start && win.end === r.end;
            return (
              <button key={preset} type="button" onClick={() => { setShowAll(false); setWin(r); setPage(1); }}
                className={`!min-h-0 inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold transition-all ${on ? "bg-[#2F6BFF] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"}`}>
                {PRESET_LABEL[preset]}
                <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-black tabular-nums ${on ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>{countFor(r.start, r.end)}</span>
              </button>
            );
          })}
          <button type="button" onClick={() => { setShowAll(true); setPage(1); }}
            className={`!min-h-0 inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold transition-all ${showAll ? "bg-[#2F6BFF] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"}`}>
            All time
            <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-black tabular-nums ${showAll ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>{countFor(firstDay, lastDay)}</span>
          </button>
        </div>
        {!showAll && (
          <div className="border-b border-gray-100 px-4 py-3 dark:border-slate-800">
            <DateWindowNav value={win} onChange={(next) => { setWin(next); setPage(1); }} todayKey={today} />
          </div>
        )}

        {/* Type tabs: each with its count and ₦ total */}
        <div className="border-b border-gray-100 px-4 py-3 dark:border-slate-800">
          <div className="mb-2 text-[11.5px] font-bold uppercase tracking-wide text-gray-400">Expense type</div>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
            <TypeTab on={!f.category} label="All" count={beforeType.length} total={ctx.money(allTotal)} onClick={() => { setF({ ...f, category: "" }); setPage(1); }} />
            {typeTabs.map((t) => (
              <TypeTab key={t.category} on={f.category === t.category} label={labelOf(t.category)} count={t.count} total={ctx.money(t.total)} category={t.category}
                share={allTotal ? t.total / allTotal : 0} onClick={() => { setF({ ...f, category: f.category === t.category ? "" : t.category }); setPage(1); }} />
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 items-center gap-2 px-4 py-3 sm:flex sm:flex-wrap">
          <label className="relative col-span-2 min-w-[220px] flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className={`${input} !pl-9`} placeholder="Search ID, description, product, agent, state…" value={f.search} onChange={(e) => { setF({ ...f, search: e.target.value }); setPage(1); }} /></label>
          {chip("Status", f.status, (v) => setF({ ...f, status: v }), [["verified", "Verified"], ["auto", "Reconciled"], ["unchecked", "Not checked"], ["pending", "Pending approval"]])}
          {chip("Product", f.product, (v) => setF({ ...f, product: v }), ctx.products.map((x) => [x.id, x.name]))}
          {chip("Paid by", f.source, (v) => setF({ ...f, source: v }), state.paymentSources.map((x) => [x, x]))}
          {chip("Agent/Staff", f.person, (v) => setF({ ...f, person: v }), people.map((x) => [x, x]))}
          {chip("State", f.state, (v) => setF({ ...f, state: v }), states.map((x) => [x, x]))}
          <button type="button" className={btn.outline} onClick={() => setAdvanced(true)}><SlidersHorizontal className="h-4 w-4" />More{(f.min || f.max || f.receipt) && <span className="rounded-full bg-[#2F6BFF] px-1.5 text-[11px] text-white">{[f.min || f.max, f.receipt].filter(Boolean).length}</span>}</button>
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={`${select} min-w-0 sm:min-w-[160px]`}>
            <option value="new">Newest first</option><option value="old">Oldest first</option><option value="high">Highest amount</option><option value="low">Lowest amount</option>
          </select>
        </div>
        {active.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 bg-slate-50/70 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-800/30">
            <span className="text-[12px] font-semibold text-gray-500">Filtering by</span>
            {active.map((a) => (
              <button key={a.label} type="button" onClick={() => { a.clear(); setPage(1); }} className="!min-h-0 inline-flex items-center gap-1 rounded-full border border-[#2F6BFF]/30 bg-blue-50 px-2.5 py-1 text-[12px] font-semibold text-[#2F6BFF] hover:bg-blue-100 dark:bg-blue-500/10">
                {a.label}<X className="h-3 w-3" />
              </button>
            ))}
            <button type="button" className={`${btn.link} !text-[12.5px]`} onClick={clear}>Clear all</button>
          </div>
        )}
      </div>

      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13.5px] font-bold text-gray-800 dark:text-slate-200">{filtered.length} expense{filtered.length === 1 ? "" : "s"} · {ctx.money(sum(filtered, (e) => e.amount))}
            {lines.length !== inPeriod.length + pendingIn(range.from, range.to) && <span className="ml-1 text-[12px] font-normal text-gray-500">(a product's waybill payments in one week show as one line)</span>}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {picked.size > 0 && (
              <>
                <span className="text-[12.5px] font-semibold text-gray-600">{picked.size} selected</span>
                {approver && <button type="button" disabled={busy} className={btn.outline} onClick={() => void verify(pickedIds)}><ShieldCheck className="h-4 w-4" />Mark verified</button>}
                <button type="button" className={btn.outline} onClick={() => exportRows(pickedRows)}><Download className="h-4 w-4" />Export selected</button>
              </>
            )}
            <div className="inline-flex rounded-xl border border-gray-200 p-0.5 dark:border-slate-700">
              <button type="button" aria-label="Card view" onClick={() => setView("grid")} className={`${btn.icon} ${view === "grid" ? "!bg-blue-50 !text-[#2F6BFF]" : ""}`}><Grid2X2 className="h-4 w-4" /></button>
              <button type="button" aria-label="Table view" onClick={() => setView("list")} className={`${btn.icon} ${view === "list" ? "!bg-blue-50 !text-[#2F6BFF]" : ""}`}><List className="h-4 w-4" /></button>
            </div>
            {view === "list" && (
              <div className="relative">
                <button type="button" className={btn.outline} onClick={() => setColsOpen(!colsOpen)}><Columns3 className="h-4 w-4" />Columns</button>
                {colsOpen && (
                  <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-gray-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                    {COLUMNS.map((c) => <label key={c} className="flex items-center gap-2 px-2 py-1 text-[13px] text-gray-800 dark:text-slate-200"><input type="checkbox" checked={cols.has(c)} disabled={c === "Amount"} onChange={() => { const n = new Set(cols); if (n.has(c)) n.delete(c); else n.add(c); setCols(n); }} />{c}</label>)}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {shown.length === 0 ? <Empty>No expenses for these dates and filters.</Empty> : view === "grid" ? (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((e) => (
              <li key={e.id}>
                <ExpenseCard e={e} money={ctx.money} facts={facts(e)} status={statusOf(e)} picked={picked.has(e.id)}
                  onPick={e.pendingRequestId ? undefined : () => { const n = new Set(picked); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); setPicked(n); }}
                  onOpen={() => open(e)} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full !min-w-[980px]">
              <thead><tr className="border-b border-gray-100 dark:border-slate-800">
                <th className={`${th} w-8`}><input type="checkbox" aria-label="Select page" checked={shown.length > 0 && shown.every((e) => picked.has(e.id))} onChange={(ev) => { const n = new Set(picked); shown.forEach((e) => (ev.target.checked ? n.add(e.id) : n.delete(e.id))); setPicked(n); }} /></th>
                {COLUMNS.filter((c) => cols.has(c)).map((c) => <th key={c} className={`${th} ${c === "Amount" ? "!text-right" : ""}`}>{c}</th>)}
              </tr></thead>
              <tbody>{shown.map((e) => { const x = facts(e); return (
                <tr key={e.id} className="cursor-pointer border-b border-gray-50 hover:bg-gray-50 dark:border-slate-800 dark:hover:bg-slate-800/50" onClick={() => open(e)}>
                  <td className={td} onClick={(ev) => ev.stopPropagation()}><input type="checkbox" aria-label={`Select ${e.id}`} checked={picked.has(e.id)} disabled={Boolean(e.pendingRequestId)} onChange={() => { const n = new Set(picked); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); setPicked(n); }} /></td>
                  {cols.has("Date & Time") && <td className={`${td} whitespace-nowrap`}>{dateTime(e)}</td>}
                  {cols.has("Expense ID") && <td className={`${td} max-w-[160px] truncate font-mono text-[12px]`} title={e.id}>{e.id}</td>}
                  {cols.has("Category") && <td className={td}><CategoryPill category={e.category} /></td>}
                  {cols.has("Product / Reference") && <td className={td}>{e.productName || x.person || "—"}</td>}
                  {cols.has("Amount") && <td className={`${td} text-right font-bold`}>{ctx.money(e.amount)}</td>}
                  {cols.has("Payment Source") && <td className={td}><SourcePill source={e.pendingRequestId ? e.paidBy ?? "" : x.source} /></td>}
                  {cols.has("Description") && <td className={`${td} max-w-[340px]`}><span className="line-clamp-2">{e.description}{e.partIds ? ` (${ctx.money(e.amount)} – ${e.partIds.length} payments)` : ""}{x.order ? ` · ${x.order.agentName}${x.state ? `, ${x.state}` : ""}` : ""}</span></td>}
                  {cols.has("Status") && <td className={td}>{e.pendingRequestId ? <StatusPill status="pending" /> : <StatusPill status={e.checkStatus} />}</td>}
                </tr>
              ); })}</tbody>
            </table>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl border border-gray-200 px-3 text-[12.5px] font-semibold text-gray-700 dark:border-slate-700 dark:text-slate-200">Per page:
            <select value={perPage} onChange={(e) => { setPerPage(Number(e.target.value)); setPage(1); }} className="border-0 bg-transparent font-bold outline-none">{[24, 48, 96, 200].map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>
          <div className="flex items-center gap-1">
            <span className="mr-2 text-[12.5px] text-gray-600">Showing {filtered.length ? (at - 1) * perPage + 1 : 0} – {Math.min(at * perPage, filtered.length)} of {filtered.length}</span>
            <button type="button" aria-label="Previous page" disabled={at <= 1} onClick={() => setPage(at - 1)} className={`${btn.outline} !h-9 !px-2`}><ChevronLeft className="h-4 w-4" /></button>
            {Array.from({ length: pages }, (_, i) => i + 1).filter((n) => n === 1 || n === pages || Math.abs(n - at) <= 2).map((n, i, arr) => (
              <span key={n} className="inline-flex items-center gap-1">{i > 0 && n - arr[i - 1] > 1 && <span className="px-1 text-gray-400">…</span>}
                <button type="button" onClick={() => setPage(n)} className={`!min-h-0 h-9 min-w-9 rounded-lg px-2 text-[13px] font-bold ${n === at ? "bg-[#2F6BFF] text-white" : "border border-gray-200 text-gray-700 dark:border-slate-700 dark:text-slate-200"}`}>{n}</button></span>
            ))}
            <button type="button" aria-label="Next page" disabled={at >= pages} onClick={() => setPage(at + 1)} className={`${btn.outline} !h-9 !px-2`}><ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
      </Card>

      {filtered.length > 0 && <Totals rows={filtered} money={ctx.money} facts={facts} statusOf={statusOf} pageTotal={sum(shown, (e) => e.amount)} paged={pages > 1} />}

      {advanced && (
        <Modal title="More filters" onClose={() => setAdvanced(false)} footer={<><button type="button" className={btn.outline} onClick={() => setF({ ...f, min: "", max: "", receipt: "" })}>Reset</button><button type="button" className={btn.primary} onClick={() => { setPage(1); setAdvanced(false); }}>Apply</button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount from"><input inputMode="numeric" className={input} value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} placeholder="0" /></Field>
            <Field label="Amount to"><input inputMode="numeric" className={input} value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} placeholder="Any" /></Field>
            <Field label="Receipt"><select className={input} value={f.receipt} onChange={(e) => setF({ ...f, receipt: e.target.value })}><option value="">Any</option><option value="yes">Has receipt</option><option value="no">No receipt</option></select></Field>
          </div>
        </Modal>
      )}
      {importOpen && <ImportModal p={p} onClose={() => setImportOpen(false)} />}
      {requestOpen && <RequestForm p={p} onClose={() => setRequestOpen(false)} />}
      {drawer && <ExpenseDrawer ctx={ctx} row={drawer} onClose={() => setDrawer(null)} onChanged={() => { ctx.refresh(); setDrawer(null); }} />}
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = { verified: "Verified", auto: "Reconciled", unchecked: "Not checked", pending: "Pending approval" };
const TONE_HEX: Record<string, string> = { purple: C.purple, green: C.green, blue: C.blue, amber: C.orange, red: C.red, orange: "#F97316", grey: "#94A3B8" };
const styleOf = (category: string) => CATEGORY_STYLE[category] ?? { tone: "red" as const, icon: ClipboardList };

function TypeTab({ on, label, count, total, category, share, onClick }: { on: boolean; label: string; count: number; total: string; category?: string; share?: number; onClick: () => void }) {
  const st = category ? styleOf(category) : null;
  const hex = st ? TONE_HEX[st.tone] : C.blue;
  const Icon = st?.icon ?? Wallet;
  return (
    <button type="button" onClick={onClick}
      className={`!min-h-0 relative flex min-w-[150px] shrink-0 flex-col items-start gap-0.5 overflow-hidden rounded-xl border px-3 py-2 text-left transition ${on ? "border-transparent text-white shadow-md" : "border-gray-200 bg-white hover:border-gray-300 hover:shadow-sm dark:border-slate-700 dark:bg-slate-900"}`}
      style={on ? { background: hex } : undefined}>
      <span className="flex w-full items-center gap-1.5">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-md" style={{ background: on ? "rgba(255,255,255,.2)" : `${hex}1A`, color: on ? "#fff" : hex }}><Icon className="h-3 w-3" /></span>
        <span className={`truncate text-[12.5px] font-bold ${on ? "text-white" : "text-gray-800 dark:text-slate-100"}`}>{label}</span>
        <span className={`ml-auto rounded-md px-1.5 text-[11px] font-black tabular-nums ${on ? "bg-white/20" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>{count}</span>
      </span>
      <span className={`text-[14px] font-black tabular-nums ${on ? "text-white" : "text-gray-900 dark:text-white"}`}>{total}</span>
      {share !== undefined && !on && <span className="absolute inset-x-0 bottom-0 h-[3px]" style={{ width: `${Math.max(3, share * 100)}%`, background: hex }} />}
    </button>
  );
}

type Facts = ReturnType<ReturnType<typeof useRowFacts>>;

function ExpenseCard({ e, money, facts, status, picked, onPick, onOpen }: { e: Row; money: (n: number) => string; facts: Facts; status: string; picked: boolean; onPick?: () => void; onOpen: () => void }) {
  const st = styleOf(e.category);
  const hex = TONE_HEX[st.tone];
  const Icon = st.icon;
  const title = e.productName || e.description || labelOf(e.category);
  const source = e.pendingRequestId ? e.paidBy ?? "" : facts.source;
  return (
    <div className={`group relative h-full overflow-hidden rounded-2xl border bg-white transition hover:-translate-y-0.5 hover:shadow-md dark:bg-slate-900 ${picked ? "border-[#2F6BFF] ring-2 ring-[#2F6BFF]/20" : "border-gray-200 dark:border-slate-700"}`}>
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: hex }} />
      <button type="button" onClick={onOpen} className="!min-h-0 flex h-full w-full flex-col gap-3 p-4 pl-5 text-left">
        <span className="flex items-start gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ background: `${hex}1A`, color: hex }}><Icon className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11.5px] font-bold uppercase tracking-wide" style={{ color: hex }}>{labelOf(e.category)}</span>
            <span className="block truncate text-[14px] font-semibold text-gray-900 dark:text-slate-100" title={title}>{title}</span>
          </span>
          <span className="text-right">
            <span className="block text-[19px] font-black tabular-nums text-gray-900 dark:text-white">{money(e.amount)}</span>
            {e.partIds && <span className="block text-[11px] text-gray-500">{e.partIds.length} payments</span>}
          </span>
        </span>
        {e.description && e.description !== title && <span className="line-clamp-2 text-[12.5px] text-gray-500 dark:text-slate-400">{e.description}</span>}
        <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-gray-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1"><Clock3 className="h-3.5 w-3.5" />{dateTime(e)}</span>
          {facts.person && <span className="inline-flex max-w-[160px] items-center gap-1 truncate"><UserRound className="h-3.5 w-3.5 shrink-0" />{facts.person}</span>}
          {facts.state && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{facts.state}</span>}
          {e.receiptUrl && <span className="inline-flex items-center gap-1 text-emerald-600"><Paperclip className="h-3.5 w-3.5" />Receipt</span>}
        </span>
        <span className="flex items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-slate-800">
          {source ? <SourcePill source={source} /> : <span />}
          <StatusPill status={status as EExpense["checkStatus"] | "pending"} />
        </span>
      </button>
      {onPick && (
        <label className={`absolute right-2 top-2 hidden h-6 w-6 cursor-pointer items-center justify-center rounded-md bg-white/90 shadow-sm group-hover:flex ${picked ? "!flex" : ""}`} onClick={(ev) => ev.stopPropagation()}>
          <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Select ${e.id}`} />
        </label>
      )}
    </div>
  );
}

function Totals({ rows, money, facts, statusOf, pageTotal, paged }: { rows: Row[]; money: (n: number) => string; facts: (e: Row) => Facts; statusOf: (e: Row) => string; pageTotal: number; paged: boolean }) {
  const total = sum(rows, (e) => e.amount);
  const group = (key: (e: Row) => string) => {
    const map = new Map<string, { count: number; amount: number }>();
    for (const e of rows) { const k = key(e) || "—"; const g = map.get(k) ?? { count: 0, amount: 0 }; g.count += 1; g.amount += e.amount; map.set(k, g); }
    return [...map.entries()].map(([k, g]) => ({ k, ...g })).sort((a, b) => b.amount - a.amount);
  };
  const byType = group((e) => e.category);
  const byStatus = group(statusOf);
  const byPerson = group((e) => facts(e).person);
  const days = new Set(rows.map((e) => e.date)).size;
  const list = (title: string, items: Array<{ k: string; count: number; amount: number }>, label: (k: string) => string, color: (k: string) => string) => (
    <div className="min-w-0">
      <div className="mb-2 text-[12px] font-bold uppercase tracking-wide text-gray-500">{title}</div>
      <ul className="m-0 list-none space-y-2 p-0">
        {items.slice(0, 6).map((g) => (
          <li key={g.k} className="text-[12.5px]">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-gray-800 dark:text-slate-200">{label(g.k)} <span className="font-normal text-gray-400">· {g.count}</span></span>
              <span className="shrink-0 font-bold tabular-nums text-gray-900 dark:text-white">{money(g.amount)} <span className="font-normal text-gray-400">{total ? Math.round((g.amount / total) * 100) : 0}%</span></span>
            </div>
            <Bar value={g.amount} max={total} color={color(g.k)} />
          </li>
        ))}
        {items.length > 6 && <li className="text-[12px] text-gray-400">+ {items.length - 6} more · {money(sum(items.slice(6), (g) => g.amount))}</li>}
      </ul>
    </div>
  );
  const STATUS_HEX: Record<string, string> = { verified: C.green, auto: C.blue, unchecked: "#F97316", pending: C.orange };
  return (
    <Card>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-100 pb-4 dark:border-slate-800">
        <div>
          <div className="text-[12px] font-bold uppercase tracking-wide text-gray-500">Total for what you're looking at</div>
          <div className="text-[30px] font-black tabular-nums text-gray-900 dark:text-white">{money(total)}</div>
        </div>
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          {[["Expenses", String(rows.length)], ["Average", money(rows.length ? total / rows.length : 0)], ["Biggest", money(Math.max(0, ...rows.map((e) => e.amount)))], ["Per day", money(days ? total / days : 0)], ...(paged ? [["This page", money(pageTotal)]] : [])].map(([l, v]) => (
            <div key={l}><div className="text-[11.5px] font-semibold uppercase tracking-wide text-gray-400">{l}</div><div className="text-[17px] font-black tabular-nums text-gray-900 dark:text-white">{v}</div></div>
          ))}
        </div>
      </div>
      <div className="grid gap-6 pt-4 md:grid-cols-3">
        {list("By type", byType, labelOf, (k) => TONE_HEX[styleOf(k).tone])}
        {list("By status", byStatus, (k) => STATUS_TEXT[k] ?? k, (k) => STATUS_HEX[k] ?? C.grey)}
        {list("By agent / staff", byPerson, (k) => k, () => C.indigo)}
      </div>
    </Card>
  );
}

function ImportModal({ p, onClose }: { p: TabProps; onClose: () => void }) {
  const [text, setText] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); setProblems([]);
    try {
      const r = await expenseIntelApi.importCsv(text);
      p.ctx.toast(`${r.imported} expenses imported (${p.ctx.money(r.total)}).`); p.ctx.refresh(); onClose();
    } catch (e: any) {
      setProblems(String(e?.message ?? "Could not import.").split(" · "));
    } finally { setBusy(false); }
  };
  return (
    <Modal wide title="Import Expenses" sub="One line per expense: date, category, amount, description, product (optional), paid by (optional)." onClose={onClose}
      footer={<><button type="button" className={btn.outline} onClick={() => downloadCsv("expense-import-template.csv", [["date", "category", "amount", "description", "product", "paid by"], ["2026-11-14", "Airtime & Data", "5000", "Team data bundle", "", "Company"]])}><Download className="h-4 w-4" />Template</button><button type="button" disabled={busy || !text.trim()} className={btn.primary} onClick={() => void send()}>{busy ? "Importing…" : "Import"}</button></>}>
      <label className={`${btn.outline} mb-3 cursor-pointer`}><Upload className="h-4 w-4" />Choose CSV file
        <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then(setText); e.target.value = ""; }} />
      </label>
      <textarea className={`${input} !h-48 py-2 font-mono text-[12px]`} value={text} onChange={(e) => setText(e.target.value)} placeholder={"date,category,amount,description,product,paid by\n2026-11-14,Waybill,63700,Shelf to Abuja,Multi Corner Storage Shelf,Company"} />
      <p className="m-0 mt-2 text-[12px] text-gray-500">Nothing is saved if any line has a problem. Dates as YYYY-MM-DD or DD/MM/YYYY. Products spelled as in Products &amp; Stock. Imported lines count as verified.</p>
      {problems.length > 0 && <ul className="m-0 mt-2 list-disc space-y-0.5 rounded-lg bg-rose-50 py-2 pl-7 pr-3 text-[12.5px] text-rose-800">{problems.map((x, i) => <li key={i}>{x}</li>)}</ul>}
    </Modal>
  );
}
