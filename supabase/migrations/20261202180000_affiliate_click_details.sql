-- Affiliate link clicks: more about each click.
--  * where from: the visitor's internet address is looked up (ipwho.is) by a minute job into city / region / country,
--    then the address is cleared (only the place is kept);
--  * new or repeat visitor: the browser keeps a visitor id, sent with each click;
--  * bought or not: each click has its own code, sent to TagMango as utm_id=<link code>-<click code>;
--    the order keeps it and the sync connects the purchase to that click (purchases.affiliate_click_id).
-- Only adds (columns, a table, functions, a job). Older clicks keep what they had.

alter table public.affiliate_clicks
  add column code text, add column visitor_id text, add column ip text,
  add column city text, add column region text, add column country text, add column geo_at timestamptz;
create index on public.affiliate_clicks (link_id, code);
alter table public.purchases add column affiliate_click_id bigint references public.affiliate_clicks (id) on delete set null;
create index on public.purchases (affiliate_click_id) where affiliate_click_id is not null;

drop function public.affiliate_link_open(text, text, text);
create function public.affiliate_link_open(p_code text, p_ua text default null, p_ref text default null, p_visitor text default null)
returns text language plpgsql security definer set search_path to '' as $$
declare k record; v_host text; q text := ''; v_click text; v_ip text;
begin
  select a.*, p.external_ref as mango into k
    from public.affiliate_links a join public.products p on p.id = a.product_id
   where a.code = lower(p_code) and a.archived_at is null and p.source = 'tagmango';
  if k.id is null then return null; end if;
  select regexp_replace(regexp_replace(lower(trim(config->>'whitelabel_host')), '^https?://', ''), '/.*$', '') into v_host
    from public.integrations where tenant_id = k.tenant_id and provider = 'tagmango' limit 1;
  if coalesce(v_host, '') = '' or coalesce(k.mango, '') = '' then return null; end if;
  v_click := (select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + floor(random() * 31)::int, 1), '') from generate_series(1, 6));
  begin
    v_ip := nullif(trim(split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1)), '');
  exception when others then v_ip := null;
  end;
  insert into public.affiliate_clicks (tenant_id, link_id, user_agent, referrer, code, visitor_id, ip)
  values (k.tenant_id, k.id, left(p_ua, 400), left(p_ref, 400), v_click, left(p_visitor, 64), left(v_ip, 64));
  q := concat_ws('&',
    case when k.utm_source is not null then 'utm_source=' || private.url_enc(k.utm_source) end,
    case when k.utm_medium is not null then 'utm_medium=' || private.url_enc(k.utm_medium) end,
    case when k.utm_campaign is not null then 'utm_campaign=' || private.url_enc(k.utm_campaign) end,
    case when k.utm_content is not null then 'utm_content=' || private.url_enc(k.utm_content) end,
    case when k.utm_term is not null then 'utm_term=' || private.url_enc(k.utm_term) end,
    'utm_id=' || k.code || '-' || v_click);
  return 'https://' || v_host || '/web/checkout/' || k.mango || '?' || q;
end $$;
grant execute on function public.affiliate_link_open(text, text, text, text) to anon, authenticated;

-- utm_id = <link code>[-<click code>]: the link, and the click when there is one
create or replace function private.tm_attach_utm(p_tenant uuid, p_pur uuid, p_lead uuid, cf jsonb, p_at timestamp with time zone)
returns void language plpgsql security definer set search_path to '' as $$
declare
  s text := nullif(trim(cf->>'utm_source'), ''); m text := nullif(trim(cf->>'utm_medium'), '');
  c text := nullif(trim(cf->>'utm_campaign'), ''); ct text := nullif(trim(cf->>'utm_content'), '');
  t text := nullif(trim(cf->>'utm_term'), ''); i text := nullif(trim(cf->>'utm_id'), '');
  g text := nullif(trim(cf->>'gclid'), ''); f text := nullif(trim(cf->>'fbclid'), '');
  v_link uuid; v_click bigint;
begin
  if p_pur is null or coalesce(s, m, c, ct, t, i, g, f) is null then return; end if;
  if i is not null then
    select id into v_link from public.affiliate_links where tenant_id = p_tenant and code = lower(split_part(i, '-', 1));
    if v_link is not null and split_part(i, '-', 2) <> '' then
      select id into v_click from public.affiliate_clicks where link_id = v_link and code = lower(split_part(i, '-', 2)) order by id limit 1;
    end if;
  end if;
  update public.purchases set
    utm_source = coalesce(utm_source, s), utm_medium = coalesce(utm_medium, m), utm_campaign = coalesce(utm_campaign, c),
    utm_content = coalesce(utm_content, ct), utm_term = coalesce(utm_term, t), utm_id = coalesce(utm_id, i),
    gclid = coalesce(gclid, g), fbclid = coalesce(fbclid, f), affiliate_link_id = coalesce(affiliate_link_id, v_link),
    affiliate_click_id = coalesce(affiliate_click_id, v_click)
   where id = p_pur;
  if p_lead is not null and coalesce(s, m, c, ct, t, i) is not null then
    update public.leads set utm_source = s, utm_medium = m, utm_campaign = c, utm_content = ct, utm_term = t, utm_id = i,
           utm_at = coalesce(p_at, now())
     where id = p_lead and (utm_at is null or utm_at <= coalesce(p_at, now()));
  end if;
  if p_lead is not null and coalesce(g, f) is not null then
    update public.leads set gclid = coalesce(g, gclid), fbclid = coalesce(f, fbclid) where id = p_lead and (utm_at is null or utm_at <= coalesce(p_at, now()));
  end if;
end $$;

-- the place of a click, from its internet address (then the address is cleared)
create table private.aff_geo_fetches (click_id bigint primary key, request_id bigint not null, sent_at timestamptz not null default now());

create or replace function private.aff_geo_tick() returns void
language plpgsql security definer set search_path to '' as $$
declare r record; j jsonb;
begin
  -- answers that came back
  for r in select g.click_id, h.status_code, h.content from private.aff_geo_fetches g join net._http_response h on h.id = g.request_id loop
    j := null;
    begin j := r.content::jsonb; exception when others then j := null; end;
    update public.affiliate_clicks set
      city = case when r.status_code = 200 and (j->>'success')::boolean then nullif(j->>'city', '') end,
      region = case when r.status_code = 200 and (j->>'success')::boolean then nullif(j->>'region', '') end,
      country = case when r.status_code = 200 and (j->>'success')::boolean then nullif(j->>'country', '') end,
      geo_at = now(), ip = null
     where id = r.click_id;
    delete from private.aff_geo_fetches where click_id = r.click_id;
  end loop;
  -- no answer in 10 minutes: give up on it
  update public.affiliate_clicks c set geo_at = now(), ip = null from private.aff_geo_fetches g
   where g.click_id = c.id and g.sent_at < now() - interval '10 minutes';
  delete from private.aff_geo_fetches where sent_at < now() - interval '10 minutes';
  -- new clicks: ask (a few at a time)
  for r in select c.id, c.ip from public.affiliate_clicks c
            where c.ip is not null and c.geo_at is null and not exists (select 1 from private.aff_geo_fetches g where g.click_id = c.id)
            order by c.id limit 20 loop
    insert into private.aff_geo_fetches (click_id, request_id)
    values (r.id, net.http_get('https://ipwho.is/' || r.ip || '?fields=success,city,region,country'));
  end loop;
end $$;

select cron.schedule('affiliate-click-place', '10 seconds', 'select private.aff_geo_tick()');
