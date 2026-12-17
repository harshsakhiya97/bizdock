-- Reports, Magic of Gratitude: what MoG people bought after their first MoG (Sampann Sadhana, Academy, Inner Circle,
-- Manifest Anything Method, Advanced, other), with the money; split for people whose first purchase from us was MoG.
-- Same purchase rules as the other reports (private.mgmt_real). People lists: mgmt_report_people kind 'mga'.
create or replace function private.mgmt_mog_after_rows(p_tenant uuid)
returns table (lead_id uuid, fm date, was_new boolean, cat text, d date, amount numeric, name text)
language sql stable security definer set search_path = '' as $$
  with r as (select * from private.mgmt_real(p_tenant)),
  mg as (select r.lead_id, min(r.d) filter (where r.course_group = 'Magic of Gratitude') fm,
                 min(r.d) >= min(r.d) filter (where r.course_group = 'Magic of Gratitude') was_new
            from r group by r.lead_id having bool_or(r.course_group = 'Magic of Gratitude'))
  select mg.lead_id, mg.fm, mg.was_new,
         case
           when r.d is null then 'none'
           when private.mgmt_prog_match('ss', r.name, r.course_group) or private.mgmt_prog_match('dmm', r.name, r.course_group) then 'ss'
           when r.course_group = 'Academy' or r.name ilike 'MAA:%' then 'maa'
           when r.course_group = 'Inner Circle' or r.name ilike 'Inner Circle%' then 'ic'
           when r.name = 'The Manifest Anything Method | Advanced Law of Attraction & Manifestation Program' then 'method'
           when private.mgmt_group_match('adv', r.name, r.course_group) then 'adv'
           else 'other' end,
         r.d, r.amount, r.name
    from mg
    left join r on r.lead_id = mg.lead_id and r.d > mg.fm and coalesce(r.course_group, '') <> 'Magic of Gratitude'
$$;

create or replace function public.mgmt_mog_after(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with x as (select * from private.mgmt_mog_after_rows(p_tenant)),
  p as (select distinct x.lead_id, x.was_new from x),
  mrev as (select coalesce(sum(r.amount), 0) v from private.mgmt_real(p_tenant) r where r.course_group = 'Magic of Gratitude')
  select jsonb_build_object(
    'people', (select count(*) from p),
    'new', (select count(*) from p where p.was_new),
    'mog_revenue', (select v from mrev),
    'any', (select count(distinct x.lead_id) from x where x.cat <> 'none'),
    'any_new', (select count(distinct x.lead_id) from x where x.cat <> 'none' and x.was_new),
    'after_revenue', (select coalesce(sum(x.amount), 0) from x where x.cat <> 'none'),
    'after_revenue_new', (select coalesce(sum(x.amount), 0) from x where x.cat <> 'none' and x.was_new),
    'cats', (select jsonb_agg(jsonb_build_object('cat', c.k,
        'people', (select count(distinct x.lead_id) from x where x.cat = c.k),
        'people_new', (select count(distinct x.lead_id) from x where x.cat = c.k and x.was_new),
        'revenue', (select coalesce(sum(x.amount), 0) from x where x.cat = c.k),
        'revenue_new', (select coalesce(sum(x.amount), 0) from x where x.cat = c.k and x.was_new)) order by c.o)
      from (values ('ss', 1), ('maa', 2), ('ic', 3), ('method', 4), ('adv', 5), ('other', 6)) c(k, o)))
    into res;
  return res;
end $$;
grant execute on function public.mgmt_mog_after(uuid) to authenticated;

-- people lists: kind 'mga', p_a = 'all' | 'new' (MoG was their first purchase), p_b = a category, 'any' (bought something after) or 'none'
do $$
declare d text;
  anchor text := E'    union all\n    select si.lead_id, si.joined, null::numeric,';
begin
  select pg_get_functiondef('public.mgmt_report_people(uuid, text, text, text, date, date)'::regprocedure) into d;
  if position(anchor in d) = 0 then raise exception 'mgmt_report_people: anchor not found'; end if;
  d := replace(d, anchor, E'    union all\n'
    || E'    select ga.lead_id, max(ga.d), sum(ga.amount),\n'
    || E'           ''First MoG '' || to_char(min(ga.fm), ''DD Mon YYYY'') || case when bool_or(ga.was_new) then '' (first purchase from us)'' else '''' end\n'
    || E'             || coalesce('' · after it: '' || string_agg(distinct ga.name, '', ''), '' · nothing bought after it'')\n'
    || E'      from private.mgmt_mog_after_rows(p_tenant) ga\n'
    || E'     where p_kind = ''mga'' and (coalesce(p_a, ''all'') = ''all'' or (p_a = ''new'' and ga.was_new))\n'
    || E'       and (case when coalesce(p_b, ''any'') = ''any'' then ga.cat <> ''none''\n'
    || E'                 when p_b = ''none'' then ga.cat = ''none''\n'
    || E'                 else ga.cat = p_b end)\n'
    || E'     group by ga.lead_id\n'
    || anchor);
  execute d;
end $$;

-- kept ready like the other reports (report cache)
create or replace function private.mgmt_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['mgmt_batches', 'mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth', 'mgmt_product', 'mgmt_group',
               'mgmt_x_batches', 'mgmt_x_maa', 'mgmt_x_ic', 'mgmt_x_renewals', 'mgmt_x_growth', 'mgmt_x_product', 'mgmt_x_group', 'mgmt_leads',
               'mgmt_mog_after']
$$;
