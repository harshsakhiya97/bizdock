-- Pride AI (Overview → Pride AI): a chat that answers questions about the workspace's data.
-- Claude writes a SELECT on the views of schema ai_data; public.ai_data_query runs it as the person asking
-- (security invoker: the tables' own row rules decide what they can see), read only, one statement, at most 500 rows.
-- Nothing here changes or deletes data. Access Control module: pride_ai (view).

create schema if not exists ai_data;
grant usage on schema ai_data to authenticated, service_role;

-- the workspace the question is about (set by ai_data_query for this transaction only)
create or replace function ai_data.cur_tenant() returns uuid language sql stable as $$
  select nullif(current_setting('ai_data.tenant', true), '')::uuid
$$;
grant execute on function ai_data.cur_tenant() to authenticated, service_role;

-- India time helpers for the views
create or replace function ai_data.ist(t timestamptz) returns timestamp language sql immutable as $$ select t at time zone 'Asia/Kolkata' $$;
grant execute on function ai_data.ist(timestamptz) to authenticated, service_role;

create or replace view ai_data.team with (security_invoker = true) as
select m.id member_id, coalesce(nullif(trim(p.full_name), ''), split_part(p.email, '@', 1)) name, p.email, p.phone,
       r.name role, m.designation, m.department, m.status, m.is_team_lead, m.reports_to, m.joined_on
  from public.tenant_members m left join public.profiles p on p.id = m.user_id left join public.roles r on r.id = m.role_id
 where m.tenant_id = ai_data.cur_tenant() and m.removed_at is null and not m.is_support;

create or replace view ai_data.businesses with (security_invoker = true) as
select b.id business_id, b.name business, b.type, b.is_active, s.id sub_business_id, s.name sub_business, s.type sub_type
  from public.businesses b left join public.sub_businesses s on s.business_id = b.id
 where b.tenant_id = ai_data.cur_tenant() and b.archived_at is null;

create or replace view ai_data.funnels with (security_invoker = true) as
select f.id funnel_id, f.name funnel, f.type, f.is_active, b.name business, f.business_id, f.created_at
  from public.funnels f left join public.businesses b on b.id = f.business_id
 where f.tenant_id = ai_data.cur_tenant() and f.archived_at is null;

create or replace view ai_data.funnel_stages with (security_invoker = true) as
select s.id stage_id, s.name stage, f.name funnel, s.funnel_id, s.kind, s.sort_order
  from public.funnel_stages s join public.funnels f on f.id = s.funnel_id
 where s.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.leads with (security_invoker = true) as
select l.id lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) name, l.phone, l.whatsapp, l.email, l.city,
       f.name funnel, l.funnel_id, st.name stage, src.name source,
       case when l.gclid is not null or l.utm_source ilike '%google%' then 'Google'
            when l.fbclid is not null or l.utm_source ~* '(facebook|fb|instagram|ig|meta)' or src.name ~* '(facebook|instagram|meta)' then 'FB'
            else 'Other' end ad_source,
       coalesce(l.temperature, 'new') category, ls.name lead_status, own.name owner, l.owner_id, b.name business, l.business_id,
       l.created_at, ai_data.ist(l.created_at)::date created_day, l.stage_changed_at, l.next_follow_up_at,
       l.estimated_amount, l.tags, l.utm_source, l.utm_medium, l.utm_campaign, l.ad_campaign, l.ad_adset, l.ad_name,
       l.purpose, l.required_on, l.lead_direction, l.is_archived, lr.name lost_reason, l.webinar_category
  from public.leads l
  left join public.funnels f on f.id = l.funnel_id
  left join public.funnel_stages st on st.id = l.stage_id
  left join public.lead_sources src on src.id = l.source_id
  left join public.lead_statuses ls on ls.id = l.lead_status_id
  left join public.lost_reasons lr on lr.id = l.lost_reason_id
  left join public.businesses b on b.id = l.business_id
  left join ai_data.team own on own.member_id = l.owner_id
 where l.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.follow_ups with (security_invoker = true) as
select fu.id follow_up_id, fu.lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) lead_name, l.phone lead_phone, f.name funnel,
       fu.status, fu.mode, fu.purpose, fu.due_at, ai_data.ist(fu.due_at)::date due_day, fu.completed_at, ai_data.ist(fu.completed_at)::date completed_day,
       o.name outcome,
       (fu.completed_at is not null and o.name is not null and o.name not in ('Not answered', 'Switched off', 'Busy', 'Wrong number')) talked,
       fu.result_note, a.name assigned_to, c.name completed_by, fu.created_at
  from public.follow_ups fu
  join public.leads l on l.id = fu.lead_id
  left join public.funnels f on f.id = l.funnel_id
  left join public.follow_up_outcomes o on o.id = fu.outcome_id
  left join ai_data.team a on a.member_id = fu.assigned_to
  left join ai_data.team c on c.member_id = fu.completed_by
 where fu.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.follow_up_outcomes with (security_invoker = true) as
select name outcome, is_active from public.follow_up_outcomes where tenant_id = ai_data.cur_tenant();

create or replace view ai_data.meetings with (security_invoker = true) as
select m.id meeting_id, m.kind, m.title, m.purpose, m.lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) lead_name, l.phone lead_phone,
       f.name funnel, m.meeting_date, m.start_time, m.end_time, m.mode, m.status, m.outcome_note, a.name assigned_to, cb.name created_by,
       m.created_at, ai_data.ist(m.created_at)::date booked_day
  from public.meetings m
  left join public.leads l on l.id = m.lead_id
  left join public.funnels f on f.id = l.funnel_id
  left join ai_data.team a on a.member_id = m.assigned_to
  left join ai_data.team cb on cb.member_id = m.created_by
 where m.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.bookings with (security_invoker = true) as
select bk.id booking_id, bk.lead_id, bk.client_name, bk.phone, bk.purpose, bk.booking_date, bk.start_time, bk.end_time, bk.status,
       bk.amount, bk.gst_amount, bk.total_amount, bk.paid_amount, (bk.total_amount - bk.paid_amount) due_amount,
       bk.invoice_no, b.name business, f.name lead_funnel, bk.created_at, ai_data.ist(bk.created_at)::date created_day
  from public.bookings bk
  left join public.businesses b on b.id = bk.business_id
  left join public.leads l on l.id = bk.lead_id
  left join public.funnels f on f.id = l.funnel_id
 where bk.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.invoices with (security_invoker = true) as
select i.id invoice_id, i.invoice_no, i.invoice_date, i.kind, i.lead_id, i.client_name, i.phone, b.name business,
       i.amount, i.gst_amount, i.total_amount, i.paid_amount, (i.total_amount - i.paid_amount) due_amount, f.name lead_funnel, i.created_at
  from public.invoices i
  left join public.businesses b on b.id = i.business_id
  left join public.leads l on l.id = i.lead_id
  left join public.funnels f on f.id = l.funnel_id
 where i.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.invoice_payments with (security_invoker = true) as
select p.id payment_id, p.invoice_id, i.invoice_no, i.client_name, i.lead_id, p.label, p.amount, p.due_on, p.status, p.paid_on, p.reference, r.name received_by
  from public.invoice_payments p
  join public.invoices i on i.id = p.invoice_id
  left join ai_data.team r on r.member_id = p.received_by
 where p.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.calls with (security_invoker = true) as
select c.emp_name team_member, c.emp_number, c.client_number, c.call_type, c.call_method, c.duration_sec, (c.duration_sec > 0) connected,
       c.started_at, ai_data.ist(c.started_at)::date call_day,
       (select l.id from public.leads l where l.tenant_id = c.tenant_id and right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) = right(regexp_replace(coalesce(c.client_number, ''), '\D', '', 'g'), 10) order by l.created_at desc limit 1) lead_id
  from public.callyzer_team_calls c
 where c.tenant_id = ai_data.cur_tenant();

-- Facebook spend per ad set per day (names joined)
create or replace view ai_data.fb_ad_spend with (security_invoker = true) as
select i.day, c.name campaign, a.name adset, ad.name ad, i.spend, i.impressions, i.reach, i.clicks, i.link_clicks, i.ctr, i.cpc, i.cpm, i.leads meta_leads,
       c.effective_status campaign_status, a.effective_status adset_status
  from public.meta_insights i
  left join public.meta_campaigns c on c.tenant_id = i.tenant_id and c.campaign_id = i.campaign_id
  left join public.meta_adsets a on a.tenant_id = i.tenant_id and a.adset_id = i.adset_id
  left join public.meta_ads ad on ad.tenant_id = i.tenant_id and ad.ad_id = i.ad_id
 where i.tenant_id = ai_data.cur_tenant();

-- Google spend per campaign per day
create or replace view ai_data.google_ad_spend with (security_invoker = true) as
select i.day, c.name campaign, c.status campaign_status, c.channel, i.spend, i.impressions, i.clicks, i.conversions
  from public.google_insights i
  left join public.google_campaigns c on c.tenant_id = i.tenant_id and c.campaign_id = i.campaign_id and c.account_id = i.account_id
 where i.tenant_id = ai_data.cur_tenant() and i.level = 'campaign';

create or replace view ai_data.whatsapp_messages with (security_invoker = true) as
select w.id message_id, w.direction, w.phone, w.lead_id, w.template, left(w.body, 500) body, w.source, w.status, w.error,
       w.sent_at, ai_data.ist(w.sent_at)::date sent_day, w.delivered_at, w.read_at, w.campaign_id, w.workflow_id
  from public.whatsapp_logs w
 where w.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.whatsapp_campaigns with (security_invoker = true) as
select c.id campaign_id, c.name, c.template, c.total, c.status, c.scheduled_at, c.started_at, c.finished_at, c.created_at
  from public.wa_campaigns c
 where c.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.webinars with (security_invoker = true) as
select w.id webinar_id, w.title, w.repeat, w.first_date, w.dates, w.weekdays, w.start_time, w.end_time, w.is_active, f.name funnel, h.name host
  from public.webinars w
  left join public.funnels f on f.id = w.funnel_id
  left join ai_data.team h on h.member_id = w.host_member_id
 where w.tenant_id = ai_data.cur_tenant() and w.archived_at is null;

create or replace view ai_data.category_changes with (security_invoker = true) as
select h.lead_id, h.from_temp from_category, h.to_temp to_category, h.source, h.reason, t.name changed_by, h.created_at, ai_data.ist(h.created_at)::date changed_day
  from public.lead_category_history h
  left join ai_data.team t on t.member_id = h.member_id
 where h.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.lead_activities with (security_invoker = true) as
select a.lead_id, a.kind, fs.name from_stage, ts.name to_stage, left(a.note, 300) note, t.name by_member, a.created_at, ai_data.ist(a.created_at)::date activity_day
  from public.lead_activities a
  left join public.funnel_stages fs on fs.id = a.from_stage_id
  left join public.funnel_stages ts on ts.id = a.to_stage_id
  left join ai_data.team t on t.member_id = a.member_id
 where a.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.attendance with (security_invoker = true) as
select t.name team_member, a.work_date, ai_data.ist(a.check_in) check_in, ai_data.ist(a.check_out) check_out, a.is_late, a.late_minutes, a.note
  from public.attendance a left join ai_data.team t on t.member_id = a.member_id
 where a.tenant_id = ai_data.cur_tenant();

create or replace view ai_data.expenses with (security_invoker = true) as
select e.spent_on, e.category, e.amount, e.vendor, e.payment_mode, e.note, b.name business, e.is_gst, e.invoice_total
  from public.expenses e left join public.businesses b on b.id = e.business_id
 where e.tenant_id = ai_data.cur_tenant() and e.deleted_at is null and not coalesce(e.is_draft, false);

grant select on all tables in schema ai_data to authenticated, service_role;

-- the views and their columns, for the AI's instructions
create or replace function public.ai_data_schema() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(table_name, cols), '{}'::jsonb)
    from (select c.table_name, string_agg(c.column_name || ' ' || c.data_type, ', ' order by c.ordinal_position) cols
            from information_schema.columns c where c.table_schema = 'ai_data' group by 1) x
$$;
revoke all on function public.ai_data_schema() from public, anon;
grant execute on function public.ai_data_schema() to authenticated, service_role;

-- one read-only SELECT on the ai_data views, as the person asking (their own row rules apply)
create or replace function public.ai_data_query(p_tenant uuid, p_sql text) returns json
language plpgsql volatile security invoker set search_path = '' as $$
declare
  q text := regexp_replace(trim(coalesce(p_sql, '')), ';\s*$', '');
  low text;
  out json;
  n int;
begin
  if not private.has_permission(p_tenant, 'pride_ai', 'view') then
    raise exception 'Your role can’t use Pride AI.' using errcode = '42501';
  end if;
  low := lower(q);
  if q = '' or low !~ '^\s*(select|with)\s' then raise exception 'Only a SELECT query can be run.'; end if;
  if position(';' in q) > 0 then raise exception 'Only one query at a time.'; end if;
  if low ~ '\m(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|call|do|execute|set|reset|lock|vacuum|analyze|listen|notify|prepare|refresh|comment|security|into|returning)\M' then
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

-- chat history: each person sees only their own chats (Hide keeps the chat, it only leaves the list)
create table if not exists public.ai_chats (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  member_id uuid not null references public.tenant_members(id),
  title text not null default 'New chat',
  messages jsonb not null default '[]'::jsonb,
  hidden_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_chats_member on public.ai_chats (member_id, updated_at desc);
alter table public.ai_chats enable row level security;
drop policy if exists "ai_chats: own" on public.ai_chats;
create policy "ai_chats: own" on public.ai_chats for all to authenticated
  using (member_id = private.my_member_id(tenant_id))
  with check (member_id = private.my_member_id(tenant_id) and private.has_permission(tenant_id, 'pride_ai', 'view'));
grant select, insert, update on public.ai_chats to authenticated;
