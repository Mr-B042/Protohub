-- Waybill costs paid from the Manager wallet land in her wallet log by
-- themselves (Bright, 16 Dec 2026): the Inventory Manager logs the waybill's
-- costs once, the wallet entry is made for the Manager to check, edit or remove.
alter table public.manager_fund_transactions
  add column if not exists auto_from_waybill text,
  add column if not exists auto_logged_by_name text,
  add column if not exists auto_synced_amount numeric(14,2),
  add column if not exists auto_checked_at timestamptz,
  add column if not exists auto_checked_by_name text;

create index if not exists manager_fund_txn_auto_waybill_idx
  on public.manager_fund_transactions (org_id, auto_from_waybill)
  where auto_from_waybill is not null;

comment on column public.manager_fund_transactions.auto_from_waybill is
  'Set when this wallet expense was made from a waybill''s costs (paid from Manager wallet), not typed by the manager.';
