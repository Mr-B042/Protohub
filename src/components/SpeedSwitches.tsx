import { useEffect, useState } from "react";
import { Power } from "lucide-react";
import { featureSwitchesApi, type FeatureSwitch } from "../lib/api";

/**
 * Speed switches (Phase 3A, 28 Dec 2026). Owner only. Each speed change that is
 * rolled out slowly has one switch here. Off = the app behaves exactly as
 * before, from the next list download; nothing is cached on the server.
 */
export default function SpeedSwitches() {
  const [switches, setSwitches] = useState<FeatureSwitch[] | null>(null);
  const [ready, setReady] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    let live = true;
    featureSwitchesApi.list()
      .then((result) => { if (live) { setSwitches(result.switches); setReady(result.ready); } })
      .catch((err) => { if (live) setError(`Could not load the speed switches. ${(err as Error)?.message ?? "Try again."}`); });
    return () => { live = false; };
  }, []);

  const flip = async (row: FeatureSwitch) => {
    setBusy(row.key);
    setError("");
    setDone("");
    try {
      const result = await featureSwitchesApi.set(row.key, !row.on);
      setSwitches(result.switches);
      setDone(!row.on
        ? `${row.label}: on. Each device switches over the next time it downloads its lists (sign-in or reload).`
        : `${row.label}: off. Lists download exactly as before from the next download.`);
    } catch (err) {
      setError(`Could not change "${row.label}". ${(err as Error)?.message ?? "Try again."}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3" aria-label="Speed switches">
      <h2 className="text-base font-bold text-gray-800">Speed switches</h2>
      <p className="text-sm text-gray-500">Owner only. Speed changes that are switched on one at a time. Off means the app works exactly as before.</p>
      {error ? <p className="m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-700">{error}</p> : null}
      {done ? <p className="m-0 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] font-semibold text-emerald-800">{done}</p> : null}
      {!ready ? <p className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] font-semibold text-amber-800">Not set up on the database yet (migration 402). Every switch stays off until then.</p> : null}
      {!switches ? (error ? null : <p className="m-0 text-[13px] text-gray-500">Loading the switches…</p>) : (
        <ul className="m-0 list-none divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white p-0">
          {/* Bonus switches live on Staff Bonuses, next to the numbers they change. */}
          {switches.filter((row) => !row.key.startsWith("bonus.")).map((row) => (
            <li key={row.key} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[13.5px] font-bold text-gray-900">{row.label}</p>
                <p className="m-0 text-[12px] text-gray-500">{row.detail}</p>
                {row.updatedAt ? <p className="m-0 mt-0.5 text-[11.5px] text-gray-500">Last changed {new Date(row.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" })}{row.updatedBy ? ` by ${row.updatedBy}` : ""}</p> : null}
              </div>
              <button type="button" role="switch" aria-checked={row.on} aria-label={`${row.label}: ${row.on ? "on" : "off"}`}
                disabled={busy !== null || !ready} onClick={() => flip(row)}
                className={`!min-h-0 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-bold disabled:opacity-60 ${row.on ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-gray-300 bg-gray-100 text-gray-600"}`}>
                <Power className="h-3.5 w-3.5" />{busy === row.key ? "Saving…" : row.on ? "On" : "Off"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
