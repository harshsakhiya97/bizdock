-- Pride Computer Education: who may see the ERP (pridecomputer.com MySQL) Enquiry / Student lists in BizDock.
-- Same rule as the Leads menu: the person's Leads visibility isn't "none". Read-only check, nothing stored.
create or replace function public.erp_can(p_tenant uuid)
returns boolean
language sql stable security definer set search_path to ''
as $$
  select private.is_platform_owner()
      or (private.my_member_id(p_tenant) is not null and coalesce(private.area_scope(p_tenant, 'leads'), 'none') <> 'none')
$$;
grant execute on function public.erp_can(uuid) to authenticated;
