-- Callyzer: matching a call to its lead read every lead of the workspace (coalesce() kept the phone index from being used),
-- so a big workspace (Parikshit, 137k leads) timed out and no calls came in. Same function, the lead is now found through
-- the index leads_tenant_phone10. Function only; no data is changed or removed.
create or replace function private.callyzer_ingest(p_tenant uuid, p_rows jsonb)
 returns integer language plpgsql security definer set search_path to '' as $function$
declare
  n int;
begin
  -- every call, for the team report
  insert into public.callyzer_team_calls (tenant_id, external_id, emp_number, emp_name, client_number, call_type, call_method, call_mode, duration_sec, started_at, recording_url)
  select p_tenant, r ->> 'id',
         nullif(right(regexp_replace(coalesce(r ->> 'emp_number', ''), '\D', '', 'g'), 10), ''),
         nullif(r ->> 'emp_name', ''),
         nullif(right(regexp_replace(coalesce(r ->> 'client_number', ''), '\D', '', 'g'), 10), ''),
         lower(nullif(r ->> 'call_type', '')), nullif(r ->> 'call_method', ''), nullif(r ->> 'call_mode', ''),
         coalesce(nullif(r ->> 'duration', '')::numeric::int, 0),
         coalesce(((r ->> 'call_date') || ' ' || coalesce(nullif(r ->> 'call_time', ''), '00:00:00'))::timestamp at time zone 'Asia/Kolkata', now()),
         nullif(r ->> 'call_recording_url', '')
    from jsonb_array_elements(p_rows) r
   where coalesce(r ->> 'id', '') <> ''
  on conflict (tenant_id, external_id) do update set
    duration_sec = excluded.duration_sec,
    emp_name = coalesce(excluded.emp_name, public.callyzer_team_calls.emp_name),
    recording_url = coalesce(excluded.recording_url, public.callyzer_team_calls.recording_url);

  with src as (
    select r,
           right(regexp_replace(coalesce(r ->> 'client_number', ''), '\D', '', 'g'), 10) as ph,
           right(regexp_replace(coalesce(r ->> 'emp_number', ''), '\D', '', 'g'), 10) as emp
      from jsonb_array_elements(p_rows) r
     where coalesce(r ->> 'id', '') <> ''
  ), matched as (
    select s.*,
           (select l.id from public.leads l
             where l.tenant_id = p_tenant and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = s.ph
             order by l.created_at desc limit 1) as lid,
           (select m.id from public.tenant_members m join public.profiles p on p.id = m.user_id
             where m.tenant_id = p_tenant and length(s.emp) = 10 and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) = s.emp
             limit 1) as mid
      from src s
     where length(s.ph) = 10
  ), ins as (
    insert into public.calls (tenant_id, business_id, sub_business_id, lead_id, member_id, phone, agent_phone, direction, started_at, duration_sec,
                              recording_url, call_method, call_mode, emp_name, client_name, source, external_id)
    select p_tenant, l.business_id, l.sub_business_id, m.lid, m.mid, m.ph, nullif(m.emp, ''),
           case lower(coalesce(m.r ->> 'call_type', '')) when 'incoming' then 'incoming' when 'outgoing' then 'outgoing' when 'missed' then 'missed'
                when 'rejected' then 'rejected' else 'unknown' end,
           coalesce(((m.r ->> 'call_date') || ' ' || coalesce(nullif(m.r ->> 'call_time', ''), '00:00:00'))::timestamp at time zone 'Asia/Kolkata', now()),
           nullif(m.r ->> 'duration', '')::numeric::int, nullif(m.r ->> 'call_recording_url', ''),
           nullif(m.r ->> 'call_method', ''), nullif(m.r ->> 'call_mode', ''), nullif(m.r ->> 'emp_name', ''), nullif(m.r ->> 'client_name', ''),
           'callyzer', m.r ->> 'id'
      from matched m join public.leads l on l.id = m.lid
     where m.lid is not null
    on conflict (tenant_id, source, external_id) where external_id is not null do update set
      duration_sec = excluded.duration_sec,
      recording_url = coalesce(excluded.recording_url, public.calls.recording_url),
      emp_name = coalesce(excluded.emp_name, public.calls.emp_name),
      member_id = coalesce(public.calls.member_id, excluded.member_id)
    returning 1)
  select count(*) into n from ins;
  return n;
end $function$;
