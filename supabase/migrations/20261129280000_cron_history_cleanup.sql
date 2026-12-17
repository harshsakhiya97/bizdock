-- The scheduler's run history (cron.job_run_details) grows by ~25,000 rows a day; keep the last 48 hours.
-- Runs daily at 21:47 UTC (3:17 AM IST). Workflow analytics live in public.workflow_runs, not here.
select cron.unschedule('cron-history-cleanup') where exists (select 1 from cron.job where jobname = 'cron-history-cleanup');
select cron.schedule('cron-history-cleanup', '47 21 * * *', $$delete from cron.job_run_details where end_time < now() - interval '48 hours'$$);
