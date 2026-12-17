-- Expense Tracker, more (only adds; old expenses unchanged):
-- 1. Foreign currency: a bill in USD / EUR / … keeps its own amount (foreign_amount, currency) and the rate used
--    (fx_rate, ₹ per 1); expenses.amount stays the ₹ amount everything counts.
-- 2. RCM (reverse charge): imported services (Zoom, Google, Meta abroad, …) carry no GST on the bill; the business pays
--    it itself (rcm_gst) and claims it back as ITC. Claimed: no extra cost; not claimed: the RCM GST is a cost too.
-- 3. Repeat: a Monthly / Quarterly / Yearly expense can repeat by itself (repeat, repeat_mode, repeat_until): every day
--    the next one due is added (as an expense, or as a draft to review), on the same date, until switched off.
-- 4. Email invoices: a mail total in $ / USD is kept as a USD bill (rate filled when it is set up).

alter table public.expenses
  add column if not exists currency text not null default 'INR',
  add column if not exists foreign_amount numeric,
  add column if not exists fx_rate numeric,
  add column if not exists is_rcm boolean not null default false,
  add column if not exists rcm_gst numeric,
  add column if not exists repeat boolean not null default false,
  add column if not exists repeat_mode text not null default 'draft',
  add column if not exists repeat_until date,
  add column if not exists repeat_of uuid references public.expenses(id) on delete set null;
do $$ begin
  alter table public.expenses add constraint expenses_repeat_mode_check check (repeat_mode in ('auto', 'draft'));
exception when duplicate_object then null; end $$;
create unique index if not exists expenses_repeat_day on public.expenses (repeat_of, spent_on) where repeat_of is not null;

create or replace function private.expense_cost(e public.expenses)
returns numeric language sql immutable set search_path = '' as $$
  select greatest(0, e.amount
    - case when e.is_gst and e.itc_claim
           then least(e.amount, coalesce(e.igst, 0) + coalesce(e.cgst, 0) + coalesce(e.sgst, 0) + coalesce(e.cess, 0))
           else 0 end
    + case when e.is_rcm and not e.itc_claim then coalesce(e.rcm_gst, 0) else 0 end)
$$;

-- the repeats due today (or missed days): one row per due date, never twice (a deleted repeat is not made again)
create or replace function private.expense_repeat_run()
returns integer language plpgsql security definer set search_path to '' as $$
declare r public.expenses; k int; n int; due date; today date := (now() at time zone 'Asia/Kolkata')::date; made int := 0;
begin
  for r in select * from public.expenses e
            where e.repeat and e.repeat_of is null and e.deleted_at is null and not e.is_draft and e.period <> 'one_time'
  loop
    n := case r.period when 'quarterly' then 3 when 'yearly' then 12 else 1 end;
    for k in 1..60 loop
      due := (r.spent_on + make_interval(months => n * k))::date;
      exit when due > today or (r.repeat_until is not null and due > r.repeat_until);
      continue when exists (select 1 from public.expenses x where x.repeat_of = r.id and x.spent_on = due);
      insert into public.expenses (tenant_id, business_id, spent_on, category, amount, note, vendor, payment_mode, period, splits, outside,
                                   is_gst, itc_claim, supplier_gstin, taxable_value, igst, cgst, sgst, cess, invoice_total,
                                   currency, foreign_amount, fx_rate, is_rcm, rcm_gst, is_draft, source, repeat_of, created_by)
      values (r.tenant_id, r.business_id, due, r.category, r.amount, r.note, r.vendor, r.payment_mode, r.period, r.splits, r.outside,
              r.is_gst, r.itc_claim, r.supplier_gstin, r.taxable_value, r.igst, r.cgst, r.sgst, r.cess, r.invoice_total,
              r.currency, r.foreign_amount, r.fx_rate, r.is_rcm, r.rcm_gst, r.repeat_mode = 'draft', 'repeat', r.id, r.created_by)
      on conflict do nothing;
      made := made + 1;
    end loop;
  end loop;
  return made;
end $$;
revoke all on function private.expense_repeat_run() from public, anon, authenticated;

-- "Add the repeats now" (after switching a repeat on): the same, for one workspace's people
create or replace function public.expense_repeat_now(p_tenant uuid)
returns integer language plpgsql security definer set search_path to '' as $$
begin
  if not private.has_permission(p_tenant, 'expenses', 'edit') then raise exception 'You can''t add expenses.'; end if;
  return private.expense_repeat_run();
end $$;
grant execute on function public.expense_repeat_now(uuid) to authenticated;

select cron.schedule('expense-repeat', '17 0 * * *', 'select private.expense_repeat_run()');

-- email invoices: also a total in $ / USD
create or replace function private.expense_mail_pick(p_message uuid)
returns uuid language plpgsql security definer set search_path to '' as $$
declare
  m public.admin_mail_messages;
  t uuid;
  s public.expense_mail_settings;
  att jsonb;
  from_vendor boolean;
  words text;
  txt text;
  inv text;
  amt numeric;
  usd numeric;
  vend text;
  new_id uuid;
begin
  select * into m from public.admin_mail_messages where id = p_message;
  if m.id is null or m.folder <> 'inbox' then return null; end if;
  select a.tenant_id into t from public.admin_mail_accounts a where a.id = m.account_id;
  if t is null then return null; end if;
  select * into s from public.expense_mail_settings where tenant_id = t;
  if s.tenant_id is null or not s.enabled then return null; end if;
  if s.from_date is not null and (m.sent_at at time zone 'Asia/Kolkata')::date < s.from_date then return null; end if;
  if exists (select 1 from public.expenses where mail_message_id = m.id) then return null; end if;

  select x into att
    from jsonb_array_elements(coalesce(m.attachments, '[]'::jsonb)) x
   where coalesce(x->>'cid', '') = '' and coalesce(x->>'path', '') <> ''
     and (coalesce(x->>'type', '') ~* '(pdf|image/(jpeg|png))' or coalesce(x->>'name', '') ~* '\.(pdf|jpe?g|png)$')
   order by (coalesce(x->>'name', '') ~* '(invoice|bill|receipt)') desc, (coalesce(x->>'type', '') ~* 'pdf' or coalesce(x->>'name', '') ~* '\.pdf$') desc
   limit 1;

  from_vendor := exists (
    select 1 from unnest(s.senders) v
     where trim(v) <> '' and (lower(coalesce(m.from_email, '')) = lower(trim(v))
        or (trim(v) like '@%' and lower(coalesce(m.from_email, '')) like '%' || lower(trim(v)))));
  if not from_vendor then
    if not s.use_keywords or att is null then return null; end if;
    select string_agg(regexp_replace(trim(k), '([.*+?^${}()|\[\]\\])', '\\\1', 'g'), '|') into words from unnest(s.keywords) k where trim(k) <> '';
    if words is null then return null; end if;
    if not (coalesce(m.subject, '') || ' ' || coalesce(att->>'name', '') || ' ' || left(coalesce(m.text_body, ''), 4000)) ~* ('(' || words || ')') then
      return null;
    end if;
  end if;

  txt := coalesce(m.subject, '') || E'\n' || left(coalesce(m.text_body, ''), 6000);
  inv := substring(txt from '(?i)(?:invoice|bill|receipt)\s*(?:no\.?|number|num|#)\s*[:#.\-]?\s*([A-Za-z0-9][A-Za-z0-9/_\-]{2,30})');
  amt := nullif(replace(substring(left(coalesce(m.text_body, ''), 6000)
           from '(?i)(?:grand total|total amount|amount paid|total paid|amount due|total)[^0-9₹\n]{0,25}(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)'), ',', ''), '')::numeric;
  if amt is null then
    usd := nullif(replace(substring(left(coalesce(m.text_body, ''), 6000)
             from '(?i)(?:grand total|total amount|amount paid|total paid|amount due|total)[^0-9$\n]{0,25}(?:us\$|\$|usd)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)'), ',', ''), '')::numeric;
  end if;
  vend := coalesce(nullif(trim(m.from_name), ''), split_part(coalesce(m.from_email, ''), '@', 2), m.from_email);

  insert into public.expenses (tenant_id, spent_on, category, amount, note, vendor, is_draft, source, invoice_no, invoice_date,
                               invoice_total, invoice_path, invoice_file_name, invoice_bucket, mail_message_id, mail_thread_id,
                               currency, foreign_amount)
  values (t, (coalesce(m.sent_at, now()) at time zone 'Asia/Kolkata')::date, 'Other', coalesce(amt, 0), left(m.subject, 300), left(vend, 200),
          true, 'email', inv, (coalesce(m.sent_at, now()) at time zone 'Asia/Kolkata')::date,
          amt, att->>'path', att->>'name', 'admin-mail', m.id, m.thread_id,
          case when usd is not null then 'USD' else 'INR' end, usd)
  on conflict do nothing
  returning id into new_id;
  return new_id;
exception when others then
  return null;
end $$;
