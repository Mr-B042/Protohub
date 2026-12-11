-- Inventory Manager weekly review + waybill checks (Bright, 11 Dec 2026).
--
-- 1. The weekly bonus passes through the weekly report. Each finished week a
--    Manager or Admin scores two things out of 100: Accuracy and Speed. Each
--    score below 100 takes ₦1,000 off the week's bonus (a reason is required).
--    The Owner may change the scores, then locks the week (or returns it).
--    A week's bonus is only paid once its review is locked.
-- 2. The system flags three waybill faults, ₦200 each, off the same bonus:
--      too_fast   marked Received sooner than the trip can take (at least 1
--                 hour; longer by the distance between the two states)
--      late_entry saved on a later day than the date it was sent
--      no_waybill stock sent from the warehouse to an agent hub with no
--                 waybill (one per hub per day)
-- Both start with the week of Sunday 13 Dec 2026. Additive only.

alter table public.logistics_bonus_settings
  add column if not exists review_from date not null default '2026-12-13',
  add column if not exists review_deduction integer not null default 1000 check (review_deduction >= 0),
  add column if not exists waybill_check_amount integer not null default 200 check (waybill_check_amount >= 0),
  add column if not exists waybill_checks_from date not null default '2026-12-13';

-- One review per week for the company's Inventory & Logistics person.
create table if not exists public.inventory_weekly_reviews (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  week_start date not null,
  user_id uuid references public.users(id) on delete set null,
  user_name text not null default '',
  accuracy_score integer not null check (accuracy_score between 0 and 100),
  accuracy_note text,
  speed_score integer not null check (speed_score between 0 and 100),
  speed_note text,
  deduction integer not null default 0 check (deduction >= 0),
  status text not null default 'scored' check (status in ('scored', 'locked', 'returned')),
  scored_by_id uuid references public.users(id) on delete set null,
  scored_by_name text,
  scored_at timestamptz,
  locked_by_name text,
  locked_at timestamptz,
  owner_note text,
  -- Every action, oldest first: { at, by, action, accuracy, speed, note }.
  history jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, week_start)
);
alter table public.inventory_weekly_reviews enable row level security;
drop policy if exists inventory_weekly_reviews_select on public.inventory_weekly_reviews;
create policy inventory_weekly_reviews_select on public.inventory_weekly_reviews for select using (org_id = private.auth_org_id());

-- Waybill faults the system finds. Insert-only from the job; the Owner may cancel one.
create table if not exists public.waybill_check_flags (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  kind text not null check (kind in ('too_fast', 'late_entry', 'no_waybill')),
  -- The waybill id, or "<hub id>:<day>" for stock sent with no waybill.
  ref_key text not null,
  waybill_id text,
  agent_location_id uuid references public.agent_locations(id) on delete set null,
  label text not null default '',
  flag_date date not null,
  week_start date not null,
  amount integer not null check (amount >= 0),
  detail jsonb not null default '{}',
  user_id uuid references public.users(id) on delete set null,
  user_name text not null default '',
  state text not null default 'charged' check (state in ('charged', 'not_charged', 'cancelled')),
  decided_by_name text,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, kind, ref_key)
);
create index if not exists waybill_check_flags_week_idx on public.waybill_check_flags (org_id, user_id, week_start);
alter table public.waybill_check_flags enable row level security;
drop policy if exists waybill_check_flags_select on public.waybill_check_flags;
create policy waybill_check_flags_select on public.waybill_check_flags for select using (org_id = private.auth_org_id());
