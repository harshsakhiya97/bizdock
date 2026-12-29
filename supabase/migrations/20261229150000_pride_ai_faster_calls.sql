-- Pride AI: calls were timing out.
-- 1) calls and leads both show phone10 (last 10 digits of the phone) and are joined on it (both indexed),
--    instead of a lead lookup per call. Views only; no table data is touched.
-- 2) India-time day indexes for calls / leads / follow-ups, so "today" / "yesterday" is quick.
-- 3) ai_data_query no longer refuses harmless words (e.g. "call", "set"); the read-only transaction stops any write.
create index if not exists callyzer_team_calls_ist_day on public.callyzer_team_calls (tenant_id, ((started_at at time zone 'Asia/Kolkata')::date));
create index if not exists callyzer_team_calls_phone10 on public.callyzer_team_calls (tenant_id, right(regexp_replace(client_number, '\D', '', 'g'), 10));
create index if not exists leads_ist_day on public.leads (tenant_id, ((created_at at time zone 'Asia/Kolkata')::date));
create index if not exists follow_ups_ist_day on public.follow_ups (tenant_id, ((completed_at at time zone 'Asia/Kolkata')::date));

drop view if exists ai_data.calls;
create view ai_data.calls with (security_invoker = true) as
select c.emp_name team_member, c.emp_number, c.client_number, right(regexp_replace(c.client_number, '\D', '', 'g'), 10) phone10,
       c.call_type, c.call_method, c.duration_sec, (c.duration_sec > 0) connected,
       c.started_at, ai_data.ist(c.started_at)::date call_day
  from public.callyzer_team_calls c
 where c.tenant_id = ai_data.cur_tenant();
grant select on ai_data.calls to authenticated, service_role;

create or replace view ai_data.leads with (security_invoker = true) as
select l.id lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) name, l.phone, l.whatsapp, l.email, l.city,
       f.name funnel, l.funnel_id, st.name stage, src.name source,
       case when l.gclid is not null or l.utm_source ilike '%google%' then 'Google'
            when l.fbclid is not null or l.utm_source ~* '(facebook|fb|instagram|ig|meta)' or src.name ~* '(facebook|instagram|meta)' then 'FB'
            else 'Other' end ad_source,
       coalesce(l.temperature, 'new') category, ls.name lead_status, own.name owner, l.owner_id, b.name business, l.business_id,
       l.created_at, ai_data.ist(l.created_at)::date created_day, l.stage_changed_at, l.next_follow_up_at,
       l.estimated_amount, l.tags, l.utm_source, l.utm_medium, l.utm_campaign, l.ad_campaign, l.ad_adset, l.ad_name,
       l.purpose, l.required_on, l.lead_direction, l.is_archived, lr.name lost_reason, l.webinar_category,
       right(regexp_replace(l.phone, '\D', '', 'g'), 10) phone10
  from public.leads l
  left join public.funnels f on f.id = l.funnel_id
  left join public.funnel_stages st on st.id = l.stage_id
  left join public.lead_sources src on src.id = l.source_id
  left join public.lead_statuses ls on ls.id = l.lead_status_id
  left join public.lost_reasons lr on lr.id = l.lost_reason_id
  left join public.businesses b on b.id = l.business_id
  left join ai_data.team own on own.member_id = l.owner_id
 where l.tenant_id = ai_data.cur_tenant();

create or replace function public.ai_data_query(p_tenant uuid, p_sql text) returns json
language plpgsql volatile security invoker set search_path = '' as $$
declare
  q text := regexp_replace(trim(coalesce(p_sql, '')), ';\s*$', '');
  low text;
  out json;
begin
  if not private.has_permission(p_tenant, 'pride_ai', 'view') then
    raise exception 'Your role can’t use Pride AI.' using errcode = '42501';
  end if;
  low := lower(q);
  if q = '' or low !~ '^\s*(select|with)\s' then raise exception 'Only a SELECT query can be run.'; end if;
  if position(';' in q) > 0 then raise exception 'Only one query at a time.'; end if;
  if low ~ '\m(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy)\M\s' then
    raise exception 'Only reading is allowed.';
  end if;
  if low ~ '("?(public|private|auth|net|cron|vault|extensions|storage|realtime|graphql|graphql_public|supabase_functions|pgsodium|information_schema|pg_catalog)"?\s*\.)|\mpg_\w+|current_setting|set_config|dblink|_to_xml|query_to|lo_\w+\s*\(' then
    raise exception 'Only the Pride AI data views can be used.';
  end if;
  perform set_config('ai_data.tenant', p_tenant::text, true);
  perform set_config('search_path', 'ai_data, pg_catalog', true);
  perform set_config('transaction_read_only', 'on', true);
  execute format('select coalesce(json_agg(t), ''[]''::json) from (select * from (%s) q limit 501) t', q) into out;
  perform set_config('search_path', '', true);
  return out;
end $$;
revoke all on function public.ai_data_query(uuid, text) from public, anon;
grant execute on function public.ai_data_query(uuid, text) to authenticated;
