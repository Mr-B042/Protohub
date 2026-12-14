import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, ChevronDown, ClipboardCheck, Clock, Gauge, Loader2, Lock, RotateCcw, Target, Truck, Unlock, X } from "lucide-react";
import { logisticsBonusApi, type LbReviewPage, type LbWaybillCheck } from "../lib/api";
import { dayLabel, naira } from "../pages/stock-check/dash-ui";
import { popProblem, useProblemPopup } from "../lib/problem-popup";

/**
 * Inventory Manager weekly review (Bright, 11 Dec 2026). Her weekly bonus
 * passes through the weekly report: the Manager or Admin scores Accuracy and
 * Speed out of 100 (each below 100 takes ₦1,000 off), the Owner may change
 * the scores, then locks the week or returns it. Shown on the Manager's
 * Weekly Reports and on the Owner's approval page. It loads its own data.
 */

const QUESTIONS = {
  accuracy: { label: "Accuracy", icon: Target, ask: "Was every inventory record super accurate, with no error?" },
  speed: { label: "Speed", icon: Gauge, ask: "How fast did she enter waybills? Was any waybill not entered, or entered and marked received straight away?" }
} as const;

const STATUS: Record<string, { text: string; tone: string }> = {
  waiting: { text: "Waiting for scores", tone: "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30" },
  scored: { text: "Scored · waiting for Owner", tone: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/30" },
  returned: { text: "Returned to manager", tone: "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/30" },
  locked: { text: "Locked · bonus can be paid", tone: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/30" }
};

const stamp = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(Date.parse(iso) + 60 * 60_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const mins = (total = 0) => { const h = Math.floor(total / 60); const m = total % 60; return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`; };

export function waybillCheckText(row: LbWaybillCheck) {
  const d = row.detail ?? {};
  if (row.kind === "too_fast") return { title: "Marked received too fast", text: `${row.label}: received ${mins(d.tookMinutes)} after it was saved. The trip needs at least ${mins(d.minMinutes)}${d.km ? ` (${d.km} km)` : ""}.` };
  if (row.kind === "late_entry") return { title: "Waybill saved late", text: `${row.label}: sent ${d.sentDate ? dayLabel(d.sentDate) : "earlier"}, saved ${stamp(d.savedAt)} (${d.daysLate ?? 1} day${(d.daysLate ?? 1) === 1 ? "" : "s"} late).` };
  return { title: "Stock sent with no waybill", text: `${row.label}: ${d.pieces ?? 0} pcs in ${d.lines ?? 0} line${d.lines === 1 ? "" : "s"} (${(d.products ?? []).slice(0, 4).map((p) => `${p.name} × ${p.qty}`).join(", ")}${(d.products ?? []).length > 4 ? "…" : ""}).` };
}

export default function InventoryWeeklyReviewCard({ weekStart, onToast }: { weekStart: string; onToast?: (message: string) => void }) {
  const [data, setData] = useState<LbReviewPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [returning, setReturning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  useProblemPopup(actionError);
  const [showFlags, setShowFlags] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await logisticsBonusApi.review(weekStart)); setError(""); }
    catch (loadError: any) { setError(String(loadError?.message ?? "Could not load the Inventory Manager review. Check your connection and try again.")); }
    finally { setLoading(false); }
  }, [weekStart]);
  useEffect(() => { void load(); }, [load]);

  const decide = async (action: "lock" | "reopen") => {
    if (!data) return;
    setBusy(true); setActionError("");
    try { await logisticsBonusApi.decideReview({ week: data.weekStart, action }); onToast?.(action === "lock" ? "Inventory Manager week locked." : "Week reopened."); await load(); }
    catch (err: any) { setActionError(String(err?.message ?? "That did not save. Try again.")); }
    finally { setBusy(false); }
  };

  if (!data) {
    return (
      <section className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        {error ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700"><span>{error}</span><button type="button" onClick={load} className="font-semibold underline">Try again</button></div>
        ) : <div className="flex items-center gap-2 text-[13px] text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the Inventory Manager review…</div>}
      </section>
    );
  }

  const review = data.review;
  const status = review?.status ?? "waiting";
  const per = data.settings.reviewDeduction;
  const f = data.facts;
  const notStarted = data.weekStart < sundayOfKey(data.settings.reviewFrom);
  const weekText = `${dayLabel(data.weekStart)} – ${dayLabel(data.weekEnd)}`;
  const accuracyFacts = [
    { label: "Stock counts changed to match the system", n: f.stockCopied.count, amount: f.stockCopied.amount },
    { label: "Stock counts not fixed in time", n: f.stockNotFixed.count, amount: f.stockNotFixed.amount },
    { label: "Stock moved back to the warehouse with no waybill", n: f.returnsNoWaybill.lines, amount: 0, note: f.returnsNoWaybill.lines ? `${f.returnsNoWaybill.pieces} pcs from ${f.returnsNoWaybill.hubs} hub${f.returnsNoWaybill.hubs === 1 ? "" : "s"} · not fined, check it` : "" }
  ];
  const speedFacts = [
    { label: "Delivered orders logged late", n: f.lateLogs.count, amount: f.lateLogs.amount },
    { label: "Daily stock checks missed", n: f.stockMissed.count, amount: f.stockMissed.amount },
    { label: "Waybill follow-ups missed", n: f.waybillFollowUp.count, amount: f.waybillFollowUp.amount },
    { label: "Waybills marked received too fast", n: f.tooFast.count, amount: f.tooFast.amount },
    { label: "Waybills saved late", n: f.lateEntry.count, amount: f.lateEntry.amount },
    { label: "Stock sent with no waybill (hub-days)", n: f.noWaybill.count, amount: f.noWaybill.amount }
  ];

  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.05)] dark:border-slate-800 dark:bg-slate-900">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 px-5 py-4 dark:border-slate-800">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EEEBFC] text-[#5B3FD9] dark:bg-violet-500/15 dark:text-violet-300"><ClipboardCheck className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h3 className="m-0 text-[16px] font-bold text-gray-900 dark:text-slate-50">Inventory Manager · Weekly Review</h3>
            <p className="m-0 mt-0.5 text-[12.5px] text-gray-500 dark:text-slate-400">
              <b className="font-semibold text-gray-700 dark:text-slate-200">{data.person?.name ?? "Nobody on the bonus"}</b> · {weekText} · each score below 100 takes {naira(per)} off her {naira(data.settings.weeklyAmount)} bonus
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
          {!notStarted && <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[12px] font-semibold ring-1 ${STATUS[status].tone}`}>{STATUS[status].text}</span>}
        </div>
      </div>

      {notStarted ? (
        <p className="m-0 px-5 py-4 text-[13px] text-gray-500 dark:text-slate-400">Weekly scores start with the week of <b>{dayLabel(sundayOfKey(data.settings.reviewFrom), true)}</b>. Weeks before that are paid as before.</p>
      ) : (
        <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          {/* Scores */}
          <div className="space-y-3">
            {(["accuracy", "speed"] as const).map((key) => {
              const q = QUESTIONS[key];
              const score = review ? review[key] : null;
              const note = review ? (key === "accuracy" ? review.accuracyNote : review.speedNote) : null;
              const below = score !== null && score < 100;
              const Icon = q.icon;
              return (
                <div key={key} className={`rounded-xl border p-4 ${below ? "border-rose-200 bg-rose-50/50 dark:border-rose-500/30 dark:bg-rose-500/5" : score === 100 ? "border-emerald-200 bg-emerald-50/40 dark:border-emerald-500/30 dark:bg-emerald-500/5" : "border-gray-200 dark:border-slate-700"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[13px] font-bold text-gray-900 dark:text-slate-100"><Icon className="h-4 w-4 text-[#5B3FD9]" />{q.label}</div>
                      <p className="m-0 mt-1 text-[12px] leading-snug text-gray-500 dark:text-slate-400">{q.ask}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`text-[26px] font-extrabold leading-none tabular-nums ${below ? "text-rose-600" : score === 100 ? "text-emerald-600" : "text-gray-300 dark:text-slate-600"}`}>{score ?? "—"}<span className="text-[13px] font-semibold text-gray-400">/100</span></div>
                      {score !== null && <div className={`mt-1 text-[12px] font-semibold ${below ? "text-rose-600" : "text-emerald-700 dark:text-emerald-300"}`}>{below ? `−${naira(per)}` : "Nothing off"}</div>}
                    </div>
                  </div>
                  {note && <p className="m-0 mt-2 rounded-lg bg-white px-3 py-2 text-[12.5px] text-gray-700 dark:bg-slate-800 dark:text-slate-200">{note}</p>}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-gray-50 px-4 py-3 dark:bg-slate-800/60">
              <span className="text-[13px] font-semibold text-gray-700 dark:text-slate-200">Taken off for the review</span>
              <span className={`text-[18px] font-extrabold tabular-nums ${review?.deduction ? "text-rose-600" : "text-gray-900 dark:text-white"}`}>{review ? (review.deduction ? `−${naira(review.deduction)}` : naira(0)) : "—"}</span>
            </div>
            {review && (
              <p className="m-0 text-[11.5px] text-gray-500 dark:text-slate-400">
                Scored by {review.scoredByName} · {stamp(review.scoredAt)}{review.lockedAt ? ` · Locked by ${review.lockedByName} · ${stamp(review.lockedAt)}` : ""}
              </p>
            )}
            {status === "returned" && review?.ownerNote && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"><b>Owner returned it:</b> {review.ownerNote}</div>
            )}
          </div>

          {/* What the system found */}
          <div className="rounded-xl border border-gray-200 dark:border-slate-700">
            <div className="border-b border-gray-100 px-4 py-3 text-[13px] font-bold text-gray-900 dark:border-slate-800 dark:text-slate-100">What the system found this week</div>
            {[{ title: "Accuracy", rows: accuracyFacts }, { title: "Speed", rows: speedFacts }].map((group) => (
              <div key={group.title} className="px-4 py-2.5">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">{group.title}</div>
                {group.rows.map((row) => (
                  <div key={row.label} className="flex items-start justify-between gap-3 py-1 text-[12.5px]">
                    <span className="min-w-0 text-gray-700 dark:text-slate-300">{row.label}{(row as { note?: string }).note ? <span className="block text-[11.5px] text-amber-700 dark:text-amber-300">{(row as { note?: string }).note}</span> : null}</span>
                    <span className="shrink-0 whitespace-nowrap text-right tabular-nums">
                      <b className={row.n ? "text-gray-900 dark:text-white" : "text-gray-300 dark:text-slate-600"}>{row.n}</b>
                      {row.amount ? <span className="ml-2 font-semibold text-rose-600">−{naira(row.amount)}</span> : null}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            {data.waybillChecks.length > 0 && (
              <div className="border-t border-gray-100 dark:border-slate-800">
                <button type="button" onClick={() => setShowFlags((v) => !v)} className="!min-h-0 flex w-full items-center justify-between px-4 py-2.5 text-[12.5px] font-semibold text-[#5B3FD9] hover:bg-gray-50 dark:hover:bg-slate-800/50">
                  <span className="inline-flex items-center gap-1.5"><Truck className="h-4 w-4" /> See the {data.waybillChecks.length} waybill flag{data.waybillChecks.length === 1 ? "" : "s"}</span>
                  <ChevronDown className={`h-4 w-4 transition-transform ${showFlags ? "rotate-180" : ""}`} />
                </button>
                {showFlags && (
                  <ul className="m-0 max-h-72 list-none space-y-2 overflow-y-auto px-4 pb-3 pt-0">
                    {data.waybillChecks.map((row) => {
                      const t = waybillCheckText(row);
                      return (
                        <li key={row.id} className={`rounded-lg border border-gray-100 px-3 py-2 text-[12px] dark:border-slate-800 ${row.state !== "charged" ? "opacity-60" : ""}`}>
                          <div className="flex items-center justify-between gap-2"><b className="text-gray-900 dark:text-slate-100">{t.title}</b><span className="whitespace-nowrap text-gray-500">{dayLabel(row.date)} · <span className={row.state === "charged" ? "font-semibold text-rose-600" : "line-through"}>−{naira(row.amount)}</span></span></div>
                          <div className="mt-0.5 text-gray-600 dark:text-slate-300">{row.waybillId ? <span className="font-mono text-[11px] text-gray-500">{row.waybillId} · </span> : null}{t.text}</div>
                          {row.state === "cancelled" && <div className="mt-0.5 text-gray-500">Cancelled by {row.decidedByName}{row.note ? `: ${row.note}` : ""}</div>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Actions */}
      {!notStarted && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 bg-gray-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/40">
          <p className="m-0 text-[12px] text-gray-500 dark:text-slate-400">
            {data.weekProblem
              ? <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />{data.weekProblem}</span>
              : status === "locked" ? <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" />Locked. This week's bonus can be paid.</span>
              : "Her bonus for this week is only paid once the Owner locks this review."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {data.canScore && (
              <button type="button" onClick={() => { setActionError(""); setScoring(true); }} className="!min-h-0 inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#5B3FD9] px-4 text-[13px] font-semibold text-white hover:bg-[#4a31c4]">
                <ClipboardCheck className="h-4 w-4" />{review ? "Change scores" : "Give scores"}
              </button>
            )}
            {data.canDecide && review && status !== "locked" && (
              <>
                <button type="button" disabled={busy} onClick={() => setReturning(true)} className="!min-h-0 inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3.5 text-[13px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:bg-slate-900"><RotateCcw className="h-4 w-4" />Return to manager</button>
                <button type="button" disabled={busy || status === "returned"} onClick={() => decide("lock")} title={status === "returned" ? "Returned: the manager scores it again first, or change the scores yourself" : undefined} className="!min-h-0 inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-[13px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"><Lock className="h-4 w-4" />{busy ? "Locking…" : "Lock week"}</button>
              </>
            )}
            {data.canDecide && status === "locked" && (
              <button type="button" disabled={busy} onClick={() => decide("reopen")} className="!min-h-0 inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-300 bg-white px-3.5 text-[13px] font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:bg-slate-900 dark:text-slate-200"><Unlock className="h-4 w-4" />Reopen</button>
            )}
          </div>
        </div>
      )}
      {actionError && <p className="m-0 border-t border-rose-200 bg-rose-50 px-5 py-2.5 text-[12.5px] font-semibold text-rose-700">{actionError}</p>}

      {scoring && <ScoreModal data={data} onClose={() => setScoring(false)} onSaved={async () => { setScoring(false); onToast?.("Scores saved."); await load(); }} />}
      {returning && <ReturnModal week={data.weekStart} onClose={() => setReturning(false)} onDone={async () => { setReturning(false); onToast?.("Returned to the manager."); await load(); }} />}
    </section>
  );
}

const sundayOfKey = (key: string) => {
  const d = new Date(`${key}T12:00:00Z`);
  return new Date(d.getTime() - d.getUTCDay() * 86_400_000).toISOString().slice(0, 10);
};

function Shell({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-slate-900" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4 dark:border-slate-800">
          <h3 className="m-0 text-[17px] font-bold text-gray-900 dark:text-white">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="!min-h-0 rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-slate-800"><X className="h-5 w-5" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        <div className="border-t border-gray-100 bg-gray-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/40">{footer}</div>
      </div>
    </div>,
    document.body
  );
}

const QUICK = [100, 95, 90, 80, 70, 50];

function ScoreModal({ data, onClose, onSaved }: { data: LbReviewPage; onClose: () => void; onSaved: () => void }) {
  const r = data.review;
  const [form, setForm] = useState({
    accuracy: r ? String(r.accuracy) : "", accuracyNote: r?.accuracyNote ?? "",
    speed: r ? String(r.speed) : "", speedNote: r?.speedNote ?? ""
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const per = data.settings.reviewDeduction;
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const acc = num(form.accuracy);
  const spd = num(form.speed);
  const off = (Number.isFinite(acc) && acc < 100 ? per : 0) + (Number.isFinite(spd) && spd < 100 ? per : 0);
  const save = async () => {
    for (const [label, v, note] of [["Accuracy", acc, form.accuracyNote], ["Speed", spd, form.speedNote]] as const) {
      if (!Number.isInteger(v) || v < 0 || v > 100) { setError(popProblem(`Give ${label} a whole number from 0 to 100.`)); return; }
      if (v < 100 && note.trim().length < 5) { setError(popProblem(`${label} is below 100: write what went wrong, so she knows why.`)); return; }
    }
    setSaving(true); setError("");
    try { await logisticsBonusApi.saveReview({ week: data.weekStart, accuracy: acc, accuracyNote: form.accuracyNote.trim() || null, speed: spd, speedNote: form.speedNote.trim() || null }); onSaved(); }
    catch (saveError: any) { setError(popProblem(String(saveError?.message ?? "The scores did not save. Check your connection and try again."))); }
    finally { setSaving(false); }
  };
  return (
    <Shell title={`Score ${data.person?.name ?? "the Inventory Manager"} · ${dayLabel(data.weekStart)} – ${dayLabel(data.weekEnd)}`} onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[13px] text-gray-600 dark:text-slate-300">Taken off: <b className={off ? "text-rose-600" : "text-gray-900 dark:text-white"}>{off ? `−${naira(off)}` : naira(0)}</b></div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="!min-h-0 h-10 rounded-xl px-4 text-[14px] font-semibold text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800">Cancel</button>
            <button type="button" disabled={saving} onClick={save} className="!min-h-0 inline-flex h-10 items-center gap-2 rounded-xl bg-[#5B3FD9] px-5 text-[14px] font-semibold text-white hover:bg-[#4a31c4] disabled:opacity-50">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}{saving ? "Saving…" : "Save scores"}</button>
          </div>
        </div>
      }>
      {error && <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
      <p className="m-0 mb-4 text-[13px] text-gray-600 dark:text-slate-300">100 means no problem at all. Anything below 100 takes <b>{naira(per)}</b> off her bonus, and you write why. The system's own fines are separate and already counted.</p>
      <div className="space-y-4">
        {(["accuracy", "speed"] as const).map((key) => {
          const q = QUESTIONS[key];
          const value = form[key];
          const v = num(value);
          const below = Number.isFinite(v) && v < 100;
          const noteKey = key === "accuracy" ? "accuracyNote" : "speedNote";
          const Icon = q.icon;
          return (
            <div key={key} className={`rounded-xl border p-4 ${below ? "border-rose-200 dark:border-rose-500/30" : "border-gray-200 dark:border-slate-700"}`}>
              <div className="flex items-center gap-1.5 text-[14px] font-bold text-gray-900 dark:text-slate-100"><Icon className="h-4 w-4 text-[#5B3FD9]" />{q.label}</div>
              <p className="m-0 mt-1 text-[12.5px] text-gray-500 dark:text-slate-400">{q.ask}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <div className="relative">
                  <input inputMode="numeric" value={value} onChange={(e) => setForm({ ...form, [key]: e.target.value.replace(/[^\d]/g, "").slice(0, 3) })} placeholder="—"
                    className="h-11 w-24 rounded-xl border border-gray-300 pr-11 pl-3 text-[18px] font-bold tabular-nums dark:border-slate-600 dark:bg-slate-800" />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-gray-400">/100</span>
                </div>
                {QUICK.map((n) => (
                  <button key={n} type="button" onClick={() => setForm({ ...form, [key]: String(n) })}
                    className={`!min-h-0 h-9 rounded-lg px-3 text-[13px] font-semibold ring-1 ${String(n) === value ? (n === 100 ? "bg-emerald-600 text-white ring-emerald-600" : "bg-rose-600 text-white ring-rose-600") : "bg-white text-gray-700 ring-gray-200 hover:bg-gray-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"}`}>{n}</button>
                ))}
                {Number.isFinite(v) && <span className={`ml-auto text-[13px] font-semibold ${below ? "text-rose-600" : "text-emerald-700 dark:text-emerald-300"}`}>{below ? `−${naira(per)}` : "Nothing off"}</span>}
              </div>
              {(below || form[noteKey]) && (
                <label className="mt-3 block">
                  <span className="text-[12.5px] font-semibold text-gray-700 dark:text-slate-200">{below ? "What went wrong? (she will see this)" : "Note (optional)"}</span>
                  <textarea value={form[noteKey]} onChange={(e) => setForm({ ...form, [noteKey]: e.target.value })} rows={2}
                    placeholder={key === "accuracy" ? "e.g. Imo hub count was 6 off and not corrected" : "e.g. 3 waybills from Tuesday were entered on Thursday"}
                    className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-[13.5px] dark:border-slate-700 dark:bg-slate-800" />
                </label>
              )}
            </div>
          );
        })}
      </div>
    </Shell>
  );
}

function ReturnModal({ week, onClose, onDone }: { week: string; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setSaving(true); setError("");
    try { await logisticsBonusApi.decideReview({ week, action: "return", note: note.trim() }); onDone(); }
    catch (saveError: any) { setError(popProblem(String(saveError?.message ?? "It did not save. Try again."))); }
    finally { setSaving(false); }
  };
  return (
    <Shell title="Return the scores to the manager" onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="!min-h-0 h-10 rounded-xl px-4 text-[14px] font-semibold text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800">Cancel</button>
          <button type="button" disabled={saving || note.trim().length < 3} onClick={submit} className="!min-h-0 h-10 rounded-xl bg-rose-600 px-4 text-[14px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{saving ? "Returning…" : "Return to manager"}</button>
        </div>
      }>
      {error && <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700">{error}</div>}
      <label className="block text-[13px] font-semibold text-gray-700 dark:text-slate-200">What should the manager look at again?</label>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} className="mt-1 w-full rounded-xl border border-gray-200 p-2.5 text-[14px] dark:border-slate-700 dark:bg-slate-800" placeholder="e.g. Speed should not be 100: 9 Dec had 17 hubs with no waybill" />
    </Shell>
  );
}
