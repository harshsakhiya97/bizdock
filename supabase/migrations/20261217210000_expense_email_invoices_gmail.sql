-- Expense Tracker → Email invoices, now also from the new client Email (System Connections → Email: Sign in with Gmail
-- or Custom; tenant_mail_messages, files in bucket tenant-mail) as well as the older mailboxes (admin_mail_messages).
-- New rule: Gmail labels (expense_mail_settings.labels, by name): a mail with one of them is always an invoice. Gmail
-- brings a mail in when a label is added to it, so labelling OLD invoices in Gmail brings them in too.
-- The same mail is never added twice, even if the mailbox is connected both ways (expenses.mail_ref = its Message-ID).
-- Only adds / replaces functions with the same arguments.

alter table public.expense_mail_settings add column if not exists labels text[] not null default '{}';
alter table public.expenses
  add column if not exists tenant_mail_message_id uuid references public.tenant_mail_messages(id) on delete set null,
  add column if not exists mail_ref text;
create unique index if not exists expenses_tenant_mail_message on public.expenses (tenant_mail_message_id) where tenant_mail_message_id is not null;
create index if not exists expenses_mail_ref on public.expenses (tenant_id, mail_ref) where mail_ref is not null;

-- the invoice file of a draft from the new Email: Expense Tracker / GST people may open it
drop policy if exists "expense-invoices: tenant mail files" on storage.objects;
create policy "expense-invoices: tenant mail files" on storage.objects for select
  using (bucket_id = 'tenant-mail' and exists (
    select 1 from public.expenses e
     where e.invoice_bucket = 'tenant-mail' and e.invoice_path = storage.objects.name
       and (private.has_permission(e.tenant_id, 'expenses', 'view') or private.has_permission(e.tenant_id, 'gst_reconciliation', 'view'))));

-- one mail (either system) → a draft expense, if it is an invoice by the workspace's settings. Returns the expense id.
create or replace function private.expense_mail_make(
  p_tenant uuid, p_sent_at timestamptz, p_from_name text, p_from_email text, p_subject text, p_text text,
  p_attachments jsonb, p_labels text[], p_bucket text, p_old_msg uuid, p_new_msg uuid, p_thread uuid, p_ref text)
returns uuid language plpgsql security definer set search_path to '' as $$
declare
  s public.expense_mail_settings;
  att jsonb;
  forced boolean;
  words text;
  txt text;
  inv text;
  amt numeric;
  usd numeric;
  vend text;
  new_id uuid;
begin
  select * into s from public.expense_mail_settings where tenant_id = p_tenant;
  if s.tenant_id is null or not s.enabled then return null; end if;
  if s.from_date is not null and (p_sent_at at time zone 'Asia/Kolkata')::date < s.from_date then return null; end if;
  if nullif(trim(p_ref), '') is not null and exists (select 1 from public.expenses where tenant_id = p_tenant and mail_ref = trim(p_ref)) then return null; end if;

  select x into att
    from jsonb_array_elements(coalesce(p_attachments, '[]'::jsonb)) x
   where coalesce(x->>'cid', '') = '' and coalesce(x->>'path', '') <> ''
     and (coalesce(x->>'type', '') ~* '(pdf|image/(jpeg|png))' or coalesce(x->>'name', '') ~* '\.(pdf|jpe?g|png)$')
   order by (coalesce(x->>'name', '') ~* '(invoice|bill|receipt)') desc, (coalesce(x->>'type', '') ~* 'pdf' or coalesce(x->>'name', '') ~* '\.pdf$') desc
   limit 1;

  -- vendor list (address or @domain) or a Gmail label from the list: always an invoice
  forced := exists (
      select 1 from unnest(s.senders) v
       where trim(v) <> '' and (lower(coalesce(p_from_email, '')) = lower(trim(v))
          or (trim(v) like '@%' and lower(coalesce(p_from_email, '')) like '%' || lower(trim(v)))))
    or exists (select 1 from unnest(s.labels) l, unnest(coalesce(p_labels, '{}')) ml where trim(l) <> '' and lower(trim(l)) = lower(ml));
  if not forced then
    if not s.use_keywords or att is null then return null; end if;
    select string_agg(regexp_replace(trim(k), '([.*+?^${}()|\[\]\\])', '\\\1', 'g'), '|') into words from unnest(s.keywords) k where trim(k) <> '';
    if words is null then return null; end if;
    if not (coalesce(p_subject, '') || ' ' || coalesce(att->>'name', '') || ' ' || left(coalesce(p_text, ''), 4000)) ~* ('(' || words || ')') then
      return null;
    end if;
  end if;

  txt := coalesce(p_subject, '') || E'\n' || left(coalesce(p_text, ''), 6000);
  inv := substring(txt from '(?i)(?:invoice|bill|receipt)\s*(?:no\.?|number|num|#)\s*[:#.\-]?\s*([A-Za-z0-9][A-Za-z0-9/_\-]{2,30})');
  amt := nullif(replace(substring(left(coalesce(p_text, ''), 6000)
           from '(?i)(?:grand total|total amount|amount paid|total paid|amount due|total)[^0-9₹\n]{0,25}(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)'), ',', ''), '')::numeric;
  if amt is null then
    usd := nullif(replace(substring(left(coalesce(p_text, ''), 6000)
             from '(?i)(?:grand total|total amount|amount paid|total paid|amount due|total)[^0-9$\n]{0,25}(?:us\$|\$|usd)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)'), ',', ''), '')::numeric;
  end if;
  vend := coalesce(nullif(trim(p_from_name), ''), split_part(coalesce(p_from_email, ''), '@', 2), p_from_email);

  insert into public.expenses (tenant_id, spent_on, category, amount, note, vendor, is_draft, source, invoice_no, invoice_date,
                               invoice_total, invoice_path, invoice_file_name, invoice_bucket, mail_message_id, tenant_mail_message_id,
                               mail_thread_id, mail_ref, currency, foreign_amount)
  values (p_tenant, (coalesce(p_sent_at, now()) at time zone 'Asia/Kolkata')::date, 'Other', coalesce(amt, 0), left(p_subject, 300), left(vend, 200),
          true, 'email', inv, (coalesce(p_sent_at, now()) at time zone 'Asia/Kolkata')::date,
          amt, att->>'path', att->>'name', p_bucket, p_old_msg, p_new_msg, p_thread, nullif(trim(p_ref), ''),
          case when usd is not null then 'USD' else 'INR' end, usd)
  on conflict do nothing
  returning id into new_id;
  return new_id;
exception when others then
  return null; -- never stops the mail from coming in
end $$;
revoke all on function private.expense_mail_make(uuid, timestamptz, text, text, text, text, jsonb, text[], text, uuid, uuid, uuid, text) from public, anon, authenticated;

-- older mailboxes (admin_mail_messages)
create or replace function private.expense_mail_pick(p_message uuid)
returns uuid language plpgsql security definer set search_path to '' as $$
declare m public.admin_mail_messages; t uuid;
begin
  select * into m from public.admin_mail_messages where id = p_message;
  if m.id is null or m.folder <> 'inbox' then return null; end if;
  select a.tenant_id into t from public.admin_mail_accounts a where a.id = m.account_id;
  if t is null or exists (select 1 from public.expenses where mail_message_id = m.id) then return null; end if;
  return private.expense_mail_make(t, m.sent_at, m.from_name, m.from_email, m.subject, m.text_body, m.attachments, '{}',
                                   'admin-mail', m.id, null, m.thread_id, m.message_id);
exception when others then
  return null;
end $$;

-- the new client Email (tenant_mail_messages): its Gmail labels by name and id
create or replace function private.expense_mail_pick_tenant(p_message uuid)
returns uuid language plpgsql security definer set search_path to '' as $$
declare m public.tenant_mail_messages; names text[];
begin
  select * into m from public.tenant_mail_messages where id = p_message;
  if m.id is null or m.folder <> 'inbox' then return null; end if;
  if not exists (select 1 from public.expense_mail_settings s where s.tenant_id = m.tenant_id and s.enabled) then return null; end if;
  if exists (select 1 from public.expenses where tenant_mail_message_id = m.id) then return null; end if;
  select coalesce(array_agg(l.name), '{}') || coalesce(m.labels, '{}') into names
    from public.tenant_mail_labels l where l.integration_id = m.integration_id and l.ext_id = any (coalesce(m.labels, '{}'));
  return private.expense_mail_make(m.tenant_id, m.sent_at, m.from_name, m.from_email, m.subject, m.text_body, m.attachments, names,
                                   'tenant-mail', null, m.id, m.thread_id, m.message_id);
exception when others then
  return null;
end $$;

create or replace function private.expense_mail_on_tenant_message()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.folder = 'inbox' then perform private.expense_mail_pick_tenant(new.id); end if;
  return null;
exception when others then
  return null;
end $$;
drop trigger if exists tenant_mail_messages_expense_pick on public.tenant_mail_messages;
create trigger tenant_mail_messages_expense_pick after insert or update of labels on public.tenant_mail_messages
  for each row execute function private.expense_mail_on_tenant_message();

-- "Fetch now": both systems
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
  for r in
    select m.id from public.tenant_mail_messages m
     where m.tenant_id = p_tenant and m.folder = 'inbox' and not exists (select 1 from public.expenses e where e.tenant_mail_message_id = m.id)
     order by m.sent_at desc limit 5000
  loop
    if private.expense_mail_pick_tenant(r.id) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- the workspace's mailboxes, both systems (no passwords)
create or replace function public.expense_mail_accounts(p_tenant uuid)
returns table(id uuid, email text, provider text, is_enabled boolean, status text, last_error text, last_synced_at timestamptz, mails bigint)
language sql stable security definer set search_path = '' as $$
  select * from (
    select a.id, a.email, a.provider, a.is_enabled, a.status, a.last_error, a.last_synced_at,
           (select count(*) from public.admin_mail_messages m where m.account_id = a.id and m.folder = 'inbox')
      from public.admin_mail_accounts a
     where a.tenant_id = p_tenant
    union all
    select i.id, i.config->>'email', coalesce(i.config->>'kind', 'email'), i.is_enabled, i.status, i.last_error,
           nullif(i.config->>'last_synced_at', '')::timestamptz,
           (select count(*) from public.tenant_mail_messages m where m.integration_id = i.id and m.folder = 'inbox')
      from public.integrations i
     where i.tenant_id = p_tenant and i.provider = 'email'
  ) x
  where private.has_permission(p_tenant, 'expenses', 'view');
$$;

-- the Gmail labels of the workspace's mailboxes (to pick in Email settings)
create or replace function public.expense_mail_labels(p_tenant uuid)
returns table(name text) language sql stable security definer set search_path = '' as $$
  select distinct l.name from public.tenant_mail_labels l
   where l.tenant_id = p_tenant and l.type = 'user' and private.has_permission(p_tenant, 'expenses', 'view')
   order by 1;
$$;
grant execute on function public.expense_mail_labels(uuid) to authenticated;
