-- The "Academy students not in Batch N" / "Never joined a Sampann Sadhana batch" numbers are kept ready like the other reports
-- (private.report_cache, refreshed in the background), so the boxes show with the rest of the page.
create or replace function private.mgmt_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['mgmt_batches', 'mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth', 'mgmt_product', 'mgmt_group',
               'mgmt_x_batches', 'mgmt_x_maa', 'mgmt_x_ic', 'mgmt_x_renewals', 'mgmt_x_growth', 'mgmt_x_product', 'mgmt_x_group', 'mgmt_leads',
               'mgmt_mog_after', 'mgmt_ss_academy']
$$;
-- ready now for every workspace that has the Sampann Sadhana report (as one of its members, like the background refresh)
do $$
declare t uuid; v_user uuid;
begin
  for t in select x.id from public.tenants x where '/mgmt/sampann-sadhana' = any (coalesce(x.extra_pages, '{}')) loop
    select m.user_id into v_user from public.tenant_members m where m.tenant_id = t and m.status = 'active' order by m.created_at limit 1;
    continue when v_user is null;
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    insert into private.report_cache (tenant_id, fn, arg, data, computed_at, ms)
    values (t, 'mgmt_ss_academy', '', private.mgmt_report_run(t, 'mgmt_ss_academy', ''), now(), 0)
    on conflict (tenant_id, fn, arg) do nothing;
  end loop;
end $$;
