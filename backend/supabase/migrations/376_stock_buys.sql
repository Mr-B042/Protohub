-- Stock Buying, Part 1 (Bright, 5 Dec 2026).
-- "We keep using our profit to restock." Each buy from a supplier is recorded
-- here, next to the safe amount the Buy Plan worked out at that moment:
--   safe to buy = next month's need - what we already hold.
-- Anything above it is "extra" and must carry a reason, so overstocking is a
-- decision on record, never an accident.
--
-- A record of MONEY and pieces only. It never changes warehouse_stock: the
-- team still adds received stock the usual way in Products & Stock. Not an
-- expense row either: product cost is already counted in profit as COGS when
-- an order is delivered, so a purchase expense would count it twice.

create table if not exists public.stock_buys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  product_name text not null default '',
  supplier text not null default '',
  pieces integer not null check (pieces > 0),
  cost_per_piece numeric(14,2) not null check (cost_per_piece >= 0),
  total_cost numeric(16,2) not null check (total_cost >= 0),
  bought_on date not null,
  -- on_the_way: paid, not in the warehouse yet (counts as "on the way" in the plan)
  -- received:   arrived; from then on it is part of warehouse stock
  status text not null default 'on_the_way' check (status in ('on_the_way', 'received')),
  received_on date,
  -- Frozen at the moment of recording, so a later plan can't rewrite why it was allowed.
  safe_to_buy integer not null default 0 check (safe_to_buy >= 0),
  extra_pieces integer not null default 0 check (extra_pieces >= 0),
  extra_reason text check (extra_reason in ('bulk_discount', 'launch_push', 'supplier_running_out', 'other')),
  extra_note text,
  created_by uuid references public.users(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_buys_extra_needs_reason check (extra_pieces = 0 or extra_reason is not null)
);
create index if not exists stock_buys_branch_day_idx on public.stock_buys (branch_id, bought_on desc);
create index if not exists stock_buys_open_idx on public.stock_buys (branch_id, product_id) where status = 'on_the_way';
alter table public.stock_buys enable row level security;
drop policy if exists stock_buys_select on public.stock_buys;
create policy stock_buys_select on public.stock_buys for select using (org_id = private.auth_org_id());

-- How the Buy Plan reads "need": average of the last N full months, covering M months ahead,
-- and when held stock counts as overstocked. One row per branch.
create table if not exists public.stock_buy_settings (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  months_to_average integer not null default 3 check (months_to_average between 1 and 12),
  months_to_cover numeric(4,2) not null default 1 check (months_to_cover > 0 and months_to_cover <= 6),
  overstock_months numeric(4,2) not null default 1.5 check (overstock_months > 0 and overstock_months <= 12),
  updated_by_name text,
  updated_at timestamptz not null default now()
);
alter table public.stock_buy_settings enable row level security;
drop policy if exists stock_buy_settings_select on public.stock_buy_settings;
create policy stock_buy_settings_select on public.stock_buy_settings for select using (org_id = private.auth_org_id());
