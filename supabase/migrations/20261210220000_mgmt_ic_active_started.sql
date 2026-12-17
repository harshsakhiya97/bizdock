-- Inner Circle report: "active" = membership already started and not ended (a member whose membership starts later is not
-- active yet), so members = active + ended + starts later
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_ic(uuid)'::regprocedure);
  if position('joined <= current_date and valid_till >= current_date' in d) = 0 then
    d := replace(d, E'''active'', (select count(*) from mm where valid_till >= current_date),',
                    E'''active'', (select count(*) from mm where joined <= current_date and valid_till >= current_date),');
    d := replace(d, E'''active'', (select count(*) from mm where date_trunc(''month'', joined) = mo.m and valid_till >= current_date),',
                    E'''active'', (select count(*) from mm where date_trunc(''month'', joined) = mo.m and joined <= current_date and valid_till >= current_date),');
    if position('joined <= current_date and valid_till >= current_date' in d) = 0 then raise exception 'mgmt_ic: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('ic.joined <= current_date and ic.valid_till >= current_date' in d) = 0 then
    d := replace(d, E'(p_b = ''active'' and ic.valid_till >= current_date)', E'(p_b = ''active'' and ic.joined <= current_date and ic.valid_till >= current_date)');
    if position('ic.joined <= current_date and ic.valid_till >= current_date' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
