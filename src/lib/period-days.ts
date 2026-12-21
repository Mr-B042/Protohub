/**
 * The dates a period filter compares against (Bright, 21 Dec 2026).
 *
 * "Is this order in This Month?" is asked for every order and cart, many times
 * a redraw. Each time it built today's date, the week and the month again. They
 * are the same for every row, so they are now worked out once and kept for up
 * to a second, and never past midnight.
 *
 * Device-local days and weeks that start on Sunday, exactly as before.
 */
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export type PeriodDays = {
  today: string;
  yesterday: string;
  weekStart: string;
  lastWeekStart: string;
  lastWeekEnd: string;
  /** YYYY-MM */
  lastMonth: string;
};

let kept: PeriodDays | null = null;
let keptAt = 0;
let nextMidnight = 0;

export function periodDays(): PeriodDays {
  const ms = Date.now();
  if (kept && ms >= keptAt && ms - keptAt < 1_000 && ms < nextMidnight) return kept;
  const now = new Date(ms);
  const shifted = (days: number) => {
    const date = new Date(now);
    date.setDate(now.getDate() + days);
    return dayKey(date);
  };
  kept = {
    today: dayKey(now),
    yesterday: shifted(-1),
    weekStart: shifted(-now.getDay()),
    lastWeekStart: shifted(-now.getDay() - 7),
    lastWeekEnd: shifted(-now.getDay() - 1),
    lastMonth: dayKey(new Date(now.getFullYear(), now.getMonth() - 1, 1)).slice(0, 7)
  };
  keptAt = ms;
  nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return kept;
}
