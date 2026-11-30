-- What Zoom said about the cloud recording at the last check: processing / none / error / ready (shown on the Recording tab)
alter table public.meetings add column if not exists rec_state text;
alter table public.events add column if not exists rec_state text;

-- while Zoom is processing it, look again every 10 minutes (else every 30)
create or replace function public.recording_due(p_limit integer default 10)
 returns table(kind text, id uuid)
 language sql
 stable security definer
 set search_path to ''
as $function$
  (select 'meeting', m.id from public.meetings m
   where m.zoom_meeting_id is not null and m.zoom_account_id is not null and m.status <> 'cancelled'
     and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') between now() - interval '3 days' and now() - interval '30 minutes'
     and (m.rec_checked_at is null or m.rec_checked_at < now() - case when m.rec_state = 'processing' then interval '10 minutes' else interval '30 minutes' end)
     and not exists (select 1 from public.meeting_recordings r where r.meeting_id = m.id and r.source = 'zoom')
   limit p_limit)
  union all
  (select 'event', e.id from public.events e
   where e.zoom_webinar_id is not null and e.zoom_account_id is not null and not e.is_cancelled
     and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') between now() - interval '3 days' and now() - interval '30 minutes'
     and (e.rec_checked_at is null or e.rec_checked_at < now() - case when e.rec_state = 'processing' then interval '10 minutes' else interval '30 minutes' end)
     and not exists (select 1 from public.meeting_recordings r where r.event_id = e.id and r.source = 'zoom')
   limit p_limit)
$function$;
