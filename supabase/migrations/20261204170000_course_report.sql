-- Course reports (Amiett): one row per course / batch for a date range (IST days; null = all time):
-- students, new students (their first-ever purchase), purchases, revenue, refunds, leads (failed payment, never bought it), first / last sale.
create or replace function public.course_report(p_tenant uuid, p_from date default null, p_to date default null)
returns table (id uuid, name text, course_group text, level int, price numeric, is_active boolean, students int, new_students int,
               purchases int, revenue numeric, refunds int, refunded numeric, leads int, first_sale date, last_sale date)
language sql stable security definer set search_path = '' as $$
  with p as (
    select pr.id, pr.name, pr.course_group, coalesce(pr.level, 0) level, pr.price, pr.is_active from public.products pr
     where pr.tenant_id = p_tenant and (pr.source = 'tagmango' or pr.kind = 'product')),
  pu as (
    select x.product_id, x.lead_id, x.total_amount, x.purchase_date, x.refund_amount, x.status, t.first_date
      from public.purchases x left join public.lead_totals t on t.lead_id = x.lead_id
     where x.tenant_id = p_tenant and x.product_id in (select id from p)
       and (p_from is null or x.purchase_date >= p_from) and (p_to is null or x.purchase_date <= p_to)),
  s as (
    select product_id,
           count(distinct lead_id) filter (where status = 'active') students,
           count(distinct lead_id) filter (where status = 'active' and purchase_date = first_date) new_students,
           count(*) filter (where status = 'active') purchases,
           coalesce(sum(total_amount) filter (where status = 'active'), 0) revenue,
           count(*) filter (where coalesce(refund_amount, 0) > 0) refunds,
           coalesce(sum(refund_amount), 0) refunded,
           min(purchase_date) first_sale, max(purchase_date) last_sale
      from pu group by product_id),
  l as (
    select c.product_id, count(distinct c.lead_id) leads from public.course_checkouts c
     where c.tenant_id = p_tenant and c.product_id in (select id from p)
       and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       and not exists (select 1 from public.purchases b where b.product_id = c.product_id and b.lead_id = c.lead_id and b.status = 'active')
     group by c.product_id)
  select p.id, p.name, p.course_group, p.level, p.price, p.is_active,
         coalesce(s.students, 0)::int, coalesce(s.new_students, 0)::int, coalesce(s.purchases, 0)::int, coalesce(s.revenue, 0),
         coalesce(s.refunds, 0)::int, coalesce(s.refunded, 0), coalesce(l.leads, 0)::int, s.first_sale, s.last_sale
    from p left join s on s.product_id = p.id left join l on l.product_id = p.id
   where private.is_member(p_tenant)
   order by coalesce(s.revenue, 0) desc, p.name
$$;
revoke all on function public.course_report(uuid, date, date) from public, anon;
grant execute on function public.course_report(uuid, date, date) to authenticated;

-- the page in Amiett's menu
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), '/course-reports')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/course-reports' = any(coalesce(extra_pages, '{}')));
