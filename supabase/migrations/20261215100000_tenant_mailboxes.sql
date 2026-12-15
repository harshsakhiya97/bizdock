-- Email for a workspace: the same mailboxes as BizDock admin → Email (admin_mail_*), now also per workspace.
-- admin_mail_accounts.tenant_id: null = BizDock's own mailbox (admin), else the workspace's (its Email page).
-- Who in a workspace: Email (email.view) reads and sends from its mailboxes; System Connections (settings.edit) adds,
-- changes and removes them. Platform owners keep seeing only BizDock's own mailboxes in the admin.

alter table public.admin_mail_accounts add column if not exists tenant_id uuid references public.tenants(id);
create index if not exists admin_mail_accounts_tenant_idx on public.admin_mail_accounts (tenant_id);

-- may the caller use (email.view) / manage (settings.edit) this workspace's mailboxes?
-- (a member of that workspace: a platform owner alone doesn't see a workspace's mail)
create or replace function public.mail_can(p_tenant uuid, p_what text default 'use')
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.tenant_members m where m.tenant_id = p_tenant and m.user_id = (select auth.uid()) and m.status = 'active')
     and case when p_what = 'manage' then private.has_permission(p_tenant, 'settings', 'edit')
              else private.has_permission(p_tenant, 'email', 'view') or private.has_permission(p_tenant, 'settings', 'edit') end
$$;
grant execute on function public.mail_can(uuid, text) to authenticated;

-- a mailbox the caller may read: BizDock's own for platform owners, a workspace's for its Email people
create or replace function private.mail_account_ok(p_account uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.admin_mail_accounts a
    where a.id = p_account
      and case when a.tenant_id is null then private.is_platform_owner() else public.mail_can(a.tenant_id, 'use') end
  )
$$;

-- accounts
drop policy if exists admin_mail_accounts_owner on public.admin_mail_accounts;
create policy admin_mail_accounts_owner on public.admin_mail_accounts for select
  using (private.mail_account_ok(id));
drop policy if exists admin_mail_accounts_owner_upd on public.admin_mail_accounts;
create policy admin_mail_accounts_owner_upd on public.admin_mail_accounts for update
  using (case when tenant_id is null then private.is_platform_owner() else public.mail_can(tenant_id, 'manage') end)
  with check (case when tenant_id is null then private.is_platform_owner() else public.mail_can(tenant_id, 'manage') end);
drop policy if exists admin_mail_accounts_owner_del on public.admin_mail_accounts;
create policy admin_mail_accounts_owner_del on public.admin_mail_accounts for delete
  using (case when tenant_id is null then private.is_platform_owner() else public.mail_can(tenant_id, 'manage') end);

-- threads, messages, scheduled mail
drop policy if exists admin_mail_threads_owner on public.admin_mail_threads;
create policy admin_mail_threads_owner on public.admin_mail_threads for select using (private.mail_account_ok(account_id));
drop policy if exists admin_mail_messages_owner on public.admin_mail_messages;
create policy admin_mail_messages_owner on public.admin_mail_messages for select using (private.mail_account_ok(account_id));
drop policy if exists admin_mail_outbox_owner on public.admin_mail_outbox;
create policy admin_mail_outbox_owner on public.admin_mail_outbox for select using (private.mail_account_ok(account_id));
drop policy if exists admin_mail_outbox_owner_upd on public.admin_mail_outbox;
create policy admin_mail_outbox_owner_upd on public.admin_mail_outbox for update
  using (private.mail_account_ok(account_id))
  with check (private.mail_account_ok(account_id) and status = 'cancelled');

-- attachments: <account id>/<message>/<file>
drop policy if exists admin_mail_files_owner on storage.objects;
create policy admin_mail_files_owner on storage.objects for select
  using (bucket_id = 'admin-mail' and private.mail_account_ok(nullif(split_part(name, '/', 1), '')::uuid));

-- the admin's unread count and contacts: BizDock's own mailboxes only (as before)
create or replace function public.admin_mail_unread()
returns integer language sql stable security definer set search_path to '' as $$
  select case when private.is_platform_owner()
    then (select count(*)::int from public.admin_mail_threads t
          join public.admin_mail_accounts a on a.id = t.account_id and a.is_enabled and a.tenant_id is null
          where t.unread_count > 0)
    else 0 end;
$$;

create or replace function public.admin_mail_contacts(p_q text default '')
returns table(name text, address text, uses integer, last_at timestamptz) language sql stable security definer set search_path to '' as $$
  with people as (
    select m.from_name as name, m.from_email as address, m.sent_at
    from public.admin_mail_messages m join public.admin_mail_accounts a on a.id = m.account_id and a.tenant_id is null
    where m.from_email is not null
    union all
    select x->>'name', x->>'address', m.sent_at
    from public.admin_mail_messages m join public.admin_mail_accounts a on a.id = m.account_id and a.tenant_id is null,
         jsonb_array_elements(m.to_list || m.cc_list || m.bcc_list) x
  ), q as (select lower(trim(coalesce(p_q, ''))) as q)
  select
    (array_agg(nullif(trim(p.name), '') order by p.sent_at desc) filter (where nullif(trim(p.name), '') is not null))[1] as name,
    lower(p.address) as address, count(*)::int as uses, max(p.sent_at) as last_at
  from people p, q
  where private.is_platform_owner()
    and coalesce(p.address, '') like '%@%'
    and lower(p.address) not in (select a.email from public.admin_mail_accounts a)
    and (q.q = '' or strpos(lower(p.address), q.q) > 0 or strpos(lower(coalesce(p.name, '')), q.q) > 0)
  group by lower(p.address), q.q
  order by bool_or(starts_with(lower(p.address), q.q) or starts_with(lower(coalesce(p.name, '')), q.q)) desc, count(*) desc, max(p.sent_at) desc
  limit 8;
$$;

-- the same two for a workspace's Email page
create or replace function public.mail_unread(p_tenant uuid)
returns integer language sql stable security definer set search_path to '' as $$
  select case when public.mail_can(p_tenant, 'use')
    then (select count(*)::int from public.admin_mail_threads t
          join public.admin_mail_accounts a on a.id = t.account_id and a.is_enabled and a.tenant_id = p_tenant
          where t.unread_count > 0)
    else 0 end;
$$;
grant execute on function public.mail_unread(uuid) to authenticated;

create or replace function public.mail_contacts(p_tenant uuid, p_q text default '')
returns table(name text, address text, uses integer, last_at timestamptz) language sql stable security definer set search_path to '' as $$
  with people as (
    select m.from_name as name, m.from_email as address, m.sent_at
    from public.admin_mail_messages m join public.admin_mail_accounts a on a.id = m.account_id and a.tenant_id = p_tenant
    where m.from_email is not null
    union all
    select x->>'name', x->>'address', m.sent_at
    from public.admin_mail_messages m join public.admin_mail_accounts a on a.id = m.account_id and a.tenant_id = p_tenant,
         jsonb_array_elements(m.to_list || m.cc_list || m.bcc_list) x
  ), q as (select lower(trim(coalesce(p_q, ''))) as q)
  select
    (array_agg(nullif(trim(p.name), '') order by p.sent_at desc) filter (where nullif(trim(p.name), '') is not null))[1] as name,
    lower(p.address) as address, count(*)::int as uses, max(p.sent_at) as last_at
  from people p, q
  where public.mail_can(p_tenant, 'use')
    and coalesce(p.address, '') like '%@%'
    and lower(p.address) not in (select a.email from public.admin_mail_accounts a where a.tenant_id = p_tenant)
    and (q.q = '' or strpos(lower(p.address), q.q) > 0 or strpos(lower(coalesce(p.name, '')), q.q) > 0)
  group by lower(p.address), q.q
  order by bool_or(starts_with(lower(p.address), q.q) or starts_with(lower(coalesce(p.name, '')), q.q)) desc, count(*) desc, max(p.sent_at) desc
  limit 8;
$$;
grant execute on function public.mail_contacts(uuid, text) to authenticated;
