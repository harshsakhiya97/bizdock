-- reports-refresh (management reports, ~1 min a run) every 15 minutes instead of 5, to ease the shared database
select cron.alter_job((select jobid from cron.job where jobname = 'reports-refresh'), schedule := '*/15 * * * *');
