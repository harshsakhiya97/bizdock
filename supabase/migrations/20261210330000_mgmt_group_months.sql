-- Course group reports: month by month (people who bought one of the group's courses that month, new ones, revenue).
-- People list: kind 'group_month', p_a = group, p_from = the month's first day, p_b = all | new.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_group(uuid,text)'::regprocedure);
  if position('''months''' in d) = 0 then
    d := replace(d, $q$    'courses', coalesce((select jsonb_agg(c order by c.first desc) from ($q$,
                    $q$    'months', coalesce((select jsonb_agg(jsonb_build_object('m', to_char(mm.m, 'YYYY-MM'), 'people', mm.people, 'new', mm.new, 'revenue', mm.revenue) order by mm.m) from (
        select date_trunc('month', x.d)::date m, count(distinct x.lead_id) people, count(distinct x.lead_id) filter (where x.is_new) new, sum(x.amount) revenue
          from x group by 1) mm), '[]'::jsonb),
    'courses', coalesce((select jsonb_agg(c order by c.first desc) from ($q$);
    if position('''months''' in d) = 0 then raise exception 'mgmt_group: text not found'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('group_month' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select gm.lead_id, min(gm.d), sum(gm.amount), (case when bool_or(gm.is_new) then ''First purchase from us · '' else '''' end) || string_agg(gm.product, '', '' order by gm.d)\n'
                 || E'      from private.mgmt_group_rows(p_tenant, p_a) gm\n'
                 || E'     where p_kind = ''group_month'' and date_trunc(''month'', gm.d)::date = p_from\n'
                 || E'     group by gm.lead_id having p_b = ''all'' or (p_b = ''new'' and bool_or(gm.is_new))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('group_month' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
