-- Webinars for every team member (flag 'webinars-all': Pride, Amiett, Parikshit): any active member may view, add and
-- edit webinars whatever their role's Webinars permission. A view-only account stays view-only. Other workspaces: as before.
create or replace function private.has_permission(t uuid, module text, action text)
 returns boolean
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  k text := private.memo_k('hp|' || coalesce((select auth.uid())::text, '-') || '|' || coalesce(t::text, '-') || '|' || coalesce(module, '') || '|' || coalesce(action, ''));
  v text := current_setting(k, true);
  r boolean;
begin
  if v in ('1', '0') then return v = '1'; end if;
  r := private.is_platform_owner() or exists (
    select 1
    from public.tenant_members m
    join public.roles ro on ro.id = m.role_id
    cross join lateral (select coalesce(m.permissions, ro.permissions) as p) x
    where m.tenant_id = t and m.user_id = (select auth.uid()) and m.status = 'active'
      and (
        ro.is_system or ro.level <= 1
        or (
          coalesce((x.p -> module ->> action)::boolean, false)
          and not (action <> 'view' and coalesce((x.p -> 'mode' ->> 'view_only')::boolean, false))
        )
        or (module = 'funnels' and action = 'view' and coalesce((x.p -> 'funnel_report' ->> 'view')::boolean, false))
        or (
          module = 'webinars'
          and exists (select 1 from public.tenants tt where tt.id = t and 'webinars-all' = any(tt.extra_pages))
          and not (action <> 'view' and coalesce((x.p -> 'mode' ->> 'view_only')::boolean, false))
        )
      )
  );
  perform set_config(k, case when r then '1' else '0' end, true);
  return r;
end $function$;

update public.tenants
set extra_pages = array_append(extra_pages, 'webinars-all')
where id in ('cfdf9009-0f78-4041-83c1-1975ce98e234', 'a9bcb05d-64c1-4037-8812-e659303ae35e', '6d760abd-7ccd-49f3-8a02-1ee712d7983b')
  and not ('webinars-all' = any(extra_pages));
