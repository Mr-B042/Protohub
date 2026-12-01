/**
 * Read-only accounts (Bright, 1 Dec 2026: "I want it to read all things").
 *
 * A users row with read_only = true (the Luna reporting bot) reads with the
 * Owner's reach and can never write. Its STORED role is untouched (Viewer),
 * so code that looks up "the Owner" in the database never finds the bot.
 *
 * ⚠️ The write block is by HTTP method in requireAuth, so it covers every
 * route at once, including ones added later. Login and refresh never go
 * through requireAuth, so the bot can still sign in and stay signed in.
 */

export const READ_ONLY_READ_ROLE = "Owner" as const;

export const READ_ONLY_MESSAGE =
  "This account can only read. It cannot save, change or delete anything. Ask the Owner to make the change.";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Writes a read-only account may still make: signing itself out. */
const ALLOWED_WRITES = new Set(["/api/auth/logout"]);

/** True when a read-only account must be refused this request. */
export function readOnlyBlocks(method: string, url: string): boolean {
  if (READ_METHODS.has(String(method).toUpperCase())) return false;
  const path = String(url).split("?")[0].replace(/\/+$/, "");
  return !ALLOWED_WRITES.has(path);
}
