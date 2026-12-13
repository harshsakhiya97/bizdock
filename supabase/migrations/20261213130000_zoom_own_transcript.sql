-- Zoom's own transcript (its audio transcript file), kept beside the AI transcript: the meeting's Transcript tab.
-- Add-only.
alter table public.meeting_recordings add column if not exists zoom_transcript text;
