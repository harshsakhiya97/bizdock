-- Webinars (Amiett, flag 'zoom-reg-leads'): registration questions on each date's Zoom form, and who registers on that
-- Zoom form comes in as a lead + a webinar registration (so the webinar's Before / After workflows run for them).
alter table public.webinars add column if not exists reg_questions jsonb not null default '[]'::jsonb;
alter table public.webinar_registrations add column if not exists answers jsonb;

create table if not exists private.event_reg_pulls (
  event_id uuid primary key references public.events(id) on delete cascade,
  pulled_at timestamptz not null default now(),
  q_hash text,
  q_at timestamptz,
  error text
);

create or replace function public.event_regs_due(p_limit int default 20)
returns table(id uuid, tenant_id uuid, zoom_account_id uuid, zoom_id text, zoom_kind text, questions jsonb, q_hash text, need_q boolean)
language sql stable security definer set search_path to '' as $$
  select e.id, e.tenant_id, e.zoom_account_id, e.zoom_webinar_id, coalesce(e.zoom_kind, 'meeting'), w.reg_questions,
         md5(w.reg_questions::text),
         p.q_hash is distinct from md5(w.reg_questions::text) or p.q_at is null or p.q_at < e.updated_at
    from public.events e
    join public.webinars w on w.id = e.webinar_id and w.archived_at is null
    join public.tenants t on t.id = e.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
    left join private.event_reg_pulls p on p.event_id = e.id
   where not e.is_cancelled and e.zoom_webinar_id is not null and e.zoom_account_id is not null
     and e.event_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes'
          or p.q_hash is distinct from md5(w.reg_questions::text) or p.q_at < e.updated_at)
   order by p.pulled_at nulls first, e.event_date
   limit p_limit
$$;
revoke all on function public.event_regs_due(int) from public, anon, authenticated;
grant execute on function public.event_regs_due(int) to service_role;

create or replace function public.event_regs_save(p_event uuid, p_regs jsonb, p_error text default null, p_q_hash text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  e public.events;
  w public.webinars;
  r jsonb;
  lid uuid;
  ph text;
  em text;
  res jsonb;
  added int := 0;
  leads_new int := 0;
  title text;
begin
  select * into e from public.events where id = p_event;
  if e.id is null then raise exception 'Webinar date not found.'; end if;
  select * into w from public.webinars where id = e.webinar_id;
  insert into private.event_reg_pulls (event_id, pulled_at, error, q_hash, q_at)
  values (p_event, now(), p_error, p_q_hash, case when p_q_hash is not null then now() end)
  on conflict (event_id) do update set pulled_at = now(), error = excluded.error,
    q_hash = coalesce(excluded.q_hash, private.event_reg_pulls.q_hash), q_at = coalesce(excluded.q_at, private.event_reg_pulls.q_at);
  if p_error is not null then return jsonb_build_object('error', p_error); end if;
  title := coalesce(nullif(trim(e.title), ''), w.title, 'a webinar') || ' (' || to_char(e.event_date, 'DD Mon YYYY') || ')';
  for r in select * from jsonb_array_elements(coalesce(p_regs, '[]'::jsonb)) loop
    if exists (select 1 from public.webinar_registrations x where x.event_id = p_event and x.registrant_id = r ->> 'id') then
      update public.webinar_registrations x set answers = r -> 'custom_questions'
       where x.event_id = p_event and x.registrant_id = r ->> 'id' and x.answers is null and jsonb_array_length(coalesce(r -> 'custom_questions', '[]'::jsonb)) > 0;
      continue;
    end if;
    ph := nullif(trim(coalesce(r ->> 'phone', '')), '');
    em := nullif(lower(trim(coalesce(r ->> 'email', ''))), '');
    if em like '%@noemail.bizdock.in' then em := null; end if;
    lid := null;
    if ph is not null and length(private.norm_phone(ph)) >= 10 then
      select l.id into lid from public.leads l
       where l.tenant_id = e.tenant_id and not l.is_archived and private.norm_phone(l.phone) = private.norm_phone(ph)
       order by l.created_at limit 1;
    end if;
    if lid is null and em is not null then
      select l.id into lid from public.leads l
       where l.tenant_id = e.tenant_id and not l.is_archived and lower(trim(l.email)) = em
       order by l.created_at limit 1;
    end if;
    if lid is null and ph is not null and length(private.norm_phone(ph)) >= 10 then
      res := private.ingest_lead(w.business_id, w.funnel_id, null, null,
               jsonb_build_object('first_name', coalesce(nullif(trim(r ->> 'first_name'), ''), 'Zoom'), 'last_name', r ->> 'last_name',
                                  'phone', ph, 'email', em, 'city', r ->> 'city', 'lead_source', 'Zoom registration'),
               'zoom', false, null);
      lid := (res ->> 'lead_id')::uuid;
      leads_new := leads_new + 1;
      update public.lead_activities set note = 'Registered on Zoom for ' || title
       where id = (select a.id from public.lead_activities a where a.lead_id = lid order by a.created_at desc limit 1);
    elsif lid is not null then
      insert into public.lead_activities (tenant_id, lead_id, kind, note) values (e.tenant_id, lid, 'submission', 'Registered on Zoom for ' || title);
    end if;
    if lid is null then continue; end if;
    insert into public.webinar_registrations (tenant_id, webinar_id, event_id, lead_id, registrant_id, join_url, answers)
    values (e.tenant_id, e.webinar_id, p_event, lid, r ->> 'id', r ->> 'join_url', r -> 'custom_questions')
    on conflict (event_id, lead_id) do update set answers = coalesce(excluded.answers, public.webinar_registrations.answers);
    added := added + 1;
  end loop;
  return jsonb_build_object('added', added, 'new_leads', leads_new);
end $$;
revoke all on function public.event_regs_save(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.event_regs_save(uuid, jsonb, text, text) to service_role;

select cron.alter_job((select jobid from cron.job where jobname = 'zoom-registrants'),
  command := $c$ select private.kick_zoom_regs('{"action":"cron"}'::jsonb) where exists (select 1 from public.meeting_regs_due(1)) or exists (select 1 from public.event_regs_due(1)); $c$);
