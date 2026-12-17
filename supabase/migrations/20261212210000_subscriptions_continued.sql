-- Expired Sampann Sadhana plans whose student carried on: bought a Sampann Sadhana batch (from 30 days before the end, after the
-- plan started) or took a newer Sampann Sadhana plan. They are not "Expired" for follow-up (Subscriptions page), and get no
-- end-of-plan reminder. Additive: a new function; the reminders only skip more.
create or replace function public.subscriptions_continued(p_tenant uuid)
returns table (subscription_id uuid, how text, on_date date)
language sql stable security definer set search_path = '' as $$
  with s as (
    select s.id, s.lead_id, s.start_date, s.end_date
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.series_group = 'Sampann Sadhana' and s.cancelled_at is null
       and (private.is_member(p_tenant) or private.is_platform_owner())),
  b as (select r.lead_id, r.name, r.d from private.mgmt_real(p_tenant) r where private.mgmt_prog_match('ss', r.name, r.course_group)),
  nx as (
    select s2.lead_id, sp2.name, s2.start_date
      from public.subscriptions s2 join public.subscription_plans sp2 on sp2.id = s2.plan_id
     where s2.tenant_id = p_tenant and sp2.series_group = 'Sampann Sadhana' and s2.cancelled_at is null)
  select s.id,
         coalesce(
           (select 'Renewed: ' || nx.name from nx where nx.lead_id = s.lead_id and nx.start_date > s.start_date and nx.start_date >= s.end_date - 30 order by nx.start_date desc limit 1),
           (select b.name from b where b.lead_id = s.lead_id and b.d >= s.end_date - 30 and b.d > s.start_date order by b.d desc limit 1)),
         coalesce(
           (select nx.start_date from nx where nx.lead_id = s.lead_id and nx.start_date > s.start_date and nx.start_date >= s.end_date - 30 order by nx.start_date desc limit 1),
           (select b.d from b where b.lead_id = s.lead_id and b.d >= s.end_date - 30 and b.d > s.start_date order by b.d desc limit 1))
    from s
   where exists (select 1 from b where b.lead_id = s.lead_id and b.d >= s.end_date - 30 and b.d > s.start_date)
      or exists (select 1 from nx where nx.lead_id = s.lead_id and nx.start_date > s.start_date and nx.start_date >= s.end_date - 30)
$$;
grant execute on function public.subscriptions_continued(uuid) to authenticated;

-- end-of-plan reminders: not for a student who already carried on (bought the next batch or a newer plan)
do $$
declare d text;
begin
  select pg_get_functiondef('private.subscription_reminders()'::regprocedure) into d;
  d := replace(d,
    'where s.cancelled_at is null and (s.end_date - (now() at time zone ''Asia/Kolkata'')::date) in (7, 1)',
    'where s.cancelled_at is null and (s.end_date - (now() at time zone ''Asia/Kolkata'')::date) in (7, 1)
       and not exists (select 1 from public.purchases pu join public.products pr on pr.id = pu.product_id
                        where pu.lead_id = s.lead_id and pu.status = ''active'' and pu.purchase_date >= s.end_date - 30 and pu.purchase_date > s.start_date
                          and coalesce(pu.access_kind, ''course'') = ''course'' and pu.tm_revoked_at is null
                          and private.mgmt_prog_match(''ss'', pr.name, pr.course_group))
       and not exists (select 1 from public.subscriptions s2 where s2.lead_id = s.lead_id and s2.cancelled_at is null
                        and s2.start_date > s.start_date and s2.start_date >= s.end_date - 30)');
  if d not like '%s2.start_date > s.start_date%' then raise exception 'reminders: pattern not found'; end if;
  execute d;
end $$;
