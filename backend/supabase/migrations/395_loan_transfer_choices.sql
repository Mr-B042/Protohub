-- Loan stock or old stock on a hub-to-hub waybill (Bright, 16 Dec 2026).
-- Abuja got 30 loan racks and sent 34 racks north in two days: only the team
-- knows which boxes went on the bus. No row = the page's guess (loan stock first).
create table if not exists public.loan_transfer_choices (
  org_id uuid not null,
  branch_id uuid,
  waybill_id text not null,
  choice text not null check (choice in ('loan', 'old')),
  set_by uuid references public.users(id) on delete set null,
  set_by_name text,
  set_at timestamptz not null default now(),
  primary key (org_id, waybill_id)
);
alter table public.loan_transfer_choices enable row level security;
