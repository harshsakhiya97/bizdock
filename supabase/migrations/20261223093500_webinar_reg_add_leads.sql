-- Webinar → Participants → Only who registers → "Add them as leads" (webinars.reg_add_leads, default yes). Unticked:
-- people who register on the webinar's Zoom form stay only on Zoom (their registrations aren't pulled in as leads).
alter table public.webinars add column if not exists reg_add_leads boolean not null default true;

create or replace function public.event_regs_due(p_limit integer default 20)
returns table(id uuid, tenant_id uuid, zoom_account_id uuid, zoom_id text, zoom_kind text, questions jsonb, q_hash text, need_q boolean, audience text)
language sql stable security definer set search_path to '' as $function$
  select e.id, e.tenant_id, e.zoom_account_id, e.zoom_webinar_id, coalesce(e.zoom_kind, 'meeting'), w.reg_questions,
         md5(w.reg_questions::text || coalesce(w.audience, '')),
         p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at is null or p.q_at < e.updated_at,
         coalesce(w.audience, 'anyone')
    from public.events e
    join public.webinars w on w.id = e.webinar_id and w.archived_at is null and w.needs_registration
                          and (coalesce(w.audience, 'anyone') <> 'anyone' or w.reg_add_leads)
    join public.tenants t on t.id = e.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
    left join private.event_reg_pulls p on p.event_id = e.id
   where not e.is_cancelled and e.zoom_webinar_id is not null and e.zoom_account_id is not null
     and e.event_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes'
          or p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at < e.updated_at)
   order by p.pulled_at nulls first, e.event_date
   limit p_limit
$function$;
