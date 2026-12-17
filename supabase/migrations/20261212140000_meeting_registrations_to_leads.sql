-- Meetings with Zoom registration ("Needs registration"): who registered on Zoom's form comes into BizDock as a lead
-- (matched by phone, else email; a new lead when there is a phone), with their answers, per session.
-- Only for workspaces with 'zoom-reg-leads' in tenants.extra_pages (Amiett). Read by the zoom-registrants function every 5 minutes.
create table if not exists public.meeting_registrations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  zoom_registrant_id text not null,
  first_name text,
  last_name text,
  email text,
  phone text,
  answers jsonb not null default '[]'::jsonb,
  join_url text,
  registered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (meeting_id, zoom_registrant_id)
);
create index if not exists meeting_registrations_lead on public.meeting_registrations (lead_id);
create index if not exists meeting_registrations_tenant on public.meeting_registrations (tenant_id, meeting_id);
alter table public.meeting_registrations enable row level security;
drop policy if exists "meeting_registrations: read" on public.meeting_registrations;
create policy "meeting_registrations: read" on public.meeting_registrations for select
  using (private.is_member(tenant_id) and (lead_id is null or private.lead_visible(lead_id)));
grant select on public.meeting_registrations to authenticated;

create table if not exists private.meeting_reg_pulls (
  meeting_id uuid primary key references public.meetings(id) on delete cascade,
  pulled_at timestamptz not null default now(),
  error text
);

create or replace function public.meeting_regs_due(p_limit int default 20)
returns table(id uuid, tenant_id uuid, zoom_account_id uuid, zoom_meeting_id text, zoom_occurrence_id text)
language sql stable security definer set search_path to '' as $$
  select m.id, m.tenant_id, m.zoom_account_id, m.zoom_meeting_id, m.zoom_occurrence_id
    from public.meetings m
    join public.tenants t on t.id = m.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
    left join private.meeting_reg_pulls p on p.meeting_id = m.id
   where m.needs_registration and m.zoom_meeting_id is not null and m.zoom_account_id is not null
     and coalesce(m.status, '') <> 'cancelled'
     and m.meeting_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes')
   order by p.pulled_at nulls first, m.meeting_date
   limit p_limit
$$;
revoke all on function public.meeting_regs_due(int) from public, anon, authenticated;
grant execute on function public.meeting_regs_due(int) to service_role;

create or replace function public.meeting_regs_save(p_meeting uuid, p_regs jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  m public.meetings;
  biz uuid;
  r jsonb;
  lid uuid;
  ph text;
  em text;
  res jsonb;
  added int := 0;
  leads_new int := 0;
  title text;
begin
  select * into m from public.meetings where id = p_meeting;
  if m.id is null then raise exception 'Meeting not found.'; end if;
  insert into private.meeting_reg_pulls (meeting_id, pulled_at, error) values (p_meeting, now(), p_error)
  on conflict (meeting_id) do update set pulled_at = now(), error = excluded.error;
  if p_error is not null then return jsonb_build_object('error', p_error); end if;
  biz := coalesce(m.business_id, (select b.id from public.businesses b where b.tenant_id = m.tenant_id order by b.created_at limit 1));
  title := coalesce(nullif(trim(m.title), ''), 'a session') || ' (' || to_char(m.meeting_date, 'DD Mon YYYY') || ')';
  for r in select * from jsonb_array_elements(coalesce(p_regs, '[]'::jsonb)) loop
    if exists (select 1 from public.meeting_registrations x where x.meeting_id = p_meeting and x.zoom_registrant_id = r ->> 'id') then continue; end if;
    ph := nullif(trim(coalesce(r ->> 'phone', '')), '');
    em := nullif(lower(trim(coalesce(r ->> 'email', ''))), '');
    if em like '%@noemail.bizdock.in' then em := null; end if;
    lid := null;
    if ph is not null and length(private.norm_phone(ph)) >= 10 then
      select l.id into lid from public.leads l
       where l.tenant_id = m.tenant_id and not l.is_archived and private.norm_phone(l.phone) = private.norm_phone(ph)
       order by l.created_at limit 1;
    end if;
    if lid is null and em is not null then
      select l.id into lid from public.leads l
       where l.tenant_id = m.tenant_id and not l.is_archived and lower(trim(l.email)) = em
       order by l.created_at limit 1;
    end if;
    if lid is null and ph is not null and length(private.norm_phone(ph)) >= 10 and biz is not null then
      res := private.ingest_lead(biz, null, null, null,
               jsonb_build_object('first_name', coalesce(nullif(trim(r ->> 'first_name'), ''), 'Zoom'), 'last_name', r ->> 'last_name',
                                  'phone', ph, 'email', em, 'city', r ->> 'city', 'lead_source', 'Zoom registration'),
               'zoom', false, null);
      lid := (res ->> 'lead_id')::uuid;
      leads_new := leads_new + 1;
      update public.lead_activities set note = 'Registered on Zoom for ' || title
       where id = (select a.id from public.lead_activities a where a.lead_id = lid order by a.created_at desc limit 1);
    elsif lid is not null then
      insert into public.lead_activities (tenant_id, lead_id, kind, note) values (m.tenant_id, lid, 'submission', 'Registered on Zoom for ' || title);
    end if;
    insert into public.meeting_registrations (tenant_id, meeting_id, lead_id, zoom_registrant_id, first_name, last_name, email, phone, answers, join_url, registered_at)
    values (m.tenant_id, p_meeting, lid, r ->> 'id', r ->> 'first_name', r ->> 'last_name', nullif(r ->> 'email', ''), ph,
            coalesce(r -> 'custom_questions', '[]'::jsonb), r ->> 'join_url', nullif(r ->> 'create_time', '')::timestamptz)
    on conflict (meeting_id, zoom_registrant_id) do nothing;
    added := added + 1;
  end loop;
  return jsonb_build_object('added', added, 'new_leads', leads_new);
end $$;
revoke all on function public.meeting_regs_save(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.meeting_regs_save(uuid, jsonb, text) to service_role;

create or replace function private.kick_zoom_regs(p_body jsonb)
returns void language sql security definer set search_path to '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom-registrants',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := p_body,
    timeout_milliseconds := 55000
  );
$$;

select cron.schedule('zoom-registrants', '*/5 * * * *', $c$ select private.kick_zoom_regs('{"action":"cron"}'::jsonb) where exists (select 1 from public.meeting_regs_due(1)); $c$);

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'zoom-reg-leads')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('zoom-reg-leads' = any(coalesce(extra_pages, '{}')));
