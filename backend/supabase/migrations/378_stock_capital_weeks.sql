-- Stock Buying, Part 3: Stock Health (Bright, 5 Dec 2026, design 3).
-- Capital = stock at cost + Stock Fund + cash still with agents. Saved once
-- per Sunday week (the latest reading of that week wins) so the 12-week trend
-- can be drawn. Records only: nothing else reads or writes from here.

create table if not exists public.stock_capital_weeks (
  branch_id uuid not null references public.branches(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  week_start date not null,
  stock_value numeric(16,2) not null default 0,
  fund numeric(16,2) not null default 0,
  with_agents numeric(16,2) not null default 0,
  total numeric(16,2) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (branch_id, week_start)
);
alter table public.stock_capital_weeks enable row level security;
drop policy if exists stock_capital_weeks_select on public.stock_capital_weeks;
create policy stock_capital_weeks_select on public.stock_capital_weeks for select using (org_id = private.auth_org_id());
