-- Zoom's recording.completed also reaches meetings BizDock created in Zoom (meetings.zoom_meeting_id): every session's
-- recording (a meeting ended and started again = 2 recordings) is attached as soon as Zoom has it, instead of only the one
-- the 30-minute check found first. Same match: that meeting ID, closest to when the recording started, ±1 day.
create or replace function public.zoom_link_meeting_for(p_tenant uuid, p_zoom_id text, p_start timestamptz)
returns uuid language sql stable security definer set search_path to '' as $$
  select m.id
    from public.meetings m
   where m.tenant_id = p_tenant
     and ((m.link_zoom_id = p_zoom_id and m.zoom_meeting_id is null) or m.zoom_meeting_id = p_zoom_id)
     and coalesce(m.zoom_import, false) = false and m.status <> 'cancelled'
     and m.meeting_date between (p_start at time zone 'Asia/Kolkata')::date - 1 and (p_start at time zone 'Asia/Kolkata')::date + 1
     and abs(extract(epoch from ((m.meeting_date + coalesce(m.start_time, time '00:00')) - (p_start at time zone 'Asia/Kolkata')))) <= 12 * 3600
   order by abs(extract(epoch from ((m.meeting_date + coalesce(m.start_time, time '00:00')) - (p_start at time zone 'Asia/Kolkata'))))
   limit 1
$$;
revoke all on function public.zoom_link_meeting_for(uuid, text, timestamptz) from public, anon, authenticated;
