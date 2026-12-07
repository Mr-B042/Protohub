-- Call recorder fine (Bright, 7 Dec 2026): ₦500 for a work day when a rep's
-- call recorder was off for 1 hour or more, or their phone never checked in
-- while they were working in Protohub. Charged by itself; reps can appeal.

-- Every 15 minutes in work hours: what each rep's recorder looked like.
create table if not exists public.call_recorder_slots (
  org_id  uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  day     date not null,
  slot    smallint not null check (slot between 0 and 35),  -- 9:00 = 0 … 17:45 = 35 (Lagos)
  state   text not null check (state in ('ok', 'off', 'none')),
  primary key (org_id, user_id, day, slot)
);
create index if not exists call_recorder_slots_day on public.call_recorder_slots (day);
alter table public.call_recorder_slots enable row level security;

-- One verdict per rep per work day (also when nothing was charged), so a day is judged once.
create table if not exists public.call_recorder_fines (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  user_id     uuid not null references public.users(id) on delete cascade,
  day         date not null,
  off_minutes integer not null default 0,
  no_phone    boolean not null default false,
  amount      numeric(12,2) not null default 0,
  reason      text,
  penalty_id  uuid references public.rep_penalties(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (org_id, user_id, day)
);
alter table public.call_recorder_fines enable row level security;
