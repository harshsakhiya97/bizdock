-- MAA people lists: every row says when the person first bought from us and how many days later they took MAA; the
-- "how long after their first purchase" lists (t30 / t90 / t365 / t365p) show the first purchase date in the date column
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('days later' in d) = 0 then
    d := replace(d, E'    select ma.lead_id, ma.joined, ma.revenue,',
                    E'    select ma.lead_id, case when p_b in (''t30'', ''t90'', ''t365'', ''t365p'') then ma.first_date else ma.joined end, ma.revenue,');
    d := replace(d, E'|| case when ma.terms > 1 then '' · renewed'' else '''' end',
                    E'|| coalesce('' · first purchase '' || to_char(ma.first_date, ''DD Mon YYYY'') || '' (MAA '' || (ma.joined - ma.first_date) || '' days later)'', '''')\n             || case when ma.terms > 1 then '' · renewed'' else '''' end');
    if position('days later' in d) = 0 or position('then ma.first_date else ma.joined end' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
