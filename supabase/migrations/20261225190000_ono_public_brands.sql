-- ONO: Operations → Public Brands has its own access (public_brands: view). Same function as before, one more line.
create or replace function public.ono_panel_me() returns jsonb language sql stable security definer set search_path to '' as $function$
  select case when private.is_member(t.id) or private.is_platform_owner() then jsonb_build_object(
    'id', auth.uid(), 'name', coalesce(p.full_name, p.email), 'email', p.email,
    'can', jsonb_build_object(
      'listen', private.has_permission(t.id, 'listening', 'view'), 'listen_edit', private.has_permission(t.id, 'listening', 'edit'),
      'rates', private.has_permission(t.id, 'creator_rates', 'view'), 'rates_edit', private.has_permission(t.id, 'creator_rates', 'edit'),
      'cpv', private.has_permission(t.id, 'category_rates', 'view'), 'cpv_edit', private.has_permission(t.id, 'category_rates', 'edit'),
      'data', private.has_permission(t.id, 'creators_data', 'view'), 'data_edit', private.has_permission(t.id, 'creators_data', 'edit'),
      'brands', private.has_permission(t.id, 'public_brands', 'view'),
      'keys', private.has_permission(t.id, 'settings', 'edit'))) end
  from public.tenants t left join public.profiles p on p.id = auth.uid()
  where t.tenant_key = 'tk_260b1c74827651d9'
$function$;
