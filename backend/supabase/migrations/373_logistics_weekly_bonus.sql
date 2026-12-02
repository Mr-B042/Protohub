-- Logistics weekly bonus (Bright, 2 Dec 2026).
-- The Inventory & Logistics person earns ₦7,500 a week. Every delivered order
-- not logged in Delivered Stock Reconciliation by 8 AM the next working day
-- costs ₦50 per piece of its main product, again every working morning until
-- it is logged. Waybill follow-up fines come off the same bonus. A week below
-- zero is owed and comes off the next week.

-- Once per company (unique on org_id): never list it in BRANCH_TABLES.
create table if not exists public.logistics_bonus_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  weekly_amount integer not null default 7500 check (weekly_amount >= 0),
  per_piece integer not null default 50 check (per_piece >= 0),
  deadline_hour integer not null default 8 check (deadline_hour between 0 and 23),
  working_days integer[] not null default '{1,2,3,4,5,6}',
  days_off text[] not null default '{2026-12-25,2026-12-26,2027-01-01}',
  charges_from date not null default '2026-12-07',
  responsible_user_id uuid references public.users(id) on delete set null,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

alter table public.logistics_bonus_settings enable row level security;
drop policy if exists logistics_bonus_settings_select on public.logistics_bonus_settings;
create policy logistics_bonus_settings_select on public.logistics_bonus_settings
  for select using (org_id = private.auth_org_id());

-- One row per late delivery per working morning. Insert-only from the job:
-- a charge already written (or cancelled by the Owner) is never rewritten.
create table if not exists public.logistics_log_charges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  line_id uuid not null references public.delivered_stock_reconciliation_lines(id) on delete cascade,
  order_id text not null,
  product_id uuid,
  product_name text not null default '',
  pieces integer not null check (pieces > 0),
  delivered_at timestamptz not null,
  charge_date date not null,
  week_start date not null,
  amount integer not null check (amount >= 0),
  user_id uuid references public.users(id) on delete set null,
  user_name text not null default '',
  state text not null default 'charged' check (state in ('charged', 'not_charged', 'cancelled')),
  decided_by_name text,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (line_id, charge_date)
);

create index if not exists logistics_log_charges_week_idx
  on public.logistics_log_charges (org_id, branch_id, week_start);
create index if not exists logistics_log_charges_user_idx
  on public.logistics_log_charges (org_id, user_id, week_start);

alter table public.logistics_log_charges enable row level security;
drop policy if exists logistics_log_charges_select on public.logistics_log_charges;
create policy logistics_log_charges_select on public.logistics_log_charges
  for select using (org_id = private.auth_org_id());
