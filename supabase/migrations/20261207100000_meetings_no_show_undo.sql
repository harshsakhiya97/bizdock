-- A No-show set by itself (no reason written) goes back to Done when Zoom's attendance comes in later with someone
-- besides the host (e.g. the meeting started more than 2 hours late). A No-show marked by hand (with a reason) stays.
create or replace function private.meetings_done_after_end()
 returns void
 language sql
 security definer
 set search_path to ''
as $function$
  update public.meetings set status = 'done'
   where status = 'scheduled' and zoom_meeting_id is not null
     and ((meeting_date + coalesce(end_time, start_time, time '23:59')) at time zone 'Asia/Kolkata') <= now() - interval '5 minutes';

  -- attendance read: nobody but the host (0 or 1 person) → No-show
  update public.meetings m set status = 'no_show', attendance_checked = true
   where m.status = 'done' and m.zoom_meeting_id is not null and not m.attendance_checked
     and ((m.meeting_date + coalesce(m.end_time, m.start_time, time '23:59')) at time zone 'Asia/Kolkata') between now() - interval '1 day' and now()
     and m.zoom_pull_count > 0 and m.zoom_error is null
     and (select count(*) from public.zoom_attendance a where a.meeting_id = m.id) <= 1;

  -- nobody joined at all: Zoom keeps saying it has no report — 2 hours after the end, No-show
  update public.meetings m set status = 'no_show', attendance_checked = true
   where m.status = 'done' and m.zoom_meeting_id is not null and not m.attendance_checked
     and ((m.meeting_date + coalesce(m.end_time, m.start_time, time '23:59')) at time zone 'Asia/Kolkata') between now() - interval '1 day' and now() - interval '2 hours'
     and m.zoom_error like 'Attendance: Zoom has no report yet%'
     and not exists (select 1 from public.zoom_attendance a where a.meeting_id = m.id);

  -- someone joined: decided, stays Done
  update public.meetings m set attendance_checked = true
   where m.status = 'done' and m.zoom_meeting_id is not null and not m.attendance_checked
     and (select count(*) from public.zoom_attendance a where a.meeting_id = m.id) > 1;

  -- an automatic No-show (no reason) whose attendance came in later with someone besides the host: back to Done
  update public.meetings m set status = 'done'
   where m.status = 'no_show' and m.zoom_meeting_id is not null and m.attendance_checked
     and coalesce(trim(m.outcome_note), '') = ''
     and (select count(*) from public.zoom_attendance a where a.meeting_id = m.id) > 1;
$function$;
