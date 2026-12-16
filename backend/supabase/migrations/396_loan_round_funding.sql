-- Loan Turnover: how each round was paid for (Bright, 16 Dec 2026: "I sent a
-- new waybill but I added my personal money, so isolate the loan money from my
-- own"). own_money = the part of the round's stock + fees paid from the owner's
-- own pocket; the rest of the round's cost is loan money.
create table if not exists public.loan_round_funding (
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete restrict,
  loan_id uuid not null references public.loans(id) on delete cascade,
  round integer not null check (round between 1 and 12),
  own_money numeric(14,2) not null default 0 check (own_money >= 0),
  note text,
  set_by uuid references public.users(id) on delete set null,
  set_by_name text,
  set_at timestamptz not null default now(),
  primary key (loan_id, round)
);
create index if not exists loan_round_funding_org_idx on public.loan_round_funding (org_id, branch_id);
alter table public.loan_round_funding enable row level security;

notify pgrst, 'reload schema';
