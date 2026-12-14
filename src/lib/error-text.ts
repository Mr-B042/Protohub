// Splits an error message into WHAT'S WRONG and HOW TO FIX IT for the error
// popup (components/ErrorPopup.tsx). Pure text, no screen code, so it can be tested.

const FIX_START = /^(type|pick|choose|select|tap|click|press|fill|enter|add|write|say|describe|refresh|reload|wait|ask|open|go|check|make|set|remove|delete|try|sign in|log in|use|put|upload|attach|tick|untick|keep|change|turn|move|record|log|save|send|contact|call|scroll|clear|close|leave|give|reduce|lower|raise|increase|shorten|correct|fix|confirm|approve|first|then|for now|to (fix|do|save|go on|continue)|please|if (it|this|that|you)|you (can|need|must|have to|should))\b/i;

export type ErrorParts = { title: string; problems: string[]; fixes: string[] };

const sentences = (text: string) =>
  (text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [text]).map((s) => s.trim()).filter(Boolean);

/** Splits a plain message into the problem(s) and the fix. Exported for tests. */
export function splitErrorText(message: string, failed: boolean): ErrorParts {
  let text = message.trim();
  let notSaved = false;
  if (/^not saved( again)?[,.:]?\s*/i.test(text)) {
    notSaved = true;
    text = text.replace(/^not saved( again)?[,.:]?\s*/i, (m) => (/again/i.test(m) ? "Not saved again, " : "")).trim();
  }
  const problems: string[] = [];
  const fixes: string[] = [];
  const lines = text.split(/\n+/).map((l) => l.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
  for (const line of lines) {
    if (lines.length > 1) {
      // One problem per line (a form's field list). A line that is itself an
      // instruction still goes under the fix.
      if (FIX_START.test(line)) fixes.push(line); else problems.push(line);
      continue;
    }
    for (const s of sentences(line)) {
      if (FIX_START.test(s) || /^(tap|click) report a bug\b/i.test(s)) fixes.push(s);
      else problems.push(s);
    }
  }
  const count = problems.length;
  const title = failed || notSaved
    ? (notSaved ? "This wasn't saved" : "This didn't go through")
    : count > 1 ? `Fix ${count} things first` : "One thing first";
  if (fixes.length === 0) {
    fixes.push(failed || notSaved
      ? "Check what you typed or picked, then try again. If it still won't go through, tap Report a Bug so we can fix it."
      : "Fix the box named above, then try again.");
  }
  if (problems.length === 0) problems.push(failed ? "Something stopped this from going through." : "Something on this form isn't filled in yet.");
  return { title, problems, fixes };
}
