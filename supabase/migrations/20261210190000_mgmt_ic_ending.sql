-- Inner Circle people list: memberships ending in a month (p_b 'ending', p_from = the month's first day)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('date_trunc(''month'', ic.valid_till)' in d) = 0 then
    d := replace(d, E'or (p_b = ''part'' and ic.paid > 0 and ic.paid < ic.billed) or (p_b = ''none'' and ic.billed > 0 and ic.paid = 0))',
                    E'or (p_b = ''part'' and ic.paid > 0 and ic.paid < ic.billed) or (p_b = ''none'' and ic.billed > 0 and ic.paid = 0)\n        or (p_b = ''ending'' and date_trunc(''month'', ic.valid_till)::date = p_from))');
    if position('date_trunc(''month'', ic.valid_till)' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
