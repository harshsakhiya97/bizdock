-- Affiliate links (Amiett, behind the '/affiliate-links' workspace page flag).
-- A link = a TagMango course + optional tags, person (team member or student) and UTMs, with its own code.
-- <app>/<code> counts the click and opens the TagMango checkout with the UTMs and utm_id=<code>.
-- TagMango keeps the UTMs on the order (customFields); the TagMango import saves them on the purchase,
-- connects utm_id to the link, and keeps the latest UTMs on the student. Only adds: nothing is changed or removed.

create table public.affiliate_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null unique check (code ~ '^[a-z0-9]{6,16}$'),
  product_id uuid not null references public.products(id),
  tags text[] not null default '{}',
  member_id uuid references public.tenant_members(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create index affiliate_links_tenant_idx on public.affiliate_links (tenant_id, created_at desc);

create table public.affiliate_clicks (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  link_id uuid not null references public.affiliate_links(id) on delete cascade,
  clicked_at timestamptz not null default now(),
  user_agent text,
  referrer text
);
create index affiliate_clicks_link_idx on public.affiliate_clicks (link_id, clicked_at);

-- UTMs of the order a purchase came from (TagMango customFields), and the link it came through
alter table public.purchases
  add column utm_source text, add column utm_medium text, add column utm_campaign text,
  add column utm_content text, add column utm_term text, add column utm_id text,
  add column gclid text, add column fbclid text,
  add column affiliate_link_id uuid references public.affiliate_links(id) on delete set null;
create index purchases_affiliate_link_idx on public.purchases (affiliate_link_id) where affiliate_link_id is not null;

-- the student's latest UTMs (from their latest purchase that had them)
alter table public.leads add column utm_id text, add column utm_at timestamptz;

alter table public.affiliate_links enable row level security;
create policy "affiliate_links: read" on public.affiliate_links for select to authenticated
  using (private.has_permission(tenant_id, 'affiliates', 'view'));
create policy "affiliate_links: add" on public.affiliate_links for insert to authenticated
  with check (private.has_permission(tenant_id, 'affiliates', 'add'));
create policy "affiliate_links: edit" on public.affiliate_links for update to authenticated
  using (private.has_permission(tenant_id, 'affiliates', 'edit') or private.has_permission(tenant_id, 'affiliates', 'delete'))
  with check (private.has_permission(tenant_id, 'affiliates', 'edit') or private.has_permission(tenant_id, 'affiliates', 'delete'));
alter table public.affiliate_clicks enable row level security;
create policy "affiliate_clicks: read" on public.affiliate_clicks for select to authenticated
  using (private.has_permission(tenant_id, 'affiliates', 'view'));
grant select, insert, update on public.affiliate_links to authenticated;
grant select on public.affiliate_clicks to authenticated;
revoke all on public.affiliate_links, public.affiliate_clicks from anon;

-- a new code: 8 letters / digits, not used by another affiliate link or short link
create or replace function private.aff_code() returns text language plpgsql volatile set search_path to '' as $$
declare v text;
begin
  loop
    v := (select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + floor(random() * 31)::int, 1), '') from generate_series(1, 8));
    exit when not exists (select 1 from public.affiliate_links where code = v)
          and not exists (select 1 from public.short_links where code = v);
  end loop;
  return v;
end $$;
alter table public.affiliate_links alter column code set default private.aff_code();

-- <app>/<code> (no login): count the click, return the TagMango checkout with the UTMs and utm_id=<code>
create or replace function public.affiliate_link_open(p_code text, p_ua text default null, p_ref text default null)
returns text language plpgsql security definer set search_path to '' as $$
declare k record; v_host text; q text := '';
begin
  select a.*, p.external_ref as mango into k
    from public.affiliate_links a join public.products p on p.id = a.product_id
   where a.code = lower(p_code) and a.archived_at is null and p.source = 'tagmango';
  if k.id is null then return null; end if;
  select regexp_replace(regexp_replace(lower(trim(config->>'whitelabel_host')), '^https?://', ''), '/.*$', '') into v_host
    from public.integrations where tenant_id = k.tenant_id and provider = 'tagmango' limit 1;
  if coalesce(v_host, '') = '' or coalesce(k.mango, '') = '' then return null; end if;
  insert into public.affiliate_clicks (tenant_id, link_id, user_agent, referrer) values (k.tenant_id, k.id, left(p_ua, 400), left(p_ref, 400));
  q := concat_ws('&',
    case when k.utm_source is not null then 'utm_source=' || private.url_enc(k.utm_source) end,
    case when k.utm_medium is not null then 'utm_medium=' || private.url_enc(k.utm_medium) end,
    case when k.utm_campaign is not null then 'utm_campaign=' || private.url_enc(k.utm_campaign) end,
    case when k.utm_content is not null then 'utm_content=' || private.url_enc(k.utm_content) end,
    case when k.utm_term is not null then 'utm_term=' || private.url_enc(k.utm_term) end,
    'utm_id=' || k.code);
  return 'https://' || v_host || '/web/checkout/' || k.mango || '?' || q;
end $$;
revoke all on function public.affiliate_link_open(text, text, text) from public;
grant execute on function public.affiliate_link_open(text, text, text) to anon, authenticated;

create or replace function private.url_enc(t text) returns text language sql immutable set search_path to '' as $$
  select string_agg(case when c ~ '[A-Za-z0-9_.~-]' then c else upper(regexp_replace(encode(convert_to(c, 'UTF8'), 'hex'), '(..)', '%\1', 'g')) end, '' order by i)
  from regexp_split_to_table(coalesce(t, ''), '') with ordinality as s(c, i)
$$;

-- a TagMango order's UTMs (customFields) on its purchase; utm_id → the link; the student's latest UTMs
create or replace function private.tm_attach_utm(p_tenant uuid, p_pur uuid, p_lead uuid, cf jsonb, p_at timestamptz)
returns void language plpgsql security definer set search_path to '' as $$
declare
  s text := nullif(trim(cf->>'utm_source'), ''); m text := nullif(trim(cf->>'utm_medium'), '');
  c text := nullif(trim(cf->>'utm_campaign'), ''); ct text := nullif(trim(cf->>'utm_content'), '');
  t text := nullif(trim(cf->>'utm_term'), ''); i text := nullif(trim(cf->>'utm_id'), '');
  g text := nullif(trim(cf->>'gclid'), ''); f text := nullif(trim(cf->>'fbclid'), '');
  v_link uuid;
begin
  if p_pur is null or coalesce(s, m, c, ct, t, i, g, f) is null then return; end if;
  if i is not null then
    select id into v_link from public.affiliate_links where tenant_id = p_tenant and code = lower(i);
  end if;
  update public.purchases set
    utm_source = coalesce(utm_source, s), utm_medium = coalesce(utm_medium, m), utm_campaign = coalesce(utm_campaign, c),
    utm_content = coalesce(utm_content, ct), utm_term = coalesce(utm_term, t), utm_id = coalesce(utm_id, i),
    gclid = coalesce(gclid, g), fbclid = coalesce(fbclid, f), affiliate_link_id = coalesce(affiliate_link_id, v_link)
   where id = p_pur;
  -- the student: the UTMs of their latest purchase that had any
  if p_lead is not null and coalesce(s, m, c, ct, t, i) is not null then
    update public.leads set utm_source = s, utm_medium = m, utm_campaign = c, utm_content = ct, utm_term = t, utm_id = i,
           utm_at = coalesce(p_at, now())
     where id = p_lead and (utm_at is null or utm_at <= coalesce(p_at, now()));
  end if;
  if p_lead is not null and coalesce(g, f) is not null then
    update public.leads set gclid = coalesce(g, gclid), fbclid = coalesce(f, fbclid) where id = p_lead and (utm_at is null or utm_at <= coalesce(p_at, now()));
  end if;
end $$;

-- the TagMango import calls it for every paid order (new or already saved)
do $$
declare d text := pg_get_functiondef('public.tagmango_import(uuid,text,jsonb)'::regprocedure);
  marker text := E'        update public.leads set temperature = ''closed''';
begin
  if position('tm_attach_utm' in d) > 0 then return; end if;
  if position(marker in d) = 0 then raise exception 'tagmango_import: marker not found'; end if;
  d := replace(d, marker, E'        perform private.tm_attach_utm(p_tenant, v_pur, l.lead_id, r->''customFields'', v_at);\n' || marker);
  execute d;
end $$;

-- report: each link with its clicks, orders, students (new = their first purchase) and revenue in a date range
create or replace function public.affiliate_link_stats(p_tenant uuid, p_from date default null, p_to date default null)
returns table (link_id uuid, clicks bigint, orders bigint, students bigint, new_students bigint, revenue numeric)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not private.has_permission(p_tenant, 'affiliates', 'view') then raise exception 'Not allowed'; end if;
  return query
  with lk as (select a.id from public.affiliate_links a where a.tenant_id = p_tenant),
  cl as (
    select c.link_id, count(*) n from public.affiliate_clicks c
     where c.tenant_id = p_tenant
       and (p_from is null or (c.clicked_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null or (c.clicked_at at time zone 'Asia/Kolkata')::date <= p_to)
     group by 1),
  pu as (
    select p.affiliate_link_id link_id, p.lead_id, p.total_amount, p.purchase_date,
           not exists (select 1 from public.purchases e where e.lead_id = p.lead_id and e.tenant_id = p_tenant and e.status = 'active'
                       and e.total_amount > 0 and (e.purchase_date, e.created_at) < (p.purchase_date, p.created_at)) is_first
      from public.purchases p
     where p.tenant_id = p_tenant and p.affiliate_link_id is not null and p.status = 'active'
       and (p_from is null or p.purchase_date >= p_from) and (p_to is null or p.purchase_date <= p_to)),
  ag as (
    select pu.link_id, count(*) o, count(distinct pu.lead_id) s, count(distinct pu.lead_id) filter (where pu.is_first) ns, coalesce(sum(pu.total_amount), 0) rv
      from pu group by 1)
  select lk.id, coalesce(cl.n, 0), coalesce(ag.o, 0), coalesce(ag.s, 0), coalesce(ag.ns, 0), coalesce(ag.rv, 0)
    from lk left join cl on cl.link_id = lk.id left join ag on ag.link_id = lk.id;
end $$;
revoke all on function public.affiliate_link_stats(uuid, date, date) from public, anon;
grant execute on function public.affiliate_link_stats(uuid, date, date) to authenticated;

-- Amiett: the page, and the permission for every team (everyone has every permission there)
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), '/affiliate-links')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/affiliate-links' = any (coalesce(extra_pages, '{}')));
update public.roles set permissions = coalesce(permissions, '{}'::jsonb) || '{"affiliates": {"view": true, "add": true, "edit": true, "delete": true}}'::jsonb
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not (coalesce(permissions, '{}'::jsonb) ? 'affiliates');
update public.tenant_members set permissions = permissions || '{"affiliates": {"view": true, "add": true, "edit": true, "delete": true}}'::jsonb
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and permissions is not null and not (permissions ? 'affiliates');
