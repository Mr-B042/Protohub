-- Stock Buying, Part 2: the Stock Fund (Bright, 5 Dec 2026, design 2).
-- Money kept only for buying stock, in its own bank account.
--   * Every agent payment holds the product cost of its order: that part is
--     stock money. Each Sunday the Owner moves last week's stock money into
--     the Stock account and ticks "I have moved it".
--   * Stock buys are paid from the fund. When a buy costs more than the fund
--     holds, the rest is "profit used for stock" and is recorded as such.
--
-- Balance = opening amount + weekly moves - fund part of stock buys.
-- LABELS AND RECORDS ONLY: nothing here writes to bank_accounts, expenses or
-- remittance_transactions (same rule as Reserves), so Cash Flow is untouched.

create table if not exists public.stock_fund_settings (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  bank_account_id uuid references public.bank_accounts(id) on delete set null,
  bank_account_label text not null default '',
  opening_amount numeric(16,2) not null default 0 check (opening_amount >= 0),
  started_on date not null,
  updated_by_name text,
  updated_at timestamptz not null default now()
);
alter table public.stock_fund_settings enable row level security;
drop policy if exists stock_fund_settings_select on public.stock_fund_settings;
create policy stock_fund_settings_select on public.stock_fund_settings for select using (org_id = private.auth_org_id());

-- One move per branch per Sunday week. expected_amount is frozen when the
-- move is ticked, so a later payment or cost edit can't rewrite what was asked.
create table if not exists public.stock_fund_moves (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  week_start date not null,
  expected_amount numeric(16,2) not null default 0,
  amount numeric(16,2) not null check (amount >= 0),
  moved_on date not null,
  note text,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (branch_id, week_start)
);
alter table public.stock_fund_moves enable row level security;
drop policy if exists stock_fund_moves_select on public.stock_fund_moves;
create policy stock_fund_moves_select on public.stock_fund_moves for select using (org_id = private.auth_org_id());

-- How each stock buy was paid, frozen when it was recorded.
alter table public.stock_buys
  add column if not exists fund_paid numeric(16,2) not null default 0 check (fund_paid >= 0),
  add column if not exists profit_paid numeric(16,2) not null default 0 check (profit_paid >= 0);
