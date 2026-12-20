// Phone numbers by country (Bright, 20 Dec 2026: Edge Brusher Max in Kenya,
// Ghana, Tanzania, Ivory Coast, DR Congo and Cameroon, after Zambia).
// Numbers are saved the way people in that country write them; Meta gets the
// full international digits.

type PhoneRule = { dial: string; digits: number; trunkZero: boolean; mobile: RegExp };

/** Lower-case ISO country → its rule. `digits` = national number without the trunk 0. */
export const PHONE_RULES: Record<string, PhoneRule> = {
  ng: { dial: "234", digits: 10, trunkZero: true, mobile: /^[789]/ },
  zm: { dial: "260", digits: 9, trunkZero: true, mobile: /^[79]/ },
  ke: { dial: "254", digits: 9, trunkZero: true, mobile: /^[17]/ },
  gh: { dial: "233", digits: 9, trunkZero: true, mobile: /^[235]/ },
  tz: { dial: "255", digits: 9, trunkZero: true, mobile: /^[67]/ },
  cd: { dial: "243", digits: 9, trunkZero: true, mobile: /^[89]/ },
  // Ivory Coast: 10 digits since 2021 and the leading 0 is part of the number (07 07 12 34 56).
  ci: { dial: "225", digits: 10, trunkZero: false, mobile: /^0[157]/ },
  // Cameroon: 9 digits, no trunk 0 (677 12 34 56).
  cm: { dial: "237", digits: 9, trunkZero: false, mobile: /^[26]/ }
};

const ruleOf = (country: string | null | undefined) => PHONE_RULES[String(country ?? "ng").toLowerCase()] ?? PHONE_RULES.ng;

/** Pure: the national number however it was typed (+254 7…, 07…, 7…). */
export function nationalNumber(country: string | null | undefined, value: string | null | undefined) {
  const rule = ruleOf(country);
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith(rule.dial) && digits.length > rule.digits) digits = digits.slice(rule.dial.length);
  if (digits.length === rule.digits + 1 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

/** Pure: the number as saved (0712345678 in Kenya, 677123456 in Cameroon); unchanged when it isn't a mobile number. */
export function phoneForSave<T extends string | null | undefined>(country: string | null | undefined, value: T): T | string {
  const rule = ruleOf(country);
  const core = nationalNumber(country, value);
  if (core.length !== rule.digits || !rule.mobile.test(core)) return value;
  return rule.trunkZero ? `0${core}` : core;
}

/** Pure: full international digits for Meta (254712345678); just the digits when unsure. */
export function internationalDigits(country: string | null | undefined, value: string | null | undefined) {
  const rule = ruleOf(country);
  const digits = String(value ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  const core = nationalNumber(country, value);
  return core.length === rule.digits ? `${rule.dial}${core}` : digits;
}
