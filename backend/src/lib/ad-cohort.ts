// Ads per delivered order, by the day the order was placed (Bright, 16 Dec 2026:
// "each delivered order has its own ads spent... how do we get accurate average
// ads spent per day"). Pure maths, tested in ad-cohort.test.ts.
//
// A day's ad spend bought that day's orders. Only the ones that get delivered
// earn money, so the day's spend is shared over its DELIVERED orders. Days whose
// orders are still open count those at the usual delivery rate, so a fresh day
// isn't charged as if only today's few deliveries existed.

export type CohortOrder = { id: string; day: string; status: "delivered" | "lost" | "open" };
export type CohortDay = {
  day: string; spend: number; placed: number; delivered: number; lost: number; open: number;
  /** delivered + open × usual delivery rate */
  expectedDelivered: number;
  /** ads carried by each delivered order placed this day */
  perDelivered: number;
  /** true when every order placed this day has finished (delivered or lost) */
  final: boolean;
};

export const DEFAULT_DELIVERY_RATE = 0.65;

export function adsByOrderDay(args: { spendByDay: Map<string, number>; orders: CohortOrder[]; fallbackRate?: number }) {
  const delivered = args.orders.filter((o) => o.status === "delivered").length;
  const lost = args.orders.filter((o) => o.status === "lost").length;
  const rate = delivered + lost >= 10 ? delivered / (delivered + lost) : args.fallbackRate ?? DEFAULT_DELIVERY_RATE;
  const byDay = new Map<string, CohortOrder[]>();
  for (const o of args.orders) byDay.set(o.day, [...(byDay.get(o.day) ?? []), o]);
  const allDays = [...new Set([...args.spendByDay.keys(), ...byDay.keys()])].sort();
  const days: CohortDay[] = allDays.map((day) => {
    const os = byDay.get(day) ?? [];
    const d = os.filter((o) => o.status === "delivered").length;
    const l = os.filter((o) => o.status === "lost").length;
    const open = os.length - d - l;
    const spend = Math.max(0, args.spendByDay.get(day) ?? 0);
    const expectedDelivered = Math.round((d + open * rate) * 100) / 100;
    const perDelivered = expectedDelivered > 0 ? Math.round((spend / Math.max(1, expectedDelivered)) * 100) / 100 : 0;
    return { day, spend: Math.round(spend), placed: os.length, delivered: d, lost: l, open, expectedDelivered, perDelivered, final: open === 0 };
  });
  const perDay = new Map(days.map((d) => [d.day, d.perDelivered]));
  const perOrder = new Map<string, number>();
  for (const o of args.orders) if (o.status === "delivered") perOrder.set(o.id, perDay.get(o.day) ?? 0);
  const spend = days.reduce((t, d) => t + d.spend, 0);
  const expected = days.reduce((t, d) => t + d.expectedDelivered, 0);
  // Spend on days with no orders at all: paid for nothing, shared over the rest in the average.
  const wasted = days.filter((d) => d.placed === 0).reduce((t, d) => t + d.spend, 0);
  return {
    rate: Math.round(rate * 1000) / 1000, days, perOrder,
    spend, expectedDelivered: Math.round(expected * 100) / 100, wasted,
    averagePerDelivered: expected > 0 ? Math.round((spend / expected) * 100) / 100 : 0
  };
}
