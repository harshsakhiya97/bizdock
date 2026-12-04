-- Major courses follow the Dashboard's date range (IST days; null = all time):
-- students who bought in it, its revenue, leads whose payment failed in it and who never bought the group.
drop function if exists public.course_group_stats(uuid);
drop function if exists public.course_group_people(uuid, text, text, text, int, int);

create or replace function public.course_group_stats(p_tenant uuid, p_from date default null, p_to date default null)
returns table (course_group text, courses int, students int, leads int, revenue numeric)
language sql stable security definer set search_path = '' as $$
  with g as (select id, course_group from public.products where tenant_id = p_tenant and course_group is not null),
  allp as (
    select g.course_group, pu.lead_id, pu.total_amount, pu.purchase_date from public.purchases pu join g on g.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active'),
  s as (select * from allp where (p_from is null or purchase_date >= p_from) and (p_to is null or purchase_date <= p_to)),
  l as (
    select distinct g.course_group, c.lead_id from public.course_checkouts c join g on g.id = c.product_id
     where c.tenant_id = p_tenant
       and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
       and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       and not exists (select 1 from allp where allp.course_group = g.course_group and allp.lead_id = c.lead_id))
  select x.course_group,
         (select count(*)::int from g where g.course_group = x.course_group),
         (select count(distinct lead_id)::int from s where s.course_group = x.course_group),
         (select count(*)::int from l where l.course_group = x.course_group),
         coalesce((select sum(total_amount) from s where s.course_group = x.course_group), 0)
    from (select distinct course_group from g) x
   where private.is_member(p_tenant)
   order by (select count(distinct lead_id) from allp where allp.course_group = x.course_group) desc
$$;

create or replace function public.course_group_people(p_tenant uuid, p_group text, p_kind text default 'students', p_q text default null,
  p_limit int default 50, p_offset int default 0, p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text := nullif(trim(coalesce(p_q, '')), ''); res jsonb;
begin
  if not private.is_member(p_tenant) then return jsonb_build_object('total', 0, 'rows', '[]'::jsonb); end if;
  if p_kind = 'leads' then
    with g as (select id, name from public.products where tenant_id = p_tenant and course_group = p_group),
    bought as (select distinct pu.lead_id from public.purchases pu join g on g.id = pu.product_id where pu.tenant_id = p_tenant and pu.status = 'active'),
    x as (
      select c.lead_id, count(*) tries, max(c.attempted_at) last_at,
             (array_agg(g.name order by c.attempted_at desc))[1] course,
             (array_agg(c.amount order by c.attempted_at desc))[1] amount,
             (array_agg(c.currency order by c.attempted_at desc))[1] currency
        from public.course_checkouts c join g on g.id = c.product_id
       where c.tenant_id = p_tenant and c.lead_id not in (select lead_id from bought)
         and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
         and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       group by c.lead_id),
    f as (
      select x.*, ld.first_name, ld.last_name, ld.phone, ld.email, ld.city from x join public.leads ld on ld.id = x.lead_id
       where q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email, ld.city) ilike '%' || q || '%')
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_at desc limit p_limit offset p_offset) y), '[]'::jsonb))
      into res;
  else
    with g as (select id, name from public.products where tenant_id = p_tenant and course_group = p_group),
    x as (
      select pu.lead_id, count(*) purchases, sum(pu.total_amount) paid, min(pu.purchase_date) first_date, max(pu.purchase_date) last_date,
             string_agg(distinct g.name, ' · ') courses
        from public.purchases pu join g on g.id = pu.product_id
       where pu.tenant_id = p_tenant and pu.status = 'active'
         and (p_from is null or pu.purchase_date >= p_from) and (p_to is null or pu.purchase_date <= p_to)
       group by pu.lead_id),
    f as (
      select x.*, ld.first_name, ld.last_name, ld.phone, ld.email, ld.city from x join public.leads ld on ld.id = x.lead_id
       where q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email, ld.city) ilike '%' || q || '%')
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_date desc, lead_id limit p_limit offset p_offset) y), '[]'::jsonb))
      into res;
  end if;
  return res;
end $$;

revoke all on function public.course_group_stats(uuid, date, date) from public, anon;
revoke all on function public.course_group_people(uuid, text, text, text, int, int, date, date) from public, anon;
grant execute on function public.course_group_stats(uuid, date, date) to authenticated;
grant execute on function public.course_group_people(uuid, text, text, text, int, int, date, date) to authenticated;
