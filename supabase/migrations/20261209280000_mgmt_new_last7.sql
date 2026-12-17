-- Batch reports: new people in the last 7 days before the last registration (the story's "last week", which counted the last
-- calendar week from the sale start and could be only a day or two long)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_batches(uuid,text)'::regprocedure);
  if position('last7' in d) = 0 then
    d := replace(d, 'count(*) filter (where w2.close_d is not null and nr.d between w2.close_d - 2 and w2.close_d) last3,',
                    E'count(*) filter (where w2.close_d is not null and nr.d between w2.close_d - 2 and w2.close_d) last3,\n                 count(*) filter (where w2.close_d is not null and nr.d between w2.close_d - 6 and w2.close_d) last7,');
    d := replace(d, 'jsonb_build_object(''n'', z.n, ''last3'', z.last3,', 'jsonb_build_object(''n'', z.n, ''last3'', z.last3, ''last7'', z.last7,');
    if position('''last7'', z.last7' in d) = 0 or position(') last7,' in d) = 0 then raise exception 'mgmt_batches: text not found'; end if;
    execute d;
  end if;
end $$;
