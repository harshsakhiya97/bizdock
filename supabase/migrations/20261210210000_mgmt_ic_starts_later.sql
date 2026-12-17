-- Inner Circle report: members with an Inner Circle term that starts later (start date after today), and that list
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_ic(uuid)'::regprocedure);
  if position('starts_later' in d) = 0 then
    d := replace(d, E'''zero'', (select count(*) from mm where billed = 0),',
                    E'''zero'', (select count(*) from mm where billed = 0),\n'
                 || E'    ''starts_later'', (select count(distinct s.lead_id) from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id\n'
                 || E'                      where s.tenant_id = p_tenant and sp.name ilike ''Inner Circle%'' and s.cancelled_at is null and s.start_date > current_date),');
    if position('starts_later' in d) = 0 then raise exception 'mgmt_ic: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('starts_later' in d) = 0 then
    d := replace(d, E'or (p_b = ''zero'' and ic.billed = 0))',
                    E'or (p_b = ''zero'' and ic.billed = 0)\n'
                 || E'        or (p_b = ''starts_later'' and exists (select 1 from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id\n'
                 || E'             where s.tenant_id = p_tenant and s.lead_id = ic.lead_id and sp.name ilike ''Inner Circle%'' and s.cancelled_at is null and s.start_date > current_date)))');
    if position('starts_later' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
