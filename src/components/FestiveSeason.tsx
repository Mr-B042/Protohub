// Christmas season look (Bright, 15 Dec 2026): falling snow, twinkling lights
// along the top bar, a Santa hat on the logo and a season's greeting in the
// sidebar. On from 1 Dec to 6 Jan (Lagos time) only, for everyone. Each person
// can switch the snow off for themselves; it never blocks a tap (pointer-events
// none), sits under every popup, and stops moving for people who ask their
// phone for less motion.
import { useEffect, useMemo, useState } from "react";

const OFF_KEY = "protohub.festive.snowOff";

export function isFestiveSeason(now = new Date()): boolean {
  const lagos = new Date(now.toLocaleString("en-US", { timeZone: "Africa/Lagos" }));
  const m = lagos.getMonth(), d = lagos.getDate();
  return m === 11 || (m === 0 && d <= 6);
}

export function useFestiveSeason() {
  const [active, setActive] = useState(() => isFestiveSeason());
  const [snowOff, setSnowOff] = useState(() => {
    try { return localStorage.getItem(OFF_KEY) === "1"; } catch { return false; }
  });
  useEffect(() => {
    const t = window.setInterval(() => setActive(isFestiveSeason()), 60 * 60 * 1000);
    return () => window.clearInterval(t);
  }, []);
  const toggleSnow = () => setSnowOff((v) => {
    const next = !v;
    try { localStorage.setItem(OFF_KEY, next ? "1" : "0"); } catch { /* private mode */ }
    return next;
  });
  return { active, snowOn: active && !snowOff, toggleSnow };
}

/** Gentle snowfall over the whole app. Pure CSS, ~40 flakes. */
// Phones get far fewer flakes; every animation only moves or fades (no layout,
// no shadows, no filters) so it stays on the GPU and the app keeps scrolling.
const isSmallScreen = () => typeof window !== "undefined" && (window.matchMedia?.("(max-width: 1023px)").matches || window.matchMedia?.("(pointer: coarse)").matches);

export function FestiveSnow() {
  const count = isSmallScreen() ? 14 : 36;
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  const flakes = useMemo(() => Array.from({ length: count }, (_, i) => {
    const r = (n: number) => { const x = Math.sin(i * 9301 + n * 49297) * 233280; return x - Math.floor(x); };
    return {
      left: r(1) * 100,
      size: 4 + r(2) * 7,
      duration: 9 + r(3) * 12,
      delay: -r(4) * 20,
      drift: (r(5) - 0.5) * 80,
      opacity: 0.6 + r(6) * 0.4,
      glyph: r(7) > 0.6
    };
  }), [count]);
  if (hidden) return null;
  return (
    <div className="festive-snow" aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          className={f.glyph ? "festive-flake festive-flake-glyph" : "festive-flake"}
          style={{
            left: `${f.left}%`,
            width: f.glyph ? undefined : f.size,
            height: f.glyph ? undefined : f.size,
            fontSize: f.glyph ? f.size + 6 : undefined,
            opacity: f.opacity,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            ["--drift" as any]: `${f.drift}px`
          }}
        >{f.glyph ? "❄" : null}</span>
      ))}
    </div>
  );
}

const BULB_COLOURS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#f97316", "#ec4899"];

/** A string of twinkling bulbs hanging under the top bar. */
export function FestiveLights() {
  const bulbs = Array.from({ length: isSmallScreen() ? 16 : 36 }, (_, i) => i);
  return (
    <div className="festive-lights" aria-hidden="true">
      <svg className="festive-lights-wire" preserveAspectRatio="none" viewBox="0 0 100 6"><path d="M0 1 Q 2.5 6 5 1 T 10 1 T 15 1 T 20 1 T 25 1 T 30 1 T 35 1 T 40 1 T 45 1 T 50 1 T 55 1 T 60 1 T 65 1 T 70 1 T 75 1 T 80 1 T 85 1 T 90 1 T 95 1 T 100 1" fill="none" stroke="currentColor" strokeWidth="0.35" vectorEffect="non-scaling-stroke" /></svg>
      {bulbs.map((i) => (
        <span
          key={i}
          className="festive-bulb"
          style={{
            left: `${(i + 0.5) * (100 / bulbs.length)}%`,
            top: i % 2 === 0 ? 5 : 3,
            ["--bulb" as any]: BULB_COLOURS[i % BULB_COLOURS.length],
            animationDelay: `${(i % 6) * 0.35}s`
          }}
        />
      ))}
    </div>
  );
}

/** Santa hat that sits on a logo. Put it inside a `relative` box. */
export function SantaHat({ small = false }: { small?: boolean }) {
  return (
    <svg className={`festive-hat ${small ? "festive-hat-sm" : ""}`} viewBox="0 0 64 52" aria-hidden="true">
      <path d="M8 40 C 14 14, 34 2, 52 10 C 46 14, 44 22, 46 30 L 8 40 Z" fill="#dc2626" />
      <path d="M14 34 C 20 18, 34 10, 48 12" fill="none" stroke="#ef4444" strokeWidth="3" strokeLinecap="round" opacity="0.6" />
      <rect x="3" y="36" width="50" height="11" rx="5.5" fill="#fff" />
      <circle cx="54" cy="10" r="6.5" fill="#fff" />
    </svg>
  );
}

/** Season's greeting card for the sidebar, with the snow switch. */
export function FestiveGreeting({ collapsed, snowOn, onToggleSnow }: { collapsed: boolean; snowOn: boolean; onToggleSnow: () => void }) {
  const lagos = new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Lagos" }));
  const newYear = lagos.getMonth() === 0 || (lagos.getMonth() === 11 && lagos.getDate() >= 27);
  if (collapsed) {
    return (
      <button type="button" className="!min-h-0 festive-tree-btn mx-auto mt-2 flex shrink-0 h-9 w-9 items-center justify-center rounded-xl bg-white/5 text-lg hover:bg-white/10" title={snowOn ? "Turn the snow off" : "Turn the snow on"} onClick={onToggleSnow}>🎄</button>
    );
  }
  return (
    <div className="festive-greeting shrink-0 mx-3 mt-3 overflow-hidden rounded-2xl border border-white/10 px-3.5 py-3">
      <div className="flex items-center gap-2.5">
        <span className="festive-tree text-2xl leading-none">🎄</span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13px] font-extrabold leading-tight text-white">{newYear ? "Happy New Year!" : "Merry Christmas!"}</p>
          <p className="m-0 mt-0.5 text-[11px] leading-tight text-white/70">{newYear ? "Here's to a great year of sales." : "Thank you for a great year, team."}</p>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={snowOn}
        className="!min-h-0 mt-2.5 flex w-full items-center justify-between rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-white/85 hover:bg-white/15"
        onClick={onToggleSnow}
      >
        <span>❄ Falling snow</span>
        <span className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${snowOn ? "bg-emerald-400" : "bg-white/25"}`}>
          <span className={`absolute h-3 w-3 rounded-full bg-white shadow transition-all ${snowOn ? "left-3.5" : "left-0.5"}`} />
        </span>
      </button>
    </div>
  );
}
