-- Amiett reports: 21 Days of Manifestation Mastery (Batches 10 to 19) and Sampann Sadhana (Batch 20 on) are one program,
-- all called Sampann Sadhana: the 'ss' program now also takes the 21 Days courses, so its batches run 10 to 30.
-- Everything built on 'ss' (MAA / Inner Circle "came from", the door course, ...) follows. 'dmm' stays as it was.
do $$
declare d text;
begin
  d := pg_get_functiondef('private.mgmt_prog_match(text,text,text)'::regprocedure);
  if position('Sampann Sadhana'' or coalesce(p_name' in d) = 0 then
    d := replace(d, $q$when 'ss' then coalesce(p_group, '') = 'Sampann Sadhana'$q$,
                    $q$when 'ss' then coalesce(p_group, '') = 'Sampann Sadhana' or coalesce(p_name, '') ~* '21 Days of Manifestation Mastery'$q$);
    if position('Sampann Sadhana'' or coalesce(p_name' in d) = 0 then raise exception 'mgmt_prog_match: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('private.mgmt_door(text)'::regprocedure);
  if position('then ''21 Days of Manifestation Mastery''' in d) > 0 then
    d := replace(d, $q$then '21 Days of Manifestation Mastery'$q$, $q$then 'Sampann Sadhana'$q$);
    execute d;
  end if;
end $$;
-- the 21 Days report is now part of Sampann Sadhana: refresh the kept reports
insert into private.report_dirty (tenant_id) values ('a9bcb05d-64c1-4037-8812-e659303ae35e') on conflict do nothing;
