-- Callyzer → Report: Connected split into normal and WhatsApp calls, and the normal calls' recordings (in BizDock or not).
-- Same function, three more numbers in each card (conn_phone, conn_wa, rec_phone). Read only.
create or replace function public.callyzer_range_report(p_tenant uuid, p_from date, p_to date)
returns jsonb
language sql stable security definer set search_path = '' as $$
  with b as (
    select (p_from::timestamp at time zone 'Asia/Kolkata') d0,
           ((p_to + 1)::timestamp at time zone 'Asia/Kolkata') d1,
           (least(p_from, p_to - 6)::timestamp at time zone 'Asia/Kolkata') a0,
           ((p_to - 6)::timestamp at time zone 'Asia/Kolkata') w0
    where private.has_permission(p_tenant, 'call_logs', 'view') or private.has_permission(p_tenant, 'settings', 'edit')
  ),
  tc as (
    select t.* from public.callyzer_team_calls t, b
     where t.tenant_id = p_tenant and t.emp_number is not null and t.started_at >= b.a0 and t.started_at < b.d1
  ),
  cz as (
    select tc.emp_number,
           (array_agg(tc.emp_name order by tc.started_at desc) filter (where tc.emp_name is not null))[1] emp_name,
           count(*) filter (where tc.started_at >= b.d0)::int calls,
           count(*) filter (where tc.started_at >= b.d0 and tc.duration_sec > 0)::int connected,
           -- connected split: normal (phone) calls and WhatsApp calls; normal ones with their recording in BizDock (WhatsApp calls have none)
           count(*) filter (where tc.started_at >= b.d0 and tc.duration_sec > 0 and coalesce(tc.call_method, '') <> 'WhatsAppCall')::int conn_phone,
           count(*) filter (where tc.started_at >= b.d0 and tc.duration_sec > 0 and tc.call_method = 'WhatsAppCall')::int conn_wa,
           count(*) filter (where tc.started_at >= b.d0 and tc.duration_sec > 0 and coalesce(tc.call_method, '') <> 'WhatsAppCall'
                              and (coalesce(tc.recording_url, '') <> '' or coalesce(tc.recording_path, '') <> ''))::int rec_phone,
           count(*) filter (where tc.started_at >= b.d0 and coalesce(tc.duration_sec, 0) = 0)::int not_picked,
           count(*) filter (where tc.started_at >= b.d0 and tc.duration_sec >= 60)::int over_1min,
           coalesce(sum(tc.duration_sec) filter (where tc.started_at >= b.d0), 0)::int talk_sec,
           min(tc.started_at) filter (where tc.started_at >= b.d0) first_call,
           max(tc.started_at) filter (where tc.started_at >= b.d0) last_call,
           count(*) filter (where tc.started_at >= b.w0)::int calls_7d,
           (select count(*) from public.calls c
             where c.tenant_id = p_tenant and c.started_at >= b.d0 and c.started_at < b.d1 and c.transcript_status = 'done'
               and c.external_id in (select x.external_id from tc x where x.emp_number = tc.emp_number and x.started_at >= b.d0))::int ai_review
      from tc, b
     group by tc.emp_number, b.d0, b.d1, b.w0
  )
  select coalesce(jsonb_agg(to_jsonb(cz) order by cz.connected desc, cz.calls desc), '[]'::jsonb) from cz
$$;
revoke all on function public.callyzer_range_report(uuid, date, date) from public, anon;
grant execute on function public.callyzer_range_report(uuid, date, date) to authenticated;

-- Red Alerts: "without a recording" counts normal phone calls only (WhatsApp calls are never recorded)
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
           count(c.*) filter (where c.duration_sec > 0 and c.started_at < now() - interval '1 hour' and coalesce(c.call_method, '') <> 'WhatsAppCall'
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
               case when t.no_rec > 0 then t.no_rec || ' answered phone call' || case when t.no_rec = 1 then '' else 's' end || ' today without a recording' end),
           'to', '/callyzer/report') order by t.mins), '[]'::jsonb)
    from t
   where t.mins < 30 or t.no_rec > 0
$$;
