-- Batch reports: of the people carried forward from the last batch, how many have Manifest Anything Academy (and the list)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_batches(uuid,text)'::regprocedure);
  if position('from_prev_academy' in d) = 0 then
    d := replace(d, 'count(*) filter (where q.lead_id is not null) from_prev,',
                    E'count(*) filter (where q.lead_id is not null) from_prev,\n           count(*) filter (where q.lead_id is not null and pe.academy_first is not null) from_prev_academy,');
    d := replace(d, '''from_prev'', ps.from_prev,', '''from_prev'', ps.from_prev, ''from_prev_academy'', ps.from_prev_academy,');
    if position('''from_prev_academy'', ps.from_prev_academy' in d) = 0 or position(') from_prev_academy,' in d) = 0 then
      raise exception 'mgmt_batches: text not found';
    end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('from_prev_academy' in d) = 0 then
    d := replace(d, E'or (p_b = ''from_prev'' and c.lead_id in (select prv.lead_id from prv))',
                    E'or (p_b = ''from_prev'' and c.lead_id in (select prv.lead_id from prv))\n          or (p_b = ''from_prev_academy'' and pe.academy_first is not null and c.lead_id in (select prv.lead_id from prv))');
    if position('from_prev_academy' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
