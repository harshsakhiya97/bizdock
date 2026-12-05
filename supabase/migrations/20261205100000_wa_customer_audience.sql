-- WhatsApp campaign → Customers: the students, worked out on the server (54k purchases were read in the browser and it hung on "Loading…").
-- One array (not rows: the API sends at most 1000 rows). Students = an active purchase with something paid, or a subscription not cancelled.
-- Filters: courses (bought any of them) and plans (a subscription to any of them, running now); both given = both must match.
create or replace function public.wa_customer_audience(p_tenant uuid, p_courses uuid[] default null, p_plans uuid[] default null)
returns uuid[]
language sql stable security definer set search_path = '' as $$
  with c as (
    select distinct p.lead_id from public.purchases p
     where p.tenant_id = p_tenant and p.status = 'active' and p.lead_id is not null
       and (case when coalesce(cardinality(p_courses), 0) > 0 then p.product_id = any(p_courses) else p.paid_amount > 0 end)
  ), s as (
    select distinct su.lead_id from public.subscriptions su
     where su.tenant_id = p_tenant and su.cancelled_at is null
       and (coalesce(cardinality(p_plans), 0) = 0 or (su.plan_id = any(p_plans) and su.end_date >= (now() at time zone 'Asia/Kolkata')::date))
  )
  select coalesce(array_agg(x.lead_id), '{}') from (
    select lead_id from c where coalesce(cardinality(p_plans), 0) = 0 or coalesce(cardinality(p_courses), 0) > 0
    union
    select lead_id from s where coalesce(cardinality(p_courses), 0) = 0 or coalesce(cardinality(p_plans), 0) > 0
  ) x
  where private.is_member(p_tenant)
    -- both filters: in both lists
    and (coalesce(cardinality(p_courses), 0) = 0 or coalesce(cardinality(p_plans), 0) = 0
         or (x.lead_id in (select lead_id from c) and x.lead_id in (select lead_id from s)))
$$;
revoke all on function public.wa_customer_audience(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.wa_customer_audience(uuid, uuid[], uuid[]) to authenticated;
