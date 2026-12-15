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
