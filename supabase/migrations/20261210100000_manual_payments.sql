-- Amiett: payments taken outside TagMango (bank transfer / UPI), from the "Manual Access of Courses" sheet.
-- A purchase now says how it was paid: tagmango (default for TagMango orders, left empty), razorpay, or manual.

alter table public.purchases add column if not exists pay_source text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'purchases_pay_source_check') then
    alter table public.purchases add constraint purchases_pay_source_check check (pay_source in ('tagmango', 'razorpay', 'manual'));
  end if;
end $$;
comment on column public.purchases.pay_source is 'How it was paid: tagmango, razorpay or manual (bank / UPI). Empty = from the purchase''s own source (TagMango orders).';

-- The sheet rows as imported on 10 Dec 2026, with the purchase each one was put on (kept for checking).
create table if not exists private.manual_sheet_rows (
  n int primary key, ts timestamp, name text, email text, phone text, course text, amt_raw text, amt numeric, acc text,
  lead_id uuid, product_id uuid, purchase_id uuid, match_note text, pats text[]
);
