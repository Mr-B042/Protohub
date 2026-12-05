// Stock Buying › Buy Plan (Bright, 5 Dec 2026). Pure: no database.
//
// From Sebastian Obi's overstocking video: "estimate what the business needs
// from the months before, then subtract what you already have."
//
//   sold per month = average pieces DELIVERED over the last N full months
//   need           = sold per month × months to cover (default 1)
//   already have   = warehouse + agent hubs (good pieces) + waybills on the way
//                    + supplier buys paid for but not arrived yet
//   safe to buy    = need − already have (never below 0)
//   months held    = already have ÷ sold per month
//
// Pieces count every way stock leaves: main product, package parts, gifts,
// cross-sells and extras (orderInventoryLinesFromRow), because all of them
// come off the shelf. Pieces Sold (Product Trend) counts main products only:
// that page answers "what did we sell", this one "what did we use up".

export type BuySettings = { monthsToAverage: number; monthsToCover: number; overstockMonths: number };
export const DEFAULT_BUY_SETTINGS: BuySettings = { monthsToAverage: 3, monthsToCover: 1, overstockMonths: 1.5 };

export type BuyStatus = "buy" | "enough" | "overstocked" | "not_selling";

export type BuyPlanInput = {
  productId: string;
  name: string;
  imageUrl: string | null;
  unitCost: number;
  warehouse: number;
  inHubs: number;
  /** Waybills in transit to hubs + supplier buys not arrived. */
  onTheWay: number;
  /** Pieces used up per full month, oldest first, one entry per averaged month. */
  monthlyPieces: number[];
};

export type BuyPlanRow = BuyPlanInput & {
  soldPerMonth: number;
  need: number;
  alreadyHave: number;
  safeToBuy: number;
  cost: number;
  monthsHeld: number | null;
  status: BuyStatus;
};

const whole = (value: unknown) => Math.max(0, Math.round(Number(value) || 0));

/** The N full calendar months before the one `today` is in, oldest first ("YYYY-MM"). */
export function fullMonthsBefore(today: string, count: number): string[] {
  const out: string[] = [];
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  for (let i = count; i >= 1; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

/** Last day ("YYYY-MM-DD") of a "YYYY-MM" month. */
export function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function buildBuyRow(input: BuyPlanInput, settings: BuySettings): BuyPlanRow {
  const months = input.monthlyPieces.length || 1;
  const soldPerMonth = Math.round(input.monthlyPieces.reduce((sum, n) => sum + whole(n), 0) / months);
  const need = Math.ceil(soldPerMonth * settings.monthsToCover);
  const alreadyHave = whole(input.warehouse) + whole(input.inHubs) + whole(input.onTheWay);
  const safeToBuy = Math.max(0, need - alreadyHave);
  const monthsHeld = soldPerMonth > 0 ? Math.round((alreadyHave / soldPerMonth) * 10) / 10 : null;
  // Worst first: a product that sells nothing but has stock is the clearest overstock.
  const status: BuyStatus =
    soldPerMonth === 0 ? "not_selling"
    : monthsHeld !== null && monthsHeld > settings.overstockMonths ? "overstocked"
    : safeToBuy > 0 ? "buy"
    : "enough";
  return { ...input, soldPerMonth, need, alreadyHave, safeToBuy, cost: safeToBuy * Math.max(0, Number(input.unitCost) || 0), monthsHeld, status };
}

export function buildBuyPlan(inputs: BuyPlanInput[], settings: BuySettings) {
  const rows = inputs.map((input) => buildBuyRow(input, settings))
    // Products we neither hold nor sell are noise on a buying page.
    .filter((row) => row.soldPerMonth > 0 || row.alreadyHave > 0);
  const order: Record<BuyStatus, number> = { buy: 0, overstocked: 1, not_selling: 2, enough: 3 };
  rows.sort((a, b) => order[a.status] - order[b.status] || b.cost - a.cost || a.name.localeCompare(b.name));
  return {
    rows,
    totals: {
      safeToBuyCost: rows.reduce((sum, r) => sum + r.cost, 0),
      piecesHeld: rows.reduce((sum, r) => sum + r.alreadyHave, 0),
      heldAtCost: rows.reduce((sum, r) => sum + r.alreadyHave * Math.max(0, Number(r.unitCost) || 0), 0),
      productsToBuy: rows.filter((r) => r.status === "buy").length,
      products: rows.length,
      overstocked: rows.filter((r) => r.status === "overstocked" || (r.status === "not_selling" && r.alreadyHave > 0)).length
    }
  };
}

export type ExtraCheck = { safeToBuy: number; extraPieces: number; extraCost: number; extraMonths: number | null };

/** What a buy of `pieces` means against the plan: how much is above the safe amount. */
export function checkBuy(args: { pieces: number; costPerPiece: number; safeToBuy: number; soldPerMonth: number }): ExtraCheck {
  const pieces = whole(args.pieces);
  const safeToBuy = whole(args.safeToBuy);
  const extraPieces = Math.max(0, pieces - safeToBuy);
  return {
    safeToBuy,
    extraPieces,
    extraCost: extraPieces * Math.max(0, Number(args.costPerPiece) || 0),
    extraMonths: args.soldPerMonth > 0 ? Math.round((extraPieces / args.soldPerMonth) * 10) / 10 : null
  };
}

export const EXTRA_REASONS = ["bulk_discount", "launch_push", "supplier_running_out", "other"] as const;
export type ExtraReason = (typeof EXTRA_REASONS)[number];
