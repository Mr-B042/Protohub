-- Loan Turnover (Bright, 12 Dec 2026): the cost of one piece per product FOR
-- THIS LOAN, when the stock was bought dearer or cheaper than the system cost.
-- {"<product_id>": 9200}. Wins over the cost frozen when a waybill was ticked.
alter table public.loans add column if not exists product_costs jsonb not null default '{}'::jsonb;
