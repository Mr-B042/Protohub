import { stampOf } from "./BatchAllocationPreview";
import { Gift, MapPin, Phone, Package, Plus, TrendingUp, Truck, MessageCircle, Mail, Tag } from "lucide-react";

/**
 * The whole customer order in one cell (Bright, 11 Dec 2026: "a detailed
 * customer order, nothing is missing") - used in Record Remittance's
 * One order list. Display only.
 */
type Line = { productName: string; displayName?: string; packageName?: string; quantity: number; amount?: number };
export type RemitOrder = {
  id: string;
  customer: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  productName?: string;
  packageName?: string;
  quantity?: number;
  createdAt?: string;
  date?: string;
  deliveredDate?: string;
  upsellFromQty?: number;
  upsellToQty?: number;
  crossSellLines?: Line[];
  additionalLines?: Line[];
  freeGiftLines?: Line[];
  offerDiscount?: number | null;
  loyaltyDiscount?: number | null;
  agentLocationNameSnapshot?: string | null;
  sentOutAt?: string;
};

const dayOf = (raw?: string) => {
  if (!raw) return "";
  const key = String(raw).slice(0, 10);
  const d = new Date(`${key}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
};
const digits = (v?: string) => String(v ?? "").replace(/\D/g, "").slice(-10);

export default function RemitOrderCard({ order, agentName, money }: { order: RemitOrder; agentName?: string; money: (v: number) => string }) {
  // Ordered and sent out carry the exact time; delivered is saved as a day only.
  const ordered = stampOf(order.createdAt) || dayOf(order.date);
  const sentOut = stampOf(order.sentOutAt);
  const delivered = dayOf(order.deliveredDate);
  const place = [order.address, order.city, order.state].map((v) => String(v ?? "").trim()).filter(Boolean).join(", ");
  const extras = [
    ...(order.crossSellLines ?? []).map((l) => ({ kind: "cross" as const, l })),
    ...(order.additionalLines ?? []).map((l) => ({ kind: "extra" as const, l })),
    ...(order.freeGiftLines ?? []).map((l) => ({ kind: "gift" as const, l }))
  ];
  const upsell = Number(order.upsellToQty) > Number(order.upsellFromQty ?? 0) && Number(order.upsellFromQty) > 0;
  const discount = Number(order.offerDiscount ?? 0) + Number(order.loyaltyDiscount ?? 0);
  const otherWa = order.whatsapp && digits(order.whatsapp) !== digits(order.phone);
  const hub = order.agentLocationNameSnapshot || agentName;

  return (
    <div className="min-w-0 space-y-1 leading-5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="truncate text-[14px] font-bold capitalize text-gray-900 dark:text-slate-50">{order.customer}</span>
        <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[11.5px] font-bold text-[#5B3FD9] dark:bg-violet-500/10">#{order.id}</span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-gray-600 dark:text-slate-300">
        {order.phone && <a href={`tel:${order.phone}`} className="inline-flex items-center gap-1 hover:text-[#5B3FD9]"><Phone className="h-3 w-3 text-gray-400" />{order.phone}</a>}
        {otherWa && <span className="inline-flex items-center gap-1"><MessageCircle className="h-3 w-3 text-emerald-500" />{order.whatsapp}</span>}
        {order.email && <span className="inline-flex min-w-0 items-center gap-1"><Mail className="h-3 w-3 shrink-0 text-gray-400" /><span className="truncate">{order.email}</span></span>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
        <span className="inline-flex items-center gap-1 font-semibold text-gray-800 dark:text-slate-100"><Package className="h-3.5 w-3.5 text-gray-400" />{order.productName || "Product"}</span>
        {order.packageName && <span className="text-gray-500">· {order.packageName}</span>}
        {Number(order.quantity) > 0 && <span className="text-gray-500">· Qty {order.quantity}</span>}
        {upsell && <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700"><TrendingUp className="h-3 w-3" />Upgraded {order.upsellFromQty}→{order.upsellToQty}</span>}
      </div>

      {extras.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {extras.map(({ kind, l }, i) => (
            <span key={i} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${kind === "gift" ? "bg-pink-50 text-pink-700" : kind === "cross" ? "bg-amber-50 text-amber-800" : "bg-gray-100 text-gray-700"}`}>
              {kind === "gift" ? <Gift className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
              {kind === "gift" ? "Free gift: " : kind === "cross" ? "Cross-sell: " : "Extra: "}{l.displayName || l.productName}{l.packageName ? ` (${l.packageName})` : ""} ×{l.quantity}
              {kind !== "gift" && Number(l.amount) > 0 && <span className="font-normal opacity-80">· {money(Number(l.amount))}</span>}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-gray-500 dark:text-slate-400">
        {ordered && <span>Ordered <b className="font-semibold text-gray-700 dark:text-slate-200">{ordered}</b></span>}
        {sentOut && <span>Sent out <b className="font-semibold text-gray-700 dark:text-slate-200">{sentOut}</b></span>}
        {delivered && <span>Delivered <b className="font-semibold text-gray-700 dark:text-slate-200">{delivered}</b></span>}
        {discount > 0 && <span className="inline-flex items-center gap-1 text-emerald-700"><Tag className="h-3 w-3" />Discount {money(discount)}</span>}
      </div>

      {(place || hub) && (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-0.5 text-[12px] text-gray-500 dark:text-slate-400">
          {place && <span className="inline-flex min-w-0 items-start gap-1" title={place}><MapPin className="mt-0.5 h-3 w-3 shrink-0 text-gray-400" /><span className="line-clamp-2">{place}</span></span>}
          {hub && <span className="inline-flex items-center gap-1"><Truck className="h-3 w-3 text-gray-400" />{hub}</span>}
        </div>
      )}
    </div>
  );
}
