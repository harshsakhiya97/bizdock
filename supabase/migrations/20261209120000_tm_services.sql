-- Courses → Services: a TagMango service's own details (cover, links, type, prices, GST, access, hidden) kept on the
-- product, and its statistics for the service page.
alter table public.products add column if not exists tm_meta jsonb;

-- a TagMango service (GET /external/mangos/:id, or a row of the list) → its product's details, merged in (the list
-- has fewer fields than one service); the name / price / active follow tagmango_import
create or replace function public.tagmango_service_meta(p_tenant uuid, p_mango jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_type text;
begin
  v_type := coalesce(p_mango->>'type',
                     case when coalesce((p_mango->>'zeroCostMango')::boolean, false) then 'free'
                          when p_mango->>'recurringType' in ('monthly', 'quarterly', 'halfyearly', 'yearly') then 'recurring'
                          when p_mango ? 'recurringType' then 'onetime' end);
  update public.products p
     set tm_meta = coalesce(p.tm_meta, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
           'type', v_type,
           'recurring_type', p_mango->>'recurringType',
           'currency', p_mango->>'currency',
           'price', p_mango->'price',
           'prices', p_mango->'differentialPricing',
           'strike', p_mango->'pricing'->'strikeThrough',
           'settings', p_mango->'settings',
           'access', p_mango->'access',
           'hidden', p_mango->'isHidden',
           'cover', p_mango->'coverContents',
           'checkout_link', p_mango->>'checkoutLink',
           'short_link', p_mango->>'shortLink',
           'description_html', p_mango->>'descriptionHtml',
           'created_at', p_mango->>'createdAt',
           'read_at', now())),
         is_active = not coalesce((p_mango->>'isDeleted')::boolean, false) and not coalesce((p_mango->>'isHidden')::boolean, false)
   where p.tenant_id = p_tenant and p.source = 'tagmango' and p.external_ref = p_mango->>'_id'
  returning p.id into v_id;
  return v_id;
end $$;
revoke all on function public.tagmango_service_meta(uuid, jsonb) from public, anon, authenticated;

create or replace function public.tagmango_services_meta(p_tenant uuid, p_rows jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare r jsonb; n int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    if public.tagmango_service_meta(p_tenant, r) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.tagmango_services_meta(uuid, jsonb) from public, anon, authenticated;

-- one service's numbers in these dates (IST days; null = all time), from the CRM's purchases and TagMango tries
create or replace function public.service_stats(p_tenant uuid, p_product uuid, p_from date default null, p_to date default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with pu as (
    select * from public.purchases x
     where x.tenant_id = p_tenant and x.product_id = p_product and x.lead_id is not null
       and (p_from is null or x.purchase_date >= p_from) and (p_to is null or x.purchase_date <= p_to)
  ), tries as (
    select distinct c.lead_id from public.course_checkouts c
     where c.tenant_id = p_tenant and c.product_id = p_product and c.lead_id is not null
       and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       and not exists (select 1 from public.purchases b where b.lead_id = c.lead_id and b.product_id = p_product and b.status = 'active')
  )
  select case when not private.is_member(p_tenant) then '{}'::jsonb else jsonb_build_object(
    'customers', (select count(distinct lead_id) from pu where status = 'active'),
    'sales', (select count(*) from pu where status = 'active'),
    'earnings', (select coalesce(sum(total_amount), 0) from pu where status = 'active'),
    'paid', (select coalesce(sum(paid_amount), 0) from pu where status = 'active'),
    'free', (select count(*) from pu where status = 'active' and coalesce(total_amount, 0) = 0),
    'refunds', (select count(*) from pu where coalesce(refund_amount, 0) > 0 or status = 'refunded'),
    'refund_value', (select coalesce(sum(refund_amount), 0) from pu),
    'referrals', (select count(*) from pu where affiliate_link_id is not null and status = 'active'),
    'referral_earnings', (select coalesce(sum(total_amount), 0) from pu where affiliate_link_id is not null and status = 'active'),
    'leads', (select count(*) from tries),
    'courses', (select count(*) from public.tm_course_services cs where cs.product_id = p_product and cs.active)
  ) end
$$;
revoke all on function public.service_stats(uuid, uuid, date, date) from public, anon;
grant execute on function public.service_stats(uuid, uuid, date, date) to authenticated;

-- the courses a service opens (service page → Courses)
create or replace function public.service_courses(p_tenant uuid, p_product uuid)
returns table (id uuid, title text, is_published boolean, services int)
language sql stable security definer set search_path = '' as $$
  select c.id, c.title, c.is_published, (select count(*)::int from public.tm_course_services x where x.course_id = c.id and x.active)
    from public.tm_course_services cs join public.tm_courses c on c.id = cs.course_id
   where cs.product_id = p_product and cs.active and cs.tenant_id = p_tenant and private.is_member(p_tenant)
   order by c.title
$$;
revoke all on function public.service_courses(uuid, uuid) from public, anon;
grant execute on function public.service_courses(uuid, uuid) to authenticated;

-- the Courses list also gives each course's description (for editing it in the course panel)
drop function if exists public.tm_course_list(uuid);
create or replace function public.tm_course_list(p_tenant uuid)
returns table (id uuid, title text, is_published boolean, services jsonb, students bigint, synced_at timestamptz, description text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.title, c.is_published,
         coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
                     from public.tm_course_services cs join public.products p on p.id = cs.product_id where cs.course_id = c.id and cs.active), '[]'::jsonb),
         (select count(distinct pu.lead_id) from public.tm_course_services cs
            join public.purchases pu on pu.product_id = cs.product_id and pu.status = 'active' and pu.lead_id is not null
           where cs.course_id = c.id and cs.active),
         c.synced_at, c.description
    from public.tm_courses c
   where c.tenant_id = p_tenant and private.is_member(p_tenant)
   order by c.title
$$;
revoke all on function public.tm_course_list(uuid) from public, anon;
grant execute on function public.tm_course_list(uuid) to authenticated;
