-- Batch reports: how many of a batch's participants have Inner Circle (subscription or the Inner Circle course), and the
-- people lists 'inner' / 'no_inner'
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_batches(uuid,text)'::regprocedure);
  if position('inner_n' in d) = 0 then
    d := replace(d, '  pe as (select * from private.mgmt_people_prog(p_tenant, p_prog)),',
                    E'  pe as (select * from private.mgmt_people_prog(p_tenant, p_prog)),\n  ic as (select distinct i.lead_id from private.mgmt_inner(p_tenant) i where i.lead_id is not null),');
    d := replace(d, 'count(*) filter (where pe.academy_first is not null) academy_n,',
                    E'count(*) filter (where pe.academy_first is not null) academy_n,\n           count(*) filter (where ic.lead_id is not null) inner_n,');
    d := replace(d, 'left join part q on q.batch = p.batch - 1 and q.lead_id = p.lead_id',
                    'left join part q on q.batch = p.batch - 1 and q.lead_id = p.lead_id left join ic on ic.lead_id = p.lead_id');
    d := replace(d, '''academy'', ps.academy_n,', '''academy'', ps.academy_n, ''inner'', ps.inner_n,');
    if position('ic as (' in d) = 0 or position('inner_n,' in d) = 0 or position('left join ic on' in d) = 0 or position('''inner'', ps.inner_n' in d) = 0 then
      raise exception 'mgmt_batches: text not found';
    end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('no_inner' in d) = 0 then
    d := replace(d, E'or (p_b = ''no_academy'' and pe.academy_first is null)',
                    E'or (p_b = ''no_academy'' and pe.academy_first is null)\n          or (p_b = ''inner'' and exists (select 1 from private.mgmt_inner(p_tenant) i where i.lead_id = c.lead_id))\n          or (p_b = ''no_inner'' and not exists (select 1 from private.mgmt_inner(p_tenant) i where i.lead_id = c.lead_id))');
    if position('no_inner' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
