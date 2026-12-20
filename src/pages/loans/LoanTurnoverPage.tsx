import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, Truck, X } from "lucide-react";
import { loansApi, type LoanBook, type LoanEntry } from "../../lib/api";
import { money } from "../../lib/money-privacy";
import { card, FitText, Panel, Say, Stat, td, th } from "../finance-intel/kit";
import {
  Bar, btnGhost, btnPrimary, dayLabel, HEALTH, HealthBadge, IconAlarm, IconCash, IconHub, IconLoan, IconPayback, IconPot, IconProfit,
  IconShield, IconSold, IconStock, IconTruck, IconTurn, inDays, INSTALLMENT, JourneyArrow, JourneyStep, pcs, Ring, shortDay, signedMoney, WeekBars
} from "./loan-ui";
import { LoanFormModal } from "./LoanFormModal";
import { TickWaybillsModal } from "./TickWaybillsModal";
import { RepaymentModal } from "./RepaymentModal";
import { ProductCostsModal } from "./ProductCostsModal";
import { LoanPrediction } from "./LoanPrediction";
import { RestockAdvice } from "./RestockAdvice";
import { TurnForecast, turnForecastLine } from "./TurnForecast";
import { askConfirm } from "../../lib/ask-confirm";
import { OnTrackCard, SentOnPanel } from "./OnTrack";
import { CashRecoveryCard } from "./CashRecovery";
import { RoundFeesModal } from "./RoundFeesModal";
import { OwnMoneyModal } from "./OwnMoneyModal";
import { EachSaleTab } from "./EachSaleTab";

// Loan Turnover (Bright, 12 Dec 2026): money borrowed to buy stock.
// Where it went (ticked waybills, per agent hub), what that stock sold and
// what the agents paid in, how many times the money went round, what to keep
// aside from each sale to meet every payment, and the profit after interest.
// Owner only. Records only: nothing here moves stock or writes an expense.

const TABS = ["Overview", "Prediction", "Agents & stock", "Each sale", "Turnovers", "Payback", "Profit"] as const;
type Tab = (typeof TABS)[number];
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v)}%`);

export default function LoanTurnoverPage({ onToast }: { onToast: (message: string) => void }) {
  const [book, setBook] = useState<LoanBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("Overview");
  const [showClosed, setShowClosed] = useState(false);
  const [modal, setModal] = useState<null | "new" | "edit" | "tick" | "repay" | "costs">(null);

  const load = useCallback(() => {
    setError(null);
    loansApi.book().then(setBook).catch((err: Error) => setError(err.message || "Loans did not load. Check your connection and refresh."));
  }, []);
  useEffect(load, [load]);

  const active = useMemo(() => (book?.loans ?? []).filter((l) => l.loan.status === "active"), [book]);
  const closed = useMemo(() => (book?.loans ?? []).filter((l) => l.loan.status === "closed"), [book]);
  const selected = (book?.loans ?? []).find((l) => l.loan.id === selectedId) ?? active[0] ?? closed[0] ?? null;

  const saved = (message: string, id?: string) => { setModal(null); onToast(message); if (id) { setSelectedId(id); setTab("Agents & stock"); } load(); };

  const totals = useMemo(() => {
    const owed = active.reduce((s, l) => s + l.summary.owedLeft, 0);
    const borrowed = active.reduce((s, l) => s + l.loan.amount, 0);
    const nexts = active.map((l) => ({ l, n: l.summary.next })).filter((x) => x.n).sort((a, b) => a.n!.dueOn.localeCompare(b.n!.dueOn));
    const profit = active.reduce((s, l) => s + (l.summary.expectedProfit ?? l.summary.profitSoFar), 0);
    return { owed, borrowed, next: nexts[0] ?? null, profit, withAgents: active.reduce((s, l) => s + l.summary.withAgent, 0) };
  }, [active]);

  if (error) return <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-[13.5px] text-rose-800"><b>Loans did not load.</b> {error} <button type="button" onClick={load} className="!min-h-0 font-bold underline">Try again</button></div>;
  if (!book) return <p className="m-0 animate-pulse py-16 text-center text-[13.5px] text-gray-500">Loading loans…</p>;
  if (!book.ready) return <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[13.5px] text-amber-800">Loan Turnover is still being set up on the database. Try again in a few minutes.</div>;

  return (
    <div className="w-full space-y-5">
      {/* Header */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-violet-700 via-violet-600 to-fuchsia-500 p-5 text-white shadow-lg shadow-violet-200 dark:shadow-none">
        <svg className="pointer-events-none absolute -right-10 -top-10 h-56 w-56 text-white/10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.2}><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 3.5V8h4.5" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20.5V16h-4.5" /></svg>
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25"><IconLoan className="h-7 w-7" /></span>
            <div>
              <h1 className="m-0 text-[22px] font-black tracking-tight">Loan Turnover</h1>
              <p className="m-0 mt-0.5 max-w-2xl text-[13px] text-white/85">Money you borrowed to buy stock: which agents got it, what it sold, how many times it went round, and how much to keep aside so every payment is met.</p>
            </div>
          </div>
          <button type="button" onClick={() => setModal("new")} className="!min-h-0 inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-[14px] font-black text-violet-700 shadow-md transition hover:bg-violet-50"><Plus className="h-5 w-5" />New loan</button>
        </div>
      </div>

      {book.loans.length === 0 ? <EmptyState onNew={() => setModal("new")} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Stat icon={IconLoan} tone="#7c3aed" label="Borrowed (open loans)" value={money(totals.borrowed)} sub={`${active.length} open loan${active.length === 1 ? "" : "s"}`} />
            <Stat icon={IconPayback} tone="#e11d48" label="Still to pay back" value={money(totals.owed)} sub="Amount borrowed + interest, less what you paid" />
            <Stat icon={IconAlarm} tone="#f59e0b" label="Next payment" value={totals.next ? money(totals.next.n!.left) : "None due"}
              sub={totals.next ? `${totals.next.l.loan.lender} · ${shortDay(totals.next.n!.dueOn)} (${inDays(totals.next.n!.daysAway)})` : "All payments met"} />
            <Stat icon={IconProfit} tone="#10b981" label="Loan profit (expected)" value={signedMoney(totals.profit)} sub="After stock cost, waybill fees, ads and interest" />
          </div>

          {/* Loan cards */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <b className="text-[14px] text-gray-900 dark:text-slate-50">Your loans</b>
              {closed.length > 0 && <button type="button" onClick={() => setShowClosed(!showClosed)} className="!min-h-0 text-[12.5px] font-bold text-violet-700 hover:underline">{showClosed ? "Hide" : "Show"} closed ({closed.length})</button>}
            </div>
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {[...active, ...(showClosed ? closed : [])].map((entry) => (
                <LoanCard key={entry.loan.id} entry={entry} selected={selected?.loan.id === entry.loan.id} onClick={() => setSelectedId(entry.loan.id)} />
              ))}
            </div>
          </div>

          {selected && (
            <LoanDetail entry={selected} tab={tab} setTab={setTab} today={book.today}
              onEdit={() => setModal("edit")} onCosts={() => setModal("costs")} onTick={() => setModal("tick")} onRepay={() => setModal("repay")}
              onChanged={(m) => { onToast(m); load(); }} onRemoved={(m) => { onToast(m); setSelectedId(null); load(); }} />
          )}
        </>
      )}

      {modal === "new" && <LoanFormModal entry={null} onClose={() => setModal(null)} onSaved={saved} />}
      {modal === "edit" && selected && <LoanFormModal entry={selected} onClose={() => setModal(null)} onSaved={saved} />}
      {modal === "tick" && selected && <TickWaybillsModal entry={selected} onClose={() => setModal(null)} onSaved={saved} />}
      {modal === "costs" && selected && <ProductCostsModal entry={selected} onClose={() => setModal(null)} onSaved={saved} />}
      {modal === "repay" && selected && <RepaymentModal entry={selected} onClose={() => setModal(null)} onSaved={saved} />}
    </div>
  );
}

function EmptyState({ onNew }: { onNew: () => void }) {
  const steps = [
    { icon: IconLoan, title: "Add the loan", text: "Who lent it, the amount, the interest and each payment date." },
    { icon: IconTruck, title: "Tick its waybills", text: "Pick the waybills the loan filled, for one agent or many. Old stock stays out." },
    { icon: IconTurn, title: "Watch it turn", text: "See what each agent sold and paid in, and restock again as round 2, 3…" },
    { icon: IconShield, title: "Pay back safely", text: "The page tells you what share of every sale to keep aside for each payment." }
  ];
  return (
    <div className={`${card} p-8 text-center`}>
      <h2 className="m-0 text-[18px] font-black text-gray-900 dark:text-slate-50">No loans yet</h2>
      <p className="m-0 mx-auto mt-1 max-w-xl text-[13px] text-gray-500">Add a loan to follow the money from the lender, through your agents, and back.</p>
      <div className="mx-auto mt-6 grid max-w-5xl gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {steps.map((s, i) => (
          <div key={s.title} className="rounded-2xl border border-gray-100 bg-gradient-to-b from-violet-50/60 to-white p-4 text-left dark:border-slate-800 dark:from-violet-500/10 dark:to-slate-900">
            <span className="flex items-center gap-2">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-600 text-white shadow-md shadow-violet-200"><s.icon className="h-5 w-5" /></span>
              <span className="text-[11px] font-black uppercase tracking-wider text-violet-500">Step {i + 1}</span>
            </span>
            <b className="mt-2 block text-[14px] text-gray-900 dark:text-slate-50">{s.title}</b>
            <span className="text-[12.5px] leading-snug text-gray-600 dark:text-slate-400">{s.text}</span>
          </div>
        ))}
      </div>
      <button type="button" onClick={onNew} className={`${btnPrimary} mt-6`}><Plus className="h-5 w-5" />Add your first loan</button>
    </div>
  );
}

function LoanCard({ entry, selected, onClick }: { entry: LoanEntry; selected: boolean; onClick: () => void }) {
  const { loan, summary: s } = entry;
  const h = HEALTH[s.health];
  return (
    <button type="button" onClick={onClick}
      className={`!min-h-0 ${card} group flex w-full items-center gap-4 p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md ${selected ? "!border-violet-400 ring-2 ring-violet-100" : ""} ${loan.status === "closed" ? "opacity-70" : ""}`}>
      <Ring pct={s.paidPct} size={68} color={h.ring}>
        <b className="text-[14px] font-black text-gray-900 dark:text-slate-50">{Math.round(s.paidPct)}%</b>
        <span className="text-[9.5px] font-bold uppercase text-gray-500">paid</span>
      </Ring>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <b className="truncate text-[15px] text-gray-900 dark:text-slate-50">{loan.lender}</b>
          {loan.status === "closed" ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-bold text-gray-600">Closed</span> : <HealthBadge health={s.health} />}
        </span>
        <FitText max={19} className="mt-0.5 font-black text-gray-900 dark:text-slate-50">{money(loan.amount)}</FitText>
        <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] font-semibold text-gray-500">
          <span className={s.turnForecast.status === "behind" ? "font-bold text-rose-600" : ""}>{s.turnovers.toFixed(1)}× of {s.targetTurnovers}× turned{s.turnForecast.status === "behind" ? ` · heading for ~${s.turnForecast.byEnd?.toFixed(1)}×` : ""}</span>
          <span>{s.next ? `Next ${money(s.next.left)} · ${shortDay(s.next.dueOn)}` : "No payment due"}</span>
        </span>
      </span>
      <ChevronRight className={`h-5 w-5 shrink-0 transition ${selected ? "text-violet-600" : "text-gray-300 group-hover:text-violet-400"}`} />
    </button>
  );
}

function LoanDetail({ entry, tab, setTab, today, onEdit, onCosts, onTick, onRepay, onChanged, onRemoved }: {
  entry: LoanEntry; tab: Tab; setTab: (t: Tab) => void; today: string;
  onEdit: () => void; onCosts: () => void; onTick: () => void; onRepay: () => void; onChanged: (m: string) => void; onRemoved: (m: string) => void;
}) {
  const { loan, summary: s } = entry;
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, message: string, removed = false) => {
    setBusy(true); setMenu(false);
    try { await fn(); (removed ? onRemoved : onChanged)(message); }
    catch (err) { onChanged((err as Error).message || "That did not save. Try again."); }
    finally { setBusy(false); }
  };
  const interestText = loan.interestMode === "amount" ? money(s.interest) : loan.interestMode === "percent" ? `${loan.interestValue}% = ${money(s.interest)}` : `${loan.interestValue}% a month = ${money(s.interest)}`;

  return (
    <section className={`${card} overflow-hidden`}>
      {/* Loan hero */}
      <div className="flex flex-wrap items-center gap-5 border-b border-gray-100 bg-gradient-to-r from-violet-50/70 via-white to-white p-5 dark:border-slate-800 dark:from-violet-500/10 dark:via-slate-900 dark:to-slate-900">
        <Ring pct={s.paidPct} size={96} stroke={9} color={HEALTH[s.health].ring}>
          <b className="text-[20px] font-black text-gray-900 dark:text-slate-50">{Math.round(s.paidPct)}%</b>
          <span className="text-[10px] font-bold uppercase text-gray-500">paid back</span>
        </Ring>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[20px] font-black text-gray-900 dark:text-slate-50">{loan.lender}</h2>
            {loan.status === "closed" ? <span className="rounded-full bg-gray-100 px-3 py-1 text-[12px] font-bold text-gray-600">Closed</span> : <HealthBadge health={s.health} big />}
          </div>
          <p className="m-0 mt-1 text-[12.5px] text-gray-600 dark:text-slate-400">
            {money(loan.amount)} received {dayLabel(loan.receivedOn)} · interest {interestText} · {s.installments.length} payment{s.installments.length === 1 ? "" : "s"} · aim {loan.targetTurnovers}× round
            {loan.note ? ` · ${loan.note}` : ""}
          </p>
          <div className="mt-2 grid max-w-2xl grid-cols-3 gap-2 text-[12px]">
            <span><span className="block font-semibold text-gray-500">To pay back</span><b className="text-[15px] text-gray-900 dark:text-slate-50">{money(s.toPay)}</b></span>
            <span><span className="block font-semibold text-gray-500">Paid so far</span><b className="text-[15px] text-emerald-700">{money(s.repaid)}</b></span>
            <span><span className="block font-semibold text-gray-500">Still owed</span><b className="text-[15px] text-rose-700">{money(s.owedLeft)}</b></span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnGhost} onClick={onTick} disabled={busy}><Truck className="h-4 w-4" />Tick waybills</button>
          <button type="button" className={btnPrimary} onClick={onRepay} disabled={busy}><IconPayback className="h-4 w-4" />Record payment</button>
          <span className="relative">
            <button type="button" className={`${btnGhost} !px-2.5`} onClick={() => setMenu(!menu)} aria-label="More"><MoreHorizontal className="h-5 w-5" /></button>
            {menu && (
              <span className="absolute right-0 z-20 mt-1 block w-52 overflow-hidden rounded-xl border border-gray-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <button type="button" onClick={() => { setMenu(false); onEdit(); }} className="!min-h-0 flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-semibold hover:bg-gray-50"><Pencil className="h-4 w-4" />Change loan</button>
                <button type="button" onClick={() => { setMenu(false); onCosts(); }} className="!min-h-0 flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-semibold hover:bg-gray-50"><IconStock className="h-4 w-4" />Product costs</button>
                <button type="button" onClick={() => run(() => loansApi.setStatus(loan.id, loan.status === "active" ? "closed" : "active"), loan.status === "active" ? "Loan closed." : "Loan reopened.")}
                  className="!min-h-0 flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-semibold hover:bg-gray-50"><RefreshCw className="h-4 w-4" />{loan.status === "active" ? "Close loan" : "Reopen loan"}</button>
                <button type="button" onClick={async () => { if (await askConfirm(`Remove the loan from ${loan.lender}? Its payments and ticked waybills go with it. Only do this if it was added by mistake.`)) void run(() => loansApi.remove(loan.id), "Loan removed.", true); }}
                  className="!min-h-0 flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-semibold text-rose-700 hover:bg-rose-50"><Trash2 className="h-4 w-4" />Remove loan</button>
              </span>
            )}
          </span>
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-gray-100 px-4 pt-2 no-scrollbar dark:border-slate-800">
        {TABS.map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)}
            className={`!min-h-0 relative shrink-0 px-3.5 pb-2.5 pt-1.5 text-[13.5px] font-bold transition ${tab === t ? "text-violet-700" : "text-gray-500 hover:text-gray-800"}`}>
            {t}{tab === t && <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-full bg-violet-600" />}
          </button>
        ))}
      </div>

      <div className="p-4 sm:p-5">
        {entry.waybills.length === 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-violet-300 bg-violet-50/50 p-4">
            <IconTruck className="h-8 w-8 text-violet-500" />
            <span className="min-w-0 flex-1 text-[13px] text-gray-700"><b>No waybills ticked yet.</b> Tick the waybills this loan filled so the page can follow what those agents sell and pay in.</span>
            <button type="button" className={btnPrimary} onClick={onTick}><Truck className="h-4 w-4" />Tick waybills</button>
          </div>
        )}
        {tab === "Overview" && <OverviewTab entry={entry} today={today} onCosts={onCosts} onTick={onTick} onChanged={onChanged} />}
        {tab === "Prediction" && <LoanPrediction entry={entry} />}
        {tab === "Agents & stock" && <AgentsTab entry={entry} onChanged={onChanged} onCosts={onCosts} />}
        {tab === "Each sale" && <EachSaleTab entry={entry} />}
        {tab === "Turnovers" && <TurnoversTab entry={entry} today={today} onTick={onTick} onChanged={onChanged} />}
        {tab === "Payback" && <PaybackTab entry={entry} today={today} onRepay={onRepay} onChanged={onChanged} />}
        {tab === "Profit" && <ProfitTab entry={entry} />}
      </div>
    </section>
  );
}

function OverviewTab({ entry, today, onCosts, onTick, onChanged }: { entry: LoanEntry; today: string; onCosts: () => void; onTick: () => void; onChanged: (m: string) => void }) {
  const s = entry.summary;
  const h = HEALTH[s.health];
  const coverPct = s.owedLeft > 0 ? Math.min(100, (s.stillComing / s.owedLeft) * 100) : 100;
  return (
    <div className="space-y-4">
      <OnTrackCard entry={entry} />
      <CashRecoveryCard entry={entry} />
      <div className="grid gap-4 min-[1900px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] xl:grid-cols-2">
        {/* Safe plan */}
        <section className="relative overflow-hidden rounded-2xl border p-5" style={{ borderColor: `${h.ring}55`, background: `linear-gradient(135deg, ${h.ring}12, transparent 60%)` }}>
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-md" style={{ background: h.ring }}><IconShield className="h-6 w-6" /></span>
            <div className="min-w-0">
              <span className="text-[11.5px] font-black uppercase tracking-wider" style={{ color: h.ring }}>Safe payback plan</span>
              <h3 className="m-0 mt-0.5 text-[20px] font-black leading-tight text-gray-900 dark:text-slate-50">
                {s.health === "paid_off" ? "All paid back"
                  : !s.next ? "No payment due"
                  : s.keepPercent === null ? `Set aside ${money(s.needPerDay)} a day`
                  : s.keepPercent > 100 ? `Loan sales cover only ${Math.round(10000 / s.keepPercent)}% of the next payment`
                  : `Keep ${pct(s.keepPercent)} of every loan sale`}
              </h3>
              <p className="m-0 mt-1 text-[12.5px] text-gray-600 dark:text-slate-400">{h.say}</p>
            </div>
          </div>
          {s.next && (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Mini label={`Payment ${s.next.position}`} value={money(s.next.left)} note={`${shortDay(s.next.dueOn)} · ${inDays(s.next.daysAway)}`} />
              <Mini label="Needed a day" value={money(s.needPerDay)} note={`${money(s.needPerWeek)} a week`} />
              <Mini label="Loan sales a day" value={money(s.earnedPerDay)} note={s.paceDays ? `average of last ${s.paceDays} day${s.paceDays === 1 ? "" : "s"}` : "not selling yet"} />
              <Mini label="Pieces a day" value={s.piecesPerDay.toLocaleString("en-NG", { maximumFractionDigits: 1 })} note={s.daysToSellLeft !== null ? `${pcs(s.piecesLeft)} left ≈ ${s.daysToSellLeft} days` : `${pcs(s.piecesLeft)} left`} />
            </div>
          )}
          {s.owedLeft > 0 && (
            <div className="mt-4">
              <div className="mb-1 flex items-center justify-between text-[12px] font-semibold text-gray-600">
                <span>Money still coming vs still owed</span>
                <span><b className="text-gray-900 dark:text-slate-50">{money(s.stillComing)}</b> / {money(s.owedLeft)}</span>
              </div>
              <Bar pct={coverPct} color={coverPct >= 100 ? "#10b981" : coverPct >= 80 ? "#f59e0b" : "#f43f5e"} className="!h-3" />
              <p className="m-0 mt-1 text-[11.5px] text-gray-500">Still coming = cash with agents + loan stock left at the price it has sold for + cash in the loan pot.{s.wholeKeepPercent !== null && ` To clear the whole loan, keep ${pct(s.wholeKeepPercent)} of the money from the rest of the loan stock.`}</p>
            </div>
          )}
        </section>

        <Panel title="Loan sales by week" sub="Money from loan stock delivered (after agents' delivery fees), Sunday weeks">
          <WeekBars weeks={s.weeks} />
        </Panel>
      </div>

      {entry.waybills.length > 0 && <RestockAdvice entry={entry} today={today} onTick={onTick} />}

      <LoanUsedPanel entry={entry} onCosts={onCosts} onTick={onTick} />

      {/* Money journey */}
      <Panel title="Where the money is" sub="From the lender, into stock, through your agents, and back">
        <div className="flex flex-col items-stretch gap-4 md:flex-row md:items-start">
          <JourneyStep icon={IconLoan} tone="#7c3aed" label="Borrowed" value={money(entry.loan.amount)} note={`+ ${money(s.interest)} interest`} />
          <JourneyArrow />
          <JourneyStep icon={IconStock} tone="#2563eb" label="Put into stock" value={money(s.spent)} note={`${pcs(s.pieces)} pcs · ${s.rounds.length} round${s.rounds.length === 1 ? "" : "s"}`} />
          <JourneyArrow />
          <JourneyStep icon={IconSold} tone="#0891b2" label="Sold" value={money(s.earned)} note={`${pcs(s.sold)} pcs delivered`} />
          <JourneyArrow />
          <JourneyStep icon={IconCash} tone="#059669" label="Paid in by agents" value={money(s.paidIn)} note={s.withAgent > 0 ? `${money(s.withAgent)} still with agents` : "nothing waiting"} />
          <JourneyArrow />
          <JourneyStep icon={IconPayback} tone="#e11d48" label="Paid back" value={money(s.repaid)} note={`${money(s.owedLeft)} to go`} />
        </div>
        <div className={`mt-4 flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 ${s.pot >= 0 ? "bg-emerald-50 dark:bg-emerald-500/10" : "bg-rose-50 dark:bg-rose-500/10"}`}>
          <IconPot className={`h-7 w-7 ${s.pot >= 0 ? "text-emerald-600" : "text-rose-600"}`} />
          <span className="min-w-0 flex-1 text-[13px] text-gray-700 dark:text-slate-300">
            <b>Cash in the loan pot now: {signedMoney(s.pot)}</b>
            <span className="block text-[12px] text-gray-500">Borrowed{(s.ownMoneyIn ?? 0) > 0 ? ` + ${money(s.ownMoneyIn ?? 0)} of your own money` : ""} − put into stock + paid in by agents − paid back. {s.pot >= 0 ? "This is what you can restock with (next round) or keep for the next payment." : `Short by ${money(-s.pot)}: that much more of your own money went into this loan's stock. Set it on the round in Turnovers (Paid with).`}</span>
          </span>
        </div>
      </Panel>

      <Panel title="What this means">
        <ul className="m-0 space-y-2 p-0">
          {entry.waybills.length === 0 && <Say tone="info">Tick the waybills this loan filled. Until then nothing can be followed.</Say>}
          {entry.hubs.some((h) => h.relay) && <Say tone="info">Some loan stock was sent on from a relay hub ({entry.hubs.filter((h) => h.relay).map((h) => h.hubLabel).join(", ")}). It is followed to where it sold; onward waybill fees so far: {money(s.forwardFees)}.</Say>}
          {s.piecesReturned > 0 && <Say tone="warn">{pcs(s.piecesReturned)} loan pieces went back to your store. They no longer count as loan stock to sell.</Say>}
          {s.piecesOnTheWay > 0 && <Say tone="info">{pcs(s.piecesOnTheWay)} loan pieces are still on the way to agents. They count once the waybill is marked received.</Say>}
          {s.withAgent > 0 && <Say tone="warn">Agents still hold {money(s.withAgent)} from loan stock they delivered. Chase it: it is part of the next payment.</Say>}
          {s.keepPercent !== null && s.keepPercent <= 100 && s.next && <Say tone={s.keepPercent > 60 ? "warn" : "good"}>From every {money(10000)} the loan stock brings in, put {money(Math.round(s.keepPercent * 100))} aside for {entry.loan.lender}. That meets payment {s.next.position} on {shortDay(s.next.dueOn)}.</Say>}
          {s.keepPercent !== null && s.keepPercent > 100 && s.next && <Say tone="bad">At this pace loan sales bring {money(Math.round(s.earnedPerDay * s.next.daysToNext))} before {shortDay(s.next.dueOn)}, short of {money(s.next.left)}. Plan {money(Math.max(0, s.next.left - Math.round(s.earnedPerDay * s.next.daysToNext) - Math.max(0, s.pot)))} from elsewhere, or push these agents.</Say>}
          {s.coverage !== null && s.coverage < 1 && <Say tone="bad">Even if all loan stock sells at today's prices, it brings about {money(s.stillComing)}, less than the {money(s.owedLeft)} still owed.</Say>}
          {s.turnForecast.status === "behind" && <Say tone="bad">{turnForecastLine(entry)}. You need to sell {money(s.turnForecast.needCostPerDay ?? 0)} of loan stock a day{s.turnForecast.speedUpPct !== null ? ` (${s.turnForecast.speedUpPct}% faster)` : ""}. See Turnovers.</Say>}
          {s.turnForecast.status === "on_track" && <Say tone="good">{turnForecastLine(entry)}.</Say>}
          {s.turnovers >= s.targetTurnovers && <Say tone="good">The money has gone round {s.turnovers.toFixed(1)}×, your aim was {s.targetTurnovers}×.</Say>}
          {s.expectedProfit !== null && <Say tone={s.expectedProfit > 0 ? "good" : "bad"}>If the rest sells at the same price, this loan makes {signedMoney(s.expectedProfit)} after interest ({pct(s.returnOnLoan)} of what you borrowed).</Say>}
        </ul>
      </Panel>
    </div>
  );
}

/** Borrowed → round-1 stock + waybill fees → what is left of the loan (or how far over it went). */
export function LoanUsedPanel({ entry, onCosts, onTick }: { entry: LoanEntry; onCosts: () => void; onTick: () => void }) {
  const s = entry.summary;
  const amount = entry.loan.amount;
  const over = s.loanLeft < 0;
  // The bar is the loan, or round 1's cost when that went over it.
  const scale = Math.max(amount, s.firstRoundCost + s.firstRoundFees) || 1;
  const own = entry.products.filter((p) => p.loanCost !== null).length;
  const seg = (v: number) => `${Math.max(0, (v / scale) * 100)}%`;
  // Later rounds (Bright, 20 Dec 2026: "i cant find round 2"). Each one is
  // paid first from what was left of the loan, then from sales money in the
  // pot, plus any own money set on the round.
  let leftover = Math.max(0, s.loanLeft);
  const later = s.rounds.filter((r) => r.round > 1).sort((a, b) => a.round - b.round).map((r) => {
    const cost = r.cost ?? r.stockCost + r.fees;
    const ownPart = Math.max(0, r.ownMoney ?? 0);
    const loanPart = Math.max(0, r.loanMoney ?? cost - ownPart);
    const fromLeft = Math.min(leftover, loanPart);
    leftover -= fromLeft;
    return { r, cost, ownPart, fromLeft, fromSales: Math.max(0, loanPart - fromLeft) };
  });
  const usedLater = Math.max(0, s.loanLeft) - leftover;
  const stillLeft = leftover;
  const laterNames = later.filter((l) => l.fromLeft > 0).map((l) => `round ${l.r.round}`).join(" and ");
  const statusWord = (st: string) => st === "on_the_way" ? "On the way" : st === "sold_out" ? "Sold out" : "Selling";
  return (
    <Panel title="How the loan money was used" sub={later.length > 0 ? "Round 1 = stock bought with the loan itself · later rounds = bought again from the loan pot" : "Round 1 = stock bought with the loan itself"}
      action={<button type="button" className={btnGhost} onClick={onCosts}><IconStock className="h-4 w-4" />Product costs{own > 0 ? ` (${own} changed)` : ""}</button>}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <UseBox label="Borrowed" value={money(amount)} tone="#7c3aed" />
        <UseBox label="Round-1 stock (at loan costs)" value={money(s.firstRoundCost)} tone="#2563eb" note={`${pcs(s.rounds.find((r) => r.round === 1)?.pieces ?? 0)} pcs on ${s.rounds.find((r) => r.round === 1)?.waybills ?? 0} waybill(s)`} />
        <UseBox label="Waybill fees (round 1)" value={money(s.firstRoundFees)} tone="#64748b" />
        <UseBox label={over ? "Went over the loan" : "Loan money left"} value={over ? money(-s.loanLeft) : money(stillLeft)} tone={over ? "#e11d48" : "#10b981"}
          note={over ? "paid from your own money" : usedLater > 0 ? `${money(usedLater)} went into ${laterNames}` : s.loanLeft > 0 ? "not in any stock yet" : "all of it is in stock"} />
      </div>
      <div className="mt-4 flex h-4 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
        <span className="h-full bg-blue-600" style={{ width: seg(s.firstRoundCost) }} title={`Stock ${money(s.firstRoundCost)}`} />
        <span className="h-full bg-slate-400" style={{ width: seg(s.firstRoundFees) }} title={`Fees ${money(s.firstRoundFees)}`} />
        {!over && usedLater > 0 && <span className="h-full bg-teal-600" style={{ width: seg(usedLater) }} title={`Went into ${laterNames} ${money(usedLater)}`} />}
        {!over && <span className="h-full bg-emerald-400" style={{ width: seg(stillLeft) }} title={`Left ${money(stillLeft)}`} />}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] font-semibold text-gray-600">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-blue-600" />Stock</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-slate-400" />Waybill fees</span>
        {!over && usedLater > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-teal-600" />Went into {laterNames}</span>}
        {!over && stillLeft > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />Left</span>}
      </div>
      {later.length > 0 && (
        <div className="mt-4 rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
          <span className="block text-[12.5px] font-black text-gray-900 dark:text-slate-50">Later rounds: bought again from the loan pot</span>
          <div className="mt-2 divide-y divide-gray-100 dark:divide-slate-800">
            {later.map(({ r, cost, ownPart, fromLeft, fromSales }) => (
              <div key={r.round} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <div className="min-w-[150px]">
                  <span className="block text-[13.5px] font-black text-gray-900 dark:text-slate-50">Round {r.round}</span>
                  <span className="block text-[11.5px] text-gray-500">{pcs(r.pieces)} pcs · {statusWord(r.status)}{r.fees > 0 ? ` · fee ${money(r.fees)}` : " · waybill fee not logged yet"}</span>
                </div>
                <div className="flex flex-1 flex-wrap gap-1.5">
                  {fromLeft > 0 && <span className="rounded-full bg-teal-50 px-2.5 py-1 text-[11.5px] font-bold text-teal-700 dark:bg-teal-500/10 dark:text-teal-300">{money(fromLeft)} left of the loan</span>}
                  {fromSales > 0 && <span className="rounded-full bg-blue-50 px-2.5 py-1 text-[11.5px] font-bold text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">{money(fromSales)} sales money</span>}
                  {ownPart > 0 && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11.5px] font-bold text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">{money(ownPart)} your own money</span>}
                </div>
                <span className="text-[15px] font-black text-gray-900 dark:text-slate-50">{money(cost)}</span>
              </div>
            ))}
          </div>
          <span className="mt-1 block text-[11.5px] text-gray-500">Each round's sales and what is left to sell are on the Turnovers tab.</span>
        </div>
      )}
      <ul className="m-0 mt-3 space-y-2 p-0">
        {!over && usedLater > 0 && <Say tone="good">The {money(usedLater)} left after round 1 went into {laterNames}{stillLeft > 0 ? `; ${money(stillLeft)} is still not in any stock` : ", so all of the loan is now in stock"}.</Say>}
        {!over && stillLeft > 0 && usedLater === 0 && <Say tone="warn">{money(s.loanLeft)} of the loan is not in any stock yet. Tick the waybills it paid for, or keep it for the next payment so it is not spent on other things.</Say>}
        {over && <Say tone="bad">Round 1 cost {money(-s.loanLeft)} more than you borrowed. If that is wrong, check the product costs or untick a waybill that was not bought with the loan.</Say>}
        {s.rounds.length === 0 && <Say tone="info">No waybills ticked yet. <button type="button" onClick={onTick} className="!min-h-0 font-bold text-violet-700 underline">Tick them</button> to see how much of the loan is left.</Say>}
        {own > 0 && <Say tone="info">{own} product{own === 1 ? " uses" : "s use"} your own cost for this loan instead of the system cost.</Say>}
      </ul>
    </Panel>
  );
}

function UseBox({ label, value, tone, note }: { label: string; value: string; tone: string; note?: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
      <span className="flex items-center gap-1.5 text-[11.5px] font-bold text-gray-500"><span className="h-2.5 w-2.5 rounded-full" style={{ background: tone }} />{label}</span>
      <FitText max={20} className="mt-1 font-black" style={{ color: tone }}>{value}</FitText>
      {note && <span className="block text-[11px] text-gray-500">{note}</span>}
    </div>
  );
}

function Mini({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-white/80 p-2.5 ring-1 ring-gray-100 dark:bg-slate-900/70 dark:ring-slate-800">
      <span className="block text-[11px] font-bold text-gray-500">{label}</span>
      <FitText max={16} className="font-black text-gray-900 dark:text-slate-50">{value}</FitText>
      {note && <span className="block truncate text-[11px] text-gray-500">{note}</span>}
    </div>
  );
}

function AgentsTab({ entry, onChanged, onCosts }: { entry: LoanEntry; onChanged: (m: string) => void; onCosts: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const maxRound = entry.waybills.reduce((m, w) => Math.max(m, w.round), 1);
  const act = async (id: string, fn: () => Promise<unknown>, message: string) => {
    setBusy(id);
    try { await fn(); onChanged(message); } catch (err) { onChanged((err as Error).message || "That did not save. Try again."); } finally { setBusy(null); }
  };
  return (
    <div className="space-y-4">
      {entry.hubs.length === 0 && (
        <Panel title="Agents holding loan stock"><p className="m-0 py-6 text-center text-[12.5px] text-gray-500">No agents yet: tick the waybills this loan filled.</p></Panel>
      )}
      {entry.hubs.filter((h) => h.relay).map((h) => <RelayCard key={h.key} hub={h} />)}
      {entry.hubs.length > 0 && <SoldWhere entry={entry} open={open} setOpen={setOpen} />}
      <SentOnPanel entry={entry} onChanged={onChanged} />

      <Panel title="Ticked waybills" sub="Change a round or untick one ticked by mistake" action={<button type="button" className={btnGhost} onClick={onCosts}><IconStock className="h-4 w-4" />Product costs</button>}>
        {entry.waybills.length === 0 ? <p className="m-0 py-6 text-center text-[12.5px] text-gray-500">None yet.</p> : (
          <div className="grid gap-2 lg:grid-cols-2">
            {entry.waybills.map((w) => (
              <div key={w.waybillId} className="flex items-center gap-3 rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><IconTruck className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <b className="text-[13px] text-gray-900 dark:text-slate-50">{w.waybillId}</b>
                    <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold ${w.status === "Received" ? "bg-emerald-50 text-emerald-700" : w.found ? "bg-blue-50 text-blue-700" : "bg-rose-50 text-rose-700"}`}>{!w.found ? "Waybill missing" : w.status === "Received" ? `Received ${shortDay(w.receivedOn)}` : w.status}</span>
                  </span>
                  <span className="block truncate text-[12px] text-gray-500">{w.hubLabel} · {w.products.map((p) => `${pcs(p.pieces)} ${p.productName}`).join(", ")}</span>
                  <span className="mt-1 flex items-center gap-2"><Bar pct={w.pieces ? (w.sold / w.pieces) * 100 : 0} className="max-w-[10rem] flex-1" /><span className="text-[11.5px] font-semibold text-gray-600">{pcs(w.sold)}/{pcs(w.pieces)} sold · {money(w.stockCost)}</span></span>
                </span>
                <select value={w.round} disabled={busy === w.waybillId} onChange={(e) => act(w.waybillId, () => loansApi.setRound(entry.loan.id, w.waybillId, Number(e.target.value)), `${w.waybillId} moved to round ${e.target.value}.`)}
                  className="h-9 rounded-lg border border-gray-200 bg-white px-2 text-[12.5px] font-bold dark:border-slate-700 dark:bg-slate-900">
                  {Array.from({ length: Math.min(12, maxRound + 1) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Round {n}</option>)}
                </select>
                <button type="button" disabled={busy === w.waybillId} aria-label={`Untick ${w.waybillId}`}
                  onClick={async () => { if (await askConfirm(`Untick ${w.waybillId}? Its stock stops counting for this loan.`)) void act(w.waybillId, () => loansApi.untick(entry.loan.id, w.waybillId), `${w.waybillId} unticked.`); }}
                  className="!min-h-0 rounded-lg p-2 text-gray-400 hover:bg-rose-50 hover:text-rose-600"><X className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

/** A hub that sent loan stock on (e.g. Abuja → northern states). */
function RelayCard({ hub: h }: { hub: LoanEntry["hubs"][number] }) {
  const maxTo = Math.max(1, ...h.sentTo.map((t) => t.pieces));
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-start gap-3 border-b border-gray-100 bg-gradient-to-r from-blue-50/70 to-white p-4 dark:border-slate-800 dark:from-blue-500/10 dark:to-slate-900">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md"><IconTruck className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <b className="text-[15.5px] text-gray-900 dark:text-slate-50">{h.hubLabel}</b>
            <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-black text-white">Relay hub</span>
            {h.state && <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-bold text-gray-600">{h.state}</span>}
          </span>
          <p className="m-0 mt-0.5 text-[12.5px] text-gray-600 dark:text-slate-400">Got {pcs(h.pieces)} loan pieces, sold {pcs(h.sold)} itself, sent {pcs(h.forwarded)} on to {h.sentTo.length} hub{h.sentTo.length === 1 ? "" : "s"}{h.returned > 0 ? `, ${pcs(h.returned)} back to the store` : ""}. {pcs(h.left)} still there.</p>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <RelayFig label="Held before sending on" value={h.relayDays === null ? "—" : `${h.relayDays} days`} warn={(h.relayDays ?? 0) > 7} />
          <RelayFig label="Its own days to sell" value={h.avgSellDays === null ? "—" : `${h.avgSellDays} days`} />
          <RelayFig label="Landed cost / piece" value={h.landedPerPiece === null ? "—" : money(h.landedPerPiece)} />
        </div>
      </div>
      {h.sentTo.length > 0 && (
        <div className="grid gap-x-6 gap-y-1.5 p-4 md:grid-cols-2">
          {h.sentTo.map((t) => (
            <div key={t.to} className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] items-center gap-2 text-[12.5px]">
              <span className="truncate font-semibold text-gray-700 dark:text-slate-300">→ {t.to}</span>
              <Bar pct={(t.pieces / maxTo) * 100} color="#2563eb" />
              <b className="text-gray-900 dark:text-slate-50">{pcs(t.pieces)} pcs</b>
            </div>
          ))}
        </div>
      )}
      {(h.relayDays ?? 0) > 7 && <p className="m-0 border-t border-amber-100 bg-amber-50 px-4 py-2 text-[12px] font-semibold text-amber-800">Loan stock waits {h.relayDays} days here before moving on. Sending it on sooner turns the loan faster.</p>}
    </section>
  );
}

function RelayFig({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <span className="min-w-[6.5rem] rounded-xl bg-white px-2.5 py-1.5 ring-1 ring-gray-100 dark:bg-slate-900 dark:ring-slate-800">
      <span className="block text-[10.5px] font-bold text-gray-500">{label}</span>
      <b className={`text-[14px] ${warn ? "text-amber-700" : "text-gray-900 dark:text-slate-50"}`}>{value}</b>
    </span>
  );
}

/** Every hub loan stock reached, with route, speed, landed cost and profit. */
function SoldWhere({ entry, open, setOpen }: { entry: LoanEntry; open: string | null; setOpen: (k: string | null) => void }) {
  const selling = entry.hubs.filter((h) => h.sold > 0 && h.avgSellDays !== null);
  const fastest = selling.length > 1 ? selling.reduce((m, h) => (h.avgSellDays! < m.avgSellDays! ? h : m)).key : null;
  const slowest = selling.length > 1 ? selling.reduce((m, h) => (h.avgSellDays! > m.avgSellDays! ? h : m)).key : null;
  const anyRelay = entry.hubs.some((h) => h.relay);
  return (
    <Panel title="Where loan stock sold" sub={anyRelay ? "Includes stock a relay hub sent on: it is followed to where it sold, carrying its share of every waybill fee on the way" : "Loan stock counts as sold first once a ticked waybill is received at the hub"}>
      <div className="overflow-x-auto">
        <table className="w-full !min-w-[1080px]">
          <thead><tr>
            <th className={th}>Agent hub</th><th className={th}>State</th><th className={`${th} text-right`}>Got</th><th className={th}>Sold</th>
            <th className={`${th} text-right`}>Sent on / back</th><th className={`${th} text-right`}>Left</th>
            <th className={`${th} text-right`} title="From the day it left your store to the day it was delivered">Days to sell</th>
            <th className={`${th} text-right`} title="Product cost + its share of every waybill fee on the way">Landed / pc</th>
            <th className={`${th} text-right`}>Money from sales</th><th className={`${th} text-right`}>Profit</th><th className={`${th} text-right`}>With agent</th>
          </tr></thead>
          <tbody>
            {entry.hubs.map((h) => (
              <Fragment key={h.key}>
                <tr className="cursor-pointer hover:bg-violet-50/40" onClick={() => setOpen(open === h.key ? null : h.key)}>
                  <td className={td}>
                    <span className="flex items-center gap-2">{open === h.key ? <ChevronDown className="h-4 w-4 text-violet-600" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}<IconHub className="h-4 w-4 text-violet-500" />
                      <span className="min-w-0"><b>{h.hubLabel}</b>
                        {h.relay && <span className="ml-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-blue-700">relay</span>}
                        {h.key === fastest && <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-emerald-700">fastest</span>}
                        {h.key === slowest && <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-rose-700">slowest</span>}
                        {h.routes.length > 0 && <span className="block text-[11px] font-semibold text-blue-600">via {h.routes.map((r) => r.via).join(" / ")}</span>}
                      </span>
                    </span>
                  </td>
                  <td className={td}>{h.state || "—"}</td>
                  <td className={`${td} text-right`}>{pcs(h.pieces)}{h.onTheWay > 0 && <span className="block text-[11px] text-blue-600">{pcs(h.onTheWay)} on the way</span>}</td>
                  <td className={td}><span className="flex min-w-[8rem] items-center gap-2"><Bar pct={h.soldPct} color="#7c3aed" className="flex-1" /><b className="text-[12px]">{pcs(h.sold)}</b></span></td>
                  <td className={`${td} text-right text-gray-600`}>{h.forwarded || h.returned ? `${pcs(h.forwarded)}${h.returned ? ` / ${pcs(h.returned)}` : ""}` : "—"}</td>
                  <td className={`${td} text-right`}>{pcs(h.left)}</td>
                  <td className={`${td} text-right font-bold`}>{h.avgSellDays === null ? "—" : `${h.avgSellDays}`}</td>
                  <td className={`${td} text-right`}>{h.landedPerPiece === null ? "—" : money(h.landedPerPiece)}</td>
                  <td className={`${td} text-right font-bold`}>{money(h.earned)}</td>
                  <td className={`${td} text-right font-bold ${h.profit >= 0 ? "text-emerald-700" : "text-rose-700"}`}>{signedMoney(h.profit)}{h.sold > 0 && <span className="block text-[11px] font-semibold text-gray-500">{signedMoney(Math.round(h.profit / h.sold))} / pc</span>}</td>
                  <td className={`${td} text-right ${h.withAgent > 0 ? "font-bold text-amber-700" : "text-gray-400"}`}>{money(h.withAgent)}</td>
                </tr>
                {open === h.key && h.products.map((p) => (
                  <tr key={`${h.key}-${p.productId}`} className="bg-gray-50/70 dark:bg-slate-800/40">
                    <td className={`${td} pl-12 text-gray-600`} colSpan={2}>
                      {p.productName}
                      {p.main === false && <span className="ml-2 inline-flex items-center rounded-full bg-gray-200/80 px-2 py-0.5 text-[10.5px] font-bold text-gray-600 dark:bg-slate-700 dark:text-slate-300" title="Rides along with the main product. Its cost and money count; its pieces are not loan pieces.">Add-on · not in pieces</span>}
                    </td>
                    <td className={`${td} text-right ${p.main === false ? "text-gray-400" : ""}`}>{pcs(p.pieces)}</td>
                    <td className={td}><span className="flex min-w-[8rem] items-center gap-2"><Bar pct={p.pieces ? (p.sold / p.pieces) * 100 : 0} color="#a78bfa" className="flex-1" /><span className="text-[12px]">{pcs(p.sold)}</span></span></td>
                    <td className={td} colSpan={7} />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 mt-2 text-[11.5px] text-gray-500">Pieces = main products only (Role: Main in Products). Add-ons and gifts riding with them, like hooks and glue, show on their own line; their cost and money still count. Days to sell = from the day the stock left your store to the day it was delivered. Sent on / back = pieces this hub sent to another hub / back to your store. Profit = money from sales after the agent's fee − landed cost of the pieces sold.</p>
    </Panel>
  );
}

function TurnoversTab({ entry, today, onTick, onChanged }: { entry: LoanEntry; today: string; onTick: () => void; onChanged: (m: string) => void }) {
  const s = entry.summary;
  const target = Math.max(1, s.targetTurnovers);
  const [feesRound, setFeesRound] = useState<number | null>(null);
  const [ownRound, setOwnRound] = useState<number | null>(null);
  return (
    <div className="space-y-4">
      {feesRound !== null && <RoundFeesModal entry={entry} round={feesRound} onClose={() => setFeesRound(null)} />}
      {ownRound !== null && <OwnMoneyModal entry={entry} round={ownRound} onClose={() => setOwnRound(null)} onSaved={(m) => { setOwnRound(null); onChanged(m); }} />}
      {(s.ownMoneyIn ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-900/50 dark:bg-amber-950/30">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500 text-[16px] text-white">₦</span>
          <span className="min-w-[200px] flex-1 text-[13px] text-amber-950 dark:text-amber-100">
            <b>{money(s.ownMoneyIn ?? 0)} of your own money is in this loan's stock.</b>
            <span className="block text-[12px] text-amber-900/80 dark:text-amber-200/80">Left out of the loan's turnovers and profit. Profit on your money so far: <b>{signedMoney(s.ownProfitSoFar ?? 0)}</b> · the loan's own profit: <b>{signedMoney(s.loanProfitSoFar ?? s.profitSoFar)}</b>.</span>
          </span>
        </div>
      )}
      <TurnForecast entry={entry} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <section className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-violet-100 bg-gradient-to-b from-violet-50 to-white p-5 text-center dark:border-violet-500/20 dark:from-violet-500/10 dark:to-slate-900">
          <Ring pct={(s.turnovers / target) * 100} size={150} stroke={13}>
            <IconTurn className="h-6 w-6 text-violet-500" />
            <b className="mt-1 text-[30px] font-black text-gray-900 dark:text-slate-50">{s.turnovers.toFixed(1)}×</b>
            <span className="text-[11px] font-bold uppercase text-gray-500">of {target}× aim</span>
          </Ring>
          <p className="m-0 max-w-xs text-[12.5px] text-gray-600 dark:text-slate-400">
            How many times the loan money has gone round: the cost of loan stock sold ({money(s.costOfSold)}) ÷ the amount borrowed ({money(entry.loan.amount)}).
          </p>
          <span className="text-[12px] font-bold text-gray-700">{s.roundsDone} of {s.rounds.length} round{s.rounds.length === 1 ? "" : "s"} sold out</span>
        </section>

        <div className="grid content-start gap-3 sm:grid-cols-2 2xl:grid-cols-3">
          {s.rounds.map((r) => {
            const tone = r.status === "sold_out" ? "#10b981" : r.status === "selling" ? "#7c3aed" : "#3b82f6";
            return (
              <div key={r.round} className={`${card} relative overflow-hidden p-4`}>
                <span className="absolute inset-x-0 top-0 h-1" style={{ background: tone }} />
                <div className="flex items-center gap-3">
                  <Ring pct={r.soldPct} size={58} stroke={6} color={tone}><b className="text-[13px] font-black">{Math.round(r.soldPct)}%</b></Ring>
                  <div className="min-w-0">
                    <b className="block text-[15px] text-gray-900 dark:text-slate-50">Round {r.round}</b>
                    <span className="text-[11.5px] font-bold" style={{ color: tone }}>{r.status === "sold_out" ? `Sold out${r.daysToSell ? ` in ${r.daysToSell} days` : ""}` : r.status === "selling" ? "Selling" : "On the way"}</span>
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
                  <dt className="text-gray-500">Stock cost</dt><dd className="m-0 text-right font-bold">{money(r.stockCost)}</dd>
                  <dt className="text-gray-500">Pieces</dt><dd className="m-0 text-right font-bold">{pcs(r.sold)} / {pcs(r.pieces)}</dd>
                  <dt className="text-gray-500">Money from sales</dt><dd className="m-0 text-right font-bold">{money(r.earned)}</dd>
                  <dt className="text-gray-500">Paid in</dt><dd className="m-0 text-right font-bold text-emerald-700">{money(r.paidIn)}</dd>
                  <dt className="text-gray-500">Waybills</dt><dd className="m-0 text-right font-bold">
                    <button type="button" onClick={() => setFeesRound(r.round)} title="See every waybill fee"
                      className="!min-h-0 inline-flex items-center gap-1 rounded-md px-1 text-violet-700 underline decoration-dotted underline-offset-2 hover:bg-violet-50 dark:text-violet-300">
                      {r.waybills}{r.fees > 0 ? ` · fees ${money(r.fees)}` : ""}<ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </dd>
                  <dt className="text-gray-500">Paid with</dt><dd className="m-0 text-right font-bold">
                    <button type="button" onClick={() => setOwnRound(r.round)} title="Split loan money and your own money"
                      className="!min-h-0 inline-flex items-center gap-1 rounded-md px-1 text-violet-700 underline decoration-dotted underline-offset-2 hover:bg-violet-50 dark:text-violet-300">
                      {(r.ownMoney ?? 0) > 0 ? `${money(r.loanMoney ?? 0)} loan + ${money(r.ownMoney ?? 0)} yours` : "All loan money"}<ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </dd>
                  <dt className="text-gray-500">Arrived</dt><dd className="m-0 text-right font-bold">{shortDay(r.firstArrived)}</dd>
                </dl>
              </div>
            );
          })}
          <button type="button" onClick={onTick} className="!min-h-0 flex min-h-[12rem] flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-violet-200 p-4 text-violet-700 transition hover:border-violet-400 hover:bg-violet-50/50">
            <Plus className="h-7 w-7" /><b className="text-[13.5px]">Restock: start round {Math.max(1, ...s.rounds.map((r) => r.round)) + (s.rounds.length ? 1 : 0)}</b>
            <span className="max-w-[14rem] text-center text-[11.5px] text-gray-500">Tick the waybills you sent with money this loan already made.</span>
          </button>
        </div>
      </div>
      <RestockAdvice entry={entry} today={today} onTick={onTick} />
    </div>
  );
}

function PaybackTab({ entry, today, onRepay, onChanged }: { entry: LoanEntry; today: string; onRepay: () => void; onChanged: (m: string) => void }) {
  const s = entry.summary;
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel title="Payment dates" sub={`${money(s.toPay)} in ${s.installments.length} payment${s.installments.length === 1 ? "" : "s"} · today ${shortDay(today)}`}>
        <ol className="relative m-0 list-none space-y-3 p-0 pl-2">
          <span className="absolute bottom-3 left-[1.35rem] top-3 w-0.5 bg-gray-100 dark:bg-slate-800" />
          {s.installments.map((i) => {
            const st = INSTALLMENT[i.state];
            const done = i.state === "paid";
            return (
              <li key={i.position} className="relative flex items-center gap-3">
                <span className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12.5px] font-black ring-4 ring-white dark:ring-slate-900 ${done ? "bg-emerald-500 text-white" : i.state === "overdue" ? "bg-rose-500 text-white" : "bg-violet-100 text-violet-700"}`}>{i.position}</span>
                <span className="min-w-0 flex-1 rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <b className="text-[13.5px] text-gray-900 dark:text-slate-50">{dayLabel(i.dueOn)}</b>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${st.chip}`}>{st.label}{!done ? ` · ${inDays(i.daysAway)}` : ""}</span>
                  </span>
                  <span className="mt-1.5 flex items-center gap-2"><Bar pct={i.amount ? (i.paid / i.amount) * 100 : 0} color={done ? "#10b981" : "#7c3aed"} className="flex-1" />
                    <span className="whitespace-nowrap text-[12px] font-semibold text-gray-600">{money(i.paid)} / {money(i.amount)}</span></span>
                </span>
              </li>
            );
          })}
        </ol>
      </Panel>
      <Panel title="Payments made" sub="Recorded on this page only, not in Expenses" action={<button type="button" className={btnPrimary} onClick={onRepay}><Plus className="h-4 w-4" />Record payment</button>}>
        {entry.repayments.length === 0 ? <p className="m-0 py-8 text-center text-[12.5px] text-gray-500">No payments recorded yet.</p> : (
          <ul className="m-0 list-none space-y-2 p-0">
            {[...entry.repayments].reverse().map((p) => (
              <li key={p.id} className="flex items-center gap-3 rounded-2xl border border-gray-100 p-3 dark:border-slate-800">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><IconPayback className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <b className="block text-[14px] text-gray-900 dark:text-slate-50">{money(p.amount)}</b>
                  <span className="block truncate text-[12px] text-gray-500">{dayLabel(p.paidOn)}{p.byName ? ` · by ${p.byName}` : ""}{p.note ? ` · ${p.note}` : ""}</span>
                </span>
                <button type="button" disabled={busy === p.id} aria-label="Remove payment"
                  onClick={async () => {
                    if (!await askConfirm(`Remove the ${money(p.amount)} payment of ${dayLabel(p.paidOn)}? Only if it was typed by mistake.`)) return;
                    setBusy(p.id);
                    try { await loansApi.removeRepayment(entry.loan.id, p.id); onChanged("Payment removed."); } catch (err) { onChanged((err as Error).message || "The payment was not removed. Try again."); } finally { setBusy(null); }
                  }}
                  className="!min-h-0 rounded-lg p-2 text-gray-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 grid grid-cols-3 gap-2 rounded-2xl bg-gray-50 p-3 text-center dark:bg-slate-800/50">
          <span><span className="block text-[11px] font-bold text-gray-500">To pay back</span><b className="text-[14px]">{money(s.toPay)}</b></span>
          <span><span className="block text-[11px] font-bold text-gray-500">Paid</span><b className="text-[14px] text-emerald-700">{money(s.repaid)}</b></span>
          <span><span className="block text-[11px] font-bold text-gray-500">Owed</span><b className="text-[14px] text-rose-700">{money(s.owedLeft)}</b></span>
        </div>
      </Panel>
    </div>
  );
}

/** How ads are charged (16 Dec 2026): each delivered order carries its order day's spend. */
function AdsByDay({ entry }: { entry: LoanEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-4 space-y-3">
      {(entry.ads ?? []).filter((a) => a.spend > 0).map((a) => (
        <div key={a.productId} className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12.5px] text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100">
          <b>Ads are counted order by order.</b> Each delivered {a.productName} order carries the ad spend of the day it was placed, shared over that day's delivered orders. Orders still open count at the usual delivery rate ({Math.round(a.rate * 100)}%), so new days aren't overcharged.
          <span className="mt-1 block">Last {a.days} days: {money(a.spend)} of ads → about <b>{money(a.perOrder)} per delivered order</b> (≈ {money(a.perPiece)} a piece). Ads are paid from your ad account, so the loan pot and repayment are not touched.</span>
          <button type="button" onClick={() => setOpen(!open)} className="!min-h-0 mt-1.5 text-[12px] font-bold text-amber-800 underline decoration-dotted underline-offset-2 dark:text-amber-300">{open ? "Hide" : "Show"} ads day by day</button>
          {open && (
            <div className="mt-2 max-h-80 overflow-auto rounded-lg bg-white dark:bg-slate-900">
              <table className="w-full text-left text-[12px] text-gray-700 dark:text-slate-300">
                <thead className="sticky top-0 bg-gray-50 text-[10.5px] uppercase text-gray-500 dark:bg-slate-800">
                  <tr><th className="px-2.5 py-1.5">Day</th><th className="px-2.5 py-1.5 text-right">Ad spend</th><th className="px-2.5 py-1.5 text-right">Orders</th><th className="px-2.5 py-1.5 text-right">Delivered</th><th className="px-2.5 py-1.5 text-right">Failed</th><th className="px-2.5 py-1.5 text-right">Open</th><th className="px-2.5 py-1.5 text-right">Ads per delivered</th></tr>
                </thead>
                <tbody>
                  {[...a.recent].reverse().map((d) => (
                    <tr key={d.day} className="border-t border-gray-100 dark:border-slate-800">
                      <td className="px-2.5 py-1.5 font-semibold">{shortDay(d.day)}{!d.final && d.placed > 0 && <span className="ml-1 rounded bg-sky-50 px-1 text-[10px] font-bold text-sky-700">still open</span>}</td>
                      <td className="px-2.5 py-1.5 text-right">{money(d.spend)}</td>
                      <td className="px-2.5 py-1.5 text-right">{d.placed}</td>
                      <td className="px-2.5 py-1.5 text-right">{d.delivered}</td>
                      <td className="px-2.5 py-1.5 text-right">{d.lost}</td>
                      <td className="px-2.5 py-1.5 text-right">{d.open}</td>
                      <td className="px-2.5 py-1.5 text-right font-bold">{d.placed === 0 ? (d.spend > 0 ? "no orders" : "—") : money(d.perDelivered)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ProfitTab({ entry }: { entry: LoanEntry }) {
  const s = entry.summary;
  const steps = [
    { label: "Money from loan stock sold", value: s.earned, tone: "#0891b2", note: `${pcs(s.sold)} pcs, after agents' delivery fees` },
    { label: "Cost of the stock sold", value: -s.costOfSold, tone: "#64748b", note: "cost per piece when the waybill was ticked" },
    { label: "Waybill fees", value: -s.fees, tone: "#64748b", note: s.forwardFees > 0 ? `ticked waybills + ${money(s.forwardFees)} hub-to-hub` : "every ticked waybill, all rounds" },
    { label: "Ads", value: -(s.adCost ?? 0), tone: "#f59e0b", note: (s.adCost ?? 0) > 0
      ? `each sale carries its order day's ads${s.adPerPieceSold ? ` · ${money(s.adPerPieceSold)} a piece sold so far` : ""}`
      : "no ad spend found for these products" },
    { label: "Running costs", value: -(s.opsCost ?? 0), tone: "#8b5cf6", note: entry.ops && entry.ops.spend > 0
      ? `salaries, bonuses, data… ${money(entry.ops.perOrder)} a delivered order (last ${entry.ops.days} days)`
      : "no running costs found in Expenses for the last 28 days" },
    { label: "Interest", value: -s.interest, tone: "#e11d48", note: "counted in full from day one" }
  ];
  const max = Math.max(1, s.earned, s.costOfSold + s.fees + (s.adCost ?? 0) + (s.opsCost ?? 0) + s.interest);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat icon={IconProfit} tone={s.profitSoFar >= 0 ? "#10b981" : "#e11d48"} label="Profit so far" value={signedMoney(s.profitSoFar)} sub="after interest" />
        <Stat icon={IconProfit} tone="#7c3aed" label="Profit when all sold" value={s.expectedProfit === null ? "Not selling yet" : signedMoney(s.expectedProfit)} sub={s.netPerPiece !== null ? `if the rest sells at ${money(s.netPerPiece)} a piece, less ads and running costs` : "needs some sales first"} />
        <Stat icon={IconLoan} tone="#2563eb" label="Return on the loan" value={pct(s.returnOnLoan)} sub="expected profit ÷ amount borrowed" />
        <Stat icon={IconSold} tone="#0891b2" label="Margin before interest" value={pct(s.marginBeforeInterest)} sub="(sales − stock cost − ads) ÷ sales" />
      </div>
      <Panel title="How the profit is worked out" sub="Only loan stock: pieces on ticked waybills">
        {(entry.ads ?? []).some((a) => a.spend > 0) && <AdsByDay entry={entry} />}
        <div className="space-y-3">
          {steps.map((st) => (
            <div key={st.label} className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] items-center gap-3">
              <span className="min-w-0"><b className="block text-[13px] text-gray-800 dark:text-slate-200">{st.label}</b><span className="block text-[11px] text-gray-500">{st.note}</span></span>
              <span className="block h-3.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800"><span className="block h-full rounded-full" style={{ width: `${(Math.abs(st.value) / max) * 100}%`, background: st.tone }} /></span>
              <b className={`text-right text-[14px] ${st.value < 0 ? "text-gray-700" : "text-gray-900"}`}>{signedMoney(st.value)}</b>
            </div>
          ))}
          <div className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] items-center gap-3 border-t border-dashed border-gray-200 pt-3">
            <b className="text-[14px] text-gray-900 dark:text-slate-50">Profit so far</b>
            <span />
            <b className={`text-right text-[18px] font-black ${s.profitSoFar >= 0 ? "text-emerald-700" : "text-rose-700"}`}>{signedMoney(s.profitSoFar)}</b>
          </div>
        </div>
        <ul className="m-0 mt-4 space-y-2 p-0">
          {s.profitSoFar < 0 && s.piecesLeft > 0 && <Say tone="info">Profit is below zero because interest counts in full now while {pcs(s.piecesLeft)} loan pieces are still to sell.</Say>}
          {s.expectedProfit !== null && s.expectedProfit <= 0 && <Say tone="bad">This loan is not worth it at today's prices: even selling everything, interest and costs eat the profit.</Say>}
          {s.expectedProfit !== null && s.expectedProfit > 0 && <Say tone="good">Worth it: about {money(s.expectedProfit)} profit for {money(s.interest)} interest paid.</Say>}
        </ul>
      </Panel>
    </div>
  );
}
