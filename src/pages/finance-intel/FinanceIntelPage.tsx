import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Plus } from "lucide-react";
import { financeIntelApi, type FinanceIntelStock } from "../../lib/api";
import { PURPLE, type FiCtx, type IntelTab } from "./context";
import WorkspaceTabs from "./WorkspaceTabs";
import DailyTab from "./DailyTab";

/** Finance & Accounting's financial intelligence workspace (Bright's spec + designs, 6 Dec 2026). */
export default function FinanceIntelPage({ ctx, tab, opsTabs, onPickTab }: { ctx: FiCtx; tab: IntelTab; opsTabs: string[]; onPickTab: (tab: string) => void }) {
  const [stock, setStock] = useState<FinanceIntelStock | null>(null);
  const [stockError, setStockError] = useState("");
  const [stockLoading, setStockLoading] = useState(false);
  const exporter = useRef<(() => void) | null>(null);

  const loadStock = useCallback(() => {
    setStockLoading(true);
    setStockError("");
    financeIntelApi.stock()
      .then((data) => setStock(data))
      .catch((err: any) => setStockError(`${err?.message ?? "No answer from the server."} Check your connection and try again.`))
      .finally(() => setStockLoading(false));
  }, []);
  useEffect(() => { loadStock(); }, [loadStock]);

  return (
    <div className="space-y-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-black text-gray-900 dark:text-slate-50">Finance &amp; Accounting</h1>
          <p className="m-0 mt-0.5 text-sm font-medium text-gray-500 dark:text-slate-400">Track money, goods, profit, and recovery — by day, product, agent, and campaign.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => exporter.current?.()} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-[13.5px] font-bold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"><Download className="h-4 w-4" />Export</button>
          {["Owner", "Admin", "Manager"].includes(ctx.role) && (
            <button type="button" onClick={ctx.onAddExpense} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-bold text-white shadow-sm hover:opacity-90" style={{ background: PURPLE }}><Plus className="h-4 w-4" />Log Expense</button>
          )}
        </div>
      </header>
      <WorkspaceTabs active={tab} opsTabs={opsTabs} onPick={onPickTab} />
      {tab === "Daily Financial Intelligence" && (
        <DailyTab ctx={ctx} stock={stock} stockError={stockError} stockLoading={stockLoading} reloadStock={loadStock} exporter={exporter} />
      )}
    </div>
  );
}
