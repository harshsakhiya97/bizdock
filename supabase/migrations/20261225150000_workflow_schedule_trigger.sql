-- Workflows: "Every day at a time" trigger (trigger_type 'schedule'): one run a day, with no lead, at the time set on the
-- trigger box (data.time, "HH:MM" India time). A tick every 5 minutes queues today's run in the hour after the time.
-- Additive: one more allowed trigger type, a function and a cron job.
alter table public.workflows drop constraint if exists workflows_trigger_type_check;
alter table public.workflows add constraint workflows_trigger_type_check
  check (trigger_type in ('form_submitted', 'lead_added', 'existing_leads', 'stage_changed', 'tag_added', 'before_event', 'after_event', 'webhook_call', 'report_list', 'tagmango', 'erp_report', 'schedule'));

create or replace function private.workflow_schedule_tick()
returns integer
language plpgsql security definer set search_path to ''
as $$
declare n integer := 0; today text := to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD');
begin
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, payload, next_at)
  select w.tenant_id, w.id, null, jsonb_build_object('schedule_day', today), now()
  from public.workflows w
  cross join lateral (select t->'data'->>'time' as at from jsonb_array_elements(w.nodes) t where t->>'type' = 'trigger' limit 1) tr
  where w.is_active and w.archived_at is null and w.trigger_type = 'schedule'
    and tr.at ~ '^\d{2}:\d{2}$'
    -- within the hour after the time (turning a workflow on later in the day doesn't start a run at once)
    and (now() at time zone 'Asia/Kolkata')::time - tr.at::time between interval '0' and interval '59 minutes'
    and not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.is_test = false and r.payload->>'schedule_day' = today);
  get diagnostics n = row_count;
  return n;
end;
$$;

select cron.schedule('workflow-schedule', '*/5 * * * *', $c$ select private.workflow_schedule_tick(); $c$);
