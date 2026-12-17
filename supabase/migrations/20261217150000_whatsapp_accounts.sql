-- WhatsApp: several accounts per workspace (WATI and / or Interakt), one of them the default.
--   * integrations: whatsapp no longer limited to one row; each account has a name (label) and config.is_default
--   * whatsapp_logs / wa_campaigns / webinar_notices / wati_events: account_id (the integration that sent / received it);
--     existing rows → the workspace's current account
--   * a webhook URL per account (wa_account_hooks); the old URL (whatsapp_hooks) stays on the account it was made for
--   * balances per account (wa_account_balance), the low-balance alert per account
--   * chats can be filtered by account; campaigns keep their account
-- Only adds: no table, column or row is removed.

-- 1) the provider check: any supported WhatsApp provider, once WhatsApp is allowed for the workspace
create or replace function private.integration_check()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  c jsonb;
begin
  select connections -> new.provider into c from public.tenants where id = new.tenant_id;
  if coalesce((c ->> 'allowed')::boolean, false) is not true then
    raise exception 'This connection isn’t enabled for your workspace. Ask BizDock to turn it on.';
  end if;
  if new.provider = 'whatsapp' and coalesce(new.config ->> 'vendor', '') not in ('wati', 'interakt') then
    raise exception 'This WhatsApp provider isn’t supported yet.';
  end if;
  return new;
end;
$function$;

-- 2) several WhatsApp accounts, each with its own name
drop index if exists public.integrations_one_per_provider;
create unique index integrations_one_per_provider on public.integrations using btree (tenant_id, provider)
  where (provider <> all (array['facebook_ads', 'zoom', 'razorpay', 'google_drive', 'google_ads', 'email', 'whatsapp']));
create unique index if not exists integrations_whatsapp_name on public.integrations (tenant_id, lower(label))
  where provider = 'whatsapp' and label is not null;

-- one default account per workspace (like Zoom)
create or replace function private.wa_one_default()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if new.provider = 'whatsapp' and new.config ->> 'is_default' = 'Yes' then
    update public.integrations set config = config || '{"is_default":"No"}'
     where tenant_id = new.tenant_id and provider = 'whatsapp' and id <> new.id and config ->> 'is_default' = 'Yes';
  end if;
  return new;
end $function$;
drop trigger if exists integrations_wa_default on public.integrations;
create trigger integrations_wa_default after insert or update of config on public.integrations
  for each row when (new.provider = 'whatsapp') execute function private.wa_one_default();

-- the existing accounts: a name and the default
update public.integrations i
   set label = coalesce(nullif(trim(i.label), ''),
                 case i.config ->> 'vendor' when 'wati' then 'WATI' when 'interakt' then 'Interakt' else 'WhatsApp' end
                 || coalesce(' · ' || nullif(trim(i.config ->> 'business_number'), ''), '')),
       config = i.config || '{"is_default":"Yes"}'
 where i.provider = 'whatsapp' and (nullif(trim(i.label), '') is null or coalesce(i.config ->> 'is_default', '') = '');

/** the workspace's default WhatsApp account (else its first) */
create or replace function private.wa_default_account(p_tenant uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to ''
as $function$
  select id from public.integrations
   where tenant_id = p_tenant and provider = 'whatsapp'
   order by (config ->> 'is_default' = 'Yes') desc nulls last, is_enabled desc, connected_at
   limit 1
$function$;
revoke all on function private.wa_default_account(uuid) from public, anon, authenticated;

-- the workspace's WhatsApp accounts for dropdowns (no keys): every member
create or replace function public.wa_accounts(p_tenant uuid)
 returns table (id uuid, label text, vendor text, business_number text, is_default boolean, is_enabled boolean, status text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select i.id, i.label, i.config ->> 'vendor', i.config ->> 'business_number', coalesce(i.config ->> 'is_default', '') = 'Yes', i.is_enabled, i.status
    from public.integrations i
   where i.tenant_id = p_tenant and i.provider = 'whatsapp'
     and (private.is_member(p_tenant) or private.is_platform_owner())
   order by (i.config ->> 'is_default' = 'Yes') desc nulls last, i.connected_at
$function$;
revoke all on function public.wa_accounts(uuid) from public, anon;
grant execute on function public.wa_accounts(uuid) to authenticated;

-- 3) the account of each message, campaign, webinar notice and webhook event
alter table public.whatsapp_logs add column if not exists account_id uuid references public.integrations(id) on delete set null;
alter table public.wa_campaigns add column if not exists account_id uuid references public.integrations(id) on delete set null;
alter table public.webinar_notices add column if not exists account_id uuid references public.integrations(id) on delete set null;
alter table public.wati_events add column if not exists account_id uuid references public.integrations(id) on delete set null;
create index if not exists whatsapp_logs_account on public.whatsapp_logs (account_id, sent_at desc) where account_id is not null;
create index if not exists wa_campaigns_account on public.wa_campaigns (account_id) where account_id is not null;

update public.whatsapp_logs w set account_id = d.acc
  from (select t.id as tenant_id, private.wa_default_account(t.id) as acc from public.tenants t) d
 where w.tenant_id = d.tenant_id and d.acc is not null and w.account_id is null;
update public.wa_campaigns c set account_id = d.acc
  from (select t.id as tenant_id, private.wa_default_account(t.id) as acc from public.tenants t) d
 where c.tenant_id = d.tenant_id and d.acc is not null and c.account_id is null;

-- 4) a webhook URL per account; the old one (whatsapp_hooks) stays on the account it was made for
alter table public.whatsapp_hooks add column if not exists integration_id uuid references public.integrations(id) on delete set null;
update public.whatsapp_hooks h set integration_id = private.wa_default_account(h.tenant_id) where h.integration_id is null;

create table if not exists public.wa_account_hooks (
  integration_id uuid primary key references public.integrations(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  last_event_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.wa_account_hooks enable row level security;
drop policy if exists "wa_account_hooks: read" on public.wa_account_hooks;
create policy "wa_account_hooks: read" on public.wa_account_hooks for select to authenticated using (private.has_permission(tenant_id, 'settings', 'edit'));
grant select on public.wa_account_hooks to authenticated;

/** an account's webhook: its old URL if it has one, else its own (made on first ask) */
create or replace function public.wa_account_hook(p_account uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_tenant uuid; v_out jsonb;
begin
  select tenant_id into v_tenant from public.integrations where id = p_account and provider = 'whatsapp';
  if v_tenant is null then raise exception 'WhatsApp account not found.'; end if;
  if not (private.has_permission(v_tenant, 'settings', 'edit') or private.is_platform_owner()) then raise exception 'Not allowed.'; end if;
  select jsonb_build_object('key', key, 'last_event_at', last_event_at) into v_out from public.whatsapp_hooks where integration_id = p_account;
  if v_out is not null then return v_out; end if;
  insert into public.wa_account_hooks (integration_id, tenant_id) values (p_account, v_tenant) on conflict (integration_id) do nothing;
  select jsonb_build_object('key', key, 'last_event_at', last_event_at) into v_out from public.wa_account_hooks where integration_id = p_account;
  return v_out;
end $function$;
revoke all on function public.wa_account_hook(uuid) from public, anon;
grant execute on function public.wa_account_hook(uuid) to authenticated;

-- a status event in: key → workspace + account
create or replace function public.wati_event_in(p_key text, p_payload jsonb, p_phone text default null::text)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_tenant uuid; v_acc uuid;
begin
  select tenant_id, integration_id into v_tenant, v_acc from public.wa_account_hooks where key = p_key;
  if v_tenant is null then
    select tenant_id, integration_id into v_tenant, v_acc from public.whatsapp_hooks where key = p_key;
  end if;
  if v_tenant is null then return 'unknown'; end if;
  if coalesce(p_phone, '') <> '' and not exists (
       select 1 from public.whatsapp_logs
        where tenant_id = v_tenant and private.ph10(phone) = private.ph10(p_phone)
          and direction = 'out' and sent_at > now() - interval '3 days') then
    return 'skipped';
  end if;
  insert into public.wati_events (tenant_id, account_id, payload) values (v_tenant, v_acc, p_payload);
  return 'queued';
end $function$;

-- 5) campaigns keep their account (none given → the default)
create or replace function public.wa_campaign_create(p_tenant uuid, p_campaign jsonb, p_recipients jsonb)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_id uuid;
  v_at timestamptz := coalesce(nullif(p_campaign ->> 'scheduled_at', '')::timestamptz, now());
  v_n int;
  v_acc uuid;
begin
  if not private.has_permission(p_tenant, 'whatsapp', 'campaign') then
    raise exception 'Your role can''t send WhatsApp campaigns.';
  end if;
  if coalesce(trim(p_campaign ->> 'template'), '') = '' then raise exception 'Pick a template.'; end if;
  if v_at < now() - interval '5 minutes' then raise exception 'The schedule time has passed.'; end if;
  select i.id into v_acc from public.integrations i
   where i.tenant_id = p_tenant and i.provider = 'whatsapp' and i.id::text = coalesce(p_campaign ->> 'account_id', '');
  v_acc := coalesce(v_acc, private.wa_default_account(p_tenant));

  insert into public.wa_campaigns (tenant_id, name, template, template_language, template_body, audience, scheduled_at, created_by, account_id)
  values (
    p_tenant,
    coalesce(nullif(trim(p_campaign ->> 'name'), ''), p_campaign ->> 'template'),
    trim(p_campaign ->> 'template'),
    nullif(p_campaign ->> 'template_language', ''),
    p_campaign ->> 'template_body',
    coalesce(p_campaign -> 'audience', '{}'::jsonb),
    v_at,
    private.my_member_id(p_tenant),
    v_acc
  )
  returning id into v_id;

  insert into public.wa_campaign_recipients (campaign_id, tenant_id, phone, name, lead_id, params)
  select v_id, p_tenant, r.phone, nullif(trim(r.name), ''),
         (select l.id from public.leads l where l.id = r.lead_id and l.tenant_id = p_tenant),
         coalesce(r.params, '{}'::jsonb)
  from jsonb_to_recordset(coalesce(p_recipients, '[]'::jsonb)) as r(phone text, name text, lead_id uuid, params jsonb)
  where r.phone ~ '^[0-9]{11,15}$'
  on conflict (campaign_id, phone) do nothing;

  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'No valid numbers to send to.'; end if;
  update public.wa_campaigns set total = v_n where id = v_id;

  if v_at <= now() then perform private.kick_wa_campaigns(); end if;
  return v_id;
end
$function$;

-- 6) chats: one conversation per number and account; an optional account filter
drop function if exists public.wa_chats(uuid, date, date, text, integer, integer, boolean);
create or replace function public.wa_chats(p_tenant uuid, p_from date, p_to date, p_q text default null::text, p_offset integer default 0, p_limit integer default 20, p_live boolean default false, p_account uuid default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_all boolean := private.is_platform_owner() or private.has_permission(p_tenant, 'settings', 'edit')
                   or private.area_scope(p_tenant, 'whatsapp') = 'all';
  v_scope text;
  v_biz uuid[];
  v_subs uuid[];
  v_team uuid[];
  v_me uuid;
  v_phs text[] := '{}';
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_cut timestamptz := now() - interval '24 hours';
  v_out jsonb;
begin
  if not v_all then
    if not private.is_member(p_tenant) then return jsonb_build_object('rows', '[]'::jsonb, 'all', 0, 'live', 0, 'waiting', 0); end if;
    v_scope := coalesce(private.lead_scope(p_tenant), 'none');
    if v_scope <> 'none' then
      select coalesce(array_agg(b.id), '{}') into v_biz from public.businesses b
       where b.tenant_id = p_tenant and private.can_access_business(b.id);
      select coalesce(array_agg(s.id), '{}') into v_subs from public.sub_businesses s
       where s.business_id = any (v_biz) and private.can_access_sub(s.business_id, s.id);
      v_me := private.my_member_id(p_tenant);
      if v_scope = 'team' then select coalesce(array_agg(x), '{}') into v_team from private.my_team(p_tenant) x; end if;
      select coalesce(array_agg(distinct private.ph10(l.phone)), '{}') into v_phs
        from public.leads l
       where l.tenant_id = p_tenant and coalesce(l.phone, '') <> ''
         and l.business_id = any (v_biz)
         and (l.sub_business_id is null or l.sub_business_id = any (v_subs))
         and case v_scope when 'all' then true
               when 'team' then l.owner_id is null or l.owner_id = any (v_team)
               when 'own' then l.owner_id = v_me else false end;
    end if;
  end if;

  with w as (
    select w.id, w.direction, w.phone, w.lead_id, w.template, w.body, w.source, w.workflow_id, w.status, w.error,
           w.sent_at, w.delivered_at, w.read_at, w.account_id
      from public.whatsapp_logs w
     where w.tenant_id = p_tenant
       and (p_account is null or w.account_id = p_account)
       and (p_from is null or w.sent_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
       and (p_to is null or w.sent_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata'))
       and (v_all or private.ph10(w.phone) = any (v_phs) or private.can_see_wa(p_tenant, w.phone, w.sent_by))
  ), c as (
    select w.phone, w.account_id,
           (array_agg(row_to_json(w)::jsonb order by w.sent_at desc))[1] as last,
           max(w.sent_at) as last_at,
           max(w.sent_at) filter (where w.direction = 'in') as last_in,
           count(*) filter (where w.direction = 'in') as replies,
           (array_agg(w.lead_id order by w.sent_at desc) filter (where w.lead_id is not null))[1] as lead_id
      from w group by w.phone, w.account_id
  ), n as (
    select c.*, trim(concat_ws(' ', l.first_name, l.last_name)) as name
      from c left join public.leads l on l.id = c.lead_id
  ), f as (
    select * from n
     where v_q = '' or lower(coalesce(n.name, '')) like '%' || v_q || '%' or (length(v_digits) >= 1 and n.phone like '%' || v_digits || '%')
  )
  select jsonb_build_object(
    'all', (select count(*) from f),
    'live', (select count(*) from f where f.last_in > v_cut),
    'waiting', (select count(*) from f where f.last_in > v_cut and f.last->>'direction' = 'in'),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('phone', x.phone, 'account_id', x.account_id, 'name', coalesce(x.name, ''), 'last', x.last, 'replies', x.replies, 'last_in', x.last_in) order by x.last_at desc)
                        from (select * from f where not p_live or f.last_in > v_cut
                               order by f.last_at desc offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)) x), '[]'::jsonb))
    into v_out;
  return v_out;
end $function$;
revoke all on function public.wa_chats(uuid, date, date, text, integer, integer, boolean, uuid) from public, anon;
grant execute on function public.wa_chats(uuid, date, date, text, integer, integer, boolean, uuid) to authenticated;

drop function if exists public.wa_chat_list(uuid, date, date, text, integer, integer);
create or replace function public.wa_chat_list(p_tenant uuid, p_from date, p_to date, p_q text default null::text, p_offset integer default 0, p_limit integer default 20, p_account uuid default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_all boolean := private.is_platform_owner() or private.has_permission(p_tenant, 'settings', 'edit')
                   or private.area_scope(p_tenant, 'whatsapp') = 'all';
  v_scope text;
  v_biz uuid[];
  v_subs uuid[];
  v_team uuid[];
  v_me uuid;
  v_phs text[] := '{}';
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_rows jsonb;
begin
  if not v_all then
    if not private.is_member(p_tenant) then return '[]'; end if;
    v_scope := coalesce(private.lead_scope(p_tenant), 'none');
    if v_scope <> 'none' then
      select coalesce(array_agg(b.id), '{}') into v_biz from public.businesses b
       where b.tenant_id = p_tenant and private.can_access_business(b.id);
      select coalesce(array_agg(s.id), '{}') into v_subs from public.sub_businesses s
       where s.business_id = any (v_biz) and private.can_access_sub(s.business_id, s.id);
      v_me := private.my_member_id(p_tenant);
      if v_scope = 'team' then select coalesce(array_agg(x), '{}') into v_team from private.my_team(p_tenant) x; end if;
      select coalesce(array_agg(distinct private.ph10(l.phone)), '{}') into v_phs
        from public.leads l
       where l.tenant_id = p_tenant and coalesce(l.phone, '') <> ''
         and l.business_id = any (v_biz)
         and (l.sub_business_id is null or l.sub_business_id = any (v_subs))
         and case v_scope when 'all' then true
               when 'team' then l.owner_id is null or l.owner_id = any (v_team)
               when 'own' then l.owner_id = v_me else false end;
    end if;
  end if;

  with w as (
    select w.id, w.direction, w.phone, w.lead_id, w.template, w.body, w.source, w.workflow_id, w.status, w.error,
           w.sent_at, w.delivered_at, w.read_at, w.account_id
      from public.whatsapp_logs w
     where w.tenant_id = p_tenant
       and (p_account is null or w.account_id = p_account)
       and (p_from is null or w.sent_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
       and (p_to is null or w.sent_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata'))
       and (v_all or private.ph10(w.phone) = any (v_phs) or private.can_see_wa(p_tenant, w.phone, w.sent_by))
  ), c as (
    select w.phone, w.account_id,
           (array_agg(row_to_json(w)::jsonb order by w.sent_at desc))[1] as last,
           max(w.sent_at) as last_at,
           count(*) filter (where w.direction = 'in') as replies,
           (array_agg(w.lead_id order by w.sent_at desc) filter (where w.lead_id is not null))[1] as lead_id
      from w group by w.phone, w.account_id
  ), n as (
    select c.*, trim(concat_ws(' ', l.first_name, l.last_name)) as name
      from c left join public.leads l on l.id = c.lead_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('phone', x.phone, 'account_id', x.account_id, 'name', coalesce(x.name, ''), 'last', x.last, 'replies', x.replies)
                            order by x.last_at desc), '[]')
    into v_rows
    from (
      select * from n
       where v_q = '' or lower(coalesce(n.name, '')) like '%' || v_q || '%' or (length(v_digits) >= 1 and n.phone like '%' || v_digits || '%')
       order by n.last_at desc
       offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)
    ) x;
  return v_rows;
end $function$;
revoke all on function public.wa_chat_list(uuid, date, date, text, integer, integer, uuid) from public, anon;
grant execute on function public.wa_chat_list(uuid, date, date, text, integer, integer, uuid) to authenticated;

-- 7) WATI balance per account (every 30 min; System Connections refreshes it too)
create table if not exists public.wa_account_balance (
  integration_id uuid primary key references public.integrations(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  credit numeric,
  currency text,
  free_left integer,
  checked_at timestamptz,
  error text
);
alter table public.wa_account_balance enable row level security;
drop policy if exists "wa_account_balance: read" on public.wa_account_balance;
create policy "wa_account_balance: read" on public.wa_account_balance for select to authenticated using (private.is_member(tenant_id));
grant select on public.wa_account_balance to authenticated;
insert into public.wa_account_balance (integration_id, tenant_id, credit, currency, free_left, checked_at, error)
select w.integration_id, w.tenant_id, w.credit, w.currency, w.free_left, w.checked_at, w.error
  from public.wa_credit_balance w
 where w.integration_id is not null and exists (select 1 from public.integrations i where i.id = w.integration_id)
on conflict (integration_id) do nothing;

create or replace function private.wati_credit_tick()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare r record; resp record; d jsonb;
begin
  -- 1) read answers that came back
  for r in select q.* from private.wati_credit_reqs q loop
    select status_code, content, error_msg into resp from net._http_response where id = r.request_id;
    if not found then
      if r.created_at < now() - interval '15 minutes' then delete from private.wati_credit_reqs where request_id = r.request_id; end if;
      continue;
    end if;
    begin d := resp.content::jsonb; exception when others then d := null; end;
    if exists (select 1 from public.integrations i where i.id = r.integration_id) then
      if resp.status_code = 200 and d ? 'credit' then
        insert into public.wa_account_balance (integration_id, tenant_id, credit, currency, free_left, checked_at, error)
        values (r.integration_id, r.tenant_id, (d->>'credit')::numeric, coalesce(d->>'currency', 'INR'),
                nullif(d->>'remaining_free_conversations_count', '')::int, now(), null)
        on conflict (integration_id) do update set credit = excluded.credit, currency = excluded.currency,
          free_left = excluded.free_left, checked_at = excluded.checked_at, error = null;
      else
        insert into public.wa_account_balance (integration_id, tenant_id, error, checked_at)
        values (r.integration_id, r.tenant_id, coalesce(resp.error_msg, 'WATI error ' || resp.status_code), null)
        on conflict (integration_id) do update set error = excluded.error;
      end if;
    end if;
    delete from private.wati_credit_reqs where request_id = r.request_id;
  end loop;

  -- 2) ask WATI again for each connected WATI account not checked in the last 30 minutes
  insert into private.wati_credit_reqs (request_id, tenant_id, integration_id)
  select net.http_get(
           url := regexp_replace(trim(i.config->>'api_endpoint'), '^(https://[^/]+).*$', '\1') || '/api/ext/v3/account/credits',
           headers := jsonb_build_object('Authorization', 'Bearer ' || regexp_replace(trim(i.config->>'access_token'), '^Bearer\s+', '', 'i'), 'accept', 'application/json'),
           timeout_milliseconds := 20000),
         i.tenant_id, i.id
    from public.integrations i
    left join public.wa_account_balance w on w.integration_id = i.id
   where i.provider = 'whatsapp' and i.is_enabled and i.config->>'vendor' = 'wati'
     and coalesce(i.config->>'api_endpoint', '') ~ '^https://' and coalesce(i.config->>'access_token', '') <> ''
     and (w.checked_at is null or w.checked_at < now() - interval '30 minutes')
     and not exists (select 1 from private.wati_credit_reqs q where q.integration_id = i.id);
end;
$function$;
revoke all on function private.wati_credit_tick() from public, anon, authenticated;

-- Owner dashboard → Alerts: one line per WATI account below ₹500
do $do$
declare def text := pg_get_functiondef('public.owner_alerts(uuid, uuid)'::regprocedure);
        old_part text := $o$           'WhatsApp (WATI) balance is low: ' || case when coalesce(w.currency, 'INR') = 'INR' then '₹' else w.currency || ' ' end
             || to_char(w.credit, 'FM99,99,990.00') || '. Add balance so messages keep going', '/integrations'
      from public.wa_credit_balance w, b
     where w.tenant_id = p_tenant and w.credit < 500 and w.checked_at > now() - interval '1 day'
       and exists (select 1 from public.integrations i where i.tenant_id = p_tenant and i.provider = 'whatsapp' and i.is_enabled and i.config->>'vendor' = 'wati')$o$;
        new_part text := $n$           'WhatsApp balance is low (' || coalesce(i.label, 'WATI') || '): ' || case when coalesce(w.currency, 'INR') = 'INR' then '₹' else w.currency || ' ' end
             || to_char(w.credit, 'FM99,99,990.00') || '. Add balance so messages keep going', '/integrations'
      from public.wa_account_balance w
      join public.integrations i on i.id = w.integration_id and i.provider = 'whatsapp' and i.is_enabled and i.config->>'vendor' = 'wati', b
     where w.tenant_id = p_tenant and w.credit < 500 and w.checked_at > now() - interval '1 day'$n$;
begin
  if position('wa_account_balance' in def) > 0 then return; end if;
  if position(old_part in def) = 0 then raise exception 'owner_alerts: WhatsApp balance part not found'; end if;
  execute replace(def, old_part, new_part);
end
$do$;

-- 8) Interakt messages sent by the database (task summary, subscription reminders): from the default account
do $do$
declare f text; def text;
begin
  foreach f in array array['private.send_task_summary(uuid, uuid, text, text, timestamp with time zone)', 'private.subscription_reminders()'] loop
    if to_regprocedure(f) is null then continue; end if;
    def := pg_get_functiondef(f::regprocedure);
    if position('is_default' in def) > 0 then continue; end if;
    def := replace(def, $a$provider = 'whatsapp' and is_enabled and config->>'vendor' = 'interakt';$a$,
                        $b$provider = 'whatsapp' and is_enabled and config->>'vendor' = 'interakt' order by (config->>'is_default' = 'Yes') desc nulls last limit 1;$b$);
    execute def;
  end loop;
end
$do$;

-- 9) webinar date cancelled / rescheduled: the WhatsApp to its registrants goes from the account picked (p_notice.account_id)
do $do$
declare f text; def text;
begin
  foreach f in array array['public.webinar_delete_date(uuid, boolean, jsonb, uuid)',
                           'public.webinar_reschedule(uuid, date, date, time without time zone, time without time zone, text, jsonb, uuid)'] loop
    def := pg_get_functiondef(f::regprocedure);
    if position('account_id' in def) > 0 then continue; end if;
    def := replace(def, 'insert into public.webinar_notices (tenant_id, webinar_id, event_id, lead_id, kind, template, template_body, params, created_by)',
                        'insert into public.webinar_notices (tenant_id, webinar_id, event_id, lead_id, kind, template, template_body, params, created_by, account_id)');
    def := replace(def, $a$coalesce(p_notice -> 'params', '{}'::jsonb), p_member$a$,
                        $b$coalesce(p_notice -> 'params', '{}'::jsonb), p_member, case when coalesce(p_notice ->> 'account_id', '') ~ '^[0-9a-f-]{36}$' then (p_notice ->> 'account_id')::uuid end$b$);
    if position('created_by, account_id' in def) = 0 then raise exception '% : notice insert not found', f; end if;
    execute def;
  end loop;
end
$do$;
