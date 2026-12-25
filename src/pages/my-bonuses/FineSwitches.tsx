import { useState } from "react";
import { Power } from "lucide-react";
import { fineSwitchesApi } from "../../lib/api";
import { setFineSwitches, useFineSwitches } from "../../lib/fine-switches";
import { Panel } from "./kit";

/**
 * Fine switches (Bright, 25 Dec 2026): "add a button for all these so I can
 * decide to on/off it". Off = nothing is charged for any day it stays off,
 * even later. On again = charged from today.
 */
export default function FineSwitches({ onToast }: { onToast?: (message: string) => void }) {
  const switches = useFineSwitches();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const flip = async (kind: string, on: boolean, label: string) => {
    setBusy(kind);
    setError("");
    try {
      const result = await fineSwitchesApi.set(kind, on, on ? "" : "Switched off by the Owner");
      setFineSwitches(result.switches);
      onToast?.(on ? `${label}: on again. Charged from today.` : `${label}: off. Nothing is charged while it stays off.`);
    } catch (err) {
      setError(`Could not change "${label}". ${(err as Error)?.message ?? "Try again."}`);
    } finally {
      setBusy(null);
    }
  };

  const offCount = switches?.filter((row) => !row.on).length ?? 0;
  const groups = ["Sales reps", "Logistics", "Everyone"];

  return (
    <Panel title="Fine switches" sub={switches ? `${offCount} of ${switches.length} off. Off means nothing is charged for those days, even later.` : "Loading…"}>
      {error ? <p className="m-0 mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-700">{error}</p> : null}
      {!switches ? <p className="m-0 text-[13px] text-gray-500">Loading the switches…</p> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {groups.map((group) => {
            const rows = switches.filter((row) => row.who === group);
            if (!rows.length) return null;
            return (
              <div key={group}>
                <p className="m-0 mb-2 text-[12px] font-bold uppercase tracking-wide text-gray-500">{group}</p>
                <ul className="m-0 list-none divide-y divide-gray-100 rounded-xl border border-gray-200 p-0 dark:divide-slate-800 dark:border-slate-800">
                  {rows.map((row) => (
                    <li key={row.kind} className="flex items-center gap-3 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="m-0 text-[13.5px] font-bold text-gray-900 dark:text-white">{row.label}</p>
                        <p className="m-0 text-[12px] text-gray-500">{row.detail}</p>
                        {!row.on && row.offSince ? <p className="m-0 mt-0.5 text-[11.5px] font-semibold text-amber-700">Off since {new Date(`${row.offSince}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}{row.why ? ` · ${row.why}` : ""}</p> : null}
                      </div>
                      <button type="button" role="switch" aria-checked={row.on} aria-label={`${row.label}: ${row.on ? "on" : "off"}`}
                        disabled={busy !== null} onClick={() => flip(row.kind, !row.on, row.label)}
                        className={`!min-h-0 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-bold disabled:opacity-60 ${row.on ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-gray-300 bg-gray-100 text-gray-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"}`}>
                        <Power className="h-3.5 w-3.5" />{busy === row.kind ? "Saving…" : row.on ? "On" : "Off"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
