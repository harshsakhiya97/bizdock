-- Vision Board 2026 vs 2027: product buyers up to a date (p_b 'by', p_from = last day), for "first N days of the sale".
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('(p_b = ''by'' and pb.d <= p_from)' in d) = 0 then
    d := replace(d, $q$or (p_b = 'day' and pb.d = p_from))$q$, $q$or (p_b = 'day' and pb.d = p_from) or (p_b = 'by' and pb.d <= p_from))$q$);
    if position('(p_b = ''by'' and pb.d <= p_from)' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
