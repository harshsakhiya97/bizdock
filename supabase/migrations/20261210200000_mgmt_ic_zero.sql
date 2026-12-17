-- Inner Circle report: members with nothing billed (₹0 Inner Circle course, no subscription) — so the payment split adds up to all members
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_ic(uuid)'::regprocedure);
  if position('''zero''' in d) = 0 then
    d := replace(d, E'''none'', (select count(*) from mm where billed > 0 and paid = 0),',
                    E'''none'', (select count(*) from mm where billed > 0 and paid = 0),\n    ''zero'', (select count(*) from mm where billed = 0),');
    if position('''zero''' in d) = 0 then raise exception 'mgmt_ic: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('(p_b = ''zero'' and ic.billed = 0)' in d) = 0 then
    d := replace(d, E'or (p_b = ''ending'' and date_trunc(''month'', ic.valid_till)::date = p_from))',
                    E'or (p_b = ''ending'' and date_trunc(''month'', ic.valid_till)::date = p_from) or (p_b = ''zero'' and ic.billed = 0))');
    if position('(p_b = ''zero'' and ic.billed = 0)' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
