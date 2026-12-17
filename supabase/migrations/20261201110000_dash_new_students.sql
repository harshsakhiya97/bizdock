-- Dashboard chart: new students per day (a person's first purchase, India time)
create or replace function public.dash_new_students(p_tenant uuid, p_from date, p_to date)
returns table(day date, n int) language sql stable security definer set search_path to '' as $$
  select t.first_date, count(*)::int
    from public.lead_totals t
   where t.tenant_id = p_tenant
     and (private.is_platform_owner() or private.is_member(p_tenant))
     and t.first_date between p_from and p_to
   group by 1
$$;
grant execute on function public.dash_new_students(uuid, date, date) to authenticated;
