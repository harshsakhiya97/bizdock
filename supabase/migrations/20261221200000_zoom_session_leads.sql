-- Zoom session → leads: a Zoom meeting held outside BizDock (e.g. Pride's Sunday AI Live Session, registration on: name,
-- email, phone). After each session the function zoom-session-leads reads Zoom's participants + registrants: people
-- already in the CRM (same phone or email) get an attendance note; new people become leads (tag Zoom, source Zoom).
-- Additive only: new tables and functions; nothing is deleted or changed.

create table if not exists public.zoom_session_sources (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  integration_id uuid not null references public.integrations(id),
  zoom_meeting_id text not null,
  name text not null,
  business_id uuid not null references public.businesses(id),
  tags text[] not null default '{Zoom}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, zoom_meeting_id)
);
create table if not exists public.zoom_session_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  source_id uuid not null references public.zoom_session_sources(id),
  meeting_uuid text not null,
  start_time timestamptz,
  topic text,
  participants integer not null default 0,
  matched integer not null default 0,
  created_leads integer not null default 0,
  no_phone integer not null default 0,
  processed_at timestamptz not null default now(),
  unique (source_id, meeting_uuid)
);
create table if not exists public.zoom_session_people (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  run_id uuid not null references public.zoom_session_runs(id),
  lead_id uuid references public.leads(id),
  is_new boolean not null default false,
  name text,
  email text,
  phone text,
  minutes integer not null default 0,
  join_time timestamptz,
  leave_time timestamptz
);
create index if not exists zoom_session_people_run on public.zoom_session_people (run_id);
alter table public.zoom_session_sources enable row level security;
alter table public.zoom_session_runs enable row level security;
alter table public.zoom_session_people enable row level security;
drop policy if exists zss_read on public.zoom_session_sources;
create policy zss_read on public.zoom_session_sources for select to authenticated using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists zsr_read on public.zoom_session_runs;
create policy zsr_read on public.zoom_session_runs for select to authenticated using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists zsp_read on public.zoom_session_people;
create policy zsp_read on public.zoom_session_people for select to authenticated using (private.is_member(tenant_id) or private.is_platform_owner());

-- leads of a workspace with one of these phones (last 10 digits) or emails (service role only)
create or replace function public.zoom_session_match(p_tenant uuid, p_phones text[], p_emails text[])
returns table (lead_id uuid, phone10 text, email text)
language sql stable security definer set search_path to ''
as $$
  select l.id, right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10), lower(trim(coalesce(l.email, '')))
    from public.leads l
   where l.tenant_id = p_tenant and not l.is_archived
     and (right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) = any (coalesce(p_phones, '{}'))
          or lower(trim(coalesce(l.email, ''))) = any (coalesce(p_emails, '{}')))
$$;
-- a new lead from a Zoom registrant (the same path as an import: no funnel, the given business) (service role only)
create or replace function public.zoom_session_add_lead(p_business uuid, p_data jsonb)
returns jsonb
language sql security definer set search_path to ''
as $$ select private.ingest_lead(p_business, null::uuid, null::uuid, p_data, 'import', false, null::uuid) $$;
revoke all on function public.zoom_session_match(uuid, text[], text[]) from public, anon, authenticated;
revoke all on function public.zoom_session_add_lead(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.zoom_session_match(uuid, text[], text[]) to service_role;
grant execute on function public.zoom_session_add_lead(uuid, jsonb) to service_role;

-- every hour at :25, when a source is switched on
create or replace function private.kick_zoom_session_leads()
returns void
language sql security definer set search_path to ''
as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom-session-leads',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$;
select cron.schedule('zoom-session-leads', '25 * * * *', $c$
  select private.kick_zoom_session_leads() where exists (select 1 from public.zoom_session_sources where is_active);
$c$);
