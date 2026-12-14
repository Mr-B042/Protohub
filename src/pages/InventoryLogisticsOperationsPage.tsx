import { useMemo, useState } from "react";
import InventoryOpsStockByProduct from "./InventoryOpsStockByProduct";
import InventoryOpsStockByState from "./InventoryOpsStockByState";
import InventoryOpsProductAvailability from "./InventoryOpsProductAvailability";
import InventoryOpsStockByAgent from "./InventoryOpsStockByAgent";
import InventoryOpsCoverage from "./InventoryOpsCoverage";
import InventoryOpsRestockForecast from "./InventoryOpsRestockForecast";
import InventoryOpsStateReplenishment, { type ReplenishmentTransferRequest } from "./InventoryOpsStateReplenishment";
import DeliveredStockReconciliationPage from "./DeliveredStockReconciliationPage";
import { usePendingDeductionLines } from "./use-pending-deductions";
import { buildProductRows, buildStateRows, coverText, isInTransitWaybill, waybillInventoryLines } from "./inventory-ops-model";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  BarChart3,
  Box,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Filter,
  MapPin,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  Users,
  Warehouse,
} from "lucide-react";

export type InventoryOperationsAction =
  | "dashboard"
  | "stock-products"
  | "stock-states"
  | "stock-agents"
  | "product-availability"
  | "delivered-reconciliation"
  | "coverage"
  | "state-replenishment"
  | "forecast"
  | "recommended-transfers"
  | "transfers"
  | "dispatch"
  | "waybills"
  // Waybill Follow-Up Center (Bright, 7 Nov 2026): rendered by App in place of this page.
  | "waybill-follow-up"
  // Weekly Bonus (Bright, 2 Dec 2026): rendered by App in place of this page.
  | "weekly-bonus"
  // Daily Stock Check (Bright, 2 Dec 2026): rendered by App in place of this page.
  | "stock-check"
  | "shipments"
  | "receiving"
  | "carriers"
  | "expenses"
  | "movements"
  | "counts"
  | "discrepancies"
  | "alerts"
  | "reports"
  | "settings"
  | "create-transfer"
  | "create-waybill"
  | "create-count"
  | "create-expense";

export type OpsProduct = {
  id: string;
  name: string;
  warehouseStock: number;
  agentStock: number;
  reorderPoint: number;
  sku?: string;
  /** Products have no category field. Derived from catalogType so the column
   *  in the design has an honest source rather than an invented taxonomy. */
  category?: string;
};

export type OpsStateHub = {
  state: string;
  agentName: string;
  agentId?: string;
  locationId?: string;
  agentPhone?: string;
  city?: string;
  active?: boolean;
  joinedAt?: string;
  lastCountAt?: string;
  stocks: Array<{ productId: string; quantity: number }>;
};

export type OpsOrder = {
  id?: string;
  customer?: string;
  phone?: string;
  productId?: string;
  productName?: string;
  state?: string;
  location?: string;
  quantity: number;
  status?: string;
  /** The rep-facing label App.tsx already resolved from (status, call_outcome).
   *  Passed in rather than re-derived, so State Replenishment reads demand
   *  confidence off the SAME status-views layer the order list shows and the
   *  two can never disagree. Raw `status` still drives every other number. */
  statusLabel?: string;
  amount?: number;
  scheduledDate?: string;
  /** Newest order note, for the replenishment drill-down's Notes column. */
  lastNote?: string;
  createdAt?: string;
  deliveredAt?: string;
  assignedAgentId?: string;
  assignedAgentLocationId?: string;
  assignedAgentName?: string;
  /** Exact stock lines consumed by the package, add-ons and gifts. */
  inventoryItems?: Array<{ productId: string; quantity: number }>;
  /** ⚠️ THE HEADLINE PRODUCT, kept beside the flattened lines above.
   *  demandLinesForOrder expands a package into every product it consumes, so
   *  a Multi Corner Storage Shelf order arrives as three equal lines - shelf,
   *  toothbrush holder, toothpaste dispenser - with nothing saying the last two
   *  are free gifts that ride along with the first. Six other callers depend on
   *  that flat shape, so the parent is carried alongside rather than folded in. */
  mainProductId?: string;
};

/** An abandoned cart the rep has already called. Only Who Needs Stock uses
 *  these: a cart is somebody who said yes on the phone but has not ordered, so
 *  it is real demand for stock and NOT an order. It is kept in its own type,
 *  and its own column on screen, so the two can never be added up by accident. */
export type OpsCart = {
  id: string;
  customer: string;
  phone: string;
  /** Usually blank - carts are captured mid-checkout. `city` often holds the
   *  state instead, so the page works it out rather than dropping the row. */
  state?: string;
  city?: string;
  productId?: string;
  productName?: string;
  /** Units the chosen package covers. Carts store no quantity of their own. */
  quantity: number;
  amount: number;
  /** Result of the last call. "Interested" and "Wants to order now" are the
   *  two that mean the person is waiting for stock. */
  lastOutcomeCode?: string;
  lastOutcomeAt?: string;
  status?: string;
};

export type OpsWaybill = {
  id: string;
  productId?: string;
  productName: string;
  quantity: number;
  items?: Array<{ productId?: string; productName: string; quantity: number }>;
  carrier: string;
  from: string;
  to: string;
  fromState?: string;
  toState?: string;
  fromAgentId?: string;
  toAgentId?: string;
  fromAgentLocationId?: string;
  toAgentLocationId?: string;
  toAgentName?: string;
  dateSent: string;
  dateReceived?: string;
  status: string;
};

export type OpsDiscrepancy = {
  id: string;
  productName: string;
  agentName: string;
  variance: number;
  status: string;
};

type Props = {
  /** Which sub-page to render. The sidebar already tracks this; before now it
   *  was only styling the nav while every section fell back to the dashboard. */
  section?: InventoryOperationsAction;
  lookbackDays?: number;
  criticalDays?: number;
  watchDays?: number;
  products: OpsProduct[];
  stateHubs: OpsStateHub[];
  orders: OpsOrder[];
  carts: OpsCart[];
  waybills: OpsWaybill[];
  discrepancies: OpsDiscrepancy[];
  activeAgentCount: number;
  canManage: boolean;
  onAction: (action: InventoryOperationsAction) => void;
  onOpenProduct?: (productId: string) => void;
  onOpenAgent?: (agentId: string) => void;
  /** Opens Create Waybill already filled in for a replenishment or rebalance.
   *  State Replenishment only ever RECOMMENDS - the transfer is still confirmed
   *  by hand, so nothing on that page can move stock on its own. */
  onCreateTransfer?: (request: ReplenishmentTransferRequest) => void;
  onOpenOrders?: (search: string) => void;
  /** False for "Inventory Manager & Logistics Operations" - that role sees no
   *  money and no customer names anywhere else in the app either. */
  canSeeMoney?: boolean;
  canSeeCustomers?: boolean;
  onEditAgent?: (agentId: string) => void;
  onViewAgentHistory?: (agentId: string) => void;
  /** Owner, Admin, Manager: Daily Stock Check items off, on each agent. */
  showStockIssues?: boolean;
};

const number = (value: number) => Math.max(0, Math.round(value)).toLocaleString("en-NG");
const normalized = (value: string | undefined) => String(value ?? "").trim().toLowerCase();
const validDate = (value: string | undefined) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
};

const WORKFLOW_STEPS: Array<{ label: string; icon: typeof BarChart3 }> = [
  { label: "Demand Detected", icon: BarChart3 },
  { label: "Check Stock", icon: Search },
  { label: "Plan Movement", icon: ClipboardCheck },
  { label: "Assign Carrier", icon: Truck },
  { label: "Create Waybill", icon: Box },
  { label: "Pickup", icon: PackageCheck },
  { label: "In Transit", icon: RefreshCw },
  { label: "Receive & Confirm", icon: CheckCircle2 },
  { label: "Reconcile", icon: BadgeCheck },
];
const dayDiff = (later: Date, earlier: Date) => Math.max(0, (later.getTime() - earlier.getTime()) / 86_400_000);

const statusClasses = {
  rose: "bg-rose-50 text-rose-700 border-rose-200",
  orange: "bg-orange-50 text-orange-700 border-orange-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  violet: "bg-violet-50 text-violet-700 border-violet-200",
  gray: "bg-gray-50 text-gray-600 border-gray-200",
};

function StatusPill({ label, tone }: { label: string; tone: keyof typeof statusClasses }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-1 text-[11px] font-bold ${statusClasses[tone]}`}>{label}</span>;
}

function EmptyRow({ columns, text }: { columns: number; text: string }) {
  return <tr><td colSpan={columns} className="px-4 py-8 text-center text-sm text-gray-400">{text}</td></tr>;
}

export function InventoryLogisticsOperationsPage({
  section = "dashboard",
  lookbackDays = 7,
  criticalDays = 3,
  watchDays = 7,
  products,
  stateHubs,
  orders,
  carts,
  waybills,
  discrepancies,
  activeAgentCount,
  canManage,
  onAction,
  onOpenProduct,
  onOpenAgent,
  onEditAgent,
  onViewAgentHistory,
  showStockIssues = false,
  onCreateTransfer,
  onOpenOrders,
  canSeeMoney = true,
  canSeeCustomers = true,
}: Props) {
  const [showFilters, setShowFilters] = useState(false);
  const [riskFilter, setRiskFilter] = useState<"all" | "risk" | "transit">("all");
  // Sub-pages render in place. Hooks above must run first, so this returns
  // after them rather than before - a section switch must never change how many
  // hooks this component calls.
  const [query, setQuery] = useState("");
  // One read of the delivered-stock queue for every stock view below, so each
  // "available" number matches what the delivery check will actually allow.
  const { lines: pendingLines, error: pendingError } = usePendingDeductionLines();

  const model = useMemo(() => {
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const exactStateRows = buildStateRows(stateHubs, orders, waybills, lookbackDays, criticalDays, watchDays, undefined, pendingLines);
    const exactProductRows = buildProductRows(products, exactStateRows, orders, lookbackDays, criticalDays, watchDays, waybills, pendingLines);
    const toneFor = (label: string) => label === "Critical" ? "rose" as const
      : label === "Restock Soon" ? "orange" as const
        : label === "Watch" ? "amber" as const
          : label === "No Data" ? "gray" as const : "emerald" as const;
    const productRows = exactProductRows.map((row) => ({
      ...row,
      weeklyDemand: row.dailySales * lookbackDays,
      status: { label: row.status, tone: toneFor(row.status) },
    })).sort((a, b) => b.totalStock - a.totalStock);
    const productNameById = new Map(products.map((product) => [product.id, product.name]));
    const stateRows = exactStateRows.map((row) => {
      const risks = Array.from(row.dailySalesByProductId.entries())
        .filter(([productId, daily]) => {
          const available = Math.max(0, (row.unitsByProductId.get(productId) ?? 0) - (row.openUnitsByProductId.get(productId) ?? 0));
          return daily > 0 && available / daily <= criticalDays;
        })
        .map(([productId]) => productNameById.get(productId) ?? "Unknown product");
      return {
        ...row,
        stock: row.totalUnits,
        weeklyDemand: row.dailySales * lookbackDays,
        risks,
        status: { label: row.status, tone: toneFor(row.status) },
      };
    }).sort((a, b) => a.coverDays - b.coverDays || a.totalUnits - b.totalUnits);

    const totalStock = productRows.reduce((sum, row) => sum + row.totalStock, 0);
    const availableStock = productRows.reduce((sum, row) => sum + row.available, 0);
    const warehouseStock = productRows.reduce((sum, row) => sum + Math.max(0, row.warehouse), 0);
    const agentStock = productRows.reduce((sum, row) => sum + Math.max(0, row.agents), 0);
    const dailyDemand = productRows.reduce((sum, row) => sum + row.dailySales, 0);
    const overallCover = dailyDemand > 0 ? availableStock / dailyDemand : Number.POSITIVE_INFINITY;
    const inTransit = waybills.filter(isInTransitWaybill);
    const receivedThisWeek = waybills.filter((waybill) => {
      const received = validDate(waybill.dateReceived);
      return normalized(waybill.status) === "received" && received && received >= weekAgo;
    });
    const shipmentsThisWeek = waybills.filter((waybill) => {
      const sent = validDate(waybill.dateSent);
      return sent && sent >= weekAgo;
    });
    const inTransitUnits = inTransit.reduce((sum, row) => sum + waybillInventoryLines(row).reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
    const awaitingDispatch = waybills.filter((row) => ["pending", "awaiting dispatch", "assigned"].includes(normalized(row.status)));
    const completedTransitDays = receivedThisWeek.flatMap((row) => {
      const sent = validDate(row.dateSent);
      const received = validDate(row.dateReceived);
      return sent && received ? [dayDiff(received, sent)] : [];
    });
    const averageTransitDays = completedTransitDays.length > 0
      ? completedTransitDays.reduce((sum, value) => sum + value, 0) / completedTransitDays.length
      : 0;
    const onTime = completedTransitDays.length > 0
      ? Math.round((completedTransitDays.filter((days) => days <= 3).length / completedTransitDays.length) * 100)
      : 0;
    const delayed = inTransit.filter((row) => {
      const sent = validDate(row.dateSent);
      return sent ? dayDiff(now, sent) > 3 : false;
    });
    const criticalStates = stateRows.filter((row) => row.status.label === "Critical");

    const health = productRows.reduce((acc, row) => {
      const key = row.status.label;
      acc[key] = (acc[key] ?? 0) + row.totalStock;
      return acc;
    }, {} as Record<string, number>);

    return {
      now,
      productRows,
      stateRows,
      totalStock,
      warehouseStock,
      agentStock,
      overallCover,
      inTransit,
      inTransitUnits,
      awaitingDispatch,
      shipmentsThisWeek,
      receivedThisWeek,
      averageTransitDays,
      onTime,
      delayed,
      criticalStates,
      health,
    };
  }, [products, stateHubs, orders, waybills, pendingLines, lookbackDays, criticalDays, watchDays]);

  const healthRows = [
    { label: "Healthy", helper: `>${Math.round(watchDays * 1.5)} days`, value: model.health.Healthy ?? 0, color: "#10b981" },
    { label: "Watch", helper: `${watchDays}-${Math.round(watchDays * 1.5)} days`, value: model.health.Watch ?? 0, color: "#f59e0b" },
    { label: "Restock Soon", helper: `${criticalDays}-${watchDays} days`, value: model.health["Restock Soon"] ?? 0, color: "#f97316" },
    { label: "Critical", helper: `≤${criticalDays} days`, value: model.health.Critical ?? 0, color: "#ef4444" },
    { label: "No Data", helper: "no recent delivered demand", value: model.health["No Data"] ?? 0, color: "#d1d5db" },
  ];
  let turn = 0;
  const donutStops = healthRows.map((row) => {
    const start = turn;
    turn += model.totalStock > 0 ? (row.value / model.totalStock) * 100 : 0;
    return `${row.color} ${start}% ${turn}%`;
  }).join(", ");
  const weekLabel = `${new Date(model.now.getTime() - 6 * 86_400_000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} - ${model.now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`;
  const productCount = products.filter((product) => product.warehouseStock + product.agentStock > 0).length;
  const q = normalized(query);
  const topProducts = model.productRows.filter((row) => !q || normalized(row.name).includes(q)).slice(0, 5);
  const visibleStates = model.stateRows.filter((row) => riskFilter !== "risk" || row.coverDays < 3).slice(0, 5);
  const visibleWaybills = (riskFilter === "transit" ? model.inTransit : waybills)
    .filter((row) => !q || normalized(`${row.id} ${row.productName} ${row.carrier} ${row.from} ${row.to}`).includes(q))
    .slice(0, 5);
  const openDiscrepancies = discrepancies.filter((row) => normalized(row.status) === "discrepancy");
  const primaryRisk = model.criticalStates[0];
  const primaryProductRisk = model.productRows.find((row) => row.status.label === "Critical");
  const primaryDelayed = model.delayed[0];
  const primaryDiscrepancy = openDiscrepancies[0];

  const metrics = [
    { label: "Total Stock in Network", value: number(model.totalStock), helper: `Across ${model.stateRows.length} states`, icon: Boxes, tone: "blue" },
    { label: "Warehouse Stock", value: number(model.warehouseStock), helper: `${productCount} products`, icon: Warehouse, tone: "emerald" },
    { label: "Stock with Agents", value: number(model.agentStock), helper: `${activeAgentCount} active agents`, icon: Users, tone: "teal" },
    { label: "In Transit", value: number(model.inTransitUnits), helper: `${model.inTransit.length} shipments`, icon: Truck, tone: "orange" },
    { label: "Awaiting Dispatch", value: number(model.awaitingDispatch.length), helper: "Transfers", icon: Clock3, tone: "violet" },
    { label: `Critical (< ${criticalDays} Days)`, value: number(model.criticalStates.length), helper: "States at risk", icon: AlertTriangle, tone: "rose" },
    { label: "Overall Coverage", value: Number.isFinite(model.overallCover) ? `${coverText(model.overallCover)} Days` : "No recent demand", helper: "Available stock cover", icon: ShieldCheck, tone: "blue" },
  ] as const;

  const shared = { products, stateHubs, orders, waybills, pendingLines, lookbackDays, criticalDays, watchDays };
  if (section === "stock-products") return <InventoryOpsStockByProduct {...shared} onOpenProduct={onOpenProduct} />;
  if (section === "delivered-reconciliation") return <DeliveredStockReconciliationPage />;
  if (section === "stock-states") return <InventoryOpsStockByState {...shared} onOpenForecast={() => onAction("forecast")} />;
  if (section === "product-availability") return <InventoryOpsProductAvailability products={products} stateHubs={stateHubs} orders={orders} waybills={waybills} pendingLines={pendingLines} pendingError={pendingError} onOpenAgent={onOpenAgent} />;
  if (section === "stock-agents") {
    return (
      <InventoryOpsStockByAgent
        products={products}
        stateHubs={stateHubs}
        orders={orders}
        waybills={waybills}
        pendingLines={pendingLines}
        discrepancies={discrepancies}
        lookbackDays={lookbackDays}
        criticalDays={criticalDays}
        watchDays={watchDays}
        canManage={canManage}
        onAction={onAction}
        onOpenAgent={onOpenAgent}
        onEditAgent={onEditAgent}
        onViewAgentHistory={onViewAgentHistory}
        showStockIssues={showStockIssues}
      />
    );
  }
  if (section === "state-replenishment") {
    return (
      <InventoryOpsStateReplenishment
        products={products}
        stateHubs={stateHubs}
        orders={orders}
        carts={carts}
        waybills={waybills}
        lookbackDays={lookbackDays}
        canManage={canManage}
        canSeeMoney={canSeeMoney}
        canSeeCustomers={canSeeCustomers}
        onCreateTransfer={onCreateTransfer}
        onOpenOrders={onOpenOrders}
        onOpenAgent={onOpenAgent}
      />
    );
  }
  if (section === "coverage") return <InventoryOpsCoverage {...shared} onOpenTransfers={() => onAction("recommended-transfers")} />;
  if (section === "forecast") return <InventoryOpsRestockForecast {...shared} onOpenTransfers={() => onAction("recommended-transfers")} />;

  return (
    <div className="space-y-5 pb-8 text-gray-900" data-testid="inventory-logistics-operations-page">
      <header className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-950">Inventory &amp; Logistics Operations</h1>
          <p className="mt-1 text-sm text-gray-500">Unified view of inventory, movements, shipments and stock performance.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 shadow-sm">
            <CalendarDays className="h-4 w-4 text-blue-600" /> {weekLabel}
          </div>
          <button type="button" onClick={() => setShowFilters((value) => !value)} className="!min-h-0 inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50">
            <Filter className="h-4 w-4" /> Filters
          </button>
        </div>
      </header>

      {showFilters && (
        <section className="flex flex-col gap-3 rounded-lg border border-blue-100 bg-blue-50/50 p-3 sm:flex-row sm:items-center" aria-label="Operations filters">
          <label className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search product, waybill, carrier or state" className="w-full rounded-lg border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-blue-400" />
          </label>
          <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
            {([['all', 'All operations'], ['risk', 'Stock at risk'], ['transit', 'In transit']] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setRiskFilter(key)} className={`!min-h-0 rounded-md px-3 py-1.5 text-xs font-bold ${riskFilter === key ? "bg-blue-600 text-white" : "text-gray-600 hover:bg-gray-50"}`}>{label}</button>
            ))}
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8" aria-label="Inventory operations summary">
        {metrics.map((metric) => {
          const Icon = metric.icon;
          const iconTone = metric.tone === "rose" ? "bg-rose-50 text-rose-600" : metric.tone === "orange" ? "bg-orange-50 text-orange-600" : metric.tone === "violet" ? "bg-violet-50 text-violet-600" : metric.tone === "emerald" ? "bg-emerald-50 text-emerald-600" : metric.tone === "teal" ? "bg-teal-50 text-teal-600" : "bg-blue-50 text-blue-600";
          return (
            <article key={metric.label} className="min-w-0 rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
              <span className={`mb-3 inline-flex h-9 w-9 items-center justify-center rounded-lg ${iconTone}`}><Icon className="h-5 w-5" /></span>
              <p className="text-[11px] font-semibold leading-4 text-gray-500">{metric.label}</p>
              <strong className="mt-1 block break-words text-xl font-black text-gray-950">{metric.value}</strong>
              <span className="mt-1 block text-[11px] text-gray-400">{metric.helper}</span>
            </article>
          );
        })}
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.05fr_1.15fr_1.25fr]">
        <article className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-bold">Stock Health by Status <span className="font-normal text-gray-400">(Units)</span></h2>
          <div className="mt-5 grid grid-cols-[130px_1fr] items-center gap-4">
            <div className="relative h-28 w-28 rounded-full" style={{ background: model.totalStock > 0 ? `conic-gradient(${donutStops})` : "#e5e7eb" }}>
              <div className="absolute inset-[18px] flex flex-col items-center justify-center rounded-full bg-white">
                <strong className="text-xl">{number(model.totalStock)}</strong><span className="text-[10px] text-gray-400">Total Units</span>
              </div>
            </div>
            <div className="divide-y divide-gray-100">
              {healthRows.map((row) => <div key={row.label} className="flex items-center justify-between gap-3 py-2 text-xs"><span className="flex min-w-0 items-center gap-2"><i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} /><span className="truncate">{row.label} <span className="text-gray-400">({row.helper})</span></span></span><b>{number(row.value)}</b></div>)}
            </div>
          </div>
          <button type="button" onClick={() => onAction("forecast")} className="!min-h-0 mt-4 inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:underline">View full breakdown <ArrowRight className="h-3.5 w-3.5" /></button>
        </article>

        <article className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3"><h2 className="text-sm font-bold">Top Products <span className="font-normal text-gray-400">by Units in Network</span></h2><button type="button" onClick={() => onAction("stock-products")} className="!min-h-0 text-xs font-bold text-blue-600 hover:underline">View all products →</button></div>
          <div className="overflow-x-auto"><table className="w-full min-w-[470px] text-xs"><thead className="bg-gray-50 text-left text-[10px] text-gray-500"><tr><th className="px-4 py-2">PRODUCT</th><th className="px-3 py-2">TOTAL STOCK</th><th className="px-3 py-2">COVER</th><th className="px-3 py-2">STATUS</th></tr></thead><tbody className="divide-y divide-gray-100">{topProducts.length === 0 ? <EmptyRow columns={4} text="No stock products found." /> : topProducts.map((row) => <tr key={row.id}><td className="px-4 py-3 font-semibold">{row.name}</td><td className="px-3 py-3 font-bold">{number(row.totalStock)}</td><td className="px-3 py-3">{Number.isFinite(row.coverDays) ? `${coverText(row.coverDays)} days` : "No recent sales"}</td><td className="px-3 py-3"><StatusPill label={row.status.label} tone={row.status.tone} /></td></tr>)}</tbody></table></div>
        </article>

        <article className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between"><h2 className="text-sm font-bold">Logistics Performance <span className="font-normal text-gray-400">(This Week)</span></h2><button type="button" onClick={() => onAction("reports")} className="!min-h-0 text-xs font-bold text-blue-600 hover:underline">View full performance →</button></div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              ["Shipments", number(model.shipmentsThisWeek.length), "Sent this week"],
              ["Delivered", number(model.receivedThisWeek.length), "Received this week"],
              ["On-time Delivery", `${model.onTime}%`, model.receivedThisWeek.length ? "Within 3 days" : "No completed trips"],
              ["Avg. Pickup Time", "Not captured", "Start capturing pickup"],
              ["Avg. Transit Time", `${model.averageTransitDays.toFixed(1)} Days`, model.receivedThisWeek.length ? "Actual completed trips" : "No completed trips"],
            ].map(([label, value, helper]) => <div key={label} className="min-w-0 rounded-lg border border-gray-100 bg-gray-50 p-3"><span className="text-[10px] font-semibold text-gray-500">{label}</span><strong className="mt-1 block break-words text-base text-gray-950">{value}</strong><small className="mt-1 block text-[10px] text-gray-400">{helper}</small></div>)}
          </div>
        </article>
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
        <div><h2 className="text-sm font-bold">What needs your attention today?</h2><p className="mt-1 text-xs text-gray-400">Recommended actions based on stock levels, demand, shipment status and reconciliation.</p></div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <article className="rounded-lg border border-rose-200 bg-rose-50 p-3"><StatusPill label="Critical" tone="rose" /><h3 className="mt-3 text-sm font-bold">{primaryRisk?.state ?? "No critical state"}</h3><p className="mt-1 text-xs text-gray-600">{primaryProductRisk?.name ?? "Stock coverage is currently healthy"}</p><p className="mt-2 text-xs font-semibold text-rose-700">{primaryRisk ? `${coverText(primaryRisk.coverDays)} days cover left` : "No urgent transfer needed"}</p><button disabled={!canManage || !primaryRisk} data-why={!canManage ? "Your role can't make transfers. Ask the Owner or the Inventory Manager." : "You can't make a transfer here: no hub is short of this product right now."} type="button" onClick={() => onAction("create-transfer")} className="!min-h-0 mt-3 w-full rounded-md border border-rose-200 bg-white px-2 py-1.5 text-xs font-bold text-rose-700 disabled:opacity-40">Create Transfer</button></article>
          <article className="rounded-lg border border-amber-200 bg-amber-50 p-3"><StatusPill label="Internal Transfer" tone="amber" /><h3 className="mt-3 text-sm font-bold">Balance agent stock</h3><p className="mt-1 text-xs text-gray-600">Move stock from stronger coverage to the weakest state hub.</p><p className="mt-2 text-xs font-semibold text-amber-700">{model.criticalStates.length} states need review</p><button disabled={!canManage} type="button" onClick={() => onAction("transfers")} className="!min-h-0 mt-3 w-full rounded-md border border-amber-200 bg-white px-2 py-1.5 text-xs font-bold text-amber-700 disabled:opacity-40">Transfer Now</button></article>
          <article className="rounded-lg border border-orange-200 bg-orange-50 p-3"><StatusPill label="State Replenish" tone="orange" /><h3 className="mt-3 text-sm font-bold">Warehouse → {primaryRisk?.state ?? "State"}</h3><p className="mt-1 text-xs text-gray-600">{model.warehouseStock > 0 ? `${number(model.warehouseStock)} warehouse units available` : "Warehouse stock needs replenishment"}</p><p className="mt-2 text-xs font-semibold text-orange-700">Assign stock and carrier</p><button disabled={!canManage} type="button" onClick={() => onAction("create-waybill")} className="!min-h-0 mt-3 w-full rounded-md border border-orange-200 bg-white px-2 py-1.5 text-xs font-bold text-orange-700 disabled:opacity-40">Assign Carrier</button></article>
          <article className="rounded-lg border border-rose-200 bg-rose-50 p-3"><StatusPill label="Delayed Shipment" tone="rose" /><h3 className="mt-3 text-sm font-bold">{primaryDelayed?.id ?? "No delayed shipment"}</h3><p className="mt-1 text-xs text-gray-600">{primaryDelayed ? `${primaryDelayed.carrier} · ${primaryDelayed.to}` : "All active shipments are within target"}</p><p className="mt-2 text-xs font-semibold text-rose-700">{primaryDelayed ? `Sent ${primaryDelayed.dateSent}` : "No overdue route"}</p><button type="button" onClick={() => onAction("shipments")} className="!min-h-0 mt-3 w-full rounded-md border border-rose-200 bg-white px-2 py-1.5 text-xs font-bold text-rose-700">Review Shipment</button></article>
          <article className="rounded-lg border border-violet-200 bg-violet-50 p-3"><StatusPill label="Discrepancy" tone="violet" /><h3 className="mt-3 text-sm font-bold">{primaryDiscrepancy?.agentName ?? "No open discrepancy"}</h3><p className="mt-1 text-xs text-gray-600">{primaryDiscrepancy?.productName ?? "Counts reconcile correctly"}</p><p className="mt-2 text-xs font-semibold text-violet-700">{primaryDiscrepancy ? `${Math.abs(primaryDiscrepancy.variance)} units difference` : "No missing units"}</p><button type="button" onClick={() => onAction("discrepancies")} className="!min-h-0 mt-3 w-full rounded-md border border-violet-200 bg-white px-2 py-1.5 text-xs font-bold text-violet-700">Resolve</button></article>
          <button type="button" onClick={() => onAction("alerts")} className="!min-h-0 flex min-h-[190px] flex-col items-center justify-center rounded-lg border border-dashed border-blue-300 bg-blue-50/40 p-3 text-center text-sm font-bold text-blue-700"><AlertTriangle className="mb-3 h-6 w-6" />View all alerts<span className="mt-2 text-xs font-normal text-blue-500">See all inventory and logistics alerts</span><ArrowRight className="mt-3 h-5 w-5" /></button>
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <article className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm"><div className="flex items-center justify-between border-b border-gray-100 px-4 py-3"><h2 className="text-sm font-bold">Low Stock States</h2><button type="button" onClick={() => onAction("stock-states")} className="!min-h-0 text-xs font-bold text-blue-600">View all states →</button></div><div className="overflow-x-auto"><table className="w-full min-w-[470px] text-xs"><thead className="bg-gray-50 text-left text-[10px] text-gray-500"><tr><th className="px-4 py-2">STATE</th><th className="px-3 py-2">PRODUCTS AT RISK</th><th className="px-3 py-2">DAYS COVER</th><th className="px-3 py-2">STATUS</th></tr></thead><tbody className="divide-y divide-gray-100">{visibleStates.length === 0 ? <EmptyRow columns={4} text="No state hubs have stock data yet." /> : visibleStates.map((row) => <tr key={row.state}><td className="px-4 py-3"><span className="inline-flex items-center gap-1.5 font-semibold"><MapPin className="h-3.5 w-3.5 text-gray-400" />{row.state}</span></td><td className="px-3 py-3">{row.risks.length}</td><td className="px-3 py-3">{Number.isFinite(row.coverDays) ? coverText(row.coverDays) : "-"}</td><td className="px-3 py-3"><StatusPill label={row.status.label} tone={row.status.tone} /></td></tr>)}</tbody></table></div></article>

        <article className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm"><div className="flex items-center justify-between border-b border-gray-100 px-4 py-3"><h2 className="text-sm font-bold">Recent Transfers</h2><button type="button" onClick={() => onAction("transfers")} className="!min-h-0 text-xs font-bold text-blue-600">View all transfers →</button></div><div className="overflow-x-auto"><table className="w-full min-w-[500px] text-xs"><thead className="bg-gray-50 text-left text-[10px] text-gray-500"><tr><th className="px-4 py-2">TRANSFER ID</th><th className="px-3 py-2">FROM</th><th className="px-3 py-2">TO</th><th className="px-3 py-2">UNITS</th><th className="px-3 py-2">STATUS</th></tr></thead><tbody className="divide-y divide-gray-100">{visibleWaybills.length === 0 ? <EmptyRow columns={5} text="No transfers recorded yet." /> : visibleWaybills.map((row) => <tr key={row.id}><td className="px-4 py-3 font-bold text-blue-600">{row.id}</td><td className="px-3 py-3">{row.from}</td><td className="px-3 py-3">{row.to}</td><td className="px-3 py-3 font-semibold">{number(row.quantity)}</td><td className="px-3 py-3"><StatusPill label={row.status} tone={normalized(row.status) === "received" ? "emerald" : normalized(row.status) === "in transit" ? "blue" : "gray"} /></td></tr>)}</tbody></table></div></article>

        <article className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm"><div className="flex items-center justify-between border-b border-gray-100 px-4 py-3"><h2 className="text-sm font-bold">Active Shipments</h2><button type="button" onClick={() => onAction("shipments")} className="!min-h-0 text-xs font-bold text-blue-600">View all shipments →</button></div><div className="overflow-x-auto"><table className="w-full min-w-[500px] text-xs"><thead className="bg-gray-50 text-left text-[10px] text-gray-500"><tr><th className="px-4 py-2">WAYBILL</th><th className="px-3 py-2">CARRIER</th><th className="px-3 py-2">ROUTE</th><th className="px-3 py-2">TARGET</th><th className="px-3 py-2">STATUS</th></tr></thead><tbody className="divide-y divide-gray-100">{model.inTransit.length === 0 ? <EmptyRow columns={5} text="No shipments are currently in transit." /> : model.inTransit.slice(0, 5).map((row) => { const sent = validDate(row.dateSent); const target = sent ? new Date(sent.getTime() + 3 * 86_400_000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) : "-"; return <tr key={row.id}><td className="px-4 py-3 font-bold text-blue-600">{row.id}</td><td className="px-3 py-3">{row.carrier || "Unassigned"}</td><td className="px-3 py-3">{row.from} → {row.to}</td><td className="px-3 py-3">{target}</td><td className="px-3 py-3"><StatusPill label="In Transit" tone="blue" /></td></tr>; })}</tbody></table></div></article>
      </section>

      <section className="rounded-lg border border-blue-100 bg-blue-50/40 p-4 shadow-sm">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0 flex-1"><h2 className="text-sm font-bold">Operations Workflow <span className="font-normal text-gray-500">(End-to-End)</span></h2><div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5 xl:grid-cols-9">{WORKFLOW_STEPS.map(({ label, icon: Icon }, index) => <div key={label} className="relative flex min-w-0 flex-col items-center text-center"><span className="flex h-9 w-9 items-center justify-center rounded-lg border border-blue-100 bg-white text-blue-700"><Icon className="h-4 w-4" /></span><span className="mt-2 text-[10px] font-bold leading-4 text-gray-700">{label}</span>{index < WORKFLOW_STEPS.length - 1 && <ArrowRight className="absolute -right-2 top-3 hidden h-3 w-3 text-blue-300 xl:block" />}</div>)}</div></div>
          <div className="border-t border-blue-100 pt-4 text-xs text-gray-500 xl:w-48 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0"><p>Data uses live operational records and updates as movements are completed.</p><button type="button" onClick={() => onAction("reports")} className="!min-h-0 mt-3 inline-flex items-center gap-1 font-bold text-blue-600">Learn about workflow <ArrowRight className="h-3.5 w-3.5" /></button></div>
        </div>
      </section>
    </div>
  );
}
