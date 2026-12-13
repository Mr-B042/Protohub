-- Waybill costs, one waybill at a time (Bright, 13 Dec 2026).
-- Each stock waybill gets its own delivery fee (required), storekeeper fee,
-- pickup fee or other cost. The server books them as Waybill expenses shared
-- across the waybill's main products by piece count (EXP-WBC-<waybill>-<n>).
-- Replaces the weekly typed per-product totals from the week of 13 Dec.

create table if not exists public.waybill_costs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete restrict,
  waybill_id text not null references public.waybill_records(id) on delete cascade,
  kind text not null check (kind in ('delivery', 'storekeeper', 'pickup', 'other')),
  amount numeric(14,2) not null check (amount >= 0),
  note text,
  logged_by uuid references public.users(id) on delete set null,
  logged_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (waybill_id, kind)
);
create index if not exists waybill_costs_branch_idx on public.waybill_costs (org_id, branch_id);

-- The weekly check: the Manager ticks "all waybill costs are logged", the Owner locks.
create table if not exists public.waybill_cost_weeks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  week_start date not null,
  status text not null check (status in ('checked', 'locked', 'returned')),
  check_note text,
  checked_by uuid references public.users(id) on delete set null,
  checked_by_name text,
  checked_at timestamptz,
  locked_by uuid references public.users(id) on delete set null,
  locked_by_name text,
  locked_at timestamptz,
  owner_note text,
  history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  unique (branch_id, week_start)
);

-- A wallet waybill payment names the waybill(s) it paid; it then books no
-- expense of its own (the cost is on the waybill) and marks those costs as
-- paid from the wallet.
alter table public.manager_fund_transactions add column if not exists waybill_ids text[] not null default '{}';

alter table public.waybill_costs enable row level security;
alter table public.waybill_cost_weeks enable row level security;
drop policy if exists waybill_costs_select on public.waybill_costs;
create policy waybill_costs_select on public.waybill_costs for select using (org_id = private.auth_org_id());
drop policy if exists waybill_cost_weeks_select on public.waybill_cost_weeks;
create policy waybill_cost_weeks_select on public.waybill_cost_weeks for select using (org_id = private.auth_org_id());
