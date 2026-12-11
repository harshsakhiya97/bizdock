-- Reports (CEO view): the typical price (median, last 12 months, paid purchases) of the main courses, for the "can earn" chips
create or replace function public.mgmt_prices(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to '' set statement_timeout to '30s' as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with p as (
    select case
             when pr.course_group = 'Sampann Sadhana' then 'ss'
             when pr.course_group = 'Magic of Gratitude' then 'mog'
             when pr.course_group = 'Academy' then 'maa'
             when pr.course_group = 'Inner Circle' then 'ic'
             when coalesce(pr.name, pu.name) ~* 'dark meditation' then 'dm'
             when coalesce(pr.name, pu.name) ~* 'aadhy' then 'as'
             when coalesce(pr.name, pu.name) ~* 'vision board' then 'vb'
           end k,
           pu.total_amount a
    from public.purchases pu
    left join public.products pr on pr.id = pu.product_id
    where pu.tenant_id = p_tenant and pu.total_amount > 0 and pu.purchase_date > current_date - 365
      and coalesce(pu.status, '') not in ('failed', 'refunded', 'cancelled')
  )
  select coalesce(jsonb_object_agg(k, med), '{}'::jsonb) into r
  from (select k, round(percentile_cont(0.5) within group (order by a)::numeric) med from p where k is not null group by k) x;
  return r;
end $$;
grant execute on function public.mgmt_prices(uuid) to authenticated;
