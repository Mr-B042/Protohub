/**
 * Notifications page (Bright, 24 Dec 2026: "add a search bar and upgrade this
 * to modern design"). Same features as before (period, dates, product, week
 * arrows, All / Unread, delete read, mark all read, details, open, pages),
 * plus: search, kinds with counts, summary tiles, rows grouped by day, a
 * toolbar that stays on screen while scrolling, and "/" to jump to search.
 *
 * The parent passes the notifications ALREADY cut to the period and product.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowRight, Bell, BellRing, CheckCheck, ChevronDown, Package, Search, ShoppingBag,
  ShoppingCart, Sparkles, Trash2, Wallet, X
} from "lucide-react";
import { topLine, verticalScroller } from "./SmartSticky";

export type NotificationItem = {
  id: string;
  type: string;
  message: string;
  read: boolean;
  createdAt: string;
  productId?: string;
  title?: string;
  orderId?: string;
};

// "alerts" = stock + money + needs a look (the Alerts tile); not a chip of its own.
type Kind = "all" | "alerts" | "orders" | "carts" | "stock" | "money" | "attention" | "other";

const KIND_LABEL: Record<Kind, string> = {
  all: "All", alerts: "Alerts", orders: "Orders", carts: "Carts", stock: "Stock", money: "Money", attention: "Needs a look", other: "Other"
};

const KIND_STYLE: Record<Exclude<Kind, "all" | "alerts">, { icon: typeof Bell; tile: string; chip: string }> = {
  orders: { icon: ShoppingBag, tile: "bg-blue-100 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300", chip: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  carts: { icon: ShoppingCart, tile: "bg-violet-100 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300", chip: "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" },
  stock: { icon: Package, tile: "bg-amber-100 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300", chip: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  money: { icon: Wallet, tile: "bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300", chip: "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  attention: { icon: AlertTriangle, tile: "bg-orange-100 text-orange-600 dark:bg-orange-500/15 dark:text-orange-300", chip: "bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300" },
  other: { icon: Bell, tile: "bg-gray-100 text-gray-500 dark:bg-slate-700/60 dark:text-slate-300", chip: "bg-gray-100 text-gray-600 dark:bg-slate-700/60 dark:text-slate-300" }
};

/** Which kind a notification is, from its type and title. */
export function notificationKind(n: Pick<NotificationItem, "type" | "title" | "message">): Exclude<Kind, "all" | "alerts"> {
  const title = `${n.title ?? ""}`;
  if (/cart/i.test(title)) return "carts";
  if (n.type.startsWith("order_")) return "orders";
  if (n.type === "low_stock" || /stock/i.test(title)) return "stock";
  if (n.type === "remittance_overdue" || /remit|payment|fund|cash|wallet|spend/i.test(title)) return "money";
  if (n.type === "needs_attention") return "attention";
  return "other";
}

const PER_PAGE = 25;

const dayKeyOf = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dayLabel = (key: string) => {
  if (!key) return "Earlier";
  const today = dayKeyOf(new Date().toISOString());
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (key === today) return "Today";
  if (key === dayKeyOf(y.toISOString())) return "Yesterday";
  const [yy, mm, dd] = key.split("-").map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", year: yy === new Date().getFullYear() ? undefined : "numeric" });
};
const timeAgo = (value: string) => {
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr${hr === 1 ? "" : "s"} ago`;
  const days = Math.floor(hr / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
};

/** Text with the search words picked out. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0 || !text) return <>{text}</>;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  return <>{parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="rounded bg-yellow-200/80 px-0.5 text-inherit dark:bg-yellow-400/30">{part}</mark> : <Fragment key={i}>{part}</Fragment>))}</>;
}

export default function NotificationsCenter(props: {
  notifications: NotificationItem[];
  filter: "All" | "Unread";
  onFilterChange: (filter: "All" | "Unread") => void;
  page: number;
  onPageChange: (page: number) => void;
  expandedId: string | null;
  onExpandedChange: (id: string | null) => void;
  productName: (productId: string) => string | undefined;
  formatMoment: (value: string) => string;
  onOpen: (n: NotificationItem) => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onDeleteRead: () => void;
  /** Period pills, date range, product filter and week arrows. */
  periodControls: ReactNode;
  /** Wording of the open button in a row's details (App.tsx keeps it, for the live-page guard). */
  openLabel: string;
}) {
  const { notifications, filter, page, expandedId } = props;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [barTop, setBarTop] = useState(0);
  const [stuck, setStuck] = useState(false);

  // "/" jumps to the search box (not while typing somewhere else).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (event.key === "/" && !typing) { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === "Escape" && target === searchRef.current) { setQuery(""); searchRef.current?.blur(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The toolbar stays under the app's top bar while the list scrolls (measured, banners move it).
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const scroller = verticalScroller(bar);
    const target: HTMLElement | Window = scroller ?? window;
    const measure = () => {
      const line = topLine(scroller);
      const offset = scroller ? line - scroller.getBoundingClientRect().top : line;
      setBarTop(Math.max(0, Math.round(offset)));
      setStuck(bar.getBoundingClientRect().top <= line + 1 && (scroller ? scroller.scrollTop : window.scrollY) > 0);
    };
    measure();
    target.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => { target.removeEventListener("scroll", measure); window.removeEventListener("resize", measure); };
  }, []);

  const words = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const withKind = useMemo(() => notifications.map((n) => ({ n, kind: notificationKind(n) })), [notifications]);
  const todayKey = dayKeyOf(new Date().toISOString());

  const stats = useMemo(() => ({
    unread: withKind.filter((r) => !r.n.read).length,
    today: withKind.filter((r) => dayKeyOf(r.n.createdAt) === todayKey).length,
    orders: withKind.filter((r) => r.kind === "orders").length,
    alerts: withKind.filter((r) => r.kind === "stock" || r.kind === "money" || r.kind === "attention").length
  }), [withKind, todayKey]);

  const matchesSearch = (r: { n: NotificationItem; kind: Exclude<Kind, "all" | "alerts"> }) => {
    if (words.length === 0) return true;
    const product = r.n.productId ? props.productName(r.n.productId) ?? "" : "";
    const hay = `${r.n.title ?? ""} ${r.n.message} ${r.n.orderId ?? ""} ${KIND_LABEL[r.kind]} ${product}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const searched = withKind.filter(matchesSearch).filter((r) => filter === "All" || !r.n.read);
  const kindCounts = useMemo(() => {
    const counts: Record<Kind, number> = { all: searched.length, alerts: 0, orders: 0, carts: 0, stock: 0, money: 0, attention: 0, other: 0 };
    for (const r of searched) { counts[r.kind] += 1; if (r.kind === "stock" || r.kind === "money" || r.kind === "attention") counts.alerts += 1; }
    return counts;
  }, [searched]);
  const visible = kind === "all" ? searched
    : kind === "alerts" ? searched.filter((r) => r.kind === "stock" || r.kind === "money" || r.kind === "attention")
    : searched.filter((r) => r.kind === kind);
  const readCount = notifications.filter((n) => n.read).length;

  const totalPages = Math.max(1, Math.ceil(visible.length / PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const pageRows = visible.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE);
  const groups: Array<{ key: string; rows: typeof pageRows }> = [];
  for (const row of pageRows) {
    const key = dayKeyOf(row.n.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row); else groups.push({ key, rows: [row] });
  }

  const setSearch = (value: string) => { setQuery(value); props.onPageChange(1); };
  const pickKind = (value: Kind) => { setKind(value); props.onPageChange(1); };
  const card = "rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-700/70 dark:bg-slate-900";

  const statTiles: Array<{ label: string; value: number; sub: string; icon: typeof Bell; tone: string; onClick: () => void; active: boolean }> = [
    { label: "Unread", value: stats.unread, sub: "waiting for you", icon: BellRing, tone: "from-blue-500/15 to-blue-500/0 text-blue-600 dark:text-blue-300", onClick: () => { props.onFilterChange("Unread"); pickKind("all"); }, active: filter === "Unread" && kind === "all" },
    { label: "Today", value: stats.today, sub: "since midnight", icon: Sparkles, tone: "from-emerald-500/15 to-emerald-500/0 text-emerald-600 dark:text-emerald-300", onClick: () => { props.onFilterChange("All"); pickKind("all"); }, active: false },
    { label: "Orders", value: stats.orders, sub: "new, confirmed, delivered…", icon: ShoppingBag, tone: "from-indigo-500/15 to-indigo-500/0 text-indigo-600 dark:text-indigo-300", onClick: () => pickKind("orders"), active: kind === "orders" },
    { label: "Alerts", value: stats.alerts, sub: "stock, money, needs a look", icon: AlertTriangle, tone: "from-amber-500/15 to-amber-500/0 text-amber-600 dark:text-amber-300", onClick: () => pickKind("alerts"), active: kind === "alerts" }
  ];

  return (
    <div className="space-y-5">
      {/* Period, dates, product, week arrows */}
      <div className={`${card} p-3 sm:p-4`}>{props.periodControls}</div>

      {/* Summary tiles */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {statTiles.map((tile) => (
          <button key={tile.label} type="button" onClick={tile.onClick}
            className={`!min-h-0 group relative overflow-hidden ${card} p-4 text-left transition-all hover:-translate-y-0.5 hover:shadow-md ${tile.active ? "ring-2 ring-[#1F8FE0]" : ""}`}>
            <span className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${tile.tone.split(" ").slice(0, 2).join(" ")}`} />
            <span className="relative flex items-start justify-between gap-3">
              <span>
                <span className="block text-[12.5px] font-semibold text-gray-500 dark:text-slate-400">{tile.label}</span>
                <span className="mt-1 block text-[28px] font-black leading-none text-gray-900 dark:text-white">{tile.value.toLocaleString()}</span>
                <span className="mt-1.5 block text-[11.5px] text-gray-400 dark:text-slate-500">{tile.sub}</span>
              </span>
              <span className={`flex h-10 w-10 items-center justify-center rounded-xl bg-white/70 shadow-sm dark:bg-slate-800/80 ${tile.tone.split(" ").slice(2).join(" ")}`}><tile.icon className="h-5 w-5" /></span>
            </span>
          </button>
        ))}
      </div>

      {/* Toolbar: stays on screen while scrolling */}
      <div ref={barRef} style={{ top: barTop }}
        className={`sticky z-20 -mx-1 rounded-2xl px-1 py-1 transition-shadow ${stuck ? "bg-white/90 shadow-lg backdrop-blur-md dark:bg-slate-950/85" : ""}`}>
        <div className={`${card} space-y-3 p-3 sm:p-4`}>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <label className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input ref={searchRef} type="text" inputMode="search" enterKeyHint="search" value={query} onChange={(event) => setSearch(event.target.value)}
                placeholder="Search notifications: order #, customer, phone, product…"
                aria-label="Search notifications"
                className="h-11 w-full rounded-xl border border-gray-200 bg-gray-50 pl-10 pr-20 text-sm text-gray-900 outline-none transition focus:border-[#1F8FE0] focus:bg-white focus:ring-4 focus:ring-[#1F8FE0]/15 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:focus:bg-slate-800" />
              {query ? (
                <button type="button" aria-label="Clear search" onClick={() => setSearch("")}
                  className="!min-h-0 absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
              ) : (
                <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-gray-200 bg-white px-1.5 py-0.5 text-[11px] font-bold text-gray-400 sm:block dark:border-slate-600 dark:bg-slate-900">/</kbd>
              )}
            </label>
            <div className="flex items-center gap-2">
              <nav className="grid flex-1 grid-cols-2 items-center gap-1 rounded-xl bg-gray-100 p-1 lg:inline-flex lg:flex-none dark:bg-slate-800">
                {(["All", "Unread"] as const).map((item) => (
                  <button key={item} type="button" data-testid={`notification-filter-${item.toLowerCase()}`}
                    onClick={() => { props.onFilterChange(item); props.onPageChange(1); }}
                    className={`!min-h-0 rounded-lg px-4 py-2 text-sm font-bold transition-all ${filter === item ? "bg-white text-[#1F8FE0] shadow-sm dark:bg-slate-900" : "text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-slate-200"}`}>
                    {item}{item === "Unread" && stats.unread > 0 ? <span className="ml-1.5 rounded-full bg-[#1F8FE0] px-1.5 py-0.5 text-[10.5px] text-white">{stats.unread > 99 ? "99+" : stats.unread}</span> : null}
                  </button>
                ))}
              </nav>
              <button type="button" disabled={stats.unread === 0} onClick={props.onMarkAllRead}
                className="!min-h-0 inline-flex h-11 items-center gap-2 rounded-xl bg-[#1F8FE0] px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-600 disabled:opacity-40">
                <CheckCheck className="h-4 w-4" /><span className="hidden sm:inline">Mark all read</span>
              </button>
              <button type="button" disabled={readCount === 0} onClick={props.onDeleteRead} title="Delete read notifications"
                className="!min-h-0 inline-flex h-11 items-center gap-2 rounded-xl border border-gray-200 px-3 text-sm font-semibold text-gray-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-rose-500/10">
                <Trash2 className="h-4 w-4" /><span className="hidden sm:inline">Delete read</span>
              </button>
            </div>
          </div>
          {/* Kinds, with how many each */}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {(["all", ...(kind === "alerts" ? ["alerts"] : []), "orders", "carts", "stock", "money", "attention", "other"] as Kind[]).filter((k) => k === "all" || k === kind || kindCounts[k] > 0).map((k) => {
              const active = kind === k;
              const Icon = k === "all" ? Bell : k === "alerts" ? AlertTriangle : KIND_STYLE[k].icon;
              return (
                <button key={k} type="button" onClick={() => pickKind(k)}
                  className={`!min-h-0 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold transition ${active ? "border-[#1F8FE0] bg-[#1F8FE0] text-white shadow-sm" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"}`}>
                  <Icon className="h-3.5 w-3.5" />{KIND_LABEL[k]}
                  <span className={`rounded-full px-1.5 text-[11px] font-bold ${active ? "bg-white/25" : "bg-gray-100 text-gray-500 dark:bg-slate-800 dark:text-slate-400"}`}>{kindCounts[k]}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* The list */}
      {visible.length === 0 ? (
        <section className={`${card} flex flex-col items-center justify-center gap-3 px-6 py-20 text-center`}>
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-100 to-violet-100 text-[#1F8FE0] dark:from-blue-500/15 dark:to-violet-500/15">
            {words.length > 0 ? <Search className="h-7 w-7" /> : <Bell className="h-7 w-7" />}
          </span>
          <h2 className="text-base font-bold text-gray-800 dark:text-slate-100">
            {words.length > 0 ? `Nothing matches "${query.trim()}"` : notifications.length === 0 ? "No notifications in this period" : filter === "Unread" ? "You're all caught up" : "Nothing here"}
          </h2>
          <p className="max-w-md text-sm text-gray-500 dark:text-slate-400">
            {words.length > 0 ? "Check the spelling, or search a wider period." : notifications.length === 0 ? "Try a wider period, or wait for new system events." : "Pick another kind above to see more."}
          </p>
          {(words.length > 0 || kind !== "all" || filter === "Unread") && (
            <button type="button" onClick={() => { setSearch(""); pickKind("all"); props.onFilterChange("All"); }}
              className="!min-h-0 mt-1 rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Show everything</button>
          )}
        </section>
      ) : (
        <section className={`${card} overflow-hidden`}>
          <div className="flex items-center justify-between gap-3 border-b border-gray-100 px-4 py-3.5 sm:px-5 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">System Notifications</h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                {visible.length.toLocaleString()} shown{words.length > 0 ? ` for "${query.trim()}"` : ""} · {stats.unread.toLocaleString()} unread · {notifications.length.toLocaleString()} in period
              </p>
            </div>
          </div>
          {groups.map((group) => (
            <div key={group.key || "earlier"}>
              <div className="flex items-center gap-3 bg-gray-50/80 px-4 py-2 text-[11.5px] font-bold uppercase tracking-wider text-gray-500 sm:px-5 dark:bg-slate-800/50 dark:text-slate-400">
                {dayLabel(group.key)}
                <span className="h-px flex-1 bg-gray-200 dark:bg-slate-700" />
                <span className="font-semibold normal-case tracking-normal">{group.rows.length}</span>
              </div>
              <ul className="divide-y divide-gray-100 dark:divide-slate-800">
                {group.rows.map(({ n, kind: k }) => {
                  const style = KIND_STYLE[k];
                  const Icon = style.icon;
                  const isExpanded = expandedId === n.id;
                  const product = n.productId ? props.productName(n.productId) : undefined;
                  const open = () => { if (!n.read) props.onMarkRead(n.id); props.onOpen(n); };
                  return (
                    <li key={n.id} className={`group relative ${!n.read ? "bg-blue-50/50 dark:bg-blue-500/[0.06]" : ""}`}>
                      {!n.read && <span className="absolute inset-y-0 left-0 w-1 rounded-r bg-[#1F8FE0]" aria-hidden />}
                      <div role="button" tabIndex={0} onClick={open} onKeyDown={(event) => { if (event.key === "Enter") open(); }}
                        className="flex cursor-pointer items-start gap-3 px-4 py-4 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:bg-gray-50 sm:gap-4 sm:px-5 dark:hover:bg-slate-800/60 dark:focus-visible:bg-slate-800/60">
                        <span className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${style.tile}`}><Icon className="h-[18px] w-[18px]" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {n.title && <p className={`text-[12px] font-bold uppercase tracking-wider ${!n.read ? "text-gray-800 dark:text-slate-100" : "text-gray-500 dark:text-slate-400"}`}><Highlight text={n.title} words={words} /></p>}
                            <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${style.chip}`}>{KIND_LABEL[k]}</span>
                          </div>
                          <p className={`mt-0.5 break-words text-sm leading-relaxed ${!n.read ? "font-semibold text-gray-900 dark:text-white" : "text-gray-700 dark:text-slate-300"} ${isExpanded ? "" : "line-clamp-3"}`}><Highlight text={n.message} words={words} /></p>
                          <p className="mt-1 text-xs text-gray-400 dark:text-slate-500" title={props.formatMoment(n.createdAt)}>{timeAgo(n.createdAt)} · {props.formatMoment(n.createdAt)}</p>
                        </div>
                        <div className="mt-1 flex shrink-0 items-center gap-1">
                          {!n.read && (
                            <button type="button" title="Mark as read" aria-label="Mark as read"
                              onClick={(event) => { event.stopPropagation(); props.onMarkRead(n.id); }}
                              className="!min-h-0 rounded-lg p-1.5 text-gray-400 opacity-100 transition hover:bg-blue-100 hover:text-[#1F8FE0] sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-blue-500/15"><CheckCheck className="h-4 w-4" /></button>
                          )}
                          {!n.read && <span className="h-2.5 w-2.5 rounded-full bg-[#1F8FE0] shadow-[0_0_0_3px_rgba(31,143,224,0.18)]" aria-label="Unread" />}
                          <button type="button" aria-label={isExpanded ? "Collapse notification details" : "Expand notification details"}
                            onClick={(event) => { event.stopPropagation(); props.onExpandedChange(isExpanded ? null : n.id); if (!n.read) props.onMarkRead(n.id); }}
                            className="!min-h-0 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-slate-800"><ChevronDown className={`h-4 w-4 transition-transform ${isExpanded ? "rotate-180" : ""}`} /></button>
                        </div>
                      </div>
                      {isExpanded && (
                        <div className="space-y-3 border-t border-gray-100 bg-gray-50 px-4 py-4 sm:px-5 sm:pl-[76px] dark:border-slate-800 dark:bg-slate-800/40">
                          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                            <div><span className="block font-bold uppercase tracking-wider text-gray-400">Kind</span><span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${style.chip}`}>{KIND_LABEL[k]}</span></div>
                            <div><span className="block font-bold uppercase tracking-wider text-gray-400">Created</span><span className="mt-1 block font-medium text-gray-700 dark:text-slate-200">{props.formatMoment(n.createdAt)}</span></div>
                            {n.orderId && <div><span className="block font-bold uppercase tracking-wider text-gray-400">Order</span><span className="mt-1 block font-mono text-gray-700 dark:text-slate-200">{n.orderId}</span></div>}
                            {product && <div><span className="block font-bold uppercase tracking-wider text-gray-400">Product</span><span className="mt-1 block font-medium text-gray-700 dark:text-slate-200">{product}</span></div>}
                          </div>
                          <div className="text-xs"><span className="block font-bold uppercase tracking-wider text-gray-400">Full message</span><p className="mt-1 whitespace-pre-wrap leading-snug text-gray-800 dark:text-slate-200">{n.message}</p></div>
                          <div className="flex flex-wrap items-center gap-2 border-t border-gray-200 pt-3 dark:border-slate-700">
                            <button type="button" onClick={(event) => { event.stopPropagation(); props.onOpen(n); }}
                              className="!min-h-0 inline-flex items-center gap-1.5 rounded-lg bg-[#1F8FE0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-600">{props.openLabel} <ArrowRight className="h-3.5 w-3.5" /></button>
                            {n.read ? <span className="text-[11px] italic text-gray-400">Read</span> : (
                              <button type="button" onClick={(event) => { event.stopPropagation(); props.onMarkRead(n.id); }}
                                className="!min-h-0 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">Mark as read</button>
                            )}
                            <span className="ml-auto truncate font-mono text-[10.5px] text-gray-400">{n.id}</span>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {totalPages > 1 && (
            <div className="flex flex-col gap-3 border-t border-gray-100 px-4 py-3 text-xs text-gray-500 sm:flex-row sm:items-center sm:justify-between sm:px-5 dark:border-slate-800 dark:text-slate-400">
              <span>Showing {((safePage - 1) * PER_PAGE + 1).toLocaleString()}–{Math.min(safePage * PER_PAGE, visible.length).toLocaleString()} of {visible.length.toLocaleString()}</span>
              <div className="flex flex-wrap items-center gap-1 sm:justify-end">
                <button type="button" className="!min-h-0 rounded-lg border border-gray-200 px-2.5 py-1 hover:bg-gray-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800" disabled={safePage <= 1} onClick={() => props.onPageChange(safePage - 1)}>Prev</button>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter((p) => p === 1 || p === totalPages || Math.abs(p - safePage) <= 1)
                  .reduce<(number | "…")[]>((acc, p) => { const last = acc[acc.length - 1]; if (typeof last === "number" && p - last > 1) acc.push("…"); acc.push(p); return acc; }, [])
                  .map((p, i) => typeof p === "string" ? <span key={`e${i}`} className="px-1">…</span> : (
                    <button key={p} type="button" onClick={() => props.onPageChange(p)}
                      className={`!min-h-0 rounded-lg border px-2.5 py-1 ${p === safePage ? "border-[#1F8FE0] bg-[#1F8FE0] text-white" : "border-gray-200 hover:bg-gray-50 dark:border-slate-700 dark:hover:bg-slate-800"}`}>{p}</button>
                  ))}
                <button type="button" className="!min-h-0 rounded-lg border border-gray-200 px-2.5 py-1 hover:bg-gray-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800" disabled={safePage >= totalPages} onClick={() => props.onPageChange(safePage + 1)}>Next</button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
