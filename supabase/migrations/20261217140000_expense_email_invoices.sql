-- Expense Tracker → Email invoices. A workspace's mailboxes (System Connections → Email, admin_mail_accounts.tenant_id)
-- already bring mail in every 2 minutes; every incoming mail that looks like a purchase invoice becomes a DRAFT expense
-- (source 'email') with what the mail tells: date, vendor (sender), subject, invoice number (from the subject / text),
-- amount (from the text, when it says one in ₹) and the invoice file (the mail's PDF / image, kept where the mail keeps
-- it: bucket admin-mail, expenses.invoice_bucket). People then set the business split, outside, GST and the rest in the
-- Expense Tracker; saving it makes it a normal expense.
--
-- Which mails (expense_mail_settings, per workspace; no row / off = nothing happens):
--   - from a sender in the vendor list (an address, or @domain): always, with or without a file
--   - otherwise (keywords on): a PDF / JPG / PNG attached AND an invoice word in the subject, text or file name
-- Only the inbox, only mail received on / after "from date" (if set). One draft per mail, never twice.
-- Only adds: new columns / table / functions / one trigger and one storage read policy.

alter table public.expenses
  add column if not exists source text not null default 'manual',
  add column if not exists invoice_bucket text not null default 'expense-invoices',
  add column if not exists mail_message_id uuid references public.admin_mail_messages(id) on delete set null,
  add column if not exists mail_thread_id uuid;
create unique index if not exists expenses_mail_message on public.expenses (mail_message_id) where mail_message_id is not null;

create table if not exists public.expense_mail_settings (
  tenant_id uuid primary key references public.tenants(id),
  enabled boolean not null default true,
  use_keywords boolean not null default true,
  keywords text[] not null default array['invoice', 'tax invoice', 'receipt', 'bill', 'payment receipt'],
  senders text[] not null default '{}',
  from_date date,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.expense_mail_settings enable row level security;
drop policy if exists "expense_mail_settings: read" on public.expense_mail_settings;
create policy "expense_mail_settings: read" on public.expense_mail_settings for select using (private.has_permission(tenant_id, 'expenses', 'view'));
drop policy if exists "expense_mail_settings: write" on public.expense_mail_settings;
create policy "expense_mail_settings: write" on public.expense_mail_settings for all
  using (private.has_permission(tenant_id, 'expenses', 'edit')) with check (private.has_permission(tenant_id, 'expenses', 'edit'));
grant select, insert, update on public.expense_mail_settings to authenticated;

-- the invoice file of an email draft is the mail's own attachment (bucket admin-mail): Expense Tracker / GST people may open it
drop policy if exists "expense-invoices: mail files" on storage.objects;
create policy "expense-invoices: mail files" on storage.objects for select
  using (bucket_id = 'admin-mail' and exists (
    select 1 from public.expenses e
     where e.invoice_bucket = 'admin-mail' and e.invoice_path = storage.objects.name
       and (private.has_permission(e.tenant_id, 'expenses', 'view') or private.has_permission(e.tenant_id, 'gst_reconciliation', 'view'))));

-- one mail → a draft expense (if it is an invoice by the workspace's settings). Returns the expense id, or null.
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

  -- the invoice file: a PDF / JPG / PNG attached (not a picture inside the mail), an "invoice"-named PDF first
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
  vend := coalesce(nullif(trim(m.from_name), ''), split_part(coalesce(m.from_email, ''), '@', 2), m.from_email);

  insert into public.expenses (tenant_id, spent_on, category, amount, note, vendor, is_draft, source, invoice_no, invoice_date,
                               invoice_total, invoice_path, invoice_file_name, invoice_bucket, mail_message_id, mail_thread_id)
  values (t, (coalesce(m.sent_at, now()) at time zone 'Asia/Kolkata')::date, 'Other', coalesce(amt, 0), left(m.subject, 300), left(vend, 200),
          true, 'email', inv, (coalesce(m.sent_at, now()) at time zone 'Asia/Kolkata')::date,
          amt, att->>'path', att->>'name', 'admin-mail', m.id, m.thread_id)
  on conflict do nothing
  returning id into new_id;
  return new_id;
exception when others then
  return null; -- never stops the mail from coming in
end $$;

-- new mail → check it (only for workspaces that turned Email invoices on)
create or replace function private.expense_mail_on_message()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.folder = 'inbox' then perform private.expense_mail_pick(new.id); end if;
  return null;
exception when others then
  return null;
end $$;
drop trigger if exists admin_mail_messages_expense_pick on public.admin_mail_messages;
create trigger admin_mail_messages_expense_pick after insert on public.admin_mail_messages
  for each row execute function private.expense_mail_on_message();

-- "Fetch now": look through the mail already in BizDock (e.g. after changing the settings). Returns how many were added.
create or replace function public.expense_mail_scan(p_tenant uuid)
returns integer language plpgsql security definer set search_path to '' as $$
declare n int := 0; r record;
begin
  if not private.has_permission(p_tenant, 'expenses', 'edit') then raise exception 'You can''t add expenses.'; end if;
  for r in
    select m.id from public.admin_mail_messages m join public.admin_mail_accounts a on a.id = m.account_id and a.tenant_id = p_tenant
     where m.folder = 'inbox' and not exists (select 1 from public.expenses e where e.mail_message_id = m.id)
     order by m.sent_at desc limit 5000
  loop
    if private.expense_mail_pick(r.id) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;
grant execute on function public.expense_mail_scan(uuid) to authenticated;

-- the workspace's mailboxes (for the Email invoices section; no passwords): Expense Tracker people may see which are connected
create or replace function public.expense_mail_accounts(p_tenant uuid)
returns table(id uuid, email text, provider text, is_enabled boolean, status text, last_error text, last_synced_at timestamptz, mails bigint)
language sql stable security definer set search_path to '' as $$
  select a.id, a.email, a.provider, a.is_enabled, a.status, a.last_error, a.last_synced_at,
         (select count(*) from public.admin_mail_messages m where m.account_id = a.id and m.folder = 'inbox')
    from public.admin_mail_accounts a
   where a.tenant_id = p_tenant and private.has_permission(p_tenant, 'expenses', 'view')
   order by a.created_at;
$$;
grant execute on function public.expense_mail_accounts(uuid) to authenticated;
