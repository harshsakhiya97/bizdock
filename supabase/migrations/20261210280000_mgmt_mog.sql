-- Reports: Magic of Gratitude ('mog') as a batch program, like Sampann Sadhana; its batches are seasons:
-- "The Magic of Gratitude: 28 Days to Transform Your Lives (Season N)" in the "Magic of Gratitude" course group.
-- The batch number now comes from private.mgmt_batch_no (same "Batch N" rule as before for ss / dmm).
create or replace function private.mgmt_batch_no(p_prog text, p_name text)
returns int language sql immutable set search_path = '' as $$
  select case when p_prog = 'mog' then substring(p_name from '\(Season\s+(\d+)\)')::int
              else substring(p_name from '^\s*Batch\s+(\d+)')::int end
$$;

do $$
declare d text;
begin
  -- the program match
  d := pg_get_functiondef('private.mgmt_prog_match(text,text,text)'::regprocedure);
  if position('''mog''' in d) = 0 then
    d := replace(d, $q$when 'dmm' then coalesce(p_name, '') ~* '21 Days of Manifestation Mastery'$q$,
                    $q$when 'dmm' then coalesce(p_name, '') ~* '21 Days of Manifestation Mastery'
           when 'mog' then coalesce(p_group, '') = 'Magic of Gratitude'$q$);
    if position('''mog''' in d) = 0 then raise exception 'mgmt_prog_match: text not found'; end if;
    execute d;
  end if;

  -- batch rows and windows: the batch number from mgmt_batch_no
  foreach d in array array['private.mgmt_batch_rows(uuid,text)', 'private.mgmt_batch_windows(uuid,text)'] loop
    declare f text := pg_get_functiondef(d::regprocedure);
    begin
      if position('mgmt_batch_no' in f) = 0 then
        f := replace(f, $q$substring(pr.name from '^\s*Batch\s+(\d+)')::int$q$, $q$private.mgmt_batch_no(p_prog, pr.name)$q$);
        f := replace(f, $q$pr.name ~* '^\s*Batch\s+\d+'$q$, $q$private.mgmt_batch_no(p_prog, pr.name) is not null$q$);
        if position('mgmt_batch_no' in f) = 0 or position('Batch\s+' in f) > 0 then raise exception '%: text not found', d; end if;
        execute f;
      end if;
    end;
  end loop;

  -- people lists: kind 'mog' like 'ss' / 'dmm'
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('''dmm'', ''mog'')' in d) = 0 then
    d := replace(d, $q$in ('ss', 'dmm')$q$, $q$in ('ss', 'dmm', 'mog')$q$);
    if position('''dmm'', ''mog'')' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
