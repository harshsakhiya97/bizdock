-- Dashboard "Major courses": each person keeps their own list (major courses and / or single courses) to compare.
-- No list saved = every major course.

create table if not exists public.member_prefs (
  member_id uuid primary key references public.tenant_members(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.member_prefs enable row level security;
drop policy if exists "member_prefs: own" on public.member_prefs;
create policy "member_prefs: own" on public.member_prefs for all to authenticated
  using (member_id = private.my_member_id(tenant_id)) with check (member_id = private.my_member_id(tenant_id));

-- the people of a set of courses: students who bought in the dates, leads whose payment failed in the dates and never bought them
create or replace function private.course_set_counts(p_tenant uuid, p_ids uuid[], p_from date, p_to date,
  out students int, out leads int, out revenue numeric)
language sql stable security definer set search_path = '' as $$
  with allp as (
    select pu.lead_id, pu.total_amount, pu.purchase_date from public.purchases pu
     where pu.tenant_id = p_tenant and pu.status = 'active' and pu.product_id = any (p_ids)),
  s as (select * from allp where (p_from is null or purchase_date >= p_from) and (p_to is null or purchase_date <= p_to))
  select (select count(distinct lead_id)::int from s),
         (select count(distinct c.lead_id)::int from public.course_checkouts c
           where c.tenant_id = p_tenant and c.product_id = any (p_ids)
             and (p_from is null or (c.attempted_at at time zone 'Asia/Kolkata')::date >= p_from)
             and (p_to is null or (c.attempted_at at time zone 'Asia/Kolkata')::date <= p_to)
             and not exists (select 1 from allp where allp.lead_id = c.lead_id)),
         coalesce((select sum(total_amount) from s), 0)
$$;

-- p_items: [{"group": "Sampann Sadhana"}, {"course": "<product id>"}], in the person's order; null = every major course
create or replace function public.course_items_stats(p_tenant uuid, p_items jsonb default null, p_from date default null, p_to date default null)
returns table (idx int, kind text, key text, label text, courses int, students int, leads int, revenue numeric)
language plpgsql stable security definer set search_path = '' as $$
declare it jsonb; i int := 0; ids uuid[]; c record;
begin
  if not private.is_member(p_tenant) then return; end if;
  if p_items is null then
    select coalesce(jsonb_agg(jsonb_build_object('group', g) order by n desc), '[]') into p_items from (
      select p.course_group g, count(pu.*) n from public.products p left join public.purchases pu on pu.product_id = p.id and pu.status = 'active'
       where p.tenant_id = p_tenant and p.course_group is not null group by 1) x;
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    i := i + 1;
    if it ? 'group' then
      select array_agg(id) into ids from public.products where tenant_id = p_tenant and course_group = it->>'group';
      kind := 'group'; key := it->>'group'; label := it->>'group';
    elsif it ? 'course' then
      select array_agg(id), max(name) into ids, label from public.products where tenant_id = p_tenant and id::text = it->>'course';
      kind := 'course'; key := it->>'course';
    else continue;
    end if;
    if ids is null then continue; end if;
    select * into c from private.course_set_counts(p_tenant, ids, p_from, p_to);
    idx := i; courses := coalesce(array_length(ids, 1), 0); students := c.students; leads := c.leads; revenue := c.revenue;
    return next;
  end loop;
end $$;

-- the course page: a major course (p_group) or one course (p_course)
drop function if exists public.course_group_people(uuid, text, text, text, int, int, date, date);
create or replace function public.course_group_people(p_tenant uuid, p_group text, p_kind text default 'students', p_q text default null,
  p_limit int default 50, p_offset int default 0, p_from date default null, p_to date default null, p_course uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text := nullif(trim(coalesce(p_q, '')), ''); res jsonb;
begin
  if not private.is_member(p_tenant) then return jsonb_build_object('total', 0, 'rows', '[]'::jsonb); end if;
  if p_kind = 'leads' then
    with g as (select id, name from public.products where tenant_id = p_tenant and (case when p_course is not null then id = p_course else course_group = p_group end)),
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
    with g as (select id, name from public.products where tenant_id = p_tenant and (case when p_course is not null then id = p_course else course_group = p_group end)),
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

revoke all on function public.course_items_stats(uuid, jsonb, date, date) from public, anon;
revoke all on function public.course_group_people(uuid, text, text, text, int, int, date, date, uuid) from public, anon;
grant execute on function public.course_items_stats(uuid, jsonb, date, date) to authenticated;
grant execute on function public.course_group_people(uuid, text, text, text, int, int, date, date, uuid) to authenticated;
revoke all on function private.course_set_counts(uuid, uuid[], date, date) from public, anon, authenticated;
grant select, insert, update on public.member_prefs to authenticated;
