-- Daily Stock Check (Bright, 2 Dec 2026).
-- Every working day the Logistics person pastes each agent hub's stock count.
-- Nothing by 12:00 → ₦100; a count that doesn't match the system and isn't
-- fixed within 30 minutes → ₦100. Both come off the Logistics weekly bonus.

alter table public.logistics_bonus_settings
  add column if not exists stock_check_hour integer not null default 12 check (stock_check_hour between 0 and 23),
  add column if not exists stock_check_fix_minutes integer not null default 30 check (stock_check_fix_minutes between 5 and 240),
  add column if not exists stock_check_amount integer not null default 100 check (stock_check_amount >= 0),
  add column if not exists stock_check_from date not null default '2026-12-07';

-- Every paste is kept (append-only), so the Owner sees each version.
create table if not exists public.stock_checks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  agent_location_id uuid not null references public.agent_locations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  check_date date not null,
  pasted_at timestamptz not null default now(),
  raw_text text not null default '',
  counted jsonb not null default '[]',
  system jsonb not null default '[]',
  differences jsonb not null default '[]',
  matched boolean not null,
  note text,
  user_id uuid references public.users(id) on delete set null,
  user_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists stock_checks_day_idx on public.stock_checks (org_id, check_date, agent_location_id, pasted_at);
alter table public.stock_checks enable row level security;
drop policy if exists stock_checks_select on public.stock_checks;
create policy stock_checks_select on public.stock_checks for select using (org_id = private.auth_org_id());

-- One charge per hub, per day, per kind. Insert-only from the job.
create table if not exists public.stock_check_charges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  agent_location_id uuid not null references public.agent_locations(id) on delete cascade,
  hub_label text not null default '',
  check_date date not null,
  week_start date not null,
  kind text not null check (kind in ('missed', 'mismatch')),
  amount integer not null check (amount >= 0),
  user_id uuid references public.users(id) on delete set null,
  user_name text not null default '',
  state text not null default 'charged' check (state in ('charged', 'not_charged', 'cancelled')),
  decided_by_name text,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (agent_location_id, check_date, kind)
);
create index if not exists stock_check_charges_week_idx on public.stock_check_charges (org_id, user_id, week_start);
alter table public.stock_check_charges enable row level security;
drop policy if exists stock_check_charges_select on public.stock_check_charges;
create policy stock_check_charges_select on public.stock_check_charges for select using (org_id = private.auth_org_id());

-- Words she matched to a product by hand ("shelf" → Multi Corner Storage
-- Shelf), used next time so she isn't asked again. Once per company.
create table if not exists public.stock_paste_aliases (
  org_id uuid not null references public.organizations(id) on delete cascade,
  phrase text not null,
  product_id uuid not null references public.products(id) on delete cascade,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  primary key (org_id, phrase)
);
alter table public.stock_paste_aliases enable row level security;
drop policy if exists stock_paste_aliases_select on public.stock_paste_aliases;
create policy stock_paste_aliases_select on public.stock_paste_aliases for select using (org_id = private.auth_org_id());

-- The hubs that held stock at the day's deadline: only these can be charged
-- as missed (a hub that gets stock at 2 PM wasn't due at 12:00).
create table if not exists public.stock_check_required (
  org_id uuid not null references public.organizations(id) on delete cascade,
  check_date date not null,
  agent_location_id uuid not null references public.agent_locations(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (org_id, check_date, agent_location_id)
);
alter table public.stock_check_required enable row level security;
drop policy if exists stock_check_required_select on public.stock_check_required;
create policy stock_check_required_select on public.stock_check_required for select using (org_id = private.auth_org_id());
