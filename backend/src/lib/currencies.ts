// Every currency the app can store (Bright, 20 Dec 2026: Edge Brusher Max in
// Kenya, Ghana, Tanzania, Ivory Coast, DR Congo (US dollars) and Cameroon).
// Must match the database type public.currency_code (migration 397).
export const CURRENCIES = ["NGN", "USD", "GBP", "ZMW", "KES", "GHS", "TZS", "XOF", "XAF"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const isCurrency = (value: unknown): value is Currency => (CURRENCIES as readonly string[]).includes(String(value ?? "").toUpperCase());
/** The code in upper case when the app knows it; otherwise the fallback (naira). */
export const currencyOr = (value: unknown, fallback: Currency = "NGN"): Currency =>
  isCurrency(value) ? (String(value).toUpperCase() as Currency) : fallback;

export const CURRENCY_SYMBOL: Record<string, string> = {
  NGN: "₦", USD: "$", GBP: "£", ZMW: "K", KES: "KSh ", GHS: "GH₵", TZS: "TSh ", XOF: "CFA ", XAF: "FCFA "
};
export const CURRENCY_NUMBER_LOCALE: Record<string, string> = {
  NGN: "en-NG", USD: "en-US", GBP: "en-GB", ZMW: "en-ZM", KES: "en-KE", GHS: "en-GH", TZS: "en-TZ", XOF: "en-US", XAF: "en-US"
};
