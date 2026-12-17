-- Management reports people lists: no 5,000 cap (the app reads them 1,000 at a time), and a fixed order (date, then person)
-- so the pages never repeat or skip anyone
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('limit 5000' in d) > 0 then
    d := replace(d, E'   order by r.d desc nulls last\n   limit 5000;', E'   order by r.d desc nulls last, r.lead_id;');
    if position('limit 5000' in d) > 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
