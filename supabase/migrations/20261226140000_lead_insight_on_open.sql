-- Lead AI Insights "on open" (workspace flag extra_pages 'lead-insight-on-open', Pride from 26 Dec): no summaries are
-- written in the background for that workspace; the Lead page writes a lead's summary when it is opened (if it has none
-- or it is out of date). The waiting ones are kept as they are (nothing deleted). Also: readiness checked per workspace.
create or replace function private.lead_insight_bg(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.tenants x where x.id = t and 'lead-insight-on-open' = any(coalesce(x.extra_pages, '{}')))
     and private.lead_ai_ready(t)
$$;

create or replace function public.lead_insight_claim(p_limit integer, p_mode text, p_tenant uuid)
 returns setof uuid language plpgsql security definer set search_path to '' as $function$
begin
  if p_mode = 'auto' then
    return query
    update public.lead_insights i set lease = now() + interval '2 minutes'
     where i.lead_id in (
       select x.lead_id from public.lead_insights x
        where x.stale and x.tries < 3 and x.stale_at < now() - interval '1 minute'
          and (x.lease is null or x.lease < now())
          and x.tenant_id in (select t.id from public.tenants t where private.lead_insight_bg(t.id))
        order by x.stale_at
        limit p_limit
        for update skip locked)
    returning i.lead_id;
  else
    return query
    insert into public.lead_insights (lead_id, tenant_id, stale, stale_at, lease)
    select l.id, l.tenant_id, true, now(), now() + interval '2 minutes'
      from public.leads l
     where l.tenant_id = p_tenant and not coalesce(l.is_archived, false)
       and not exists (select 1 from public.lead_insights i
                        where i.lead_id = l.id and (i.content is not null or i.tries >= 3 or i.lease > now()))
     order by l.created_at desc
     limit p_limit
    on conflict (lead_id) do update set lease = excluded.lease
    returning lead_id;
  end if;
end $function$;

select cron.unschedule('lead-insight') where exists (select 1 from cron.job where jobname = 'lead-insight');
select cron.schedule('lead-insight', '* * * * *', $c$
  select private.kick_lead_insight()
  where exists (select 1 from public.lead_insight_syncs where active)
     or exists (select 1 from public.tenants t
                 where exists (select 1 from public.lead_insights x
                                where x.tenant_id = t.id and x.stale and x.tries < 3 and x.stale_at < now() - interval '1 minute'
                                  and (x.lease is null or x.lease < now()))
                   and private.lead_insight_bg(t.id));
$c$);

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'lead-insight-on-open')
 where id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and not ('lead-insight-on-open' = any(coalesce(extra_pages, '{}')));
