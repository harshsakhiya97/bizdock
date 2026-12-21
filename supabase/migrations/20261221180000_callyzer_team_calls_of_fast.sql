-- Callyzer → a staff number's calls: fast (the lead match uses leads_tenant_phone10; the transcript check an index)
create index if not exists callyzer_team_calls_emp on public.callyzer_team_calls (tenant_id, emp_number, started_at desc);
create index if not exists calls_tenant_external_done on public.calls (tenant_id, external_id) where transcript_status = 'done';

CREATE OR REPLACE FUNCTION public.callyzer_team_calls_of(p_tenant uuid, p_emp text, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(external_id text, started_at timestamp with time zone, client_number text, call_type text, call_method text, call_mode text, duration_sec integer, recording_url text, recording_path text, lead_id uuid, lead_name text, transcribed boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.external_id, c.started_at, c.client_number, c.call_type, c.call_method, c.call_mode, c.duration_sec, c.recording_url, c.recording_path,
         l.id, nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''),
         exists (select 1 from public.calls k where k.tenant_id = p_tenant and k.external_id = c.external_id and k.transcript_status = 'done')
    from public.callyzer_team_calls c
    left join lateral (
      select x.id, x.first_name, x.last_name from public.leads x
       where x.tenant_id = p_tenant and c.client_number is not null
         and right(regexp_replace(x.phone, '\D', '', 'g'), 10) = c.client_number
       order by x.created_at desc limit 1) l on true
   where c.tenant_id = p_tenant and c.emp_number = p_emp and c.started_at >= p_from and c.started_at < p_to
     and (private.has_permission(p_tenant, 'call_logs', 'view') or private.has_permission(p_tenant, 'settings', 'edit'))
   order by c.started_at desc
$function$;
