-- Daily Ads Report goes at 12:30 AM (India time): Google Ads numbers are pulled fresh at 12:20 AM (18:50 UTC), so the
-- report reads yesterday's Google spend as Google has it then (the regular pull is every 3 hours). Only adds a cron job.
select cron.unschedule('google-ads-pull-before-report') where exists (select 1 from cron.job where jobname = 'google-ads-pull-before-report');
select cron.schedule('google-ads-pull-before-report', '50 18 * * *', $c$
    select private.kick_google('{"action":"cron"}'::jsonb)
     where exists (select 1 from public.google_ad_accounts a join public.integrations i on i.id = a.integration_id
                    where a.is_enabled and not a.is_manager and i.is_enabled and i.status = 'connected');
$c$);
