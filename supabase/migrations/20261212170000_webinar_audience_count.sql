-- Webinar → Who it's for → Students of some courses: how many students that is (same rule as webinar_audience_tick)
create or replace function public.webinar_audience_count(p_tenant uuid, p_products uuid[])
returns int language plpgsql stable security definer set search_path to '' as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return (select count(distinct l.id)::int
            from public.purchases p join public.leads l on l.id = p.lead_id
           where p.tenant_id = p_tenant and p.status = 'active' and p.product_id = any (coalesce(p_products, '{}'))
             and not l.is_archived and (coalesce(l.email, '') <> '' or coalesce(l.phone, '') <> ''));
end $$;
grant execute on function public.webinar_audience_count(uuid, uuid[]) to authenticated;

-- event_regs_due also says who the webinar is for: students of courses are registered on Zoom by the CRM without
-- answers, so their date's own questions go on Zoom's form as optional
drop function if exists public.event_regs_due(int);
create function public.event_regs_due(p_limit int default 20)
returns table(id uuid, tenant_id uuid, zoom_account_id uuid, zoom_id text, zoom_kind text, questions jsonb, q_hash text, need_q boolean, audience text)
language sql stable security definer set search_path to '' as $$
  select e.id, e.tenant_id, e.zoom_account_id, e.zoom_webinar_id, coalesce(e.zoom_kind, 'meeting'), w.reg_questions,
         md5(w.reg_questions::text || coalesce(w.audience, '')),
         p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at is null or p.q_at < e.updated_at,
         coalesce(w.audience, 'anyone')
    from public.events e
    join public.webinars w on w.id = e.webinar_id and w.archived_at is null
    join public.tenants t on t.id = e.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
    left join private.event_reg_pulls p on p.event_id = e.id
   where not e.is_cancelled and e.zoom_webinar_id is not null and e.zoom_account_id is not null
     and e.event_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes'
          or p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at < e.updated_at)
   order by p.pulled_at nulls first, e.event_date
   limit p_limit
$$;
revoke all on function public.event_regs_due(int) from public, anon, authenticated;
grant execute on function public.event_regs_due(int) to service_role;
