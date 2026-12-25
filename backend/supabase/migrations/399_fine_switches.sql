-- Fine switches (Bright, 25 Dec 2026): an Owner on/off switch for every fine,
-- plus the "Late" send-out countdown and its alerts. Each row is one paused
-- stretch for one kind of fine: switching OFF opens a row from that day,
-- switching ON closes it the day before. A slip is judged by the day it
-- happened, so a paused day is never charged later.
create table if not exists public.fine_pauses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  from_day date not null,
  to_day date,
  why text,
  started_by_name text,
  ended_by_name text,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create unique index if not exists fine_pauses_one_open on public.fine_pauses (org_id, kind) where to_day is null;
create index if not exists fine_pauses_org on public.fine_pauses (org_id);
alter table public.fine_pauses enable row level security;

-- Festive break: everything off from 24 Dec 2026 (already paused in code since PR #1219).
insert into public.fine_pauses (org_id, kind, from_day, why, started_by_name)
select o.id, k.kind, date '2026-12-24', 'Festive break', 'Bright (festive break)'
from public.organizations o
cross join (values ('follow_up'), ('cart_log'), ('call_recorder'), ('waybill_follow_up'), ('stock_check'),
  ('late_delivery_log'), ('waybill_check'), ('inventory_score'), ('late_send'), ('no_fee'), ('manual')) as k(kind)
on conflict do nothing;
