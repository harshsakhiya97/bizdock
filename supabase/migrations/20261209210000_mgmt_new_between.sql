-- Sampann Sadhana people list: a batch's new people who registered between two dates (click a week, or the last 3 days)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('new_between' in d) = 0 then
    d := replace(d, E'          or (p_b = ''academy'' and pe.academy_first is not null)',
                    E'          or (p_b = ''new_between'' and pe.first_date >= (select o from op) and c.d between p_from and p_to)\n          or (p_b = ''academy'' and pe.academy_first is not null)');
    if position('new_between' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
