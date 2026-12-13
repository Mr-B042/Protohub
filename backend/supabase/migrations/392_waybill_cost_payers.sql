-- Who paid each waybill cost (Bright, 14 Dec 2026): the Manager expense wallet,
-- an agent (taken off their remittance), the Owerri office, or the company
-- account. All are our expense; the payer says where the money came from.
alter table public.waybill_costs add column if not exists paid_by text
  check (paid_by is null or paid_by in ('manager_wallet', 'agent', 'office', 'company'));
alter table public.waybill_costs add column if not exists paid_by_agent_id uuid references public.agents(id) on delete set null;
