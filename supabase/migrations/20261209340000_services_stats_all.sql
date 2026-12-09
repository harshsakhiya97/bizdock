-- Courses → Services list: every service's customers, sales, earnings (revoked left out), refunds and leads for the dates
create or replace function public.services_stats_all(p_tenant uuid, p_from date default null, p_to date default null)
returns table(product_id uuid, customers integer, sales integer, earnings numeric, free integer, refunds integer, leads integer)
language sql stable security definer set search_path = '' as $$
  with pu as (
    select x.product_id, x.lead_id, x.status, x.total_amount, x.refund_amount, x.tm_revoked_at from public.purchases x
     where x.tenant_id = p_tenant and x.product_id is not null and x.lead_id is not null
       and (p_from is null or x.purchase_date >= p_from) and (p_to is null or x.purchase_date <= p_to)),
  s as (
    select pu.product_id,
           count(distinct pu.lead_id) filter (where pu.status = 'active')::int customers,
           count(*) filter (where pu.status = 'active')::int sales,
           coalesce(sum(pu.total_amount) filter (where pu.status = 'active' and pu.tm_revoked_at is null), 0) earnings,
           count(*) filter (where pu.status = 'active' and coalesce(pu.total_amount, 0) = 0)::int free,
           count(*) filter (where coalesce(pu.refund_amount, 0) > 0 or pu.status = 'refunded')::int refunds
      from pu group by 1),
  l as (
    select c.product_id, count(distinct c.lead_id)::int leads from public.course_checkouts c
     where c.tenant_id = p_tenant and c.lead_id is not null
       and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       and not exists (select 1 from public.purchases b where b.lead_id = c.lead_id and b.product_id = c.product_id and b.status = 'active')
     group by 1)
  select p.id, coalesce(s.customers, 0), coalesce(s.sales, 0), coalesce(s.earnings, 0), coalesce(s.free, 0), coalesce(s.refunds, 0), coalesce(l.leads, 0)
    from public.products p left join s on s.product_id = p.id left join l on l.product_id = p.id
   where p.tenant_id = p_tenant and p.source = 'tagmango' and private.is_member(p_tenant)
$$;
revoke all on function public.services_stats_all(uuid, date, date) from public, anon;
grant execute on function public.services_stats_all(uuid, date, date) to authenticated;
