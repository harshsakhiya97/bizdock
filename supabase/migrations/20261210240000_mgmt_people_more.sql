-- Reports: more numbers open their people.
--   ss / dmm 'single_by': bought the single batch on or before p_from (the open batch's "last batch at the same point").
--   maa 'joined_by': joined MAA in month p_a on or before p_from (the month target's "last month by the same day").
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('single_by' in d) = 0 then
    d := replace(d, $q$bool_or(x.via = 'batch') single, bool_or(x.via = '6m') e6$q$,
                    $q$min(x.reg_date) filter (where x.via = 'batch') sd, bool_or(x.via = 'batch') single, bool_or(x.via = '6m') e6$q$);
    d := replace(d, $q$or (p_b = 'editions' and not c.single)$q$,
                    $q$or (p_b = 'editions' and not c.single) or (p_b = 'single_by' and c.sd <= p_from)$q$);
    d := replace(d, $q$or (p_b = 'free' and coalesce(ma.first_amt, 0) = 0)$q$,
                    $q$or (p_b = 'joined_by' and ma.joined <= p_from) or (p_b = 'free' and coalesce(ma.first_amt, 0) = 0)$q$);
    if position('single_by' in d) = 0 or position('joined_by' in d) = 0 or position(') sd,' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
