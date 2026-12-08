-- Daily Stock Check: a re-paste that changes counts to exactly the system's
-- numbers while the stock was not corrected (Bright, 8 Dec 2026: "she pasted
-- but no correction, rather used what the system is already using").
-- Flagged to Owner / Admin / Manager; they fine it (₦500) or mark it not fake.
-- Stored as a stock_check_charges row so a fine flows into the weekly bonus:
--   state 'charged'      = fined, amount 500
--   state 'not_charged'  = looked at, not fake (amount 0)
-- One per agent hub per day (the table's unique hub + date + kind).
alter table public.stock_check_charges drop constraint if exists stock_check_charges_kind_check;
alter table public.stock_check_charges add constraint stock_check_charges_kind_check
  check (kind in ('missed', 'mismatch', 'copied_count'));
