import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { plainPhone, writeClipboard } from "../lib/clipboard";

/**
 * Small "copy this phone number" button. Sits next to a phone number or a
 * Call button. Shows a tick when copied; if the browser blocks copying it
 * turns red and says how to copy by hand (never fails silently).
 */
export function CopyPhoneButton({ phone, who, size = "sm", className = "" }: {
  phone: string | null | undefined;
  /** Whose number, for the tooltip: "customer", "agent", a name… */
  who?: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const text = plainPhone(phone);
  if (!text) return null;
  const box = size === "md" ? "h-8 w-8" : size === "xs" ? "h-5 w-5" : "h-6 w-6";
  const icon = size === "md" ? "h-4 w-4" : size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5";
  const label = who ? `${who}'s number` : "phone number";
  return (
    <button
      type="button"
      aria-label={state === "done" ? `Copied ${text}` : `Copy ${label} ${text}`}
      title={state === "failed"
        ? "Your browser blocked copying. Press and hold the number (or select it) and copy it by hand."
        : state === "done" ? `Copied ${text}` : `Copy ${label}`}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ok = await writeClipboard(text);
        setState(ok ? "done" : "failed");
        window.setTimeout(() => setState("idle"), ok ? 1500 : 4000);
      }}
      className={`!min-h-0 inline-flex ${box} shrink-0 items-center justify-center rounded-md border align-middle transition ${
        state === "done" ? "border-emerald-200 bg-emerald-50 text-emerald-600"
        : state === "failed" ? "border-rose-200 bg-rose-50 text-rose-600"
        : "border-gray-200 bg-white text-gray-400 hover:border-[#1F8FE0] hover:text-[#1F8FE0] dark:border-slate-700 dark:bg-slate-900"
      } ${className}`}
    >
      {state === "done" ? <Check className={icon} /> : <Copy className={icon} />}
    </button>
  );
}
