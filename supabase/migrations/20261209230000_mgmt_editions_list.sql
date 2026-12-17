-- Sampann Sadhana people list: everyone in a batch through a 6-month or 1-year edition (no single-batch purchase)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('''editions''' in d) = 0 then
    d := replace(d, E'          or (p_b = ''academy'' and pe.academy_first is not null)',
                    E'          or (p_b = ''editions'' and not c.single)\n          or (p_b = ''academy'' and pe.academy_first is not null)');
    if position('''editions''' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
