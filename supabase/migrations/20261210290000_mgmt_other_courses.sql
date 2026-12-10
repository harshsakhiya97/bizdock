-- Reports: "Other courses": every course that has no report of its own (not Sampann Sadhana, 21 Days, Magic of Gratitude,
-- MAA, Inner Circle or Vision Board). Same purchase rules as the other reports. One row per course and buyer.
create or replace function private.mgmt_other_rows(p_tenant uuid)
returns table (product text, lead_id uuid, d date, amount numeric, is_new boolean)
language sql stable security definer set search_path = '' as $$
  with real as (
    select pu.lead_id, pu.purchase_date, coalesce(pu.total_amount, 0) amount, pr.name, pr.course_group
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.tm_revoked_at is null and pu.lead_id is not null),
  firsts as (select r.lead_id, min(r.purchase_date) f from real r group by r.lead_id)
  select r.name, r.lead_id, min(r.purchase_date), sum(r.amount), min(r.purchase_date) <= min(f.f)
    from real r join firsts f on f.lead_id = r.lead_id
   where not (private.mgmt_prog_match('ss', r.name, r.course_group) or private.mgmt_prog_match('dmm', r.name, r.course_group)
              or private.mgmt_prog_match('mog', r.name, r.course_group) or coalesce(r.course_group, '') in ('Academy', 'Inner Circle')
              or r.name in ('VISION BOARD 2027', 'Power of Vision Board') or r.name ilike 'MAA:%')
   group by r.name, r.lead_id
$$;
revoke all on function private.mgmt_other_rows(uuid) from public, anon, authenticated;

create or replace function public.mgmt_other_courses(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with x as (select * from private.mgmt_other_rows(p_tenant)),
  pp as (select x.lead_id, bool_or(x.is_new) is_new from x group by x.lead_id)
  select jsonb_build_object(
    'today', current_date,
    'people', (select count(*) from pp), 'new', (select count(*) from pp where is_new), 'revenue', (select coalesce(sum(amount), 0) from x),
    'courses', coalesce((select jsonb_agg(c order by c.revenue desc, c.buyers desc) from (
        select x.product name, count(*) buyers, count(*) filter (where x.is_new) new, count(*) filter (where not x.is_new) old,
               sum(x.amount) revenue, count(*) filter (where x.amount = 0) free, min(x.d) first, max(x.d) last
          from x group by x.product) c), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_other_courses(uuid) from public, anon;
grant execute on function public.mgmt_other_courses(uuid) to authenticated;

-- people list: kind 'others', p_b = all | new: everyone who bought any of these courses (once each)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_other_rows' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select o.lead_id, min(o.d), sum(o.amount), (case when bool_or(o.is_new) then ''First purchase from us · '' else '''' end) || string_agg(o.product, '', '' order by o.d)\n'
                 || E'      from private.mgmt_other_rows(p_tenant) o\n'
                 || E'     where p_kind = ''others''\n'
                 || E'     group by o.lead_id having p_b = ''all'' or (p_b = ''new'' and bool_or(o.is_new))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_other_rows' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
