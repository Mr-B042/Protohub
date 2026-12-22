import type { FiAgent, FiExpense, FiOrder, ProfitFn } from "./model";

/** What App.tsx hands the financial intelligence tabs (its own data and profit helper). */
export type FiCtx = {
  role: string;
  today: string;
  /** False while older orders are still loading: totals can be short. */
  ordersComplete: boolean;
  orders: FiOrder[];
  expenses: FiExpense[];
  /** giftOnly: only ever given away free, never sold as an order's main product. */
  products: Array<{ id: string; name: string; image: string | null; onForm: boolean; giftOnly?: boolean }>;
  agents: FiAgent[];
  states: string[];
  unitCost: (productId: string, day: string) => number;
  profit: ProfitFn;
  money: (value: number) => string;
  onAddExpense: () => void;
  /** Opens the app's own pages for the record behind a figure. */
  openOrders: () => void;
  openStock: () => void;
  openExpenses: () => void;
  openAdSpend: () => void;
  openRemittance: () => void;
  openWaybills: () => void;
  userName: string;
  toast: (message: string) => void;
};

/** The six intelligence tabs, in Bright's order (spec §2). */
export const INTEL_TABS = ["Daily Financial Intelligence", "Product Money Recovery", "Agent Money & Stock", "Advertising Profitability", "Cash Flow & Receivables", "Financial Decision Center"] as const;
export type IntelTab = (typeof INTEL_TABS)[number];
export const isIntelTab = (tab: string): tab is IntelTab => (INTEL_TABS as readonly string[]).includes(tab);

/** Purple is the workspace's main colour (spec: "Primary: Purple"). */
export const PURPLE = "#7C3AED";
