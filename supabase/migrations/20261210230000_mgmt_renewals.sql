-- Expired & Renewals (CEO view), 4 memberships: Sampann Sadhana 6-month and 1-year editions, MAA, Inner Circle.
-- One row per membership: when it ends, and (once ended) whether the person came back.
--   Sampann Sadhana editions: one row per edition; came back = bought Sampann Sadhana again (batch or edition) from 30 days
--   before the end, or has another edition still running.
--   MAA / Inner Circle: one row per member (renewals extend the end), so an ended membership is one that was not renewed.
create or replace function private.mgmt_renew_rows(p_tenant uuid)
returns table (prog text, lead_id uuid, started date, ends date, came_back boolean, renewed boolean)
language sql stable security definer set search_path = '' as $$
  with ss as (select * from private.mgmt_ss_subs(p_tenant)),
  live as (select distinct x.lead_id from ss x where x.end_date >= current_date and x.start_date <= current_date)
  select case when s.plan ilike '%1 year%' then 'ss1' else 'ss6' end, s.lead_id, s.start_date, s.end_date,
         s.renewed_on is not null or (s.end_date < current_date and l.lead_id is not null), s.renewed_on is not null
    from ss s left join live l on l.lead_id = s.lead_id
  union all
  select 'maa', m.lead_id, m.joined, m.valid_till, false, m.terms > 1 from private.mgmt_maa_members(p_tenant) m
  union all
  select 'ic', i.lead_id, i.joined, i.valid_till, false, i.terms > 1 from private.mgmt_ic_members(p_tenant) i
$$;
revoke all on function private.mgmt_renew_rows(uuid) from public, anon, authenticated;

create or replace function public.mgmt_renewals(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb; m0 date := (date_trunc('month', current_date) - interval '6 months')::date; m1 date := (date_trunc('month', current_date) + interval '6 months')::date;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with r as (select * from private.mgmt_renew_rows(p_tenant)),
  months as (select generate_series(m0, m1, interval '1 month')::date m)
  select jsonb_build_object(
    'today', current_date,
    'programs', (select jsonb_agg(jsonb_build_object(
        'prog', p.prog,
        'total', (select count(*) from r where r.prog = p.prog),
        'active', (select count(*) from r where r.prog = p.prog and r.started <= current_date and r.ends >= current_date),
        'later', (select count(*) from r where r.prog = p.prog and r.started > current_date),
        'ending30', (select count(*) from r where r.prog = p.prog and r.ends between current_date and current_date + 30),
        'ending90', (select count(*) from r where r.prog = p.prog and r.ends between current_date and current_date + 90),
        'ending180', (select count(*) from r where r.prog = p.prog and r.ends between current_date and current_date + 180),
        'ended', (select count(*) from r where r.prog = p.prog and r.ends < current_date),
        'came_back', (select count(*) from r where r.prog = p.prog and r.ends < current_date and r.came_back),
        'not_back', (select count(*) from r where r.prog = p.prog and r.ends < current_date and not r.came_back),
        'renewed', (select count(*) from r where r.prog = p.prog and r.renewed)) order by p.ord)
      from (values ('ss6', 1), ('ss1', 2), ('maa', 3), ('ic', 4)) p(prog, ord)),
    'months', (select jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
        'ss6', (select count(*) from r where r.prog = 'ss6' and date_trunc('month', r.ends) = mo.m),
        'ss1', (select count(*) from r where r.prog = 'ss1' and date_trunc('month', r.ends) = mo.m),
        'maa', (select count(*) from r where r.prog = 'maa' and date_trunc('month', r.ends) = mo.m),
        'ic', (select count(*) from r where r.prog = 'ic' and date_trunc('month', r.ends) = mo.m)) order by mo.m) from months mo))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_renewals(uuid) from public, anon;
grant execute on function public.mgmt_renewals(uuid) to authenticated;

-- people list: kind 'renew', p_a = ss6 | ss1 | maa | ic, p_b = all | active | later | ending30 | ending90 | ending180 | ended |
-- came_back | not_back | renewed | month (p_from = the month's first day)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_renew_rows' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select rr.lead_id, rr.ends, null::numeric,\n'
                 || E'           case rr.prog when ''ss6'' then ''Sampann Sadhana 6-month'' when ''ss1'' then ''Sampann Sadhana 1-year'' when ''maa'' then ''MAA'' else ''Inner Circle'' end\n'
                 || E'             || '' · started '' || to_char(rr.started, ''DD Mon YYYY'') || case when rr.ends < current_date then '' · ended '' else '' · ends '' end || to_char(rr.ends, ''DD Mon YYYY'')\n'
                 || E'             || case when rr.ends < current_date then case when rr.came_back then '' · came back'' else '' · not back'' end else '''' end\n'
                 || E'             || case when rr.renewed then '' · renewed'' else '''' end\n'
                 || E'      from private.mgmt_renew_rows(p_tenant) rr\n'
                 || E'     where p_kind = ''renew'' and rr.prog = p_a and (\n'
                 || E'           p_b = ''all'' or (p_b = ''active'' and rr.started <= current_date and rr.ends >= current_date) or (p_b = ''later'' and rr.started > current_date)\n'
                 || E'        or (p_b = ''ending30'' and rr.ends between current_date and current_date + 30)\n'
                 || E'        or (p_b = ''ending90'' and rr.ends between current_date and current_date + 90)\n'
                 || E'        or (p_b = ''ending180'' and rr.ends between current_date and current_date + 180)\n'
                 || E'        or (p_b = ''ended'' and rr.ends < current_date) or (p_b = ''came_back'' and rr.ends < current_date and rr.came_back)\n'
                 || E'        or (p_b = ''not_back'' and rr.ends < current_date and not rr.came_back) or (p_b = ''renewed'' and rr.renewed)\n'
                 || E'        or (p_b = ''month'' and date_trunc(''month'', rr.ends)::date = p_from))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_renew_rows' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
