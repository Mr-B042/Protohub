-- Six more countries for Edge Brusher Max (Bright, 20 Dec 2026): Kenya (KES),
-- Ghana (GHS), Tanzania (TZS), Ivory Coast (XOF), Cameroon (XAF). DR Congo
-- sells in US dollars, which is already here. Kenya and Ghana branches existed
-- before this, but their money could not be stored.
alter type public.currency_code add value if not exists 'KES';
alter type public.currency_code add value if not exists 'GHS';
alter type public.currency_code add value if not exists 'TZS';
alter type public.currency_code add value if not exists 'XOF';
alter type public.currency_code add value if not exists 'XAF';
