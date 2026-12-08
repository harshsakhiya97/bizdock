-- Every change of a lead's category, recorded by the database itself (whatever made it: a person, a call, a stage
-- move, a payment, a workflow, the AI call or the Auto category job): from → to, how (lead came in / manual /
-- automatic rule / auto downgrade), who, why, when. Shown on the lead's Activity tab. Adds a table and a trigger only.
create table if not exists public.lead_category_history (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  from_temp text,
  to_temp text,
  -- created: the lead came in · manual: a person changed it · system: an automatic rule (first call → Hot, stage, payment,
  -- workflow, AI call …) · auto: the Auto category downgrade
  source text not null check (source in ('created', 'manual', 'system', 'auto')),
  member_id uuid,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists lead_category_history_lead on public.lead_category_history (lead_id, created_at desc);
alter table public.lead_category_history enable row level security;
drop policy if exists lead_category_history_read on public.lead_category_history;
create policy lead_category_history_read on public.lead_category_history for select to authenticated using (private.lead_visible(lead_id));

create or replace function private.lead_category_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_source text; v_reason text; v_member uuid;
begin
  if tg_op = 'INSERT' then
    insert into public.lead_category_history (tenant_id, lead_id, from_temp, to_temp, source, member_id, reason)
    values (new.tenant_id, new.id, null, new.temperature, 'created', case when auth.uid() is not null then private.my_member_id(new.tenant_id) end, 'Lead came in');
    return new;
  end if;
  if old.temperature is not distinct from new.temperature then return new; end if;
  v_source := nullif(current_setting('bizdock.category_source', true), '');
  v_reason := nullif(current_setting('bizdock.category_reason', true), '');
  if auth.uid() is not null then v_member := private.my_member_id(new.tenant_id); end if;
  if v_source is null then
    -- a change made by another rule's trigger (first call → Hot, stage, payment …) is automatic; else the person who saved it
    v_source := case when pg_trigger_depth() > 1 or auth.uid() is null then 'system' else 'manual' end;
  end if;
  insert into public.lead_category_history (tenant_id, lead_id, from_temp, to_temp, source, member_id, reason)
  values (new.tenant_id, new.id, old.temperature, new.temperature, v_source, v_member, v_reason);
  return new;
end $$;

drop trigger if exists leads_category_log on public.leads;
create trigger leads_category_log after insert or update of temperature on public.leads
  for each row execute function private.lead_category_log();

-- the Auto category job marks its own changes as "auto" (with the reason) in the history
create or replace function private.auto_category_apply()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; c record; n integer := 0; label_from text; label_to text; why text;
begin
  for r in select * from public.auto_category_rules where enabled
             and (hot_to_warm_hours is not null or warm_to_cold_hours is not null or cold_to_ni_days is not null) loop
    for c in select * from private.auto_category_candidates(r.tenant_id, r.hot_to_warm_hours, r.warm_to_cold_hours, r.cold_to_ni_days) loop
      why := format('No %s for %s %s', case when c.rule = 'cold_to_not_interested' then 'reply' else 'follow-up' end,
        c.limit_value, case when c.rule = 'cold_to_not_interested' then 'days' else 'hours' end);
      perform set_config('bizdock.category_source', 'auto', true);
      perform set_config('bizdock.category_reason', why, true);
      update public.leads set temperature = c.to_temp where id = c.lead_id and temperature = c.from_temp;
      if found then
        insert into public.lead_auto_category_log (tenant_id, lead_id, from_temp, to_temp, rule, limit_value, last_contact_at, owner_id)
        values (r.tenant_id, c.lead_id, c.from_temp, c.to_temp, c.rule, c.limit_value, c.last_contact_at, c.owner_id);
        label_from := initcap(replace(c.from_temp, '_', ' '));
        label_to := initcap(replace(c.to_temp, '_', ' '));
        insert into public.lead_activities (tenant_id, lead_id, kind, note)
        values (r.tenant_id, c.lead_id, 'temperature', format('Auto downgrade: %s → %s (%s)', label_from, label_to, lower(why)));
        n := n + 1;
      end if;
      perform set_config('bizdock.category_source', '', true);
      perform set_config('bizdock.category_reason', '', true);
    end loop;
  end loop;
  return n;
end $$;
revoke all on function private.auto_category_apply() from public, anon, authenticated;
