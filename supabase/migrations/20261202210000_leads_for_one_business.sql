-- The funnel lead list (Pride's Leads page, used by Dr. Amiett Kumar's Personal Branding) loaded every lead of the
-- workspace and hid the other businesses' in the browser: with Manifest Anything's tens of thousands of students that
-- overloaded the database. These copies take the business, so only its leads are read.
-- Only adds functions; the old ones stay as they are.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.list_leads(uuid, integer, integer)'::regprocedure);
  d := replace(d, 'public.list_leads(p_tenant uuid, p_offset', 'public.list_leads_biz(p_tenant uuid, p_business uuid, p_offset');
  d := replace(d, 'where l.tenant_id = p_tenant order by', 'where l.tenant_id = p_tenant and l.business_id = p_business order by');
  d := replace(d, E'      and l.business_id = any (v_biz)\n', E'      and l.business_id = any (v_biz) and l.business_id = p_business\n');
  if (length(d) - length(replace(d, 'p_business', ''))) / length('p_business') < 3 then raise exception 'list_leads_biz not made'; end if;
  execute d;

  d := pg_get_functiondef('public.list_leads_lite(uuid, integer, integer)'::regprocedure);
  d := replace(d, 'public.list_leads_lite(p_tenant uuid, p_offset', 'public.list_leads_lite_biz(p_tenant uuid, p_business uuid, p_offset');
  d := replace(d, 'public.list_leads(p_tenant, p_offset, p_limit)', 'public.list_leads_biz(p_tenant, p_business, p_offset, p_limit)');
  if position('list_leads_biz(p_tenant, p_business' in d) = 0 then raise exception 'list_leads_lite_biz not made'; end if;
  execute d;

  d := pg_get_functiondef('public.lead_list_extras_v3(uuid, uuid, uuid)'::regprocedure);
  d := replace(d, 'public.lead_list_extras_v3(p_tenant uuid, p_sub uuid DEFAULT NULL::uuid, p_funnel uuid DEFAULT NULL::uuid)',
                  'public.lead_list_extras_biz(p_tenant uuid, p_business uuid, p_sub uuid DEFAULT NULL::uuid, p_funnel uuid DEFAULT NULL::uuid)');
  d := replace(d, E'     and l.business_id = any (v_biz)\n', E'     and l.business_id = any (v_biz) and l.business_id = p_business\n');
  if position('l.business_id = p_business' in d) = 0 or position('lead_list_extras_biz' in d) = 0 then raise exception 'lead_list_extras_biz not made'; end if;
  execute d;
end $$;
grant execute on function public.list_leads_biz(uuid, uuid, integer, integer) to authenticated;
grant execute on function public.list_leads_lite_biz(uuid, uuid, integer, integer) to authenticated;
grant execute on function public.lead_list_extras_biz(uuid, uuid, uuid, uuid) to authenticated;
