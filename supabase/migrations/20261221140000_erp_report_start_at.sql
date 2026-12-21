-- "From a report" workflows start at a date and time (trigger start_at) instead of a Start button.
-- pride-erp's sync now runs every 5 minutes: it queues each person's run just before the start time (due exactly at it),
-- so later Wait steps count from the start time. Only the cron schedule changes; nothing is deleted.
select cron.schedule('erp-report-sync', '*/5 * * * *', $c$
  select private.kick_erp_report_sync() where exists (
    select 1 from public.workflows w where w.trigger_type = 'erp_report' and w.is_active and w.archived_at is null
      and (exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and not r.is_test)
           or jsonb_path_exists(w.nodes, '$[*] ? (@.id == "trigger").data.start_at')));
$c$);
