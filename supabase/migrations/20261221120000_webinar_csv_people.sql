-- Webinar participants (21 Dec 2026): a webinar is for no one in particular (anyone who registers), the students of some
-- courses (as before), or a list uploaded as CSV (name, email, phone).
--  * webinars.audience gets 'csv'; webinars.audience_add_leads: add the uploaded people who aren't a lead / student yet
--    as leads (matched by email or phone; a person without a phone can't be a lead)
--  * public.webinar_audience_people: the uploaded list (kept; a new upload adds to it, the same email / phone once)
--  * private.webinar_csv_tick (every minute): registers them on the webinar's coming date on Zoom with their own link, 50 a
--    minute: people who are leads through webinar_auto_regs (as the course students: registered in BizDock, their
--    "Before webinar" workflows start); the others on Zoom only (their link kept on the list)
-- Only adds (one check constraint widened).

alter table public.webinars drop constraint if exists webinars_audience_check;
alter table public.webinars add constraint webinars_audience_check check (audience in ('anyone', 'courses', 'csv'));
alter table public.webinars add column if not exists audience_add_leads boolean not null default false;

create table if not exists public.webinar_audience_people (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  webinar_id uuid not null references public.webinars(id) on delete cascade,
  name text,
  email text,
  phone text,
  lead_id uuid references public.leads(id) on delete set null,
  -- Zoom registration of someone who isn't a lead (leads go through webinar_auto_regs)
  event_id uuid,
  request_id bigint,
  requested_at timestamptz,
  join_url text,
  registrant_id text,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists webinar_audience_people_webinar on public.webinar_audience_people (webinar_id);
create unique index if not exists webinar_audience_people_email on public.webinar_audience_people (webinar_id, lower(email)) where coalesce(email, '') <> '';
alter table public.webinar_audience_people enable row level security;
drop policy if exists "webinar_audience_people: read" on public.webinar_audience_people;
create policy "webinar_audience_people: read" on public.webinar_audience_people for select to authenticated
  using (exists (select 1 from public.webinars w where w.id = webinar_id and (private.is_member(w.tenant_id) or private.is_platform_owner()) and private.can_access_business(w.business_id)));

-- which registration came from the uploaded list (its note on the lead says so)
alter table private.webinar_auto_regs add column if not exists via text;
do $$
declare d text;
begin
  select pg_get_functiondef('private.webinar_audience_tick()'::regprocedure) into d;
  if position('|| '' (a student of its courses)''' in d) = 0 then raise exception 'webinar_audience_tick: note text not found'; end if;
  execute replace(d, '|| '' (a student of its courses)''', '|| case when q.via = ''csv'' then '' (from its uploaded list)'' else '' (a student of its courses)'' end');
end $$;

/**
 * Saves an uploaded list on a webinar: p_rows [{ name, email, phone }]. Each person is matched to a lead / student by
 * email or phone; with p_add_leads, the others (with a phone) are added as leads of the webinar's business.
 * Returns { added, matched, new_leads, skipped }.
 */
create or replace function public.webinar_audience_csv_save(p_webinar uuid, p_rows jsonb, p_add_leads boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare w public.webinars; r jsonb; v_name text; v_email text; v_phone text; v_ph text; v_lead uuid; v_first text; v_last text;
        n_added int := 0; n_matched int := 0; n_new int := 0; n_skip int := 0; v_member uuid;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null then raise exception 'Webinar not found.'; end if;
  if not (private.has_permission(w.tenant_id, 'webinars', 'edit') and private.can_access_business(w.business_id)) then raise exception 'Not allowed.'; end if;
  select id into v_member from public.tenant_members where tenant_id = w.tenant_id and user_id = auth.uid() limit 1;
  update public.webinars set audience_add_leads = coalesce(p_add_leads, false) where id = w.id;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_name := nullif(btrim(coalesce(r ->> 'name', '')), '');
    v_email := nullif(lower(btrim(coalesce(r ->> 'email', ''))), '');
    v_phone := nullif(btrim(coalesce(r ->> 'phone', '')), '');
    v_ph := nullif(right(regexp_replace(coalesce(v_phone, ''), '\D', '', 'g'), 10), '');
    if v_email is null and v_ph is null then n_skip := n_skip + 1; continue; end if;
    -- already on this webinar's list
    if exists (select 1 from public.webinar_audience_people p where p.webinar_id = w.id
                and ((v_email is not null and lower(p.email) = v_email) or (v_ph is not null and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) = v_ph))) then
      n_skip := n_skip + 1; continue;
    end if;
    v_lead := null;
    if v_email is not null then
      select l.id into v_lead from public.leads l where l.tenant_id = w.tenant_id and lower(l.email) = v_email and not l.is_archived order by l.created_at desc limit 1;
    end if;
    if v_lead is null and length(coalesce(v_ph, '')) = 10 then
      select l.id into v_lead from public.leads l where l.tenant_id = w.tenant_id and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = v_ph and not l.is_archived order by l.created_at desc limit 1;
    end if;
    if v_lead is not null then
      n_matched := n_matched + 1;
    elsif p_add_leads and v_phone is not null then
      v_first := coalesce(split_part(coalesce(v_name, ''), ' ', 1), '');
      v_last := nullif(btrim(substr(coalesce(v_name, ''), length(v_first) + 1)), '');
      insert into public.leads (tenant_id, business_id, first_name, last_name, phone, email, created_by)
      values (w.tenant_id, w.business_id, coalesce(nullif(v_first, ''), coalesce(v_email, v_phone)), v_last, v_phone, v_email, v_member)
      returning id into v_lead;
      insert into public.lead_activities (tenant_id, lead_id, kind, note)
      values (w.tenant_id, v_lead, 'note', 'Added from the uploaded participant list of the webinar “' || w.title || '”');
      n_new := n_new + 1;
    end if;
    insert into public.webinar_audience_people (tenant_id, webinar_id, name, email, phone, lead_id)
    values (w.tenant_id, w.id, v_name, v_email, v_phone, v_lead);
    n_added := n_added + 1;
  end loop;
  return jsonb_build_object('added', n_added, 'matched', n_matched, 'new_leads', n_new, 'skipped', n_skip);
end $$;
grant execute on function public.webinar_audience_csv_save(uuid, jsonb, boolean) to authenticated;

/** the uploaded list's size and how many of them are leads (for the webinar panel) */
create or replace function public.webinar_audience_csv_count(p_webinar uuid)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('people', count(*), 'leads', count(p.lead_id), 'zoom_only', count(*) filter (where p.lead_id is null and p.join_url is not null))
    from public.webinar_audience_people p join public.webinars w on w.id = p.webinar_id
   where p.webinar_id = p_webinar and (private.is_member(w.tenant_id) or private.is_platform_owner());
$$;
grant execute on function public.webinar_audience_csv_count(uuid) to authenticated;

create or replace function private.webinar_csv_tick() returns jsonb
language plpgsql security definer set search_path to '' as $$
declare p record; res record; js jsonb; w record; v_event uuid; ev record; c record; n_req int := 0; n_done int := 0;
begin
  -- 1. Zoom's answers for the people who aren't leads
  for p in select * from public.webinar_audience_people where request_id is not null and join_url is null and error is null loop
    select status_code, content, error_msg into res from net._http_response where id = p.request_id;
    if not found then
      if p.requested_at < now() - interval '30 minutes' then update public.webinar_audience_people set error = 'no answer' where id = p.id; end if;
      continue;
    end if;
    begin js := res.content::jsonb; exception when others then js := null; end;
    if res.status_code = 200 and js ? 'join_url' then
      update public.webinar_audience_people set join_url = js ->> 'join_url', registrant_id = nullif(js ->> 'registrant_id', '') where id = p.id;
      n_done := n_done + 1;
    else
      update public.webinar_audience_people set error = left(coalesce(js ->> 'error', res.error_msg, res.content, 'status ' || res.status_code), 300) where id = p.id;
    end if;
  end loop;

  -- 2. ask Zoom for the people still missing on each list webinar's coming date (50 a webinar a minute)
  for w in select * from public.webinars where audience = 'csv' and archived_at is null and coalesce(is_active, true) loop
    v_event := public.webinar_upcoming(w.id);
    if v_event is null then continue; end if;
    select * into ev from public.events where id = v_event;
    if ev.id is null or ev.zoom_webinar_id is null then continue; end if;
    -- leads: as the course students (registered in BizDock with their link; their workflows start)
    for c in
      select distinct on (l.id) l.id, l.first_name, l.last_name, l.email, l.phone
        from public.webinar_audience_people a join public.leads l on l.id = a.lead_id
       where a.webinar_id = w.id and not l.is_archived and coalesce(l.email, a.email, '') <> ''
         and not exists (select 1 from public.webinar_registrations r where r.event_id = ev.id and r.lead_id = l.id)
         and not exists (select 1 from private.webinar_auto_regs x where x.event_id = ev.id and x.lead_id = l.id
                          and (x.done_at is null or x.requested_at > now() - interval '1 day'))
       limit 50
    loop
      insert into private.webinar_auto_regs (id, tenant_id, webinar_id, event_id, lead_id, via)
      values (net.http_post(
                url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom',
                headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
                body := jsonb_build_object('action', 'register', 'event_id', ev.id, 'email', coalesce(c.email, ''), 'first_name', coalesce(c.first_name, ''),
                                           'last_name', coalesce(c.last_name, ''), 'phone', coalesce(c.phone, '')),
                timeout_milliseconds := 30000),
              w.tenant_id, w.id, ev.id, c.id, 'csv');
      n_req := n_req + 1;
    end loop;
    -- the others (not leads): on Zoom only, with an email (Zoom needs one); once per date
    for c in
      select a.* from public.webinar_audience_people a
       where a.webinar_id = w.id and a.lead_id is null and coalesce(a.email, '') <> ''
         and (a.event_id is distinct from ev.id or (a.error is not null and a.requested_at < now() - interval '1 day'))
       limit 50
    loop
      update public.webinar_audience_people
         set event_id = ev.id, requested_at = now(), join_url = null, registrant_id = null, error = null,
             request_id = net.http_post(
               url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom',
               headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
               body := jsonb_build_object('action', 'register', 'event_id', ev.id, 'email', c.email,
                                          'first_name', coalesce(nullif(split_part(coalesce(c.name, ''), ' ', 1), ''), split_part(c.email, '@', 1)),
                                          'last_name', coalesce(nullif(btrim(substr(coalesce(c.name, ''), length(split_part(coalesce(c.name, ''), ' ', 1)) + 1)), ''), ''),
                                          'phone', coalesce(c.phone, '')),
               timeout_milliseconds := 30000)
       where id = c.id;
      n_req := n_req + 1;
    end loop;
  end loop;
  return jsonb_build_object('asked', n_req, 'done', n_done);
end $$;

select cron.schedule('webinar-csv-people', '* * * * *',
  'select private.webinar_csv_tick() where exists (select 1 from public.webinars where audience = ''csv'' and archived_at is null) or exists (select 1 from public.webinar_audience_people where request_id is not null and join_url is null and error is null)')
 where not exists (select 1 from cron.job where jobname = 'webinar-csv-people');
-- the course-students tick also reads the answers of list leads (they sit in webinar_auto_regs)
select cron.alter_job(j.jobid, command := 'select private.webinar_audience_tick() where exists (select 1 from public.webinars where audience in (''courses'', ''csv'') and archived_at is null) or exists (select 1 from private.webinar_auto_regs where done_at is null)')
  from cron.job j where j.jobname = 'webinar-course-students';
