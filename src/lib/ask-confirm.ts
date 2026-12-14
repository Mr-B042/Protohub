// askConfirm(): the styled "are you sure?" popup in place of window.confirm()
// (Bright, 14 Dec 2026). Await it: `if (!(await askConfirm("Delete X?"))) return;`
// components/ConfirmPopup.tsx (ConfirmHost, mounted in App) draws it. Where no
// host is mounted, it falls back to the browser's own box so nothing breaks.

export type ConfirmOptions = { detail?: string; confirmLabel?: string; danger?: boolean };
export type ConfirmRequest = ConfirmOptions & { id: number; message: string; resolve: (answer: boolean) => void };

let listener: ((req: ConfirmRequest) => void) | null = null;
let nextId = 1;

export function subscribeConfirm(fn: (req: ConfirmRequest) => void) {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}

export function askConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (!listener) return Promise.resolve(typeof window !== "undefined" ? window.confirm(message) : false);
  const fn = listener;
  return new Promise((resolve) => fn({ id: nextId++, message, resolve, ...options }));
}

const ACTIONS = ["delete", "remove", "disconnect", "reset", "void", "undo", "deactivate", "stop", "withdraw", "untick", "unsubscribe", "close", "sign", "assign", "send", "approve", "mark", "switch", "start", "make", "add", "show", "hide", "put", "save", "publish", "replace", "continue"];
const DANGER = /^(delete|remove|disconnect|reset|void|undo|deactivate|stop|withdraw|untick|unsubscribe|sign .* out|close without saving)\b/i;

/** "Delete X? It can't be undone." -> question + the rest. Exported for tests. */
export function splitQuestion(message: string): { question: string; detail: string } {
  const text = message.trim();
  const m = text.match(/^([^?]{3,220}\?)\s+([\s\S]+)$/);
  if (m) return { question: m[1], detail: m[2] };
  // "That is ₦5,000 more than you owe. Save it anyway?" -> question last
  const last = text.match(/^([\s\S]+?[.!])\s+([^.?!]{3,120}\?)$/);
  if (last) return { question: last[2], detail: last[1] };
  return { question: text, detail: "" };
}

export const isDangerQuestion = (message: string) => DANGER.test(splitQuestion(message).question.trim()) || /\b(can't|cannot) be (undone|brought back)\b/i.test(message);

/** The main button's word: the action the question starts with, else "Yes, go ahead". */
export function confirmLabelFor(message: string): string {
  const q = splitQuestion(message).question.trim();
  const first = (q.match(/^[A-Za-z]+/)?.[0] ?? "").toLowerCase();
  if (first === "sign" && /\bout\b/i.test(q)) return "Sign out";
  if (first === "close" && /without saving/i.test(q)) return "Close without saving";
  if (ACTIONS.includes(first)) return first.charAt(0).toUpperCase() + first.slice(1);
  return "Yes, go ahead";
}
