import { ClipboardCheck, Megaphone, PackageCheck, Truck } from "lucide-react";
import type { Countdown } from "../components/FineCountdown";
import type { LbPage, ScBoard, WfDashboard } from "./api";

/**
 * The next charge for each inventory fine (Bright, 3 Dec 2026), built from the
 * data each page already loads, so the countdowns can never disagree with the
 * page they sit on.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lagosDay = (ms: number) => new Date(ms + 60 * 60_000).toISOString().slice(0, 10);

/** Delivered orders not logged in Delivered Stock Reconciliation: the next 10 AM charge. */
export function logsCountdown(page: LbPage, nowMs: number, onOpen?: () => void): Countdown {
  const rows = page.toLog;
  const base = { key: "logs", icon: PackageCheck, title: "Delivered order logs", practice: lagosDay(nowMs) < page.settings.chargesFrom };
  if (!page.started) {
    const start = new Date(`${page.startsOn}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
    return { ...base, practice: false, targetMs: null, what: "", clearText: `Charges start ${start}` };
  }
  if (rows.length === 0) return { ...base, targetMs: null, what: "", clearText: "Every delivered order is logged" };
  const next = Math.min(...rows.map((r) => r.nextChargeMs));
  const hitting = rows.filter((r) => r.nextChargeMs === next);
  const dueAhead = rows.filter((r) => !r.late && nowMs < r.deadlineMs).length;
  return {
    ...base, targetMs: next,
    what: dueAhead ? "Due 9:00 AM · charged at {t}" : "Charged at {t}",
    items: `${plural(hitting.length, "order")} (${plural(hitting.reduce((s, r) => s + r.pieces, 0), "piece")}) not logged${rows.length > hitting.length ? ` · ${rows.length - hitting.length} more after` : ""}`,
    atRisk: hitting.reduce((s, r) => s + r.nextChargeAmount, 0),
    cta: onOpen ? { label: "Log them now", onClick: onOpen } : undefined
  };
}

/** Daily Stock Check: 12:00 for agents not pasted, then 30 minutes for counts that don't match. */
export function stockCheckCountdown(board: ScBoard, nowMs: number, onOpen?: () => void): Countdown {
  const base = { key: "stock", icon: ClipboardCheck, title: "Daily Stock Check", practice: board.practice };
  if (!board.isToday || !board.workingDay) return { ...base, targetMs: null, what: "", clearText: board.workingDay ? "Nothing due" : "Day off: no count due" };
  const deadline = Date.parse(`${board.date}T${String(board.settings.hour).padStart(2, "0")}:00:00+01:00`);
  const todo = board.hubs.filter((h) => h.status === "todo");
  const fixing = board.hubs.filter((h) => h.status === "fixing" && h.fixByMs);
  const cta = onOpen ? { label: "Paste counts", onClick: onOpen } : undefined;
  if (nowMs < deadline && todo.length) {
    return { ...base, targetMs: deadline, what: "Paste every agent's count by {t}", items: `${plural(todo.length, "agent")} not pasted yet`, atRisk: todo.length * board.settings.amount, cta };
  }
  if (fixing.length) {
    const next = Math.min(...fixing.map((h) => h.fixByMs!));
    const first = fixing.filter((h) => h.fixByMs === next);
    return { ...base, targetMs: next, what: "Fix the count that doesn't match by {t}", items: `${first.map((h) => h.agentName).join(", ")}${fixing.length > first.length ? ` · ${fixing.length - first.length} more fixing` : ""}`, atRisk: fixing.length * board.settings.amount, cta: onOpen ? { label: "Fix now", onClick: onOpen } : undefined };
  }
  return { ...base, targetMs: null, what: "", clearText: nowMs < deadline ? "Every agent is pasted" : "Nothing left to fix today" };
}

/** Waybill follow-ups: the session closing next (₦ per waybill not followed up). */
export function waybillSessionCountdown(dash: WfDashboard, onOpen?: () => void): Countdown {
  const base = { key: "waybill", icon: Truck, title: "Waybill follow-ups" };
  if (!dash.next || dash.date !== dash.today) return { ...base, targetMs: null, what: "", clearText: dash.workingDay ? "No more sessions today" : "Day off: no follow-ups due" };
  const due = dash.cards.dueNow;
  if (!due) return { ...base, targetMs: null, what: "", clearText: `Every waybill followed up for ${dash.next.label}` };
  return {
    ...base, targetMs: Date.parse(dash.next.closeAt),
    what: dash.next.open ? `${dash.next.label} session closes at {t}` : `${dash.next.label} session (${dash.next.timeLabel}) closes at {t}`,
    items: `${plural(due, "waybill")} to follow up`,
    atRisk: due * dash.settings.amount,
    cta: onOpen ? { label: "Log follow-up", onClick: onOpen } : undefined
  };
}

/** Waybills made today whose agent's group must be told within the hour. */
export function waybillNoticeCountdown(dash: WfDashboard, onOpen?: () => void): Countdown | null {
  const waiting = dash.waybills.filter((w) => w.notice?.state === "waiting");
  if (!waiting.length) return null;
  const next = Math.min(...waiting.map((w) => Date.parse(w.notice!.dueAt)));
  return {
    key: "notice", icon: Megaphone, title: "Tell the agent's group", targetMs: next,
    what: `Tick "agent informed" by {t} (${dash.settings.noticeMinutes} minutes after the waybill)`,
    items: `${plural(waiting.length, "new waybill")} waiting`,
    atRisk: waiting.length * dash.settings.noticeAmount,
    cta: onOpen ? { label: "Tick informed", onClick: onOpen } : undefined
  };
}
