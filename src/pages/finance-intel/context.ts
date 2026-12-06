import type { FiExpense, FiOrder, ProfitFn } from "./model";

/** What App.tsx hands the financial intelligence tabs (its own data and profit helper). */
export type FiCtx = {
  role: string;
  today: string;
  /** False while older orders are still loading: totals can be short. */
  ordersComplete: boolean;
  orders: FiOrder[];
  expenses: FiExpense[];
  products: Array<{ id: string; name: string; image: string | null; onForm: boolean }>;
  agents: Array<{ id: string; name: string }>;
  states: string[];
  unitCost: (productId: string, day: string) => number;
  profit: ProfitFn;
  money: (value: number) => string;
  onAddExpense: () => void;
};

/** The tabs built so far (Bright, 6 Dec 2026: one complete tab at a time). */
export const INTEL_TABS = ["Daily Financial Intelligence"] as const;
export type IntelTab = (typeof INTEL_TABS)[number];
export const isIntelTab = (tab: string): tab is IntelTab => (INTEL_TABS as readonly string[]).includes(tab);

/** Purple is the workspace's main colour (spec: "Primary: Purple"). */
export const PURPLE = "#7C3AED";
