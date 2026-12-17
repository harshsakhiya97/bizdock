-- Social media gets its own menu (outside Reports) and its own permission 'social_media' (Access Control → Social media).
-- Page moves from /mgmt/social to /social (the old address sends there). Only adds: nothing is removed.
-- Amiett: every role / member override that can see Reports today also gets Social media (same people as before; change it in Access Control).
create or replace function private.social_can(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_member(p_tenant) and private.has_permission(p_tenant, 'social_media', 'view')
$$;

update public.tenants set extra_pages = extra_pages || array['/social']
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/social' = any(coalesce(extra_pages, '{}')));

update public.roles set permissions = permissions || jsonb_build_object('social_media', jsonb_build_object('view', coalesce((permissions -> 'mgmt_reports' ->> 'view')::boolean, false)))
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and permissions ? 'mgmt_reports' and not permissions ? 'social_media';

update public.tenant_members set permissions = permissions || jsonb_build_object('social_media', jsonb_build_object('view', coalesce((permissions -> 'mgmt_reports' ->> 'view')::boolean, false)))
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and permissions ? 'mgmt_reports' and not permissions ? 'social_media';
