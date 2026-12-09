-- Course reports: the people behind the stat cards, for the courses shown (students / new students / leads / sales)
create or replace function public.course_set_people(p_tenant uuid, p_ids uuid[], p_kind text default 'students', p_q text default null,
  p_limit integer default 50, p_offset integer default 0, p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text := nullif(trim(coalesce(p_q, '')), ''); res jsonb;
begin
  if not private.is_member(p_tenant) then return jsonb_build_object('total', 0, 'rows', '[]'::jsonb); end if;
  if p_kind = 'leads' then
    with g as (select id, name from public.products where tenant_id = p_tenant and id = any (p_ids)),
    bought as (select distinct pu.lead_id from public.purchases pu join g on g.id = pu.product_id where pu.tenant_id = p_tenant and pu.status = 'active'),
    x as (
      select c.lead_id, count(*) tries, max(c.attempted_at) last_at,
             string_agg(distinct g.name, ' · ') courses, (array_agg(c.amount order by c.attempted_at desc))[1] amount
        from public.course_checkouts c join g on g.id = c.product_id
       where c.tenant_id = p_tenant and c.lead_id not in (select lead_id from bought)
         and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
         and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
       group by c.lead_id),
    f as (select x.*, ld.first_name, ld.last_name, ld.phone, ld.email from x join public.leads ld on ld.id = x.lead_id
           where q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email) ilike '%' || q || '%')
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_at desc, lead_id limit p_limit offset p_offset) y), '[]'::jsonb)) into res;
  elsif p_kind = 'sales' then
    -- every sale (purchase) in the dates, newest first
    with f as (
      select pu.id, pu.lead_id, pu.name course, pu.total_amount amount, pu.purchase_date, pu.purchased_at, pu.tm_revoked_at is not null revoked,
             ld.first_name, ld.last_name, ld.phone, ld.email
        from public.purchases pu join public.leads ld on ld.id = pu.lead_id
       where pu.tenant_id = p_tenant and pu.status = 'active' and pu.product_id = any (p_ids) and coalesce(pu.access_kind, 'course') = 'course'
         and (p_from is null or pu.purchase_date >= p_from) and (p_to is null or pu.purchase_date <= p_to)
         and (q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email, pu.name) ilike '%' || q || '%'))
    select jsonb_build_object('total', (select count(*) from f), 'sum', (select coalesce(sum(amount), 0) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by purchase_date desc, purchased_at desc nulls last, id limit p_limit offset p_offset) y), '[]'::jsonb)) into res;
  else
    -- students (p_kind 'new': their first purchase is in these courses and dates); revoked access left out
    with x as (
      select pu.lead_id, count(*) purchases, sum(pu.total_amount) paid, min(pu.purchase_date) first_date, max(pu.purchase_date) last_date,
             string_agg(distinct pu.name, ' · ') courses, bool_or(pu.purchase_date = t.first_date) is_new
        from public.purchases pu left join public.lead_totals t on t.lead_id = pu.lead_id
       where pu.tenant_id = p_tenant and pu.status = 'active' and pu.tm_revoked_at is null and pu.product_id = any (p_ids)
         and coalesce(pu.access_kind, 'course') = 'course'
         and (p_from is null or pu.purchase_date >= p_from) and (p_to is null or pu.purchase_date <= p_to)
       group by pu.lead_id),
    f as (select x.*, ld.first_name, ld.last_name, ld.phone, ld.email from x join public.leads ld on ld.id = x.lead_id
           where (p_kind <> 'new' or x.is_new)
             and (q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email) ilike '%' || q || '%'))
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_date desc, lead_id limit p_limit offset p_offset) y), '[]'::jsonb)) into res;
  end if;
  return res;
end $$;
revoke all on function public.course_set_people(uuid, uuid[], text, text, integer, integer, date, date) from public, anon;
grant execute on function public.course_set_people(uuid, uuid[], text, text, integer, integer, date, date) to authenticated;
