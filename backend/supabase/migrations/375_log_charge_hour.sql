-- Delivered Stock Reconciliation logging (Bright, 2 Dec 2026): a delivered
-- order is due by 9 AM the next working day, but only charged at 10 AM (and
-- again at 10 AM each working morning) if it is still not logged.
alter table public.logistics_bonus_settings
  add column if not exists charge_hour integer not null default 10 check (charge_hour between 0 and 23);
alter table public.logistics_bonus_settings
  alter column deadline_hour set default 9;
