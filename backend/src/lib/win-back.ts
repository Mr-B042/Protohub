// Win back or not (Bright, 15 Dec 2026). The reason lists live here once and
// the app reads them from the same words (src/lib/win-back.ts mirrors them).
export const WIN_BACK_CAN = [
  "Not at home or travelled",
  "Phone was off or not reachable then",
  "Asked us to come another day",
  "Money wasn't ready",
  "Our delivery went wrong (late, wrong place, rider)",
  "Wanted a different package, colour or size",
  "Still wants it, just busy",
  "Other reason"
] as const;

export const WIN_BACK_CANNOT = [
  "Said no, doesn't want it any more",
  "Already bought it somewhere else",
  "Wrong or fake number",
  "Joke, test or duplicate order",
  "Won't pay on delivery",
  "Price too high, won't pay",
  "Insulted us or blocked our number",
  "Lives where we can't deliver",
  "Other reason"
] as const;

export type WinBack = "can_win" | "cannot_win";
export const WIN_BACK_STATUSES = new Set(["Failed", "Cancelled"]);

/** Checks one decision. Returns the problem in plain words, or null. */
export function winBackProblem(input: { decision: unknown; reason: unknown; note: unknown; status: string }): string | null {
  if (input.decision === null) return null; // clearing the decision
  if (input.decision !== "can_win" && input.decision !== "cannot_win") return "Pick \"Can win back\" or \"Can't win back\".";
  if (!WIN_BACK_STATUSES.has(input.status)) return "Only failed or cancelled orders can be sorted for winning back.";
  const list: readonly string[] = input.decision === "can_win" ? WIN_BACK_CAN : WIN_BACK_CANNOT;
  if (typeof input.reason !== "string" || !list.includes(input.reason)) return "Pick a reason from the list.";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (input.reason === "Other reason" && note.length < 5) return "You picked \"Other reason\". Write the reason in the note box (at least 5 letters).";
  if (note.length > 500) return "The note is too long. Keep it under 500 letters.";
  return null;
}

// ── Sorting from the notes (Bright, 15 Dec 2026: "sort it out with their note") ──
// The reps already write why an order died (the follow-up outcomes: "Travelled",
// "Not Ready", "Phone switched off", "Refused", "Wrong number"...). Read the notes
// newest first; the first line that clearly says why decides. Unclear notes stay
// unsorted. A decision a person saved always wins over this.
type Rule = { test: RegExp; decision: WinBack; reason: string };
const RULES: Rule[] = [
  // Can't win back - checked first on each line, a clear "no" beats softer words.
  { test: /wrong (phone )?number|fake (number|order)|number (does not|doesn'?t) exist|not (a )?(real|valid) number/i, decision: "cannot_win", reason: "Wrong or fake number" },
  { test: /\b(prank|joke|test order|duplicate|double order|ordered twice)\b/i, decision: "cannot_win", reason: "Joke, test or duplicate order" },
  { test: /bought (it )?(somewhere|elsewhere|from (another|the market|someone))|already (bought|has one|got one)/i, decision: "cannot_win", reason: "Already bought it somewhere else" },
  { test: /\b(insult|abus|blocked (us|our|me|the)|rude to)/i, decision: "cannot_win", reason: "Insulted us or blocked our number" },
  { test: /out of coverage|can'?t deliver to|cannot deliver to|not (in )?our (delivery )?area|no (agent|delivery) (in|to)/i, decision: "cannot_win", reason: "Lives where we can't deliver" },
  { test: /(won'?t|will not|refus\w* to) pay (on|before|upfront)|pay after (use|using)|wants? to pay after/i, decision: "cannot_win", reason: "Won't pay on delivery" },
  { test: /too (expensive|costly)|price (is )?too high|can'?t afford/i, decision: "cannot_win", reason: "Price too high, won't pay" },
  { test: /not interested|no longer (interested|needs?|wants?)|doesn'?t want|don'?t want|changed (her|his|their) mind|\brefused\b|\brejected\b/i, decision: "cannot_win", reason: "Said no, doesn't want it any more" },
  // Can win back.
  { test: /travel|out of town|not (at )?home|not around|in the village|away (from|till|until)/i, decision: "can_win", reason: "Not at home or travelled" },
  { test: /salary|payday|pay ?day|no money|money (isn'?t|is not|not) ready|not (financially )?ready|broke|end of (the )?month/i, decision: "can_win", reason: "Money wasn't ready" },
  { test: /reschedul|another day|next (week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow|call ?back|callback|in 2-3 days|later date/i, decision: "can_win", reason: "Asked us to come another day" },
  { test: /rider|agent (came |was )?late|came late|wrong (address|place|location)|delivery (was )?late|didn'?t (come|show)/i, decision: "can_win", reason: "Our delivery went wrong (late, wrong place, rider)" },
  { test: /(another|different) (colou?r|size|package|one)|wants? (the )?(bigger|smaller)|change (the )?package/i, decision: "can_win", reason: "Wanted a different package, colour or size" },
  { test: /out of stock|product unavailable|we (had|have) no stock/i, decision: "can_win", reason: "Other reason" },
  { test: /switched? off|not picking|not answering|not available|no answer|unanswered|not reachable|unreachable|line busy|number busy|not going|didn'?t pick|did not pick|rang out/i, decision: "can_win", reason: "Phone was off or not reachable then" },
  { test: /\bbusy\b|spouse|husband|wife|approval|whatsapp details|wants discount|still interested|will call/i, decision: "can_win", reason: "Still wants it, just busy" }
];

export type WinBackSuggestion = { decision: WinBack; reason: string; fromNote: string };

/** Sorts one order from its notes (newest line first). Null when nothing clear. */
export function suggestWinBack(notes: Array<string | null | undefined>): WinBackSuggestion | null {
  const lines = notes.flatMap((n) => String(n ?? "").split("\n")).map((l) => l.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    for (const rule of RULES) {
      if (rule.test.test(line)) return { decision: rule.decision, reason: rule.reason, fromNote: line.slice(0, 200) };
    }
  }
  return null;
}
