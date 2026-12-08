-- Business and personal connections. A connection (integrations row) is either the business's (owner_member_id null:
-- System Connections, used by the team; access_members can limit it to chosen members, e.g. a shared support@ mailbox)
-- or one team member's own (owner_member_id: My Profile → My connections). Personal ones are private: only that member
-- reads or changes them (not the Owner, not System Connections). Add-only columns; the two integrations policies are
-- narrowed to business rows and the owner gets their own.

alter table public.integrations add column if not exists owner_member_id uuid references public.tenant_members(id);
alter table public.integrations add column if not exists access_members uuid[];
create index if not exists integrations_owner_member on public.integrations (owner_member_id) where owner_member_id is not null;

-- System Connections (Settings & integrations): business connections only
drop policy if exists "integrations: read" on public.integrations;
create policy "integrations: read" on public.integrations for select
  using (owner_member_id is null and private.has_permission(tenant_id, 'settings', 'edit'));
drop policy if exists "integrations: write" on public.integrations;
create policy "integrations: write" on public.integrations for all
  using (owner_member_id is null and private.has_permission(tenant_id, 'settings', 'edit'))
  with check (owner_member_id is null and private.has_permission(tenant_id, 'settings', 'edit'));
-- a member's own connections: only them
create policy "integrations: own" on public.integrations for all
  using (owner_member_id is not null and owner_member_id = private.my_member_id(tenant_id))
  with check (owner_member_id is not null and owner_member_id = private.my_member_id(tenant_id));

create or replace function public.integrations_list(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'tenant_id', i.tenant_id, 'provider', i.provider, 'is_enabled', i.is_enabled,
           'config', private.mask_config(
                       case when i.provider = 'facebook_ads' and not (i.config ? 'access_token') and t.access_token is not null
                            then coalesce(i.config, '{}'::jsonb) || jsonb_build_object('access_token', t.access_token)
                            else i.config end),
           'label', i.label, 'status', i.status, 'last_error', i.last_error, 'connected_by', i.connected_by,
           'connected_at', i.connected_at, 'updated_at', i.updated_at, 'access_members', i.access_members) order by i.connected_at), '[]'::jsonb)
  from public.integrations i
  left join public.meta_tokens t on t.integration_id = i.id
  where i.tenant_id = p_tenant and i.owner_member_id is null and private.has_permission(p_tenant, 'settings', 'edit')
$$;

-- My Profile → My connections: the caller's own
create or replace function public.my_connections(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'provider', i.provider, 'label', i.label, 'status', i.status, 'last_error', i.last_error,
           'email', coalesce(i.config->>'google_email', i.config->>'email'), 'connected_at', i.connected_at) order by i.connected_at), '[]'::jsonb)
  from public.integrations i
  where i.tenant_id = p_tenant and i.owner_member_id is not null and i.owner_member_id = private.my_member_id(p_tenant)
$$;
revoke all on function public.my_connections(uuid) from public, anon;
grant execute on function public.my_connections(uuid) to authenticated;

-- may the caller connect their own <module> (Access Control: drive / email / calendar → "personal")
create or replace function public.can_connect_personal(p_tenant uuid, p_module text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_permission(p_tenant, p_module, 'personal')
$$;
revoke all on function public.can_connect_personal(uuid, text) from public, anon;
grant execute on function public.can_connect_personal(uuid, text) to authenticated;

-- Zoom recordings → a business Drive only
create or replace function public.drive_due() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.drive_copy_files f
    where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now())
  ) or exists (
    select 1
    from public.meeting_recordings r
    left join public.meetings m on m.id = r.meeting_id
    left join public.events e on e.id = r.event_id
    join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
    join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
    where r.source = 'zoom' and r.drive_status is null
      and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '20 minutes') or r.created_at < now() - interval '1 day')
  )
$$;
revoke all on function public.drive_due() from public, anon, authenticated;

drop function if exists public.drive_candidates(int);
create function public.drive_candidates(p_limit int default 5)
returns table (recording_id uuid, tenant_id uuid, zoom_account_id uuid, drive_integration_id uuid)
language sql stable security definer set search_path = '' as $$
  select r.id, r.tenant_id, coalesce(m.zoom_account_id, e.zoom_account_id), d.id
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
  join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
  where r.source = 'zoom' and r.drive_status is null
    and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '20 minutes') or r.created_at < now() - interval '1 day')
  order by r.recorded_at desc nulls last
  limit greatest(1, least(p_limit, 50));
$$;
revoke all on function public.drive_candidates(int) from public, anon, authenticated;
