-- Auto category (downgrade): Hot → Warm, Warm → Cold (no follow-up done for N hours), Cold → Not interested (no reply /
-- connected call for N days). Built OFF: no rule times are set and nothing is scheduled, so no lead changes until the
-- times are set, the workspace switch is turned on and the hourly job is scheduled (at deploy):
--   select cron.schedule('auto-category', '7 * * * *', 'select private.auto_category_apply()');
-- Adds tables and functions only.

-- the rules, one row per workspace (a time left empty = that rule is off)
create table if not exists public.auto_category_rules (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled boolean not null default false,
  hot_to_warm_hours integer check (hot_to_warm_hours > 0),
  warm_to_cold_hours integer check (warm_to_cold_hours > 0),
  cold_to_ni_days integer check (cold_to_ni_days > 0),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.auto_category_rules enable row level security;
drop policy if exists auto_category_rules_read on public.auto_category_rules;
create policy auto_category_rules_read on public.auto_category_rules for select to authenticated using (private.is_member(tenant_id));

-- every automatic change: when, from → to, which rule, the last contact it went by, the owner at that time
create table if not exists public.lead_auto_category_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  from_temp text not null,
  to_temp text not null,
  rule text not null,
  limit_value integer,
  last_contact_at timestamptz,
  owner_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists lead_auto_category_log_lead on public.lead_auto_category_log (lead_id, created_at desc);
create index if not exists lead_auto_category_log_tenant on public.lead_auto_category_log (tenant_id, created_at desc);
alter table public.lead_auto_category_log enable row level security;
drop policy if exists lead_auto_category_log_read on public.lead_auto_category_log;
create policy lead_auto_category_log_read on public.lead_auto_category_log for select to authenticated using (private.lead_visible(lead_id));

-- the leads a rule would move now, for the given times (null = that rule off). Read-only.
--  Hot / Warm: the last follow-up marked done (any mode) — else when the lead got its category, else when it came in
--  Cold: the last reply — a WhatsApp from the lead, a connected Callyzer call or a follow-up logged "Connected – …"
create or replace function private.auto_category_candidates(p_tenant uuid, p_hot integer, p_warm integer, p_cold_days integer)
returns table (lead_id uuid, name text, phone text, funnel text, owner_id uuid, owner text, from_temp text, to_temp text, rule text,
               limit_value integer, last_contact_at timestamptz, idle_hours integer)
language sql stable security definer set search_path = '' as $$
  with base as (
    select l.id, nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') name, l.phone, fn.name funnel, l.owner_id,
           coalesce(p.full_name, p.email) owner, l.temperature, l.created_at,
           (select max(a.created_at) from public.lead_activities a where a.lead_id = l.id and a.kind = 'temperature') cat_at,
           (select max(f.completed_at) from public.follow_ups f where f.lead_id = l.id and f.status = 'done') fu_at,
           greatest(
             (select max(w.sent_at) from public.whatsapp_logs w where w.lead_id = l.id and w.direction = 'in'),
             (select max(c.started_at) from public.calls c where c.lead_id = l.id
               and (c.outcome = 'Connected' or (c.outcome is null and c.duration_sec > 0 and c.direction in ('outgoing', 'incoming')))),
             (select max(f.completed_at) from public.follow_ups f join public.follow_up_outcomes o on o.id = f.outcome_id
               where f.lead_id = l.id and f.status = 'done' and o.name ilike 'connected%')) reply_at
      from public.leads l
      left join public.funnel_stages s on s.id = l.stage_id
      left join public.funnels fn on fn.id = l.funnel_id
      left join public.tenant_members m on m.id = l.owner_id
      left join public.profiles p on p.id = m.user_id
     where l.tenant_id = p_tenant and not coalesce(l.is_archived, false) and coalesce(s.kind, 'open') = 'open'
       and l.temperature in ('hot', 'warm', 'cold')
  ),
  x as (
    select b.*,
           case when b.temperature = 'cold' then greatest(b.created_at, b.cat_at, b.reply_at)
                else greatest(b.created_at, b.cat_at, b.fu_at) end since
      from base b
  )
  select x.id, x.name, x.phone, x.funnel, x.owner_id, x.owner, x.temperature,
         case x.temperature when 'hot' then 'warm' when 'warm' then 'cold' else 'not_interested' end,
         case x.temperature when 'hot' then 'hot_to_warm' when 'warm' then 'warm_to_cold' else 'cold_to_not_interested' end,
         case x.temperature when 'hot' then p_hot when 'warm' then p_warm else p_cold_days end,
         x.since, floor(extract(epoch from (now() - x.since)) / 3600)::int
    from x
   where (x.temperature = 'hot' and p_hot is not null and x.since < now() - make_interval(hours => p_hot))
      or (x.temperature = 'warm' and p_warm is not null and x.since < now() - make_interval(hours => p_warm))
      or (x.temperature = 'cold' and p_cold_days is not null and x.since < now() - make_interval(days => p_cold_days))
   order by x.since
$$;
revoke all on function private.auto_category_candidates(uuid, integer, integer, integer) from public, anon, authenticated;

-- Preview (Masters → Auto category): what the rules would do right now, for times typed in — nothing is changed
create or replace function public.auto_category_preview(p_tenant uuid, p_hot integer, p_warm integer, p_cold_days integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not private.has_permission(p_tenant, 'masters', 'edit') then null
    else coalesce((select jsonb_agg(to_jsonb(c)) from private.auto_category_candidates(p_tenant, p_hot, p_warm, p_cold_days) c), '[]'::jsonb) end
$$;
revoke all on function public.auto_category_preview(uuid, integer, integer, integer) from public, anon;
grant execute on function public.auto_category_preview(uuid, integer, integer, integer) to authenticated;

-- Save the rule times (the On switch is not set here: it is turned on at deploy)
create or replace function public.auto_category_rules_save(p_tenant uuid, p_hot integer, p_warm integer, p_cold_days integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t change the auto category rules.'; end if;
  insert into public.auto_category_rules (tenant_id, hot_to_warm_hours, warm_to_cold_hours, cold_to_ni_days, updated_at, updated_by)
  values (p_tenant, p_hot, p_warm, p_cold_days, now(), private.my_member_id(p_tenant))
  on conflict (tenant_id) do update set hot_to_warm_hours = excluded.hot_to_warm_hours, warm_to_cold_hours = excluded.warm_to_cold_hours,
    cold_to_ni_days = excluded.cold_to_ni_days, updated_at = now(), updated_by = excluded.updated_by;
end $$;
revoke all on function public.auto_category_rules_save(uuid, integer, integer, integer) from public, anon;
grant execute on function public.auto_category_rules_save(uuid, integer, integer, integer) to authenticated;

-- The hourly job (NOT scheduled yet): for each workspace that is switched on, moves the leads and logs every change
-- (the lead's activity + lead_auto_category_log). The owner is never changed.
create or replace function private.auto_category_apply()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; c record; n integer := 0; label_from text; label_to text;
begin
  for r in select * from public.auto_category_rules where enabled
             and (hot_to_warm_hours is not null or warm_to_cold_hours is not null or cold_to_ni_days is not null) loop
    for c in select * from private.auto_category_candidates(r.tenant_id, r.hot_to_warm_hours, r.warm_to_cold_hours, r.cold_to_ni_days) loop
      update public.leads set temperature = c.to_temp where id = c.lead_id and temperature = c.from_temp;
      if found then
        insert into public.lead_auto_category_log (tenant_id, lead_id, from_temp, to_temp, rule, limit_value, last_contact_at, owner_id)
        values (r.tenant_id, c.lead_id, c.from_temp, c.to_temp, c.rule, c.limit_value, c.last_contact_at, c.owner_id);
        label_from := initcap(replace(c.from_temp, '_', ' '));
        label_to := initcap(replace(c.to_temp, '_', ' '));
        insert into public.lead_activities (tenant_id, lead_id, kind, note)
        values (r.tenant_id, c.lead_id, 'temperature', format('Auto downgrade: %s → %s (no %s for %s %s)', label_from, label_to,
          case when c.rule = 'cold_to_not_interested' then 'reply' else 'follow-up' end,
          c.limit_value, case when c.rule = 'cold_to_not_interested' then 'days' else 'hours' end));
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function private.auto_category_apply() from public, anon, authenticated;
