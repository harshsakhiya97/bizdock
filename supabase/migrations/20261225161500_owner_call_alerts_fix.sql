-- owner_call_alerts, checked again (25 Dec): a call counts as "without a recording" only once it is an hour old (Callyzer's
-- recording can come in a little after the call); names exactly as in Callyzer (no re-casing). Read only.
create or replace function public.owner_call_alerts(p_tenant uuid)
returns jsonb
language sql stable security definer set search_path to ''
as $$
  with b as (
    select ((now() at time zone 'Asia/Kolkata')::date::timestamp at time zone 'Asia/Kolkata') d0
     where private.is_owner_view(p_tenant)
  ),
  who as (
    select c.emp_number, (array_agg(c.emp_name order by c.started_at desc))[1] emp_name
      from public.callyzer_team_calls c
     where c.tenant_id = p_tenant and c.started_at >= now() - interval '7 days' and coalesce(c.emp_number, '') <> ''
     group by c.emp_number
  ),
  t as (
    select w.emp_number, coalesce(nullif(trim(w.emp_name), ''), w.emp_number) emp_name,
           coalesce(sum(c.duration_sec), 0) / 60.0 mins,
           count(c.*) calls,
           count(c.*) filter (where c.duration_sec > 0 and c.started_at < now() - interval '1 hour'
                                and coalesce(c.recording_url, '') = '' and coalesce(c.recording_path, '') = '') no_rec
      from who w cross join b
      left join public.callyzer_team_calls c on c.tenant_id = p_tenant and c.emp_number = w.emp_number and c.started_at >= b.d0
     group by w.emp_number, w.emp_name
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'level', 'bad', 'kind', 'calls',
           'text', t.emp_name || ': ' ||
             concat_ws(' · ',
               case when t.calls = 0 then 'no calls today (is Callyzer running?)'
                    when t.mins < 1 then t.calls || ' call' || case when t.calls = 1 then '' else 's' end || ' today but under 1 min of talk'
                    when t.mins < 30 then 'only ' || floor(t.mins)::int || ' min of calls today (under 30)' end,
               case when t.no_rec > 0 then t.no_rec || ' answered call' || case when t.no_rec = 1 then '' else 's' end || ' today without a recording' end),
           'to', '/callyzer/logs') order by t.mins), '[]'::jsonb)
    from t
   where t.mins < 30 or t.no_rec > 0
$$;
