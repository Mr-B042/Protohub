import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarRange, ChevronDown, FolderOpen, Layers, Megaphone, RefreshCcw, Users, Zap } from "lucide-react";
import { INTEL_TABS, isIntelTab, PURPLE, type IntelTab } from "./context";

const ICON: Record<IntelTab, typeof CalendarRange> = {
  "Daily Financial Intelligence": CalendarRange, "Product Money Recovery": Layers, "Agent Money & Stock": Users,
  "Advertising Profitability": Megaphone, "Cash Flow & Receivables": RefreshCcw, "Financial Decision Center": Zap
};

/**
 * Finance & Accounting's top row: the intelligence tabs in front, every older
 * finance tab one click away under "Operations & Reports" (Bright, 6 Dec 2026).
 * Horizontal scroll on small screens.
 */
export default function WorkspaceTabs({ active, opsTabs, onPick }: { active: string; opsTabs: string[]; onPick: (tab: string) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const onOps = !isIntelTab(active);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 268)) });
    };
    place();
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("keydown", close);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); window.removeEventListener("keydown", close); };
  }, [open]);

  const tabClass = (on: boolean) => `!min-h-0 inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 text-[13.5px] font-bold transition-colors ${on
    ? "border-transparent text-white shadow-sm"
    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"}`;

  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1 no-scrollbar md:overflow-visible">
      <nav className="flex min-w-max items-center gap-2 md:min-w-0 md:flex-wrap" role="tablist" aria-label="Finance & Accounting">
        {INTEL_TABS.map((tab) => { const I = ICON[tab]; return (
          <button key={tab} type="button" role="tab" aria-selected={active === tab} onClick={() => onPick(tab)} className={tabClass(active === tab)} style={active === tab ? { background: PURPLE } : undefined}>
            <I className="h-4 w-4" />{tab}
          </button>
        ); })}
        <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={tabClass(onOps)} style={onOps ? { background: PURPLE } : undefined}>
          <FolderOpen className="h-4 w-4" />Operations &amp; Reports{onOps ? <span className="font-semibold opacity-90">· {active}</span> : null}<ChevronDown className="h-4 w-4" />
        </button>
      </nav>
      {open && pos && createPortal(
        <>
          <div className="fixed inset-0 z-[90]" onClick={() => setOpen(false)} />
          <div role="menu" className="fixed z-[91] w-64 rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900" style={{ top: pos.top, left: pos.left }}>
            {opsTabs.map((tab) => (
              <button key={tab} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(tab); }}
                className={`!min-h-0 block w-full rounded-lg px-3 py-2 text-left text-[13px] font-semibold ${active === tab ? "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200" : "text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-slate-800"}`}>
                {tab}
              </button>
            ))}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
