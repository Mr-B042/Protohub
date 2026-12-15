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
  "Stopped answering calls and messages",
  "Was ready when we last spoke",
  "We had no stock then",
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
  "Not serious about buying",
  "Says they never ordered",
  "Already received it",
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
  { test: /wrong (phone )?(number|line)|fake (number|order)|number (does not|doesn't) (exist|connect)|(doesn't|does not|didn't|did not|never) connect|not (a )?(real|valid|correct) number|number (is )?not correct|not correct both|invalid number|incomplete number|not connecting|haven't been connecting|not even ringing|not ringing/i, decision: "cannot_win", reason: "Wrong or fake number" },
  { test: /\b(prank|joke|test order|duplicate|double order|ordered twice|repeat(ed)? order)\b|placed (the |this )?order (twice|two times)|two times|to complain about/i, decision: "cannot_win", reason: "Joke, test or duplicate order" },
  { test: /(denie[sd]|denying|deny|didn't|did not|never) (placing|place|placed|order|ordered|make|made)|not (the )?(one|person) who (placed|ordered)|someone else (placed|ordered)|doesn't know (about )?(the|this|any) order|mista|by mistake|error order|didn't (submit|know the order)/i, decision: "cannot_win", reason: "Says they never ordered" },
  { test: /(received|got) (her|his|their|the) (order|item|product|goods)|(someone|somebody) (else )?(already )?(delivered|brought|sold)|already (been )?delivered|delivered (to (him|her|them) )?by (another|a different)|(has|have) the product|has been delivered to (him|her|them)|already (has|have|gotten|got) (it|the item)/i, decision: "cannot_win", reason: "Already received it" },
  { test: /bought (it |one |the (item|product) )?(somewhere|elsewhere|from)|already (bought|purchased|has one|got one|have one)|got (it |one )?(from|elsewhere)|gotten (it |one )?(somewhere|elsewhere|from)|elsewhere|(received|gotten|got) (it |one )?from (another|other|a different)|gotten another|ordered from another|another (site|vendor|company|place|shop|seller)|from else|placed it from/i, decision: "cannot_win", reason: "Already bought it somewhere else" },
  { test: /\b(insult|abus|blocked (us|our|me|the|my)|rude to|threaten)/i, decision: "cannot_win", reason: "Insulted us or blocked our number" },
  { test: /out of coverage|outside (our )?coverage|can't deliver to|cannot deliver to|not (in )?our (delivery )?area|no (agent|delivery|hub) (in|to|at)|we don't deliver|(location|place) is (too )?far|too far|delivery fee to the location/i, decision: "cannot_win", reason: "Lives where we can't deliver" },
  { test: /(won't|will not|refus\w* to) pay (on|before|upfront)|pay after (use|using)|wants? to pay after|wants? to (see|inspect|test).* before (paying|payment)/i, decision: "cannot_win", reason: "Won't pay on delivery" },
  { test: /too (expensive|costly)|price (is )?(too high|too much|expensive|high)|is expensive|too much|can't afford|cannot afford|found (it )?cheaper|cheaper (elsewhere|somewhere)|pricing (for|it at)|(price|amount) (she|he|they) can afford|refus\w* to pay (for )?delivery|can't pay the amount|saw (it|the item) (for|at|elsewhere|in a shop)|saw it on the ad|without checking the price|on the ad was|wants? (it|the item) for \d|wanted the item for|has (only )?\d+k|too small for the price|can't buy the item for/i, decision: "cannot_win", reason: "Price too high, won't pay" },
  { test: /not serious|unserious|isn't serious|wasn't serious|no seriousness|playing (with|games)|wasting (my|our) time/i, decision: "cannot_win", reason: "Not serious about buying" },
  { test: /not interest|isn't interested|is not interested|no (more|longer) interested|no longer (needs?|wants?)|doesn't (want|need)|don't (want|need)|does not (want|need)|changed (her|his|their) mind|\brefused\b(?! (picking|responding|to (pick|respond|answer|reply)))|\brejected\b|\brejects?\b|\brejecting\b|(should|asked (me|us)? ?to|told (me|us) to|wants? (me|us)? ?to|said i should|please|i can) cancel|cancel (the|her|his|this|my) order|cancl|cancell?ed|not buying|not ready to (buy|purchase)|isn't exactly|not what (she|he|they) (thought|expected|wanted|ordered)|too small|doesn't have to pay|not (going|willing) to pay|forget about it|shouldn't contact|inferior|won't do|refus\w* to (pick|give|send)|said no\b/i, decision: "cannot_win", reason: "Said no, doesn't want it any more" },
  // Can win back.
  { test: /travel|out of (town|the state|state|the country)|not (at )?home|not around|in the village|away (from|till|until)|not in (town|lagos|abuja|the state)|not back|isn't (yet )?(back|around)|not yet back|still in [A-Z]\w+|went to|outside (the )?(state|town)/i, decision: "can_win", reason: "Not at home or travelled" },
  { test: /salary|payday|pay ?day|no money|money (isn't|is not|not) (ready|available)|not (financially )?ready|financial|broke|end of (the )?month|funds?\b|when (she|he|they|i) (get|gets|have|has) (money|cash)|(doesn't|doesnt|does not|don't) have (the |enough )?money|money (yet|now|isn't complete|is not complete)|gather (the )?money|used (up )?(the |his |her |their )?money|spent the money|emergency/i, decision: "can_win", reason: "Money wasn't ready" },
  { test: /out of stock|product (is )?unavailable|no stock|(we|i) (had|have) no stock|stock (has )?finished|didn't have stock|no (more )?(goods|item|product)s? (on|in) (shelf|stock)|item isn't available yet/i, decision: "can_win", reason: "We had no stock then" },
  { test: /riders?'?s? fault|rider (didn't|did not|couldn't|can't|could not|wanted|was late|came late|refused|delayed|never)|order was spoilt|spoilt (this|the|my|her|his) order|extort|we delayed|delayed (the )?delivery|agent (came |was )?late|came late|wrong (address|place|location)|delivery (was )?late|logistics (issue|problem|fault)|delay(ed)? (in|with) delivery|delivered late|we (didn't|did not|couldn't|could not) deliver|couldn't deliver|lack of urgency|expecting our call/i, decision: "can_win", reason: "Our delivery went wrong (late, wrong place, rider)" },
  { test: /(another|different) (colou?r|size|package|model|design)|wants? (the )?(bigger|smaller)|change (the )?package|wants? (the |a )?(shelf|rack|dispenser|brush)\b.*(not|with)|not (this|the) type|different product|just wants the/i, decision: "can_win", reason: "Wanted a different package, colour or size" },
  { test: /not (\w+ )?(respond|reply|replying|answer|picking|pick|taking|take|available)|unresponsive|isn't (\w+ )?(respond|answer|pick|reply)|doesn't (\w+ )?(respond|answer|pick|take|reply)|does not (\w+ )?(respond|answer|pick|take|reply)|hasn't (\w+ )?(respond|answer|pick|repl)|has not (respond|answer|pick|repl)|stopped (picking|answering|responding|replying)|refus\w* (picking|responding|to (pick|respond|answer|reply))|stop(ped)? picking|wasn't picking|no longer (respond|pick|answer|repl)|no (response|answer|reply)|unanswered|ignor|didn't (pick|answer|reply|respond)|did not (pick|answer|reply|respond)|won't (pick|answer|respond|reply)|end(s|ed|ing)? (the |my )?call|hung up|hanged up|hangs? up|cuts? (the |my )?call|busying|busing|goes quiet|blowing whistle|viewed .*(didn't|did not|no) (reply|respond)|left (me )?on (read|seen)|silent|ghost/i, decision: "can_win", reason: "Stopped answering calls and messages" },
  { test: /reschedul|another (day|time|date)|next (week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow|call ?back|callback|in \d+(-\d+)? days|later date|later time|weekend|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|will be available|isn't (yet )?available|not yet available|monday first/i, decision: "can_win", reason: "Asked us to come another day" },
  { test: /hold on|get back to (me|us)|will get back|reach (out )?to (me|us)|(call|text|reach|message) (me|us) (when|back|later)|(call|reach out|contact (me|us)|get back)( when|ever)|when (she|he|they)('s| is| are| will be)? (ready|available|back|free)|yet to decide|decide|reorder|order again|still interested|thinking about|will call|will let (me|us) know|consult|husband|wife|spouse|approval|wants? discount|busy\b|needs? (more )?time|waiting for an update|send (her|him|them) pictures|chatting (the )?(customer|cudtomer)|talking to the customer/i, decision: "can_win", reason: "Still wants it, just busy" },
  { test: /switched? off|not reachable|isn't reachable|unreachable|number busy|line busy|not going (through)?|out of network|network (issue|problem)|rang out|unavailable|can't hear|cannot hear|number (is )?off|voicemail|not active/i, decision: "can_win", reason: "Phone was off or not reachable then" },
  { test: /^(follow ?up|interested|confirmed)\b/i, decision: "can_win", reason: "Still wants it, just busy" },
  { test: /^ready( now)?\.?$|said (she|he|they)('s| is| are| was| were) ready|was ready/i, decision: "can_win", reason: "Was ready when we last spoke" }
];

export type WinBackSuggestion = { decision: WinBack; reason: string; fromNote: string };

/** Sorts one order from its notes (newest line first). Null when nothing clear. */
export function suggestWinBack(notes: Array<string | null | undefined>): WinBackSuggestion | null {
  const lines = notes.flatMap((n) => String(n ?? "").replace(/[\u2018\u2019\u02bc]/g, "'").split("\n")).map((l) => l.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    for (const rule of RULES) {
      if (rule.test.test(line)) return { decision: rule.decision, reason: rule.reason, fromNote: line.slice(0, 200) };
    }
  }
  return null;
}
