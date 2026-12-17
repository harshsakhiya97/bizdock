-- Affiliate links: a link can have its own code (letters, numbers and hyphens, 3–60), not only a generated one.
-- One check for every link on the domain: a code is free when no affiliate link, webinar link or short link uses it
-- and it isn't an app page. Webinar links check affiliate codes too.
-- The click code now goes after a dot (utm_id=<code>.<click>), since a code can have hyphens; the older
-- <code>-<click> form is still read.

alter table public.affiliate_links add constraint affiliate_links_code_free_form
  check (code ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(code) between 3 and 60) not valid;
alter table public.affiliate_links validate constraint affiliate_links_code_free_form;
alter table public.affiliate_links drop constraint affiliate_links_code_check;

create or replace function public.affiliate_code_taken(p_tenant uuid, p_code text, p_except uuid default null)
returns boolean language plpgsql stable security definer set search_path to '' as $$
declare v text := lower(trim(p_code));
begin
  if not private.is_member(p_tenant) then return null; end if;
  return private.webinar_slug_reserved(v)
      or exists (select 1 from public.affiliate_links a where a.code = v and (p_except is null or a.id <> p_except))
      or exists (select 1 from public.short_links s where s.code = v)
      or exists (select 1 from public.webinars w where w.tenant_id = p_tenant and w.archived_at is null and (w.slug = v or w.wa_slug = v));
end $$;
grant execute on function public.affiliate_code_taken(uuid, text, uuid) to authenticated;

create or replace function public.webinar_link_taken(p_tenant uuid, p_slug text, p_except uuid default null)
returns boolean language plpgsql stable security definer set search_path to '' as $$
begin
  if not private.is_member(p_tenant) then return null; end if;
  return private.webinar_slug_reserved(lower(p_slug))
      or exists (select 1 from public.affiliate_links a where a.code = lower(p_slug))
      or exists (select 1 from public.webinars w
                  where w.tenant_id = p_tenant and w.archived_at is null
                    and (p_except is null or w.id <> p_except)
                    and (w.slug = lower(p_slug) or w.wa_slug = lower(p_slug)));
end $$;

-- utm_id=<link code>.<click code>
do $$
declare d text;
begin
  d := pg_get_functiondef('public.affiliate_link_open(text, text, text, text)'::regprocedure);
  d := replace(d, $q$'utm_id=' || k.code || '-' || v_click$q$, $q$'utm_id=' || k.code || '.' || v_click$q$);
  if position($q$k.code || '.' || v_click$q$ in d) = 0 then raise exception 'affiliate_link_open not patched'; end if;
  execute d;
  d := pg_get_functiondef('private.tm_attach_utm(uuid, uuid, uuid, jsonb, timestamp with time zone)'::regprocedure);
  d := replace(d,
    $q$    select id into v_link from public.affiliate_links where tenant_id = p_tenant and code = lower(split_part(i, '-', 1));
    if v_link is not null and split_part(i, '-', 2) <> '' then
      select id into v_click from public.affiliate_clicks where link_id = v_link and code = lower(split_part(i, '-', 2)) order by id limit 1;
    end if;$q$,
    $q$    -- <code>.<click>; also the whole value as a code, and the older <code>-<click>
    select id into v_link from public.affiliate_links where tenant_id = p_tenant and code = lower(split_part(i, '.', 1));
    if v_link is not null and split_part(i, '.', 2) <> '' then
      select id into v_click from public.affiliate_clicks where link_id = v_link and code = lower(split_part(i, '.', 2)) order by id limit 1;
    elsif v_link is null and position('-' in i) > 0 then
      select id into v_link from public.affiliate_links where tenant_id = p_tenant and code = lower(regexp_replace(i, '-[^-]*$', ''));
      if v_link is not null then
        select id into v_click from public.affiliate_clicks where link_id = v_link and code = lower(regexp_replace(i, '^.*-', '')) order by id limit 1;
      end if;
    end if;$q$);
  if position('split_part(i, ''.'', 1)' in d) = 0 then raise exception 'tm_attach_utm not patched'; end if;
  execute d;
end $$;
