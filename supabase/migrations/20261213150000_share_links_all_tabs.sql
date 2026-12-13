-- Share recording: every tab of the recording can be shown on the link's page — Attendees, Transcript (Zoom's),
-- Q&A and Chat beside Video, AI Transcript (show_transcript), AI Summary and Notes. Add-only.
alter table public.recording_share_links
  add column if not exists show_attendees boolean not null default false,
  add column if not exists show_zoom_transcript boolean not null default false,
  add column if not exists show_qa boolean not null default false,
  add column if not exists show_chat boolean not null default false;
