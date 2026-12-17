-- Course / product reports: "Sales" chart by week or month for long sales; a bar's people = bought between two dates (kind 'product', b 'between').
-- Only adds one condition to public.mgmt_report_people.
do $$
declare d text := pg_get_functiondef('public.mgmt_report_people'::regproc);
        anchor text := $a$(p_b = 'by' and pb.d <= p_from))$a$;
begin
  if position(anchor in d) = 0 then raise exception 'anchor not found'; end if;
  execute replace(d, anchor, $a$(p_b = 'by' and pb.d <= p_from) or (p_b = 'between' and pb.d between p_from and p_to))$a$);
end $$;
