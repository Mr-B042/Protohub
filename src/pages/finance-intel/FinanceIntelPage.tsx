import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Plus } from "lucide-react";
import { financeIntelApi, type FinanceDecision, type FinanceIntelStock } from "../../lib/api";
import { PURPLE, type FiCtx, type IntelTab } from "./context";
import WorkspaceTabs from "./WorkspaceTabs";
import DailyTab from "./DailyTab";
import RecoveryTab from "./RecoveryTab";
import AgentsTab from "./AgentsTab";
import AdsTab from "./AdsTab";
import CashTab from "./CashTab";
import DecisionsTab from "./DecisionsTab";
import { presetPeriod } from "./model";
import type { View } from "./PeriodBar";

/** What each tab is for, under the page title (Bright's designs). */
const SUBTITLE: Record<IntelTab, string> = {
  "Daily Financial Intelligence": "Track money, goods, profit, and recovery — by day, product, agent, and campaign.",
  "Product Money Recovery": "Track product investment, cost recovery, and profitability — know how much you've recovered, what's left, and when you break even.",
  "Agent Money & Stock": "Track goods given to agents, deliveries, cash collected, and money still with agents.",
  "Advertising Profitability": "See which ads bring delivered orders and real profit — not just clicks and orders.",
  "Cash Flow & Receivables": "Track cash coming in and going out, money still owed to the business, and the cash position for the next 7 days.",
  "Financial Decision Center": "One place to see what to do next: scale, fix, restock, follow up or stop — with the figures behind each call."
};

/** Finance & Accounting's financial intelligence workspace (Bright's spec + designs, 6 Dec 2026). */
export default function FinanceIntelPage({ ctx, tab, opsTabs, onPickTab }: { ctx: FiCtx; tab: IntelTab; opsTabs: string[]; onPickTab: (tab: string) => void }) {
  const [stock, setStock] = useState<FinanceIntelStock | null>(null);
  const [stockError, setStockError] = useState("");
  const [stockLoading, setStockLoading] = useState(false);
  const [decisions, setDecisions] = useState<FinanceDecision[]>([]);
  const [decisionsError, setDecisionsError] = useState("");
  const exporter = useRef<(() => void) | null>(null);
  // One period + filters for every tab, so moving between tabs keeps the same dates.
  const [view, setViewState] = useState<View>(() => ({ period: presetPeriod("today", ctx.today), basis: "calendar", filter: {} }));
  const setView = useCallback((patch: Partial<View> | ((v: View) => Partial<View>)) => setViewState((v) => ({ ...v, ...(typeof patch === "function" ? patch(v) : patch) })), []);

  const loadStock = useCallback(() => {
    setStockLoading(true);
    setStockError("");
    financeIntelApi.stock()
      .then((data) => setStock(data))
      .catch((err: any) => setStockError(`${err?.message ?? "No answer from the server."} Check your connection and try again.`))
      .finally(() => setStockLoading(false));
  }, []);
  const loadDecisions = useCallback(() => {
    setDecisionsError("");
    financeIntelApi.decisions()
      .then((data) => setDecisions(data.decisions))
      .catch((err: any) => setDecisionsError(`${err?.message ?? "No answer from the server."} Check your connection and try again.`));
  }, []);
  useEffect(() => { loadStock(); loadDecisions(); }, [loadStock, loadDecisions]);
  useEffect(() => { exporter.current = null; }, [tab]);

  const shared = { ctx, stock, stockError, stockLoading, reloadStock: loadStock, exporter, view, setView };
  return (
    <div className="space-y-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-black text-gray-900 dark:text-slate-50">Finance &amp; Accounting</h1>
          <p className="m-0 mt-0.5 text-sm font-medium text-gray-500 dark:text-slate-400">{SUBTITLE[tab]}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => exporter.current ? exporter.current() : ctx.toast("Nothing to export on this tab yet.")} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-[13.5px] font-bold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"><Download className="h-4 w-4" />Export</button>
          {["Owner", "Admin", "Manager"].includes(ctx.role) && (
            <button type="button" onClick={ctx.onAddExpense} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-bold text-white shadow-sm hover:opacity-90" style={{ background: PURPLE }}><Plus className="h-4 w-4" />Log Expense</button>
          )}
        </div>
      </header>
      <WorkspaceTabs active={tab} opsTabs={opsTabs} onPick={onPickTab} />
      {tab === "Daily Financial Intelligence" && <DailyTab {...shared} />}
      {tab === "Product Money Recovery" && <RecoveryTab {...shared} />}
      {tab === "Agent Money & Stock" && <AgentsTab {...shared} />}
      {tab === "Advertising Profitability" && <AdsTab {...shared} />}
      {tab === "Cash Flow & Receivables" && <CashTab {...shared} />}
      {tab === "Financial Decision Center" && (
        <DecisionsTab {...shared} decisions={decisions} decisionsError={decisionsError} reloadDecisions={loadDecisions}
          onSaved={(d) => setDecisions((list) => [d, ...list.filter((x) => x.key !== d.key)])} onPickTab={onPickTab} />
      )}
    </div>
  );
}
