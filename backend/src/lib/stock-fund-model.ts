// Stock Buying › Stock Fund (Bright, 5 Dec 2026, design 2). Pure: no database.
//
// The week's cash paid in by agents is split three ways:
//   stock money   = the product cost inside each payment (goes back to stock)
//   running costs = the week's expenses (ads, delivery, salary, ...)
//   profit        = what is left
// Each payment is matched to its order: a ₦25,000 payment on an order that
// cost ₦8,000 carries ₦8,000 of stock money; a part payment carries its share.

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const round = (n: number) => Math.round(n * 100) / 100;
const shortDay = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The stock money inside one payment (negative for a correction that takes cash back). */
export function stockShareOfPayment(args: { delta: number; orderAmount: number; orderCogs: number; agentFee?: number }): number {
  const delta = num(args.delta);
  const cogs = Math.max(0, num(args.orderCogs));
  const amount = num(args.orderAmount);
  if (delta === 0 || cogs === 0) return 0;
  // An order with no price: the payment can't carry more than the goods cost.
  if (amount <= 0) return Math.sign(delta) * Math.min(Math.abs(delta), cogs);
  // The agent keeps the delivery fee and pays in the rest (agent-receivables.ts),
  // so a full payment is amount − fee, not amount. Dividing by the whole amount
  // read every full payment as a part payment: Dec 2026 stock money ₦413k short.
  const fee = Math.max(0, num(args.agentFee));
  const expected = fee > 0 && fee < amount ? amount - fee : amount;
  const share = (delta / expected) * cogs;
  // Never more than the payment itself (an order sold below cost), nor the goods' cost.
  return Math.sign(delta) * Math.min(Math.abs(share), Math.abs(delta), cogs);
}

export type WeekPayment = { delta: number; orderAmount: number; orderCogs: number; agentFee?: number; missingCost: boolean };

export type WeekSplit = {
  cashIn: number;
  stockMoney: number;
  runningCosts: number;
  profit: number;
  payments: number;
  paymentsMissingCost: number;
};

export function splitWeek(payments: WeekPayment[], runningCosts: number): WeekSplit {
  const cashIn = payments.reduce((sum, p) => sum + num(p.delta), 0);
  // A week's stock money can't go below zero: corrections only cancel what came in.
  const stockMoney = Math.max(0, payments.reduce((sum, p) => sum + stockShareOfPayment(p), 0));
  const costs = Math.max(0, num(runningCosts));
  return {
    cashIn: round(cashIn),
    stockMoney: round(stockMoney),
    runningCosts: round(costs),
    profit: round(cashIn - stockMoney - costs),
    payments: payments.length,
    paymentsMissingCost: payments.filter((p) => p.missingCost).length
  };
}

/** How a buy is paid: from the fund first, the rest from profit. */
export function splitBuy(total: number, fundBalance: number): { fundPaid: number; profitPaid: number } {
  const cost = Math.max(0, num(total));
  const fundPaid = Math.min(cost, Math.max(0, num(fundBalance)));
  return { fundPaid: round(fundPaid), profitPaid: round(cost - fundPaid) };
}

export type FundMove = { weekStart: string; amount: number; movedOn: string; expectedAmount: number; createdByName: string };
export type FundBuy = { id: string; boughtOn: string; createdAt: string; productName: string; pieces: number; fundPaid: number; profitPaid: number; extraReason: string | null };

export type FundHistoryRow = {
  date: string;
  kind: "opening" | "move" | "buy" | "profit";
  label: string;
  moneyIn: number;
  moneyOut: number;
  balance: number;
  /** Money that came from profit, not from the fund (shown, never in the balance). */
  fromProfit: number;
};

/**
 * The fund's history, newest first, with a running balance.
 * Walked oldest-first and then reversed: a balance built newest-first is wrong.
 */
export function fundHistory(args: { openingAmount: number; startedOn: string; moves: FundMove[]; buys: FundBuy[] }): { balance: number; rows: FundHistoryRow[] } {
  type Event = Omit<FundHistoryRow, "balance"> & { order: string };
  const events: Event[] = [
    { date: args.startedOn, kind: "opening", label: "Stock Fund started", moneyIn: Math.max(0, num(args.openingAmount)), moneyOut: 0, fromProfit: 0, order: `${args.startedOn}|0` }
  ];
  for (const move of args.moves) {
    events.push({ date: move.movedOn, kind: "move", label: `Stock money moved (week of ${shortDay(move.weekStart)})`, moneyIn: num(move.amount), moneyOut: 0, fromProfit: 0, order: `${move.movedOn}|1|${move.weekStart}` });
  }
  for (const buy of args.buys.filter((b) => b.boughtOn >= args.startedOn)) {
    const what = `Bought ${buy.pieces.toLocaleString("en-NG")} ${buy.productName}`;
    events.push({
      date: buy.boughtOn, kind: num(buy.profitPaid) > 0 ? "profit" : "buy",
      label: num(buy.profitPaid) > 0 ? `${what} (part paid from profit)` : what,
      moneyIn: 0, moneyOut: num(buy.fundPaid), fromProfit: num(buy.profitPaid), order: `${buy.boughtOn}|2|${buy.createdAt}`
    });
  }
  events.sort((a, b) => a.order.localeCompare(b.order));
  let balance = 0;
  const rows: FundHistoryRow[] = events.map(({ order: _order, ...event }) => {
    balance = round(balance + event.moneyIn - event.moneyOut);
    return { ...event, balance };
  });
  return { balance, rows: rows.reverse() };
}

/** Sunday on/before a "YYYY-MM-DD" day. */
export function sundayOf(dayKey: string): string {
  const d = new Date(`${dayKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}
export function addDays(dayKey: string, days: number): string {
  const d = new Date(`${dayKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
