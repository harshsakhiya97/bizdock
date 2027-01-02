-- Zoom meetings made straight in Zoom come into the BizDock calendar by themselves (Zoom webhook meeting.created /
-- updated / deleted, plus a check every 15 minutes): a Team meeting in the host's calendar (host matched by email, else
-- the workspace Owner), each date of a recurring one; seen by the host, Owner, HR and support only.

alter table public.meetings add column if not exists zoom_sync boolean not null default false;
create index if not exists meetings_zoom_sync_idx on public.meetings (tenant_id, zoom_meeting_id) where zoom_sync;

/** who sees a synced Zoom meeting besides its host: Owner (level ≤ 1), HR, support, BizDock */
create or replace function private.zoom_meeting_visible(t uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select private.is_platform_owner()
      or coalesce(private.my_level(t), 99) <= 1
      or private.has_permission(t, 'hr', 'leaves')
      or exists (select 1 from public.tenant_members me where me.tenant_id = t and me.user_id = (select auth.uid()) and me.status = 'active' and me.is_support)
$$;

drop policy if exists "meetings: read" on public.meetings;
create policy "meetings: read" on public.meetings for select using (
  private.is_member(tenant_id) and (
    (private.my_member_id(tenant_id) = any (members))
    or (created_by = private.my_member_id(tenant_id))
    or (zoom_sync and private.zoom_meeting_visible(tenant_id))
    or (kind = 'team' and not zoom_sync and private.has_permission(tenant_id, 'meetings', 'view'))
    or (kind = 'lead' and private.has_permission(tenant_id, 'meetings', 'view') and private.can_access_sub(business_id, sub_business_id)
        and exists (select 1 from public.leads l where l.id = meetings.lead_id and private.can_see_lead(l.tenant_id, l.business_id, l.owner_id)))
  )
);

/**
 * One Zoom meeting (as Zoom's "get a meeting" gives it) into the calendar. p_deleted: it was deleted in Zoom (its coming
 * dates are cancelled). Meetings BizDock made itself are left alone.
 */
create or replace function public.zoom_meeting_upsert(p_integration uuid, p_m jsonb, p_deleted boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_tenant uuid;
  v_zid text := p_m ->> 'id';
  v_member uuid;
  v_occ jsonb;
  o record;
  v_ist timestamp;
  v_end timestamp;
  v_keep text[] := '{}';
  v_added int := 0;
  v_updated int := 0;
  v_cancelled int := 0;
  v_mid uuid;
  v_n int;
begin
  select tenant_id into v_tenant from public.integrations where id = p_integration and provider = 'zoom';
  if v_tenant is null or coalesce(v_zid, '') = '' then return jsonb_build_object('skipped', 'no account / meeting'); end if;
  -- made from BizDock: already in the calendar
  if exists (select 1 from public.meetings m where m.tenant_id = v_tenant and m.zoom_meeting_id = v_zid and not m.zoom_sync) then
    return jsonb_build_object('skipped', 'made in BizDock');
  end if;

  if p_deleted then
    update public.meetings set status = 'cancelled'
     where tenant_id = v_tenant and zoom_sync and zoom_meeting_id = v_zid and status = 'scheduled'
       and (p_m ->> 'occurrence_id' is null or zoom_occurrence_id = p_m ->> 'occurrence_id')
       and meeting_date >= (now() at time zone 'Asia/Kolkata')::date;
    get diagnostics v_cancelled = row_count;
    return jsonb_build_object('cancelled', v_cancelled);
  end if;

  -- the host: the team member with the host's email, else the Owner
  select m.id into v_member from public.tenant_members m join public.profiles p on p.id = m.user_id
   where m.tenant_id = v_tenant and m.status = 'active' and m.removed_at is null and lower(p.email) = lower(coalesce(p_m ->> 'host_email', ''))
   limit 1;
  if v_member is null then
    select m.id into v_member from public.tenant_members m join public.roles r on r.id = m.role_id
     where m.tenant_id = v_tenant and m.status = 'active' and m.removed_at is null and not coalesce(m.is_support, false) and r.level <= 1
     order by r.level desc, m.created_at limit 1;
  end if;
  if v_member is null then return jsonb_build_object('skipped', 'no host / owner'); end if;

  -- its dates: the occurrences of a recurring meeting, else its one date
  v_occ := case when jsonb_typeof(p_m -> 'occurrences') = 'array' and jsonb_array_length(p_m -> 'occurrences') > 0 then p_m -> 'occurrences'
                else jsonb_build_array(jsonb_build_object('occurrence_id', '', 'start_time', p_m ->> 'start_time', 'duration', p_m -> 'duration', 'status', 'available')) end;
  for o in select x ->> 'occurrence_id' as occ, (x ->> 'start_time')::timestamptz as st, greatest(coalesce((x ->> 'duration')::int, (p_m ->> 'duration')::int, 30), 1) as mins,
                  coalesce(x ->> 'status', 'available') as status
             from jsonb_array_elements(v_occ) x where x ->> 'start_time' is not null loop
    v_ist := date_trunc('minute', o.st at time zone 'Asia/Kolkata');
    -- only from today to 90 days ahead
    continue when v_ist::date < (now() at time zone 'Asia/Kolkata')::date or v_ist::date > (now() at time zone 'Asia/Kolkata')::date + 90;
    v_end := v_ist + make_interval(mins => o.mins);
    v_keep := v_keep || coalesce(o.occ, '');
    select id into v_mid from public.meetings
     where tenant_id = v_tenant and zoom_sync and zoom_meeting_id = v_zid and coalesce(zoom_occurrence_id, '') = coalesce(o.occ, '') limit 1;
    if o.status = 'deleted' then
      update public.meetings set status = 'cancelled' where id = v_mid and status = 'scheduled';
      if found then v_cancelled := v_cancelled + 1; end if;
      continue;
    end if;
    if v_mid is null then
      insert into public.meetings (tenant_id, kind, title, meeting_date, start_time, end_time, mode, link, status, created_by, assigned_to, members,
                                   zoom_account_id, zoom_meeting_id, zoom_occurrence_id, zoom_sync, agenda)
      values (v_tenant, 'team', coalesce(nullif(trim(p_m ->> 'topic'), ''), 'Zoom meeting'), v_ist::date, v_ist::time,
              case when v_end::date > v_ist::date then time '23:59' else v_end::time end, 'online', p_m ->> 'join_url', 'scheduled',
              v_member, v_member, array[v_member], p_integration, v_zid, nullif(o.occ, ''), true,
              nullif(trim(coalesce(p_m ->> 'agenda', '')), ''));
      v_added := v_added + 1;
    else
      update public.meetings set title = coalesce(nullif(trim(p_m ->> 'topic'), ''), title), meeting_date = v_ist::date, start_time = v_ist::time,
             end_time = case when v_end::date > v_ist::date then time '23:59' else v_end::time end,
             link = coalesce(p_m ->> 'join_url', link), status = case when status = 'cancelled' then 'scheduled' else status end
       where id = v_mid and status in ('scheduled', 'cancelled')
         and (title is distinct from coalesce(nullif(trim(p_m ->> 'topic'), ''), title) or meeting_date <> v_ist::date or start_time <> v_ist::time or status = 'cancelled'
              or link is distinct from coalesce(p_m ->> 'join_url', link));
      if found then v_updated := v_updated + 1; end if;
    end if;
  end loop;
  -- coming dates Zoom no longer has (moved away / removed): cancelled
  update public.meetings set status = 'cancelled'
   where tenant_id = v_tenant and zoom_sync and zoom_meeting_id = v_zid and status = 'scheduled'
     and meeting_date >= (now() at time zone 'Asia/Kolkata')::date
     and not (coalesce(zoom_occurrence_id, '') = any (v_keep));
  get diagnostics v_n = row_count;
  return jsonb_build_object('added', v_added, 'updated', v_updated, 'cancelled', v_cancelled + v_n);
end $$;
revoke execute on function public.zoom_meeting_upsert(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.zoom_meeting_upsert(uuid, jsonb, boolean) to service_role;

-- every 15 minutes: each Zoom account's coming meetings (safety net for the webhook, and meetings made before)
create or replace function private.kick_zoom_meetings_sync()
returns void language sql security definer set search_path to '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := jsonb_build_object('action', 'meetings_sync', 'id', i.id),
    timeout_milliseconds := 58000)
    from public.integrations i where i.provider = 'zoom' and i.is_enabled;
$$;
do $$
begin
  perform cron.unschedule('zoom-meetings-sync') where exists (select 1 from cron.job where jobname = 'zoom-meetings-sync');
  perform cron.schedule('zoom-meetings-sync', '7,22,37,52 * * * *', 'select private.kick_zoom_meetings_sync()');
end $$;

-- Import meetings (Zoom settings): the team member picked there takes the meeting instead of the host
do $$
declare def text;
begin
  def := pg_get_functiondef('public.zoom_meeting_upsert(uuid,jsonb,boolean)'::regprocedure);
  def := replace(def, 'p_deleted boolean DEFAULT false)', 'p_deleted boolean DEFAULT false, p_member uuid DEFAULT NULL::uuid)');
  def := replace(def, E'  select m.id into v_member from public.tenant_members m join public.profiles p on p.id = m.user_id',
                      E'  if p_member is not null then\n    select m.id into v_member from public.tenant_members m where m.id = p_member and m.tenant_id = v_tenant;\n  end if;\n  if v_member is null then\n  select m.id into v_member from public.tenant_members m join public.profiles p on p.id = m.user_id');
  def := replace(def, E'   limit 1;\n  if v_member is null then\n    select m.id into v_member from public.tenant_members m join public.roles r',
                      E'   limit 1;\n  end if;\n  if v_member is null then\n    select m.id into v_member from public.tenant_members m join public.roles r');
  if position('p_member uuid DEFAULT NULL' in def) = 0 or position('where m.id = p_member' in def) = 0 then raise exception 'zoom_meeting_upsert: text not found'; end if;
  drop function public.zoom_meeting_upsert(uuid, jsonb, boolean);
  execute def;
  revoke execute on function public.zoom_meeting_upsert(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
  grant execute on function public.zoom_meeting_upsert(uuid, jsonb, boolean, uuid) to service_role;
end $$;

-- a Zoom meeting BizDock made itself that came in by the webhook before BizDock saved its Zoom ID: the synced copy is cancelled
do $$
declare def text;
begin
  def := pg_get_functiondef('public.zoom_meeting_upsert(uuid,jsonb,boolean,uuid)'::regprocedure);
  def := replace(def, E'    return jsonb_build_object(\'skipped\', \'made in BizDock\');',
                      E'    update public.meetings set status = \'cancelled\' where tenant_id = v_tenant and zoom_sync and zoom_meeting_id = v_zid and status = \'scheduled\';\n    return jsonb_build_object(\'skipped\', \'made in BizDock\');');
  if position('and zoom_meeting_id = v_zid and status = ''scheduled'';' in def) = 0 then raise exception 'text not found'; end if;
  execute def;
end $$;
