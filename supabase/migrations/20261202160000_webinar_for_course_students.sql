-- A webinar can be for anyone (as before) or for the students of some courses. For those, every student who has one
-- of the courses (bought, or given on TagMango) is registered on the webinar's coming date by itself, on Zoom with
-- their own join link, as the workflow step "Register for webinar" does; new buyers are added as they come in. Being
-- registered starts the webinar's "Before webinar" workflows for them (reminders with their link), as usual.
-- private.webinar_audience_tick runs every minute: reads the Zoom answers, then asks Zoom for up to 25 more people.
-- Only adds.

alter table public.webinars
  add column audience text not null default 'anyone' check (audience in ('anyone', 'courses')),
  add column audience_courses uuid[] not null default '{}';

create table private.webinar_auto_regs (
  id bigint primary key,
  tenant_id uuid not null,
  webinar_id uuid not null,
  event_id uuid not null,
  lead_id uuid not null,
  requested_at timestamptz not null default now(),
  done_at timestamptz,
  error text
);
create index webinar_auto_regs_open_idx on private.webinar_auto_regs (event_id, lead_id);

create or replace function private.webinar_audience_tick() returns jsonb
language plpgsql security definer set search_path to '' as $$
declare q record; res record; js jsonb; w record; v_event uuid; ev record; c record; n_reg int := 0; n_req int := 0; n_err int := 0;
begin
  -- 1. the answers that came back
  for q in select * from private.webinar_auto_regs where done_at is null loop
    select status_code, content, error_msg into res from net._http_response where id = q.id;
    if not found then
      if q.requested_at < now() - interval '30 minutes' then update private.webinar_auto_regs set done_at = now(), error = 'no answer' where id = q.id; end if;
      continue;
    end if;
    begin js := res.content::jsonb; exception when others then js := null; end;
    if res.status_code = 200 and js ? 'join_url' then
      insert into public.webinar_registrations (tenant_id, webinar_id, event_id, lead_id, registrant_id, join_url)
      values (q.tenant_id, q.webinar_id, q.event_id, q.lead_id, nullif(js->>'registrant_id', ''), js->>'join_url')
      on conflict (event_id, lead_id) do nothing;
      if found then
        insert into public.lead_activities (tenant_id, lead_id, kind, note)
        select q.tenant_id, q.lead_id, 'note',
               'Registered for the webinar “' || e.title || '” on ' || to_char(e.event_date, 'DD Mon YYYY') || ' (a student of its courses)'
          from public.events e where e.id = q.event_id;
        n_reg := n_reg + 1;
      end if;
      update private.webinar_auto_regs set done_at = now() where id = q.id;
    else
      update private.webinar_auto_regs set done_at = now(), error = left(coalesce(js->>'error', res.error_msg, res.content, 'status ' || res.status_code), 300) where id = q.id;
      n_err := n_err + 1;
    end if;
  end loop;

  -- 2. ask Zoom for the students still missing on each course-only webinar's coming date (25 a webinar a minute)
  for w in select * from public.webinars where audience = 'courses' and cardinality(audience_courses) > 0 and archived_at is null and coalesce(is_active, true) loop
    v_event := public.webinar_upcoming(w.id);
    if v_event is null then continue; end if;
    select * into ev from public.events where id = v_event;
    if ev.id is null or ev.zoom_webinar_id is null then continue; end if;
    for c in
      select distinct on (l.id) l.id, l.first_name, l.last_name, l.email, l.phone
        from public.purchases p join public.leads l on l.id = p.lead_id
       where p.tenant_id = w.tenant_id and p.status = 'active' and p.product_id = any (w.audience_courses)
         and not l.is_archived and (coalesce(l.email, '') <> '' or coalesce(l.phone, '') <> '')
         and not exists (select 1 from public.webinar_registrations r where r.event_id = ev.id and r.lead_id = l.id)
         -- not asked already (waiting, or it failed in the last day)
         and not exists (select 1 from private.webinar_auto_regs a where a.event_id = ev.id and a.lead_id = l.id
                          and (a.done_at is null or a.requested_at > now() - interval '1 day'))
       limit 25
    loop
      insert into private.webinar_auto_regs (id, tenant_id, webinar_id, event_id, lead_id)
      values (net.http_post(
                url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom',
                headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
                body := jsonb_build_object('action', 'register', 'event_id', ev.id, 'email', coalesce(c.email, ''), 'first_name', coalesce(c.first_name, ''),
                                           'last_name', coalesce(c.last_name, ''), 'phone', coalesce(c.phone, '')),
                timeout_milliseconds := 30000),
              w.tenant_id, w.id, ev.id, c.id);
      n_req := n_req + 1;
    end loop;
  end loop;
  return jsonb_build_object('registered', n_reg, 'asked', n_req, 'errors', n_err);
end $$;

select cron.schedule('webinar-course-students', '* * * * *',
  'select private.webinar_audience_tick() where exists (select 1 from public.webinars where audience = ''courses'' and archived_at is null) or exists (select 1 from private.webinar_auto_regs where done_at is null)');
