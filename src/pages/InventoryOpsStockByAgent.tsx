// Stock by Agent - what each agent hub is holding and its operational coverage.
import { Fragment, useEffect, useMemo, useState } from "react";
import { stockCheckApi, type ScOpenIssue } from "../lib/api";
import CopiedReview from "./stock-check/CopiedReview";
import { AlertTriangle, ArrowLeftRight, Boxes, CalendarDays, ClipboardCheck, Download, History, MessageCircle, PackageSearch, Search, Truck, UserCog, UserRound } from "lucide-react";
import type { InventoryOperationsAction, OpsDiscrepancy, OpsOrder, OpsProduct, OpsStateHub, OpsWaybill } from "./InventoryLogisticsOperationsPage";
import type { PendingDeductionLine } from "./product-availability-model";
import { CLOSED_ORDER_STATES, awaitingCloseByLocation, downloadCsv, inventoryLinesForOrder, isInTransitWaybill, isInsideWindow, norm, num, orderEventDate, statusFor, statusTone, waybillInventoryLines, type StockStatus } from "./inventory-ops-model";

const NO_PENDING: PendingDeductionLine[] = [];

type Props = {
  products: OpsProduct[];
  stateHubs: OpsStateHub[];
  orders: OpsOrder[];
  waybills: OpsWaybill[];
  /** Delivered lines awaiting the Inventory Officer - already promised stock. */
  pendingLines?: PendingDeductionLine[];
  discrepancies: OpsDiscrepancy[];
  lookbackDays: number;
  criticalDays: number;
  watchDays: number;
  canManage: boolean;
  onAction: (action: InventoryOperationsAction) => void;
  onOpenAgent?: (agentId: string) => void;
  onEditAgent?: (agentId: string) => void;
  onViewAgentHistory?: (agentId: string) => void;
  /** Owner, Admin, Manager: items the Daily Stock Check found off, on each agent. */
  showStockIssues?: boolean;
};

type AgentRow = {
  key: string;
  agentId: string;
  locationId: string;
  name: string;
  phone: string;
  state: string;
  city: string;
  active: boolean;
  joinedAt: string;
  lastCountAt: string;
  productCount: number;
  total: number;
  reserved: number;
  /** Delivered, not yet closed by the Inventory Officer. On the shelf, already gone. */
  awaitingClose: number;
  available: number;
  /** Units promised beyond what is on the shelf. */
  short: number;
  inTransit: number;
  dailySales: number;
  coverDays: number;
  status: StockStatus;
  lines: Array<{ name: string; units: number }>;
};

export default function InventoryOpsStockByAgent({
  products, stateHubs, orders, waybills, pendingLines = NO_PENDING, discrepancies, lookbackDays, criticalDays, watchDays,
  canManage, onAction, onOpenAgent, onEditAgent, onViewAgentHistory, showStockIssues = false
}: Props) {
  // Daily Stock Check: items still off per hub (Bright, 8 Dec 2026). Stays until
  // the system stock is corrected - the server compares the last count with stock now.
  const [issues, setIssues] = useState<Map<string, ScOpenIssue>>(new Map());
  const [issuesError, setIssuesError] = useState("");
  const [issuesOnly, setIssuesOnly] = useState(false);
  useEffect(() => {
    if (!showStockIssues) return;
    let cancelled = false;
    stockCheckApi.openIssues()
      .then((r) => { if (!cancelled) { setIssues(new Map(r.issues.map((i) => [i.locationId, i]))); setIssuesError(""); } })
      .catch((e: any) => { if (!cancelled) setIssuesError(e?.message ?? "Could not load the stock check results."); });
    return () => { cancelled = true; };
  }, [showStockIssues, stateHubs]);
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [lowOnly, setLowOnly] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [windowDays, setWindowDays] = useState(lookbackDays);

  const rows = useMemo<AgentRow[]>(() => {
    const nameById = new Map(products.map((product) => [product.id, product.name]));
    const allowedIds = categoryFilter === "all"
      ? null
      : new Set(products.filter((product) => (product.category ?? "Uncategorised") === categoryFilter).map((product) => product.id));
    const hubCountByAgent = new Map<string, number>();
    for (const hub of stateHubs) {
      if (hub.agentId) hubCountByAgent.set(hub.agentId, (hubCountByAgent.get(hub.agentId) ?? 0) + 1);
    }

    const awaitingByLocation = awaitingCloseByLocation(pendingLines);
    const openByAgent = new Map<string, number>();
    // Same open units per product, so a hub full of one product can't hide a
    // shortage of another.
    const openByAgentProduct = new Map<string, Map<string, number>>();
    const deliveredByAgent = new Map<string, number>();
    for (const order of orders) {
      if (!order.assignedAgentId) continue;
      const assignmentKey = order.assignedAgentLocationId || order.assignedAgentId;
      const orderLines = inventoryLinesForOrder(order).filter((line) => !allowedIds || allowedIds.has(line.productId));
      const units = orderLines.reduce((sum, line) => sum + line.quantity, 0);
      if (units <= 0) continue;
      const orderStatus = norm(order.status);
      if (orderStatus === "delivered" && isInsideWindow(orderEventDate(order), windowDays)) {
        deliveredByAgent.set(assignmentKey, (deliveredByAgent.get(assignmentKey) ?? 0) + units);
      } else if (!CLOSED_ORDER_STATES.has(orderStatus)) {
        openByAgent.set(assignmentKey, (openByAgent.get(assignmentKey) ?? 0) + units);
        const byProduct = openByAgentProduct.get(assignmentKey) ?? new Map<string, number>();
        for (const line of orderLines) byProduct.set(line.productId, (byProduct.get(line.productId) ?? 0) + line.quantity);
        openByAgentProduct.set(assignmentKey, byProduct);
      }
    }
    const transitByAgent = new Map<string, number>();
    for (const waybill of waybills) {
      if (!isInTransitWaybill(waybill)) continue;
      const to = waybill.toAgentLocationId || waybill.toAgentId || norm(waybill.toAgentName || waybill.to);
      if (!to) continue;
      const units = waybillInventoryLines(waybill)
        .filter((item) => !allowedIds || (!!item.productId && allowedIds.has(item.productId)))
        .reduce((sum, item) => sum + item.quantity, 0);
      if (units <= 0) continue;
      transitByAgent.set(to, (transitByAgent.get(to) ?? 0) + units);
    }

    return stateHubs.map((hub) => {
      const visibleStocks = hub.stocks.filter((stock) => !allowedIds || allowedIds.has(stock.productId));
      const total = visibleStocks.reduce((sum, stock) => sum + Math.max(0, stock.quantity), 0);
      const agentKey = hub.agentId || "";
      const assignmentKey = hub.locationId || agentKey;
      // Older orders may only carry the agent ID. It is safe to attach those
      // reservations to a hub only when that agent has exactly one location;
      // otherwise guessing a location would make the wrong stock look held.
      const agentFallback = agentKey && hubCountByAgent.get(agentKey) === 1 ? agentKey : "";
      const reserved = (assignmentKey ? openByAgent.get(assignmentKey) ?? 0 : 0)
        + (agentFallback && agentFallback !== assignmentKey ? openByAgent.get(agentFallback) ?? 0 : 0);
      // Delivered orders the officer hasn't closed are still in `total` but are
      // already out the door - the backend refuses deliveries against them.
      const awaitingByProduct = new Map(Array.from(awaitingByLocation.get(hub.locationId ?? "") ?? [])
        .filter(([productId]) => !allowedIds || allowedIds.has(productId)));
      const awaitingClose = Array.from(awaitingByProduct.values()).reduce((sum, units) => sum + units, 0);
      const available = Math.max(0, total - reserved - awaitingClose);
      const openByProduct = new Map<string, number>();
      for (const key of [assignmentKey, agentFallback && agentFallback !== assignmentKey ? agentFallback : ""]) {
        for (const [productId, units] of (key ? openByAgentProduct.get(key) : undefined) ?? []) {
          openByProduct.set(productId, (openByProduct.get(productId) ?? 0) + units);
        }
      }
      const shelfByProduct = new Map<string, number>();
      for (const stock of visibleStocks) shelfByProduct.set(stock.productId, (shelfByProduct.get(stock.productId) ?? 0) + Math.max(0, stock.quantity));
      let short = 0;
      for (const productId of new Set([...openByProduct.keys(), ...awaitingByProduct.keys()])) {
        short += Math.max(0, (openByProduct.get(productId) ?? 0) + (awaitingByProduct.get(productId) ?? 0) - (shelfByProduct.get(productId) ?? 0));
      }
      const deliveredUnits = (assignmentKey ? deliveredByAgent.get(assignmentKey) ?? 0 : 0)
        + (agentFallback && agentFallback !== assignmentKey ? deliveredByAgent.get(agentFallback) ?? 0 : 0);
      const dailySales = deliveredUnits / Math.max(1, windowDays);
      const coverDays = dailySales > 0 ? available / dailySales : Number.POSITIVE_INFINITY;
      const lines = visibleStocks
        .filter((stock) => stock.quantity > 0)
        .map((stock) => ({ name: nameById.get(stock.productId) ?? stock.productId, units: Math.max(0, stock.quantity) }))
        .sort((a, b) => b.units - a.units);
      const status: StockStatus = short > 0 ? "Critical"
        : statusFor(coverDays, dailySales > 0, criticalDays, watchDays);
      const transitKey = hub.locationId || agentKey || norm(hub.agentName);
      const incoming = (transitByAgent.get(transitKey) ?? 0)
        + (agentFallback && agentFallback !== transitKey ? transitByAgent.get(agentFallback) ?? 0 : 0);
      return {
        key: hub.locationId ?? `${hub.agentId ?? hub.agentName}::${hub.state}::${hub.city ?? ""}`,
        agentId: hub.agentId ?? "",
        locationId: hub.locationId ?? "",
        name: hub.agentName,
        phone: hub.agentPhone ?? "",
        state: hub.state,
        city: hub.city ?? "",
        active: hub.active !== false,
        joinedAt: hub.joinedAt ?? "",
        lastCountAt: hub.lastCountAt ?? "",
        productCount: lines.length,
        total, reserved, awaitingClose, available, short,
        inTransit: incoming || transitByAgent.get(norm(hub.agentName)) || 0,
        dailySales,
        coverDays,
        status, lines
      };
    }).sort((a, b) => b.total - a.total);
  }, [products, stateHubs, orders, waybills, pendingLines, windowDays, criticalDays, watchDays, categoryFilter]);

  const states = Array.from(new Set(rows.map((row) => row.state))).sort();
  const categories = Array.from(new Set(products.map((product) => product.category ?? "Uncategorised"))).sort();
  const visible = rows.filter((row) => {
    const needle = search.trim().toLowerCase();
    if (needle && !`${row.name} ${row.state} ${row.city}`.toLowerCase().includes(needle)) return false;
    if (stateFilter !== "all" && row.state !== stateFilter) return false;
    if (statusFilter !== "all" && row.status !== statusFilter) return false;
    if (lowOnly && row.status !== "Critical" && row.status !== "Restock Soon") return false;
    if (issuesOnly && !issues.has(row.locationId)) return false;
    return true;
  });
  const selected = rows.find((row) => row.key === selectedKey) ?? null;
  const selectedIssue = selected ? issues.get(selected.locationId) ?? null : null;
  const issueRows = rows.filter((row) => issues.has(row.locationId));
  const whenChecked = (iso: string) => new Date(iso).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" });

  const displayDate = (value: string) => {
    const date = value ? new Date(value) : null;
    return date && Number.isFinite(date.getTime())
      ? date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
      : "Never";
  };
  const nextCountDate = (value: string) => {
    const date = value ? new Date(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return "Start a stock count";
    date.setDate(date.getDate() + 7);
    return displayDate(date.toISOString());
  };
  const messageSelectedAgent = () => {
    if (!selected?.phone) return;
    const raw = selected.phone.replace(/\D/g, "");
    const phone = raw.startsWith("0") ? `234${raw.slice(1)}` : raw;
    window.open(`https://wa.me/${phone}`, "_blank", "noopener,noreferrer");
  };

  const totals = rows.reduce((acc, row) => ({
    agents: acc.agents + 1,
    units: acc.units + row.total,
    transit: acc.transit + row.inTransit
  }), { agents: 0, units: 0, transit: 0 });
  const openDiscrepancies = discrepancies.filter((row) => norm(row.status) !== "resolved").length;

  const card = (label: string, value: string, foot: string, Icon: typeof Boxes, tint: string) => (
    <article className="rounded-xl border border-gray-200 bg-white px-4 py-4">
      <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${tint}`}><Icon className="h-4 w-4" /></span>
      <span className="mt-2 block text-[11px] text-gray-400">{label}</span>
      <strong className="block text-2xl font-black leading-tight text-gray-900">{value}</strong>
      <span className="block text-[11px] text-gray-400">{foot}</span>
    </article>
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="m-0 text-2xl font-bold text-gray-950">Stock by Agent</h1>
        <p className="m-0 mt-0.5 text-sm text-gray-500">Exact assigned reservations and {windowDays}-day delivered demand by agent hub.</p></div>
        <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700"><CalendarDays className="h-4 w-4 text-blue-600" /><select className="!min-h-0 border-0 bg-transparent p-0 outline-none" value={windowDays} onChange={(event) => setWindowDays(Number(event.target.value))}><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option></select></label>
        <button className="!min-h-0 inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700"
          onClick={() => downloadCsv("stock-by-agent.csv", visible.map((row) => ({ Agent: row.name, State: row.state, Area: row.city, Products: row.productCount, Stock: row.total, Available: row.available, Reserved: row.reserved, "Delivered, awaiting close": row.awaitingClose, Short: row.short, "In transit": row.inTransit, "Daily sales": Math.round(row.dailySales * 10) / 10, "Days cover": Number.isFinite(row.coverDays) ? Math.round(row.coverDays * 10) / 10 : "-", Status: row.status })))}>
          <Download className="h-4 w-4" /> Export
        </button>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {card("Total Agent Hubs", num(totals.agents), "Holding stock", UserRound, "bg-indigo-50 text-indigo-600")}
        {card("Total Stock (Units)", num(totals.units), "With all agents", Boxes, "bg-emerald-50 text-emerald-600")}
        {card("Incoming to Agents", num(totals.transit), "Units in transit", Truck, "bg-amber-50 text-amber-600")}
        {card("Discrepancies", num(openDiscrepancies), "Agents with issues", AlertTriangle, "bg-rose-50 text-rose-600")}
      </section>

      {showStockIssues && <CopiedReview />}
      {showStockIssues && issuesError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">Could not load the Daily Stock Check results: {issuesError}. Reload the page to try again.</div>
      )}
      {showStockIssues && issueRows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
            <div className="min-w-0 text-sm">
              <b className="text-rose-800">Stock check: {issueRows.length} agent{issueRows.length === 1 ? "" : "s"} with items off</b>
              <span className="block text-rose-700">The last count does not match the system. Click an agent to see each item. It stays here until the stock is corrected.</span>
            </div>
          </div>
          <button type="button" onClick={() => setIssuesOnly((v) => !v)}
            className={`!min-h-0 rounded-lg px-3 py-2 text-sm font-bold ${issuesOnly ? "bg-rose-600 text-white" : "border border-rose-300 bg-white text-rose-700 hover:bg-rose-100"}`}>
            {issuesOnly ? "Show all agents" : "Show only these"}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3">
            <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-gray-400" />
              <input className="!min-h-0 w-full border-0 p-0 text-sm outline-none" placeholder="Search agent name, state..."
                value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <select className="!min-h-0 rounded-lg border border-gray-200 px-3 py-2 text-sm" value={stateFilter} onChange={(event) => setStateFilter(event.target.value)}>
              <option value="all">All States</option>
              {states.map((state) => <option key={state} value={state}>{state}</option>)}
            </select>
            <select className="!min-h-0 rounded-lg border border-gray-200 px-3 py-2 text-sm" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              <option value="all">All Categories</option>{categories.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <select className="!min-h-0 rounded-lg border border-gray-200 px-3 py-2 text-sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All Status</option><option>Healthy</option><option>Watch</option><option>Restock Soon</option><option>Critical</option><option>No Data</option>
            </select>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-gray-600">
              <input type="checkbox" className="!min-h-0 h-4 w-4 accent-[#1F8FE0]" checked={lowOnly} onChange={(event) => setLowOnly(event.target.checked)} />
              Low stock only
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
                  <th className="px-4 py-3">Agent / Contact</th>
                  <th className="px-3 py-3">State / Area</th>
                  <th className="px-3 py-3 text-right">Products</th>
                  <th className="px-3 py-3 text-right">Total stock</th>
                  <th className="px-3 py-3 text-right">Available</th>
                  <th className="px-3 py-3 text-right">Reserved</th>
                  <th className="px-3 py-3 text-right" title="Marked Delivered, waiting for the Inventory Officer to close the stock">Awaiting close</th>
                  <th className="px-3 py-3 text-right">In transit</th>
                  <th className="px-3 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr><td colSpan={9} className="px-4 py-10 text-center text-sm italic text-gray-400">No agent matches those filters.</td></tr>
                ) : visible.map((row) => (
                  <tr key={row.key} className={`cursor-pointer border-b border-gray-50 ${selectedKey === row.key ? "bg-blue-50/40" : ""}`}
                    onClick={() => setSelectedKey(selectedKey === row.key ? null : row.key)}>
                    <td className="px-4 py-3">
                      <span className="block font-bold text-gray-900">{row.name}</span>
                      <span className="block text-[11px] text-gray-400">{row.phone || "No phone on file"}</span>
                      {issues.has(row.locationId) && (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                          <AlertTriangle className="h-3 w-3" />{issues.get(row.locationId)!.items.length} item{issues.get(row.locationId)!.items.length === 1 ? "" : "s"} off in stock check
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <span className="block text-gray-700">{row.state}</span>
                      <span className="block text-[11px] text-gray-400">{row.city || "-"}</span>
                    </td>
                    <td className="px-3 py-3 text-right text-gray-700">{row.productCount}</td>
                    <td className="px-3 py-3 text-right font-bold text-gray-900">{num(row.total)}</td>
                    <td className="px-3 py-3 text-right font-semibold text-emerald-700">
                      {row.short > 0 ? <span className="text-rose-600">Short {num(row.short)}</span> : num(row.available)}
                    </td>
                    <td className="px-3 py-3 text-right text-orange-600">{num(row.reserved)}</td>
                    <td className="px-3 py-3 text-right text-rose-600">{num(row.awaitingClose)}</td>
                    <td className="px-3 py-3 text-right text-violet-700">{num(row.inTransit)}</td>
                    <td className="px-3 py-3"><span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${statusTone(row.status)}`}>{row.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="m-0 border-t border-gray-100 px-4 py-3 text-xs text-gray-400">
            Showing {visible.length} of {rows.length} agent hubs · Reserved includes only orders explicitly assigned to that agent. Awaiting close is stock already delivered that the Inventory Officer hasn't deducted yet. Unassigned state demand stays at state/network level.
          </p>
        </section>

        <aside className="h-fit space-y-4">
          {selected ? (
            <>
              {selectedIssue && (
                <section className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                  <h2 className="m-0 flex items-center gap-1.5 text-sm font-bold text-rose-800"><AlertTriangle className="h-4 w-4" />Stock check: {selectedIssue.items.length} item{selectedIssue.items.length === 1 ? "" : "s"} off</h2>
                  <p className="m-0 mt-1 text-xs text-rose-700">Counted {whenChecked(selectedIssue.checkedAt)}{selectedIssue.checkedBy ? ` by ${selectedIssue.checkedBy}` : ""}.</p>
                  <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 text-xs">
                    <span className="py-1 font-semibold text-rose-700">Product</span><span className="py-1 text-right font-semibold text-rose-700">Counted</span><span className="py-1 text-right font-semibold text-rose-700">System</span><span className="py-1 text-right font-semibold text-rose-700">Diff</span>
                    {selectedIssue.items.map((item) => (
                      <Fragment key={item.productId}>
                        <span className="border-t border-rose-100 py-1.5 font-semibold text-gray-900">{item.productName}</span>
                        <span className="border-t border-rose-100 py-1.5 text-right tabular-nums text-gray-900">{num(item.counted)}</span>
                        <span className="border-t border-rose-100 py-1.5 text-right tabular-nums text-gray-900">{num(item.system)}</span>
                        <span className="border-t border-rose-100 py-1.5 text-right font-bold tabular-nums text-rose-700">{item.counted - item.system > 0 ? "+" : "−"}{num(Math.abs(item.counted - item.system))}</span>
                      </Fragment>
                    ))}
                  </div>
                  <p className="m-0 mt-2 text-[11px] text-rose-700">Stays here until the system stock is corrected. Only Owner, Admin and Manager see this.</p>
                </section>
              )}
              <section className="rounded-xl border border-gray-200 bg-white p-4">
                <h2 className="m-0 text-sm font-bold text-gray-900">Agent Summary</h2>
                <dl className="mt-3 space-y-2 text-sm">
                  {([
                    ["Agent Name", selected.name],
                    ["State / Area", `${selected.state}${selected.city ? ` · ${selected.city}` : ""}`],
                    ["Phone", selected.phone || "Not on file"],
                    ["Status", selected.active ? "Active" : "Inactive"],
                    ["Joined on", displayDate(selected.joinedAt)],
                    ["Products held", String(selected.productCount)],
                    ["Total stock", num(selected.total)],
                    ["Reserved (open orders)", num(selected.reserved)],
                    ["Delivered, awaiting close", num(selected.awaitingClose)],
                    [selected.short > 0 ? "Short" : "Available", num(selected.short > 0 ? selected.short : selected.available)],
                    ["Avg. daily sales", `${Math.round(selected.dailySales * 10) / 10}`],
                    ["Days cover", Number.isFinite(selected.coverDays) ? `${Math.round(selected.coverDays * 10) / 10} days` : "No recent assigned sales"],
                  ] as Array<[string, string]>).map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-3 border-b border-gray-50 pb-1.5">
                      <dt className="shrink-0 text-gray-500">{label}</dt>
                      <dd className="m-0 min-w-0 truncate text-right font-bold text-gray-900">{value}</dd>
                    </div>
                  ))}
                </dl>
                {selected.agentId && onOpenAgent ? (
                  <button type="button" className="!min-h-0 mt-3 w-full rounded-lg border border-blue-200 px-3 py-2 text-sm font-bold text-blue-700 hover:bg-blue-50" onClick={() => onOpenAgent(selected.agentId)}>
                    View agent profile
                  </button>
                ) : null}
              </section>
              <section className="rounded-xl border border-gray-200 bg-white p-4">
                <h2 className="m-0 text-sm font-bold text-gray-900">Stock Count Schedule</h2>
                <dl className="mt-3 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-3"><dt className="text-gray-500">Last stock count</dt><dd className="m-0 text-right font-bold text-gray-900">{displayDate(selected.lastCountAt)}</dd></div>
                  <div className="flex items-center justify-between gap-3"><dt className="text-gray-500">Next count due</dt><dd className="m-0 text-right font-bold text-gray-900">{nextCountDate(selected.lastCountAt)}</dd></div>
                </dl>
              </section>
              <section className="rounded-xl border border-gray-200 bg-white p-4">
                {/* ⚠️ NO SILENT CAP. This showed the first 8 products with nothing
                    to say more existed, so an agent holding 12 lines looked like
                    an agent holding 8 - part of "very difficult to find what we
                    are looking for". The list scrolls instead, and the heading
                    carries the real count. */}
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="m-0 text-sm font-bold text-gray-900">Stock by Product</h2>
                  <span className="text-xs text-gray-500">{selected.lines.length} line{selected.lines.length === 1 ? "" : "s"} · {selected.state}</span>
                </div>
                {selected.lines.length === 0 ? (
                  <p className="m-0 mt-2 text-xs italic text-gray-400">This hub is holding nothing.</p>
                ) : (
                  <ul className="m-0 mt-3 max-h-72 list-none space-y-2 overflow-y-auto p-0 pr-1">
                    {selected.lines.map((line) => (
                      <li key={line.name} className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate text-gray-700">{line.name}</span>
                        <span className="shrink-0 font-bold text-gray-900">{num(line.units)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="rounded-xl border border-gray-200 bg-white p-4">
                <h2 className="m-0 text-sm font-bold text-gray-900">Quick Actions</h2>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {([
                    ["Transfer Stock", ArrowLeftRight, () => onAction("create-transfer"), canManage],
                    ["Request Stock", PackageSearch, () => onAction("recommended-transfers"), canManage],
                    ["Stock Count", ClipboardCheck, () => onAction("create-count"), canManage],
                    ["View History", History, () => selected.agentId && onViewAgentHistory ? onViewAgentHistory(selected.agentId) : onAction("movements"), true],
                    ["Update Info", UserCog, () => selected.agentId && onEditAgent?.(selected.agentId), canManage && Boolean(selected.agentId && onEditAgent)],
                    ["Message Agent", MessageCircle, messageSelectedAgent, Boolean(selected.phone)],
                  ] as Array<[string, typeof ArrowLeftRight, () => void, boolean]>).map(([label, Icon, action, enabled]) => (
                    <button key={label} type="button" disabled={!enabled} onClick={action}
                      className="!min-h-0 flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-lg border border-gray-200 px-2 py-2 text-center text-xs font-bold text-gray-700 hover:border-blue-200 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40">
                      <Icon className="h-4 w-4 text-blue-600" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          ) : (
            <section className="rounded-xl border border-dashed border-gray-200 bg-white p-6 text-center">
              <p className="m-0 text-sm text-gray-400">Pick an agent to see what they are holding.</p>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
