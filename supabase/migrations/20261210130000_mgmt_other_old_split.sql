-- Batch reports: "other old" (old, not in the previous batch) split in two:
--   came back  = was in an earlier batch of the same program (before the previous one)
--   from other courses = first time in this program, bought another course before
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_batches(uuid,text)'::regprocedure);
  if position('other_old_back' in d) = 0 then
    d := replace(d, E'  ps as (\n    select p.batch,',
                    E'  fb as (select lead_id, min(batch) mb from part group by lead_id),\n  ps as (\n    select p.batch,');
    d := replace(d, 'count(*) filter (where q.lead_id is not null) from_prev,',
                    E'count(*) filter (where q.lead_id is not null) from_prev,\n           count(*) filter (where q.lead_id is null and pe.first_date < w2.open_d and fb.mb < p.batch - 1) other_old_back,\n           count(*) filter (where q.lead_id is null and pe.first_date < w2.open_d and not (fb.mb < p.batch - 1)) other_old_courses,');
    d := replace(d, 'left join ic on ic.lead_id = p.lead_id', 'left join ic on ic.lead_id = p.lead_id left join fb on fb.lead_id = p.lead_id');
    d := replace(d, '''from_prev'', ps.from_prev,', '''from_prev'', ps.from_prev, ''other_old_back'', ps.other_old_back, ''other_old_courses'', ps.other_old_courses,');
    if position('fb as (' in d) = 0 or position(') other_old_back,' in d) = 0 or position('left join fb on' in d) = 0 or position('''other_old_back'', ps.other_old_back' in d) = 0 then
      raise exception 'mgmt_batches: text not found';
    end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('other_old_back' in d) = 0 then
    d := replace(d, 'prv as (select x.lead_id, max(x.reg_date) d, bool_or(x.via <> ''batch'') ed from x where batch = v_batch - 1 group by x.lead_id)',
                    E'prv as (select x.lead_id, max(x.reg_date) d, bool_or(x.via <> ''batch'') ed from x where batch = v_batch - 1 group by x.lead_id),\n      eb as (select distinct e.lead_id from private.mgmt_batch_rows(p_tenant, v_prog) e where p_b in (''other_old_back'', ''other_old_courses'') and e.batch < v_batch - 1)');
    d := replace(d, E'or (p_b = ''other_old'' and not (pe.first_date >= (select o from op)) and c.lead_id not in (select prv.lead_id from prv))',
                    E'or (p_b = ''other_old'' and not (pe.first_date >= (select o from op)) and c.lead_id not in (select prv.lead_id from prv))\n          or (p_b = ''other_old_back'' and not (pe.first_date >= (select o from op)) and c.lead_id not in (select prv.lead_id from prv) and c.lead_id in (select eb.lead_id from eb))\n          or (p_b = ''other_old_courses'' and not (pe.first_date >= (select o from op)) and c.lead_id not in (select prv.lead_id from prv) and c.lead_id not in (select eb.lead_id from eb))');
    if position('eb as (' in d) = 0 or position('other_old_courses'' and' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
