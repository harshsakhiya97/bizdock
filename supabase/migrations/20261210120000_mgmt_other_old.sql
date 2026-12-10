-- Batch reports people list 'other_old': old people (bought from us before this batch) who were not in the previous batch
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('other_old' in d) = 0 then
    d := replace(d, E'or (p_b = ''from_prev'' and c.lead_id in (select prv.lead_id from prv))',
                    E'or (p_b = ''from_prev'' and c.lead_id in (select prv.lead_id from prv))\n          or (p_b = ''other_old'' and not (pe.first_date >= (select o from op)) and c.lead_id not in (select prv.lead_id from prv))');
    if position('other_old' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
