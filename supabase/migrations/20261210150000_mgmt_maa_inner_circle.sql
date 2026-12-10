-- MAA report: how many of a month's new members have Inner Circle (subscription or course), and the people lists inner / no_inner
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_maa(uuid)'::regprocedure);
  if position('ic as (' in d) = 0 then
    d := replace(d, '  mm as (select * from private.mgmt_maa_members(p_tenant)),',
                    E'  mm as (select * from private.mgmt_maa_members(p_tenant)),\n  ic as (select distinct i.lead_id from private.mgmt_inner(p_tenant) i where i.lead_id is not null),');
    d := replace(d, E'''free'', (select count(*) from mm where date_trunc(''month'', joined) = mo.m and coalesce(first_amt, 0) = 0),',
                    E'''free'', (select count(*) from mm where date_trunc(''month'', joined) = mo.m and coalesce(first_amt, 0) = 0),\n        ''inner'', (select count(*) from mm join ic on ic.lead_id = mm.lead_id where date_trunc(''month'', mm.joined) = mo.m),');
    if position('ic as (' in d) = 0 or position('''inner'', (select count(*)' in d) = 0 then raise exception 'mgmt_maa: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('''inner'' and exists (select 1 from private.mgmt_inner(p_tenant) i where i.lead_id = ma.lead_id)' in d) = 0 then
    d := replace(d, E'        or (p_b like ''ssbatch:%'' and ma.source = ''ss''',
                    E'        or (p_b = ''inner'' and exists (select 1 from private.mgmt_inner(p_tenant) i where i.lead_id = ma.lead_id))\n'
                 || E'        or (p_b = ''no_inner'' and not exists (select 1 from private.mgmt_inner(p_tenant) i where i.lead_id = ma.lead_id))\n'
                 || E'        or (p_b like ''ssbatch:%'' and ma.source = ''ss''');
    if position('i.lead_id = ma.lead_id' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
