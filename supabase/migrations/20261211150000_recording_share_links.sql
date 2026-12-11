-- Recording → Copy link: a share link with its own expiry and what it shows (video / AI summary / notes / transcript).
-- The public watch page (zoom function, action 'watch') reads it with the service role; the app only creates and reads them.
create table if not exists public.recording_share_links (
  id uuid primary key default gen_random_uuid(),
  token text not null unique default ('r' || substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 15)),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  recording_id uuid not null references public.meeting_recordings(id) on delete cascade,
  expires_at timestamptz,
  show_video boolean not null default true,
  show_summary boolean not null default false,
  show_notes boolean not null default false,
  show_transcript boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists recording_share_links_recording on public.recording_share_links (recording_id);
alter table public.recording_share_links enable row level security;

-- anyone who can see the recording can make and see its links
drop policy if exists "recording_share_links: read" on public.recording_share_links;
create policy "recording_share_links: read" on public.recording_share_links for select to authenticated
  using (private.is_member(tenant_id) and exists (select 1 from public.meeting_recordings r where r.id = recording_id));
drop policy if exists "recording_share_links: add" on public.recording_share_links;
create policy "recording_share_links: add" on public.recording_share_links for insert to authenticated
  with check (private.is_member(tenant_id) and exists (select 1 from public.meeting_recordings r where r.id = recording_id and r.tenant_id = recording_share_links.tenant_id));
grant select, insert on public.recording_share_links to authenticated;
