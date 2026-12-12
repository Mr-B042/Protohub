-- Loan Turnover (Bright, 12 Dec 2026).
-- Track money borrowed to buy stock: who lent it, interest, when each
-- payment is due, which waybills it filled (ticked per round, so loan stock
-- never mixes with old stock), what those hubs sold and paid in, and the
-- share of each payment to keep aside so every instalment is met.
--
-- Records only: nothing here moves stock, writes an expense or touches a bank
-- account (Bright: "loan page only"). Owner only.

create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  lender text not null,
  amount numeric(14,2) not null check (amount > 0),
  received_on date not null,
  -- amount = a fixed naira sum; percent = % of the amount borrowed;
  -- percent_month = % of the amount borrowed for every month until the last payment.
  interest_mode text not null default 'amount' check (interest_mode in ('amount', 'percent', 'percent_month')),
  interest_value numeric(14,2) not null default 0 check (interest_value >= 0),
  interest_total numeric(14,2) not null default 0 check (interest_total >= 0),
  target_turnovers integer not null default 2 check (target_turnovers between 1 and 12),
  note text,
  status text not null default 'active' check (status in ('active', 'closed')),
  closed_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists loans_branch_idx on public.loans (org_id, branch_id, received_on desc);

create table if not exists public.loan_installments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  position integer not null,
  due_on date not null,
  amount numeric(14,2) not null check (amount > 0),
  unique (loan_id, position)
);

create table if not exists public.loan_repayments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  paid_on date not null,
  amount numeric(14,2) not null check (amount > 0),
  note text,
  created_by uuid references public.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists loan_repayments_loan_idx on public.loan_repayments (loan_id, paid_on);

-- One waybill belongs to at most one loan: that is what keeps loan stock apart.
create table if not exists public.loan_waybills (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  loan_id uuid not null references public.loans(id) on delete cascade,
  waybill_id text not null,
  round integer not null default 1 check (round between 1 and 12),
  -- cost of one piece per product when the waybill was ticked, so a later
  -- cost edit never rewrites what the loan paid ({"<product_id>": 1500}).
  unit_costs jsonb not null default '{}'::jsonb,
  added_by uuid references public.users(id) on delete set null,
  added_by_name text,
  created_at timestamptz not null default now(),
  unique (org_id, waybill_id)
);
create index if not exists loan_waybills_loan_idx on public.loan_waybills (loan_id);

alter table public.loans enable row level security;
alter table public.loan_installments enable row level security;
alter table public.loan_repayments enable row level security;
alter table public.loan_waybills enable row level security;

drop policy if exists loans_select on public.loans;
create policy loans_select on public.loans for select
  using (org_id = private.auth_org_id() and private.auth_user_role() = 'Owner');
drop policy if exists loan_installments_select on public.loan_installments;
create policy loan_installments_select on public.loan_installments for select
  using (org_id = private.auth_org_id() and private.auth_user_role() = 'Owner');
drop policy if exists loan_repayments_select on public.loan_repayments;
create policy loan_repayments_select on public.loan_repayments for select
  using (org_id = private.auth_org_id() and private.auth_user_role() = 'Owner');
drop policy if exists loan_waybills_select on public.loan_waybills;
create policy loan_waybills_select on public.loan_waybills for select
  using (org_id = private.auth_org_id() and private.auth_user_role() = 'Owner');
