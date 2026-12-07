-- Receipt History showed 12:00 pm on every entry (Bright, 7 Dec 2026: "all the
-- same time frame, not real time, very difficult to track where errors come
-- from"). received_at is the DAY the cash was received, saved at 12:00; the
-- moment an entry was typed in was never stored. logged_at is that moment.
-- Old entries stay NULL (their real time is unknown); new ones get now().
alter table public.remittance_transactions add column if not exists logged_at timestamptz;
alter table public.remittance_transactions alter column logged_at set default now();
create index if not exists remittance_transactions_org_logged on public.remittance_transactions (org_id, logged_at desc);
