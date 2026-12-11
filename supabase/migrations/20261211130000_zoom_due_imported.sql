-- Imported Zoom recordings (auto-import / manual import) get attendance, Q&A and chat like other Zoom meetings:
-- zoom_due also lists a meeting with no Zoom meeting ID that was imported from a recording (it's pulled by the
-- recording's instance UUID). Same rules otherwise.
create or replace function public.zoom_due(p_limit integer default 10)
 returns table(kind text, id uuid)
 language sql
 stable security definer
 set search_path to ''
as $function$
  (select 'meeting', m.id from public.meetings m
   where (m.zoom_meeting_id is not null
          or (m.zoom_import and exists (select 1 from public.meeting_recordings r where r.meeting_id = m.id and r.source = 'zoom' and r.zoom_uuid is not null)))
     and m.zoom_account_id is not null and m.status <> 'cancelled'
     and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') > now() - interval '3 days'
     and ((m.zoom_pull_count = 0 and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') < now() - interval '5 minutes')
       or (m.zoom_pull_count = 1 and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') < now() - interval '4 hours'))
   limit p_limit)
  union all
  (select 'event', e.id from public.events e
   where e.zoom_webinar_id is not null and e.zoom_account_id is not null and not e.is_cancelled
     and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') > now() - interval '3 days'
     and ((e.zoom_pull_count = 0 and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') < now() - interval '5 minutes')
       or (e.zoom_pull_count = 1 and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') < now() - interval '4 hours'))
   limit p_limit)
$function$;
