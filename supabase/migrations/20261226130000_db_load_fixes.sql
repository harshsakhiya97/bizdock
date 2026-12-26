-- Database load (26 Dec): the shared database was timing out. Same results, much less work. Only adds indexes and
-- changes job conditions / schedules; no data is changed or deleted.

-- 1. lead-insight job (every minute): its "is there work?" check called lead_ai_ready() for every stale lead
--    (thousands, ~40 s a minute). Now: per workspace (a handful), each checked once, using an index.
create index if not exists lead_insights_due on public.lead_insights (tenant_id, stale_at) where stale and tries < 3;
select cron.unschedule('lead-insight') where exists (select 1 from cron.job where jobname = 'lead-insight');
select cron.schedule('lead-insight', '* * * * *', $c$
  select private.kick_lead_insight()
  where exists (select 1 from public.lead_insight_syncs where active)
     or exists (select 1 from public.tenants t
                 where exists (select 1 from public.lead_insights x
                                where x.tenant_id = t.id and x.stale and x.tries < 3 and x.stale_at < now() - interval '1 minute'
                                  and (x.lease is null or x.lease < now()))
                   and private.lead_ai_ready(t.id));
$c$);

-- 2. Pride ERP report workflows: synced every 30 minutes (was 5); pride-erp now queues a start time 40 minutes ahead
select cron.unschedule('erp-report-sync') where exists (select 1 from cron.job where jobname = 'erp-report-sync');
select cron.schedule('erp-report-sync', '*/30 * * * *', $c$
  select private.kick_erp_report_sync() where exists (
    select 1 from public.workflows w where w.trigger_type = 'erp_report' and w.is_active and w.archived_at is null
      and (exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and not r.is_test)
           or jsonb_path_exists(w.nodes, '$[*] ? (@.id == "trigger").data.start_at')));
$c$);

-- 3. workflow-runner job (every 10 s) puts stuck "running" runs back: it read the whole runs table each time
create index if not exists workflow_runs_running on public.workflow_runs (updated_at) where status = 'running';

-- 4. webinar auto-registration job (every minute): its open requests
create index if not exists webinar_auto_regs_open on private.webinar_auto_regs (requested_at) where done_at is null;
