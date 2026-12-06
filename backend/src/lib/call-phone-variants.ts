import { nigerianPhoneCore } from "./ng-phone.js";

/** Every way the same number may have been saved on an older order or cart. */
export function phoneVariants(raw: string): string[] {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const core = nigerianPhoneCore(raw);
  const out = new Set<string>();
  const add = (v: string) => { if (v && v.length >= 7) out.add(v); };
  add(String(raw ?? "").trim());
  add(digits);
  if (/^[789]\d{9}$/.test(core)) {
    add(core); add(`0${core}`); add(`234${core}`); add(`+234${core}`);
  } else if (digits.length >= 9) {
    // Other countries (Zambia, Ghana): match the last 9 digits as typed with or without 0.
    const tail = digits.slice(-9);
    add(tail); add(`0${tail}`);
  }
  // PostgREST .or() breaks on commas, brackets and quotes.
  return [...out].filter((v) => /^[+\d]+$/.test(v));
}
