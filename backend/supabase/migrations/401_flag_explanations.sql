-- Rep explanations for flagged orders (Bright, 28 Dec 2026: "the sales rep
-- doesn't see fines and can't appeal before the submit"). Late-send and
-- no-fee orders are only charged at the manager's review, after the rep has
-- sent the report. The rep now sees the flagged orders during the week and
-- can explain each one; the manager reads it beside Charge / Don't charge.
create table if not exists public.weekly_flag_explanations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid,
  week_start date not null,
  rep_id uuid not null,
  kind text not null check (kind in ('late_send', 'missing_fee')),
  order_id text not null,
  explanation text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists weekly_flag_explanations_one on public.weekly_flag_explanations (org_id, kind, order_id);
create index if not exists weekly_flag_explanations_week on public.weekly_flag_explanations (org_id, week_start);
alter table public.weekly_flag_explanations enable row level security;
