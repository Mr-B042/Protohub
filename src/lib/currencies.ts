// Every currency the server can store (Bright, 20 Dec 2026: Kenya, Ghana,
// Tanzania, Ivory Coast, DR Congo in US dollars, Cameroon). Same list as
// backend/src/lib/currencies.ts and the database type currency_code.
export const STORED_CURRENCIES = ["NGN", "USD", "GBP", "ZMW", "KES", "GHS", "TZS", "XOF", "XAF"] as const;
export type StoredCurrency = (typeof STORED_CURRENCIES)[number];

export const isStoredCurrency = (value: unknown): value is StoredCurrency =>
  (STORED_CURRENCIES as readonly string[]).includes(String(value ?? "").toUpperCase());
/** The code in upper case when the server can store it; otherwise naira. */
export const storedCurrencyOr = (value: unknown, fallback: StoredCurrency = "NGN"): StoredCurrency =>
  isStoredCurrency(value) ? (String(value).toUpperCase() as StoredCurrency) : fallback;

const SYMBOL: Record<string, string> = { NGN: "₦", USD: "$", GBP: "£", ZMW: "K", KES: "KSh ", GHS: "GH₵", TZS: "TSh ", XOF: "CFA ", XAF: "FCFA " };
/** K1,180 · KSh 4,650 · CFA 22,500 — for short customer-facing prices. */
export const priceText = (value: number, currency: unknown = "NGN") => {
  const code = storedCurrencyOr(currency);
  return `${SYMBOL[code] ?? `${code} `}${Math.round(Number(value) || 0).toLocaleString("en-US")}`;
};
