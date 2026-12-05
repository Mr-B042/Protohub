/**
 * What is wrong with what a customer typed in the order form's NAME box, or
 * null when it reads as a name. The name is what the rider and the rep call
 * the customer, so an address, a phone number or an email there is a problem.
 *
 * Orders that started this: 6160 (an email), 6851 (5 Dec 2026: "Plot 1012,
 * cadastral zone Behind Central" - the address), 5208 (a phone number),
 * 2818 (a name with the phone number after it). Checked on the last 4,000
 * orders: the rules below flagged only those mistakes, no real names.
 */

// Words that belong in an address, never in a person's name. Kept to words a
// Nigerian name does not contain; "no", "st" and "lane" are left out on purpose.
const ADDRESS_WORDS = [
  "plot", "street", "road", "rd", "close", "crescent", "avenue", "estate", "zone",
  "junction", "jct", "behind", "opposite", "opp", "beside", "along", "layout",
  "phase", "block", "flat", "house", "off", "cadastral", "busstop", "roundabout",
  "expressway", "quarters", "qtrs", "district", "plaza"
];
const ADDRESS_WORD_RE = new RegExp(`\\b(?:${ADDRESS_WORDS.join("|")}|bus\\s+stop)\\b`, "i");

const squash = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export type CustomerNameIssue = "email" | "phone" | "address" | "digits";

export function customerNameIssue(name: string, address = ""): CustomerNameIssue | null {
  const value = name.trim();
  if (!value) return null; // empty is the "required" message's job
  if (value.includes("@")) return "email";
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 7) return "phone";
  const typedAddress = squash(address);
  if (ADDRESS_WORD_RE.test(value) || (typedAddress.length >= 6 && squash(value) === typedAddress)) return "address";
  if (digits.length > 0) return /^\s*\d/.test(value) ? "address" : "digits";
  return null;
}

export const CUSTOMER_NAME_MESSAGES: Record<CustomerNameIssue, string> = {
  email: "Please type your name here, not your email.",
  phone: "Please type your name here, not your phone number.",
  address: "This looks like an address. Type your name here, and your address in the delivery box below.",
  digits: "Names don't have numbers in them - please check your name."
};

/** For the "submit blocked" record: says what was wrong without the customer's words. */
export const CUSTOMER_NAME_BLOCK_REASONS: Record<CustomerNameIssue, string> = {
  email: "Name was an email address.",
  phone: "Name was a phone number.",
  address: "Name looked like an address.",
  digits: "Name had numbers in it."
};

export function customerNameProblem(name: string, address = ""): string | null {
  const issue = customerNameIssue(name, address);
  return issue ? CUSTOMER_NAME_MESSAGES[issue] : null;
}
