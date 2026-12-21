-- Zoom session → leads, from My Calendar: a source can pick its sessions by the calendar meeting's title (e.g. every
-- "AI Session" / "AI Power Class" meeting) instead of one Zoom meeting ID; each calendar meeting is done once.
-- Additive only (new nullable columns; two columns no longer required).
alter table public.zoom_session_sources add column if not exists title_patterns text[];
alter table public.zoom_session_sources alter column zoom_meeting_id drop not null;
alter table public.zoom_session_sources alter column integration_id drop not null;
alter table public.zoom_session_runs add column if not exists meeting_id uuid references public.meetings(id);
