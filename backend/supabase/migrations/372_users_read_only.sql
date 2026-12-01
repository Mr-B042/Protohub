-- Read-only accounts (Bright, 1 Dec 2026): a reporting bot ("Luna Bot") that
-- can READ everything the Owner can, and change nothing.
--
-- The stored role stays as it is (the bot is "Viewer"), so nothing that looks
-- up "the Owner" by role - owner alerts, Telegram, payroll sign-off - ever
-- picks the bot up as a second Owner. requireAuth gives a read_only account
-- Owner reach for the request and refuses every save, change and delete.
alter table public.users add column if not exists read_only boolean not null default false;

comment on column public.users.read_only is
  'Read-only account: sees what the Owner sees, can never save, change or delete (backend/src/lib/read-only-access.ts).';
