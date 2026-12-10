-- MAA report: memberships ending in the next 6 months (180 days), with its people list
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_maa(uuid)'::regprocedure);
  if position('expiring180' in d) = 0 then
    d := replace(d, E'''expiring90'', (select count(*) from mm where valid_till between current_date and current_date + 90),',
                    E'''expiring90'', (select count(*) from mm where valid_till between current_date and current_date + 90),\n    ''expiring180'', (select count(*) from mm where valid_till between current_date and current_date + 180),');
    if position('expiring180' in d) = 0 then raise exception 'mgmt_maa: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('expiring180' in d) = 0 then
    d := replace(d, E'or (p_b = ''expiring90'' and ma.valid_till between current_date and current_date + 90)',
                    E'or (p_b = ''expiring90'' and ma.valid_till between current_date and current_date + 90)\n        or (p_b = ''expiring180'' and ma.valid_till between current_date and current_date + 180)');
    if position('expiring180' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
