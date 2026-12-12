-- Each registrant's own Zoom joining link as a short link: https://<workspace domain>/<6-character code>
-- (public.short_links, opened by <app>/<code>). Workspaces with 'zoom-reg-leads' (Amiett). Webinar and meeting registrations.
alter table public.meeting_registrations add column if not exists short_link text;

create or replace function private.make_short_link(p_tenant uuid, p_url text, p_lead uuid)
returns text language plpgsql security definer set search_path to '' as $$
declare
  abc constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  base text;
  c text;
  i int;
begin
  if p_url is null or p_url !~* '^https?://' then return null; end if;
  select 'https://' || d.domain || coalesce(nullif('/' || trim(both '/' from coalesce(d.base_path, '')), '/'), '')
    into base from public.tenant_domains d where d.tenant_id = p_tenant order by d.is_primary desc, d.created_at limit 1;
  for tries in 1..8 loop
    c := '';
    for i in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::int, 1); end loop;
    begin
      insert into public.short_links (tenant_id, code, url, lead_id) values (p_tenant, c, p_url, p_lead);
      return coalesce(base || '/', '') || c;
    exception when unique_violation then
      null;
    end;
  end loop;
  return null;
end $$;

create or replace function private.reg_short_link()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.join_url is not null
     and (new.short_link is null or (tg_op = 'UPDATE' and new.join_url is distinct from old.join_url and new.short_link is not distinct from old.short_link))
     and exists (select 1 from public.tenants t where t.id = new.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))) then
    new.short_link := private.make_short_link(new.tenant_id, new.join_url, new.lead_id);
  end if;
  return new;
end $$;

drop trigger if exists webinar_registrations_short_link on public.webinar_registrations;
create trigger webinar_registrations_short_link before insert or update of join_url, short_link on public.webinar_registrations
  for each row execute function private.reg_short_link();
drop trigger if exists meeting_registrations_short_link on public.meeting_registrations;
create trigger meeting_registrations_short_link before insert or update of join_url, short_link on public.meeting_registrations
  for each row execute function private.reg_short_link();

update public.webinar_registrations r set short_link = private.make_short_link(r.tenant_id, r.join_url, r.lead_id)
 where r.short_link is null and r.join_url is not null
   and exists (select 1 from public.tenants t where t.id = r.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}')));
update public.meeting_registrations r set short_link = private.make_short_link(r.tenant_id, r.join_url, r.lead_id)
 where r.short_link is null and r.join_url is not null
   and exists (select 1 from public.tenants t where t.id = r.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}')));
