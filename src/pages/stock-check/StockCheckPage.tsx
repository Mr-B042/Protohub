import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDownUp, CalendarDays, CheckCircle2, ChevronRight, ClipboardList, Clock, Coins, Info, Loader2, RefreshCw, SearchX, Users, XCircle } from "lucide-react";
import { stockCheckApi, type ScBoard, type ScHubRow, type ScRange, type ScRangeHub, type ScStatus } from "../../lib/api";
import { useLiveNow } from "../waybill-follow-up/Timers";
import HubPanel, { STATUS_LOOK } from "./HubPanel";
import { FineCountdown } from "../../components/FineCountdown";
import { stockCheckCountdown } from "../../lib/inventory-deadlines";
import CopiedReview from "./CopiedReview";
import { Banner, Chips, Drawer, Empty, ErrorCard, Kpi, PageHeader, RangeBar, SearchBox, Select, countdown, dayLabel, lagosToday, naira, surface, timeAt, type DateWindow } from "./dash-ui";
import type React from "react";

/**
 * Daily Stock Check (Bright, 2 Dec 2026), as a clean dashboard: a date picker
 * (look back at any day), status chips with counts, search, state filter and
 * sorting; agents in a table; clicking one opens the paste panel on the side.
 * Nothing pasted for an agent by 12:00 costs ₦100; a count still not matching
 * 30 minutes after it was pasted costs ₦100. Days before the start are practice.
 */

type Filter = "all" | "todo" | "fix" | "missed" | "done" | "twice";
type Sort = "urgent" | "state" | "agent" | "products";

const RANK: Record<ScStatus, number> = { fixing: 0, not_fixed: 1, missed: 2, todo: 3, matched: 4, not_due: 5, rest: 6 };
const inFilter = (row: ScHubRow, filter: Filter) =>
  filter === "all" ? true : filter === "todo" ? row.status === "todo" : filter === "fix" ? row.status === "fixing" || row.status === "not_fixed"
    : filter === "missed" ? row.status === "missed" : filter === "twice" ? row.pastes > 1 : row.status === "matched";

function DayBoard({ onToast, date, bar, onRangeTotals }: { onToast: (message: string) => void; date: string; bar: React.ReactNode; onRangeTotals?: never }) {
  const [board, setBoard] = useState<ScBoard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [sort, setSort] = useState<Sort>("urgent");
  const [selected, setSelected] = useState<string | null>(null);
  const nowMs = useLiveNow(board?.nowMs);

  const load = useCallback(async (target = date) => {
    setLoading(true);
    try { setBoard(await stockCheckApi.board(target)); setError(""); }
    catch (loadError: any) { setError(String(loadError?.message ?? "Could not load the stock check. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, [date]);
  useEffect(() => { setSelected(null); void load(); }, [load]);
  useEffect(() => { const t = window.setInterval(() => { void load(); }, 60_000); return () => window.clearInterval(t); }, [load]);

  const hubs = board?.hubs ?? [];
  const states = useMemo(() => [...new Set(hubs.map((row) => row.state).filter(Boolean))].sort(), [hubs]);
  const due = hubs.filter((row) => row.status !== "not_due" && row.status !== "rest");
  const count = (f: Filter) => due.filter((row) => inFilter(row, f)).length;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hubs
      .filter((row) => inFilter(row, filter) && (!stateFilter || row.state === stateFilter)
        && (!q || `${row.agentName} ${row.state} ${row.place} ${(row.products ?? []).join(" ")}`.toLowerCase().includes(q)))
      .sort((a, b) => sort === "urgent" ? RANK[a.status] - RANK[b.status] || (a.fixByMs ?? 0) - (b.fixByMs ?? 0) || a.state.localeCompare(b.state)
        : sort === "state" ? a.state.localeCompare(b.state) || a.agentName.localeCompare(b.agentName)
          : sort === "agent" ? a.agentName.localeCompare(b.agentName) : b.productCount - a.productCount);
  }, [hubs, filter, stateFilter, search, sort]);

  if (!board) {
    return <div className="w-full p-4 sm:p-6">{error ? <ErrorCard message={error} onRetry={() => load()} /> : <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the agents…</div>}</div>;
  }

  const s = board.summary;
  const today = board.today;
  const isToday = board.date === today;
  const deadlineMs = Date.parse(`${board.date}T${String(board.settings.hour).padStart(2, "0")}:00:00+01:00`);
  const beforeDeadline = isToday && nowMs < deadlineMs;
  const totalDue = Math.max(0, due.length);
  const matchedShare = totalDue ? Math.round((s.matched / totalDue) * 100) : 0;
  const selectedRow = hubs.find((row) => row.hubId === selected) ?? null;
  const filtersOn = filter !== "all" || !!stateFilter || !!search;

  return (
    <div className="w-full space-y-4 p-4 sm:p-6">
      <PageHeader
        title="Daily Stock Check"
        subtitle={<>{dayLabel(board.date, true)} · paste every agent's count by {timeAt(deadlineMs)}</>}
        right={<>
          {isToday && (
            <span className={`inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-[13.5px] font-semibold ${!board.workingDay ? "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" : beforeDeadline ? (deadlineMs - nowMs < 3600_000 ? "bg-amber-50 text-amber-700" : "bg-[#EEEBFC] text-[#5B3FD9]") : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>
              <Clock className="h-4 w-4" />{!board.workingDay ? "Day off today" : beforeDeadline ? `${countdown(deadlineMs - nowMs)} left` : `${timeAt(deadlineMs)} has passed`}
            </span>
          )}
          <button type="button" onClick={() => load()} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Refresh">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>
        </>}
      />

      {bar}
      {error && <ErrorCard message={error} onRetry={() => load()} />}
      {board.practice && board.workingDay && (
        <Banner tone="purple" icon={Info}><b>Practice day.</b> Everything works, but nothing is charged until <b>{dayLabel(board.settings.from, true)}</b>. A good time to try a few agents.</Banner>
      )}
      {!board.workingDay && <Banner tone="amber" icon={Info}>{dayLabel(board.date, true)} is a day off: no count is due.</Banner>}
      {/* The big countdown to the next charge (Bright, 3 Dec 2026). */}
      {isToday && board.workingDay && (
        <FineCountdown nowMs={nowMs} c={stockCheckCountdown(board, nowMs, () => {
          const fixingNow = board.hubs.some((h) => h.status === "fixing");
          setFilter(nowMs >= deadlineMs || fixingNow && !board.hubs.some((h) => h.status === "todo") ? "fix" : "todo");
          document.getElementById("stock-check-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
        })} />
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Users} tone="purple" label="Agents due" value={totalDue} sub={`${states.length} states`} art={Users} />
        <Kpi icon={CheckCircle2} tone="green" label="Matching" value={s.matched} sub={`${matchedShare}% done`}>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${matchedShare}%` }} /></div>
        </Kpi>
        <Kpi icon={AlertTriangle} tone={s.fixing + s.notFixed ? "amber" : "slate"} label="Need fixing" value={s.fixing + s.notFixed} sub={s.fixing ? `${s.fixing} still in their ${board.settings.fixMinutes} minutes` : "Counts that don't match"} />
        <Kpi icon={Coins} tone={s.chargedToday ? "red" : "slate"} label={isToday ? "Charged today" : "Charged that day"} value={naira(s.chargedToday)} sub={board.practice ? "Practice: nothing charged" : `${s.missed} missed · ${naira(board.settings.amount)} each`} />
      </div>

      {/* Filters + list */}
      <div id="stock-check-list" className="scroll-mt-28 space-y-3">
          <Chips value={filter} onChange={setFilter} items={[
            { key: "all", label: "All", count: totalDue },
            { key: "todo", label: "To do", count: count("todo"), dot: "bg-slate-400" },
            { key: "fix", label: "Fix now", count: count("fix"), dot: "bg-amber-500" },
            { key: "missed", label: "Missed", count: count("missed"), dot: "bg-rose-500" },
            { key: "done", label: "Matches", count: count("done"), dot: "bg-emerald-500" },
            // Bright, 8 Dec 2026: agents pasted more than once that day.
            { key: "twice", label: "Pasted 2+ times", count: hubs.filter((row) => row.pastes > 1).length, dot: "bg-violet-500" }
          ]} />
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox value={search} onChange={setSearch} placeholder="Search agent, state or product" />
            <Select label="State" value={stateFilter} onChange={setStateFilter} options={[{ value: "", label: "All states" }, ...states.map((st) => ({ value: st, label: st }))]} />
            <Select label="Sort" value={sort} onChange={(v) => setSort(v as Sort)} options={[{ value: "urgent", label: "Most urgent" }, { value: "state", label: "State" }, { value: "agent", label: "Agent A–Z" }, { value: "products", label: "Most products" }]} />
            {filtersOn && <button type="button" onClick={() => { setFilter("all"); setStateFilter(""); setSearch(""); }} className="h-10 rounded-xl px-3 text-[13px] font-semibold text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-slate-800">Clear</button>}
          </div>
      </div>

      <div className={`${surface} overflow-hidden`}>

        {shown.length === 0
          ? (hubs.length ? <Empty icon={SearchX} title="No agent fits these filters" text="Try another status or state, or clear the filters." /> : <Empty icon={ClipboardList} title="No agent is holding stock" />)
          : (
            <>
              {/* Table (tablet and up) */}
              <div className="hidden md:block">
                <table className="w-full !min-w-0 text-left text-[13.5px]">
                  <thead className="bg-gray-50 text-[13.5px] font-semibold text-gray-700 dark:bg-slate-800/50 dark:text-slate-300">
                    <tr>
                      <th className="px-5 py-3.5">Agent</th>
                      <th className="px-4 py-3.5">State</th>
                      <th className="px-4 py-3.5 text-center">Products</th>
                      <th className="px-4 py-3.5">Status</th>
                      <th className="px-4 py-3.5">Last Paste</th>
                      <th className="px-4 py-3.5">Charged</th>
                      <th className="w-8 px-2 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
                    {shown.map((row) => <Row key={row.hubId} row={row} nowMs={nowMs} active={row.hubId === selected} onOpen={() => setSelected(row.hubId)} />)}
                  </tbody>
                </table>
              </div>
              {/* Cards (phone) */}
              <div className="divide-y divide-gray-100 md:hidden dark:divide-slate-800">
                {shown.map((row) => <MobileRow key={row.hubId} row={row} nowMs={nowMs} onOpen={() => setSelected(row.hubId)} />)}
              </div>
              <div className="flex items-center justify-between border-t border-gray-100 px-4 py-2.5 text-[12.5px] text-gray-500 dark:border-slate-800">
                <span>Showing {shown.length} of {hubs.length} agents</span>
                <span className="inline-flex items-center gap-1"><ArrowDownUp className="h-3.5 w-3.5" /> Click an agent to paste or see their counts</span>
              </div>
            </>
          )}
      </div>

      <Drawer open={!!selectedRow} onClose={() => setSelected(null)}>
        {selectedRow && (
          <HubPanel key={`${selectedRow.hubId}-${board.date}`} row={selectedRow} date={board.date} readOnly={!isToday} practice={board.practice}
            amount={board.settings.amount} fixMinutes={board.settings.fixMinutes} nowMs={nowMs} onToast={onToast} onSaved={() => load()} onClose={() => setSelected(null)} />
        )}
      </Drawer>
    </div>
  );
}

function StatusPill({ row, nowMs }: { row: ScHubRow; nowMs: number }) {
  const look = STATUS_LOOK[row.status];
  const timer = row.status === "fixing" && row.fixByMs ? ` · ${countdown(row.fixByMs - nowMs)}` : "";
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12.5px] font-semibold ${look.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${look.dot} ${row.status === "fixing" ? "animate-pulse" : ""}`} />{look.label}{timer}
    </span>
  );
}

function Row({ row, nowMs, active, onOpen }: { row: ScHubRow; nowMs: number; active: boolean; onOpen: () => void }) {
  return (
    <tr onClick={onOpen} className={`cursor-pointer transition ${active ? "bg-[#F6F4FE] dark:bg-violet-500/10" : "hover:bg-gray-50 dark:hover:bg-slate-800/40"}`}>
      <td className="px-5 py-2.5">
        <div className="font-semibold text-gray-900 dark:text-white">{row.agentName}</div>
        {row.place && row.place !== row.state && <div className="text-[12.5px] text-gray-500 dark:text-slate-400">{row.place}</div>}
      </td>
      <td className="px-4 py-2.5"><span className="inline-flex rounded-lg bg-gray-100 px-2.5 py-1 text-[12.5px] font-medium text-gray-700 dark:bg-slate-800 dark:text-slate-200">{row.state}</span></td>
      <td className="px-4 py-2.5 text-center font-medium tabular-nums">{row.productCount}</td>
      <td className="px-4 py-2.5"><StatusPill row={row} nowMs={nowMs} />{row.late && <span className="ml-1.5 text-[11.5px] font-semibold text-rose-600">late</span>}</td>
      <td className="px-4 py-2.5 text-gray-600 dark:text-slate-300">{row.lastPastedAt ? <>{timeAt(Date.parse(row.lastPastedAt))}{row.pastes > 1 && <span className="text-gray-400"> · {row.pastes} pastes</span>}</> : <span className="text-gray-400">–</span>}</td>
      <td className="px-4 py-2.5 font-semibold tabular-nums">{row.charged ? <span className="text-rose-600">−{naira(row.charged)}</span> : <span className="text-gray-400">–</span>}</td>
      <td className="px-3 py-2.5"><ChevronRight className="h-4 w-4 text-gray-400" /></td>
    </tr>
  );
}

function MobileRow({ row, nowMs, onOpen }: { row: ScHubRow; nowMs: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-slate-800/40">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14.5px] font-semibold text-gray-900 dark:text-white">{row.agentName}</span>
        <span className="block truncate text-[12.5px] text-gray-500 dark:text-slate-400">{row.state} · {row.productCount} product{row.productCount === 1 ? "" : "s"}{row.lastPastedAt ? ` · ${timeAt(Date.parse(row.lastPastedAt))}` : ""}</span>
      </span>
      <StatusPill row={row} nowMs={nowMs} />
      <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
    </button>
  );
}

/** One day: the day view. A longer range: one line per agent for the range. */
export default function StockCheckPage({ onToast, canReview = false }: { onToast: (message: string) => void; canReview?: boolean }) {
  const today = lagosToday();
  const [win, setWin] = useState<DateWindow>({ start: today, end: today });
  const capped = { start: win.start > today ? today : win.start, end: win.end > today ? today : win.end };
  const bar = <RangeBar value={win} onChange={setWin} todayKey={today} />;
  // Owner / Admin / Manager: counts changed to match the system, above the board.
  const review = canReview ? <div className="w-full px-4 pt-4 sm:px-6 sm:pt-6"><CopiedReview onToast={onToast} /></div> : null;
  if (capped.start === capped.end) return <>{review}<DayBoard key={capped.start} onToast={onToast} date={capped.start} bar={bar} /></>;
  return <>{review}<RangeBoard from={capped.start} to={capped.end} bar={bar} onOpenDay={(day) => setWin({ start: day, end: day })} /></>;
}

type RFilter = "all" | "missed" | "notFixed" | "perfect" | "never";
type RSort = "charged" | "state" | "agent" | "pasted";

function RangeBoard({ from, to, bar, onOpenDay }: { from: string; to: string; bar: React.ReactNode; onOpenDay: (day: string) => void }) {
  const [data, setData] = useState<ScRange | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<RFilter>("all");
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [sort, setSort] = useState<RSort>("charged");
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await stockCheckApi.range(from, to)); setError(""); }
    catch (e: any) { setError(String(e?.message ?? "Could not load the stock checks for those dates. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);

  const hubs = data?.hubs ?? [];
  const states = useMemo(() => [...new Set(hubs.map((row) => row.state).filter(Boolean))].sort(), [hubs]);
  const fits = (row: ScRangeHub, f: RFilter) => f === "all" ? true : f === "missed" ? row.missed > 0 : f === "notFixed" ? row.notFixed > 0
    : f === "never" ? row.daysPasted === 0 : row.daysPasted > 0 && row.missed === 0 && row.notFixed === 0 && row.daysMatched === row.daysPasted;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hubs.filter((row) => fits(row, filter) && (!stateFilter || row.state === stateFilter) && (!q || `${row.agentName} ${row.state} ${row.place}`.toLowerCase().includes(q)))
      .sort((a, b) => sort === "charged" ? b.charged - a.charged || b.missed - a.missed || a.agentName.localeCompare(b.agentName)
        : sort === "state" ? a.state.localeCompare(b.state) || a.agentName.localeCompare(b.agentName)
          : sort === "agent" ? a.agentName.localeCompare(b.agentName) : b.daysPasted - a.daysPasted);
  }, [hubs, filter, stateFilter, search, sort]);
  const selectedRow = hubs.find((row) => row.hubId === selected) ?? null;
  const s = data?.summary;
  const matchRate = s && s.pastes ? Math.round((s.matched / s.pastes) * 100) : 0;
  const sumOf = (key: "daysPasted" | "daysMatched" | "daysLate" | "missed" | "notFixed" | "charged") => shown.reduce((sum, row) => sum + row[key], 0);

  return (
    <div className="w-full space-y-4 p-4 sm:p-6">
      <PageHeader title="Daily Stock Check" subtitle={<>{dayLabel(from)} – {dayLabel(to)} · {data ? `${data.workingDays} working day${data.workingDays === 1 ? "" : "s"}` : "…"} · every agent's record</>}
        right={<button type="button" onClick={() => load()} className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300" aria-label="Refresh">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>} />
      {bar}
      {error && <ErrorCard message={error} onRetry={() => load()} />}
      {data && from < data.practiceUntil && <Banner tone="purple" icon={Info}>Days before <b>{dayLabel(data.practiceUntil, true)}</b> are practice: pastes show, nothing was charged.</Banner>}
      {!data ? (!error && <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi icon={Users} tone="purple" label="Agents" value={s!.agents} sub={`${s!.pastes} day-counts pasted`} art={Users} />
            <Kpi icon={CheckCircle2} tone="green" label="Matching" value={`${matchRate}%`} sub={`${s!.matched} of ${s!.pastes} pastes matched`}>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${matchRate}%` }} /></div>
            </Kpi>
            <Kpi icon={XCircle} tone={s!.missed + s!.notFixed ? "red" : "slate"} label="Missed · Not fixed" value={`${s!.missed} · ${s!.notFixed}`} sub={`${s!.late} pasted after ${timeAt(Date.parse(`${to}T${String(data.settings.hour).padStart(2, "0")}:00:00+01:00`))}`} />
            <Kpi icon={Coins} tone={s!.charged ? "red" : "slate"} label="Charged" value={naira(s!.charged)} sub={`${naira(data.settings.amount)} each`} />
          </div>

          <div className="space-y-3">
              <Chips value={filter} onChange={setFilter} items={[
                { key: "all", label: "All", count: hubs.length },
                { key: "missed", label: "Had a miss", count: hubs.filter((r) => fits(r, "missed")).length, dot: "bg-rose-500" },
                { key: "notFixed", label: "Not fixed", count: hubs.filter((r) => fits(r, "notFixed")).length, dot: "bg-amber-500" },
                { key: "perfect", label: "All matched", count: hubs.filter((r) => fits(r, "perfect")).length, dot: "bg-emerald-500" },
                { key: "never", label: "Never pasted", count: hubs.filter((r) => fits(r, "never")).length, dot: "bg-slate-400" }
              ]} />
              <div className="flex flex-wrap items-center gap-2">
                <SearchBox value={search} onChange={setSearch} placeholder="Search agent or state" />
                <Select label="State" value={stateFilter} onChange={setStateFilter} options={[{ value: "", label: "All states" }, ...states.map((st) => ({ value: st, label: st }))]} />
                <Select label="Sort" value={sort} onChange={(v) => setSort(v as RSort)} options={[{ value: "charged", label: "Most charged" }, { value: "pasted", label: "Most days pasted" }, { value: "state", label: "State" }, { value: "agent", label: "Agent A–Z" }]} />
              </div>
          </div>
          <div className={`${surface} overflow-hidden`}>
            {shown.length === 0 ? <Empty icon={SearchX} title={hubs.length ? "No agent fits these filters" : "Nothing recorded in these dates"} /> : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full !min-w-[820px] text-left text-[13.5px]">
                    <thead className="bg-gray-50 text-[13.5px] font-semibold text-gray-700 dark:bg-slate-800/50 dark:text-slate-300">
                      <tr><th className="px-5 py-3.5">Agent</th><th className="px-4 py-2.5">State</th><th className="px-4 py-2.5 text-right">Days pasted</th><th className="px-4 py-2.5">Matching</th><th className="px-4 py-2.5 text-right">Late</th><th className="px-4 py-2.5 text-right">Missed</th><th className="px-4 py-2.5 text-right">Not fixed</th><th className="px-4 py-2.5 text-right">Charged</th><th className="w-8" /></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-slate-800 [&_td]:align-middle">
                      {shown.map((row) => {
                        const pct = row.daysPasted ? Math.round((row.daysMatched / row.daysPasted) * 100) : 0;
                        return (
                          <tr key={row.hubId} onClick={() => setSelected(row.hubId)} className="cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 py-3"><div className="font-semibold text-gray-900 dark:text-white">{row.agentName}</div>{row.place && row.place !== row.state && <div className="text-[12px] text-gray-500">{row.place}</div>}</td>
                            <td className="px-4 py-3"><span className="inline-flex rounded-lg bg-gray-100 px-2.5 py-1 text-[12.5px] font-medium text-gray-700 dark:bg-slate-800 dark:text-slate-200">{row.state}</span></td>
                            <td className="px-4 py-3 text-right font-medium tabular-nums">{row.daysPasted}</td>
                            <td className="px-4 py-3">{row.daysPasted ? <div className="flex items-center gap-2"><div className="h-1.5 w-20 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><div className={`h-full rounded-full ${pct >= 90 ? "bg-emerald-500" : pct >= 60 ? "bg-amber-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} /></div><span className="text-[12.5px] font-semibold tabular-nums">{row.daysMatched}/{row.daysPasted}</span></div> : <span className="text-gray-300">–</span>}</td>
                            <td className="px-4 py-3 text-right tabular-nums">{row.daysLate || <span className="text-gray-300">–</span>}</td>
                            <td className={`px-4 py-3 text-right font-semibold tabular-nums ${row.missed ? "text-rose-600" : "text-gray-300"}`}>{row.missed || "–"}</td>
                            <td className={`px-4 py-3 text-right font-semibold tabular-nums ${row.notFixed ? "text-amber-600" : "text-gray-300"}`}>{row.notFixed || "–"}</td>
                            <td className="px-4 py-3 text-right font-semibold tabular-nums">{row.charged ? <span className="text-rose-600">−{naira(row.charged)}</span> : <span className="text-gray-300">–</span>}</td>
                            <td className="px-2 py-3"><ChevronRight className="h-4 w-4 text-gray-300" /></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-gray-200 bg-gray-50/80 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/40">
                  {[["Agents", String(shown.length)], ["Days pasted", String(sumOf("daysPasted"))], ["Matching", String(sumOf("daysMatched"))], ["Late", String(sumOf("daysLate"))], ["Missed", String(sumOf("missed"))], ["Not fixed", String(sumOf("notFixed"))], ["Charged", `−${naira(sumOf("charged"))}`]].map(([l, v]) => (
                    <div key={l}><div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">{l}</div><div className={`text-[15px] font-bold tabular-nums ${l === "Charged" ? "text-rose-600" : "text-gray-900 dark:text-white"}`}>{v}</div></div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}

      <Drawer open={!!selectedRow} onClose={() => setSelected(null)} width={520}>
        {selectedRow && (
          <div>
            <div className="sticky top-0 z-10 border-b border-gray-200 bg-white/95 p-5 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
              <div className="text-[12px] font-bold uppercase tracking-wide text-[#5B3FD9]">Agent record</div>
              <h2 className="text-[19px] font-bold text-gray-900 dark:text-white">{selectedRow.agentName}</h2>
              <p className="text-[13px] text-gray-500">{selectedRow.state} · {dayLabel(from)} – {dayLabel(to)}</p>
            </div>
            <div className="space-y-2 p-5">
              {selectedRow.days.length === 0 && <Empty icon={CalendarDays} title="Nothing pasted or charged in these dates" />}
              {selectedRow.days.map((day) => (
                <button key={day.date} type="button" onClick={() => onOpenDay(day.date)} className="flex w-full items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-left hover:border-[#5B3FD9]/40 hover:bg-[#F6F4FE] dark:border-slate-700 dark:bg-slate-900">
                  <span className="w-28 shrink-0 text-[13.5px] font-semibold text-gray-900 dark:text-white">{dayLabel(day.date)}</span>
                  <span className="flex flex-1 flex-wrap gap-1.5">
                    {day.pastes > 0 && <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${day.matched ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{day.matched ? "Matched" : "Didn't match"}{day.pastes > 1 ? ` · ${day.pastes} pastes` : ""}</span>}
                    {day.late && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11.5px] font-semibold text-slate-600">Late</span>}
                    {day.missed && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11.5px] font-semibold text-rose-600">Missed</span>}
                    {day.notFixed && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11.5px] font-semibold text-rose-600">Not fixed</span>}
                  </span>
                  <span className={`shrink-0 text-[13px] font-semibold tabular-nums ${day.charged ? "text-rose-600" : "text-gray-300"}`}>{day.charged ? `−${naira(day.charged)}` : "–"}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
                </button>
              ))}
              {selectedRow.days.length > 0 && <p className="pt-1 text-[12px] text-gray-500">Click a day to open it.</p>}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
