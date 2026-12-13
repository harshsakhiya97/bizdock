-- Attendance, Q&A and chat per Zoom session (a meeting ended and started again = 2 sessions, 2 recordings):
-- zoom_session = the session's UUID (the recording's zoom_uuid); null = the meeting as a whole (before, or no recording).
-- Add-only.
alter table public.zoom_attendance add column if not exists zoom_session text;
alter table public.zoom_comments add column if not exists zoom_session text;
