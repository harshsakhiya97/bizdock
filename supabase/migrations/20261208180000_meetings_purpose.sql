-- Meetings: what a meeting is for. 'studio_visit' = a Studio visit (Pride · Studio Rental), booked from a follow-up's
-- "Will visit the studio" tick: an in-person, 15-minute meeting. Null = an ordinary meeting. Adds a column only.
alter table public.meetings add column if not exists purpose text;
comment on column public.meetings.purpose is 'What the meeting is for: studio_visit = a studio visit (booked from a follow-up); null = an ordinary meeting.';
