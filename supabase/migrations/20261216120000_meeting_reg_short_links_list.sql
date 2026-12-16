-- Pride ('zoom-reg-list'): each meeting registrant's own Zoom joining link as a short link too
-- (https://<workspace domain>/<6-character code>, Registrations tab → Copy). Only meeting registrations;
-- webinar registrations stay as they are ('zoom-reg-leads' workspaces only).
do $do$
declare def text := pg_get_functiondef('private.reg_short_link()'::regprocedure);
        anchor text := $a$and exists (select 1 from public.tenants t where t.id = new.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))) then$a$;
begin
  if position('zoom-reg-list' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'reg_short_link: anchor not found'; end if;
  execute replace(def, anchor, $n$and exists (select 1 from public.tenants t where t.id = new.tenant_id
                   and ('zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
                        or (tg_table_name = 'meeting_registrations' and 'zoom-reg-list' = any(coalesce(t.extra_pages, '{}'))))) then$n$);
end
$do$;

-- the registrations already in
update public.meeting_registrations r set short_link = private.make_short_link(r.tenant_id, r.join_url, r.lead_id)
 where r.short_link is null and r.join_url is not null
   and exists (select 1 from public.tenants t where t.id = r.tenant_id and 'zoom-reg-list' = any(coalesce(t.extra_pages, '{}')));
